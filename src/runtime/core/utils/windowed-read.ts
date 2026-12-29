import { computed, watch, type ComputedRef, type WatchSource } from 'vue'
import { useAsyncState } from '@vueuse/core'
import { useConvex } from 'nuxt-convex-module/client'
import { type BackendError, failureOf } from './backend-error'
import { useSessionGate } from './session-gate'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The first moment of the window of `days` that ends today: its first UTC
 * day's start. Fixed for the day, so a read for the same window asks the same.
 */
export function windowStart(days: number, now = Date.now()): number {
  return now - (now % DAY_MS) - (days - 1) * DAY_MS
}

/** A read that runs when it is asked, not when its data changes. */
export interface WindowedRead<T> {
  /** The last answer, kept while the next one is on its way; `undefined` until one landed, and signed out. */
  data: ComputedRef<T | undefined>
  /** Nobody is signed in, so nothing is read. */
  signedOut: ComputedRef<boolean>
  isLoading: ComputedRef<boolean>
  isReady: ComputedRef<boolean>
  error: ComputedRef<BackendError | null>
  /** Read again. */
  refresh: () => Promise<void>
}

/**
 * A read, not a subscription: it runs at once, when one of `sources` changes
 * and on `refresh()`. `ask` is `undefined` for a function the app's backend
 * does not export: ready then, with nothing. The server renders without a
 * read, and a late answer to an older question is dropped.
 */
export function useWindowedRead<T>(ask: ((convex: ReturnType<typeof useConvex>) => Promise<T>) | undefined, sources: WatchSource[]): WindowedRead<T> {
  const { signedOut, authLoading } = useSessionGate()
  const convex = import.meta.client ? useConvex() : null
  const read = useAsyncState(
    async (): Promise<T | undefined> => (convex && ask && !signedOut.value ? await ask(convex) : undefined),
    undefined,
    { immediate: false, resetOnExecute: false, onError: () => {} },
  )
  const refresh = async () => {
    await read.execute()
  }
  watch([...sources, signedOut], refresh, { immediate: true })
  const error = computed(() => (signedOut.value || read.error.value === undefined ? null : failureOf(read.error.value)))
  return {
    data: computed(() => (signedOut.value ? undefined : read.state.value)),
    signedOut,
    isLoading: computed(() => !signedOut.value && read.isLoading.value),
    isReady: computed(() => (signedOut.value ? !authLoading.value : !ask || (read.isReady.value && !read.isLoading.value && error.value === null))),
    error,
    refresh,
  }
}
