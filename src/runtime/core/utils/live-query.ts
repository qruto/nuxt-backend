import type { FunctionArgs, FunctionReference, FunctionReference_future, FunctionReturnType } from 'convex/server'
import { computed, toValue, watch, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { useQuery_experimental } from 'nuxt-convex-module/client'
import { type AsyncQueryOptions, useAsyncQuery } from 'nuxt-convex-module/app'
import { type BackendError, failureOf, isUnexpected } from './backend-error'
import { diagnostics, logOriginal } from './diagnostics'
import { afterHydration } from './hydrated'
import { useAuthState } from './session-gate'

/** A live query as composable state. */
export interface LiveQuery<T> {
  /** The result: `undefined` until the first read lands, while paused, and after a failed read. */
  data: ComputedRef<T | undefined>
  /** `true` until the read for the current arguments lands; `false` while paused and once a read failed. */
  isLoading: ComputedRef<boolean>
  /**
   * `true` once the read for the current arguments landed without an
   * error: "nothing yet" apart from "nothing". A read that will not run is
   * ready at once with nothing in it: a query the backend does not export,
   * and one paused for the current arguments (a signed-out visitor's),
   * except while the session is still unknown.
   */
  isReady: ComputedRef<boolean>
  /** Why the read failed (see `failureOf`), or `null`. */
  error: ComputedRef<BackendError | null>
  /** Read again: a `server` read asks anew; a live subscription is always current, so it resolves at once. */
  refresh: () => Promise<void>
}

/** How a live query reads. */
export interface LiveQueryOptions {
  /** `false` pauses the read, as `'skip'` arguments do. */
  enabled?: MaybeRefOrGetter<boolean>
  /**
   * Render the read on the server too, through the base module's
   * `useAsyncQuery`: the page arrives with the data, and the return can be
   * awaited until that read settles. An object is handed to `useAsyncQuery`
   * as its options (`{ server: false, lazy: true, key }` for a browser-only
   * read with a payload entry of its own). It always goes live after. Without
   * it the read starts in the browser, and an `await` resolves at once.
   */
  server?: boolean | Omit<AsyncQueryOptions, 'live'>
}

/** A read as the server renders it. */
const UNREAD = { status: 'pending', data: undefined, error: undefined } as const

type AnyQuery = FunctionReference<'query'> | FunctionReference_future<'query'>

/**
 * `result`, which can also be awaited, as Nuxt's `useAsyncData` and the base
 * module's `useAsyncQuery` can: `await` resolves once `settled` does, with
 * `result` itself. A read never throws, so neither does the `await`. What it
 * resolves with has no `then` of its own, or every `await` of it would wait
 * for itself.
 */
export function awaitable<R extends object>(result: R, settled: PromiseLike<unknown>): R & PromiseLike<R> {
  const done = Promise.resolve(settled).then(() => result, () => result)
  const out = Object.defineProperties({}, Object.getOwnPropertyDescriptors(result)) as R & PromiseLike<R>
  const then: PromiseLike<R>['then'] = (onFulfilled, onRejected) => done.then(onFulfilled, onRejected)
  Object.defineProperty(out, 'then', { value: then, enumerable: false })
  return out
}

/** In development, log an unexpected failure's original error, once per distinct failure: `error` words it for a person. */
function logUnexpected(error: ComputedRef<BackendError | null>): void {
  if (!diagnostics.enabled) return
  const logged = new Set<string>()
  watch(error, (failure) => {
    if (!failure || !isUnexpected(failure)) return
    const original = (failure as { cause?: unknown }).cause
    const key = original instanceof Error ? original.message : String(original)
    if (logged.has(key)) return
    logged.add(key)
    logOriginal('[nuxt-backend] query failed:', original)
  }, { immediate: true })
}

/** The state of a query a backend does not export: never loading, never failing, no data, and ready at once with that. */
function absent<T>(): LiveQuery<T> {
  return {
    data: computed<T | undefined>(() => undefined),
    isLoading: computed(() => false),
    isReady: computed(() => true),
    error: computed(() => null),
    refresh: async () => {},
  }
}

/**
 * Subscribe to a query the way every data composable reads: the result, the
 * loading and ready flags and the failure as refs, so a refused or crashed
 * query shows in `error` and never throws out of a render.
 *
 * `query` is `undefined` for a function the app's backend does not export:
 * the read never loads, and is ready at once with nothing. `'skip'`
 * arguments, or `enabled: false`, pause it: ready with nothing too, once
 * the session is known, so that a signed-in person never sees an empty page
 * that claims to be ready. The return is awaitable either way; only a
 * `server` read waits for anything.
 *
 * A read the server left out shows nothing until the calling component has
 * hydrated, even when its answer is already here (another component asked,
 * or this one's code came late), so that the first render is the server's.
 */
export function useLiveQuery<Query extends AnyQuery>(
  query: Query | undefined,
  args: MaybeRefOrGetter<FunctionArgs<Query> | 'skip'>,
  options: LiveQueryOptions = {},
): LiveQuery<FunctionReturnType<Query>> & PromiseLike<LiveQuery<FunctionReturnType<Query>>> {
  type Result = FunctionReturnType<Query>
  if (!query) return awaitable(absent<Result>(), Promise.resolve())
  const input = options.enabled === undefined
    ? args
    : () => (toValue(options.enabled) === false ? 'skip' as const : toValue(args))
  const paused = computed(() => toValue(input) === 'skip')
  const auth = useAuthState()
  const pausedReady = () => auth?.isLoading.value !== true

  if (options.server) {
    const read = useAsyncQuery(query, input, options.server === true ? {} : options.server)
    // Data and status are always the current arguments': new ones empty the data until their live read lands.
    const landed = computed(() => read.status.value === 'success')
    const error = computed(() => (read.error.value ? failureOf(read.error.value) : null))
    logUnexpected(error)
    return awaitable<LiveQuery<Result>>({
      data: read.data,
      isLoading: computed(() => !paused.value && read.error.value === null && !landed.value),
      isReady: computed(() => (paused.value ? pausedReady() : landed.value)),
      error,
      refresh: () => read.refresh(),
    }, read)
  }

  const read = useQuery_experimental({ query, args: input })
  const state = afterHydration(() => read.value, UNREAD)
  const error = computed(() => (state.value.status === 'error' ? failureOf(state.value.error) : null))
  logUnexpected(error)
  return awaitable<LiveQuery<Result>>({
    data: computed(() => (state.value.status === 'success' ? state.value.data : undefined)),
    isLoading: computed(() => !paused.value && state.value.status === 'pending'),
    isReady: computed(() => (paused.value ? pausedReady() : state.value.status === 'success')),
    error,
    refresh: async () => {},
  }, Promise.resolve())
}
