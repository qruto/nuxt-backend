import type { FunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, ref, shallowRef, toValue, type MaybeRefOrGetter, type Ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useNuxtApp } from '#imports'
import { backendError } from '#hub/errors'

// The pieces every composable's state is built on: one read state
// (useLiveQuery: isReady, an absent query, `enabled`, awaitable), one
// action engine (useActions, and the public useActionState on it), one
// combiner of the two (combineState) and one `bind` convention
// (defineBindings).

/** What each query answers; a query not here stays pending. */
const answers = reactive(new Map<string, unknown>())
/** Every read sent: query and its arguments. */
const asked: Array<{ query: string, args: unknown }> = []

vi.mock('nuxt-convex-module/client', async original => ({
  ...await original<Record<string, unknown>>(),
  useQuery_experimental: ({ query, args }: { query: string, args: MaybeRefOrGetter<unknown> }) => computed(() => {
    const value = toValue(args)
    if (value === 'skip') return { status: 'pending' }
    asked.push({ query, args: value })
    const answer = answers.get(query)
    if (answer === undefined) return { status: 'pending' }
    return answer instanceof Error ? { status: 'error', error: answer } : { status: 'success', data: answer }
  }),
}))

/** Each server read sent, in order: its arguments, and how to land its answer. */
const fetches: Array<{ args: unknown, land: (value: unknown) => void }> = []

// The base module's server read, as it behaves without its live
// subscription: the payload holds what was read for the arguments it was
// read with, and only a refresh reads again.
vi.mock('nuxt-convex-module/app', async original => ({
  ...await original<Record<string, unknown>>(),
  useAsyncQuery: (_query: unknown, args: MaybeRefOrGetter<unknown>) => {
    const data = shallowRef<unknown>(undefined)
    const status = shallowRef<'idle' | 'pending' | 'success' | 'error'>('idle')
    const error = shallowRef<Error | null>(null)
    const read = () => new Promise<void>((resolve) => {
      status.value = 'pending'
      fetches.push({
        args: toValue(args),
        land: (value) => {
          data.value = value
          status.value = 'success'
          resolve()
        },
      })
    })
    const result = { data, status, error, refresh: read }
    return Object.assign(read().then(() => result), result)
  },
}))

const { ConvexAuthStateKey } = await import('nuxt-convex-module/client')
const { awaitable, useLiveQuery } = await import('../../src/runtime/core/utils/live-query')
const { useActions } = await import('../../src/runtime/core/utils/actions')
const { combineState } = await import('../../src/runtime/core/utils/state')
const { defineBindings } = await import('../../src/runtime/core/utils/bindings')
const { useActionState } = await import('../../src/runtime/core/a11y')

function inSetup<T>(runner: () => T): T {
  let result: T
  mount(defineComponent({
    setup() {
      result = runner()
      return () => h('div')
    },
  }))
  return result!
}

/** As `inSetup`, under a session whose state `session` holds. */
function inSession<T>(session: { isLoading: Ref<boolean>, isAuthenticated: Ref<boolean> }, runner: () => T): T {
  let result: T
  mount(defineComponent({
    setup() {
      result = runner()
      return () => h('div')
    },
  }), { global: { provide: { [ConvexAuthStateKey as symbol]: session } } })
  return result!
}

const query = 'things:list' as unknown as FunctionReference<'query', 'public', Record<string, unknown>, unknown>

beforeEach(() => {
  answers.clear()
  asked.length = 0
  fetches.length = 0
})

describe('useLiveQuery', () => {
  it('is ready once the read for the current arguments lands, and not while it loads or fails; a paused read is ready with nothing', async () => {
    const paused = ref(false)
    const read = inSetup(() => useLiveQuery(query, () => (paused.value ? 'skip' : {})))
    expect([read.isLoading.value, read.isReady.value]).toEqual([true, false])
    answers.set('things:list', [])
    await nextTick()
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, []])
    paused.value = true
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, undefined])
    paused.value = false
    answers.set('things:list', new Error('boom'))
    expect([read.isLoading.value, read.isReady.value, read.error.value?.code]).toEqual([false, false, 'unavailable'])
  })

  it('pauses with `enabled: false` as `skip` does, sending nothing', () => {
    const enabled = ref(false)
    const read = inSetup(() => useLiveQuery(query, { id: 1 }, { enabled }))
    expect(read.isLoading.value).toBe(false)
    expect(asked).toEqual([])
    enabled.value = true
    expect(read.isLoading.value).toBe(true)
    expect(asked).toEqual([{ query: 'things:list', args: { id: 1 } }])
  })

  it('reads a query the backend does not export as ready at once, with nothing, never loading', async () => {
    const read = inSetup(() => useLiveQuery(undefined, {}))
    expect([read.data.value, read.isLoading.value, read.isReady.value, read.error.value]).toEqual([undefined, false, true, null])
    const awaited = await read
    expect(awaited.isReady.value).toBe(true)
  })

  it('reads a read skipped for a signed-out visitor as ready with nothing, once the session is known, and not while it is unknown', () => {
    const session = { isLoading: ref(true), isAuthenticated: ref(false) }
    const read = inSession(session, () => useLiveQuery(query, () => (session.isAuthenticated.value ? {} : 'skip')))
    // The session is still read: a signed-in visitor must not see "ready, nothing".
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, false, undefined])
    session.isLoading.value = false
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, undefined])
    expect(asked).toEqual([])
    // Signed in: loading until the read lands.
    session.isAuthenticated.value = true
    expect([read.isLoading.value, read.isReady.value]).toEqual([true, false])
  })

  it('reads on the server: not ready for new arguments until their read lands, the last data kept meanwhile', async () => {
    const id = ref(1)
    const read = inSetup(() => useLiveQuery(query, () => ({ id: id.value }), { server: true }))
    expect([read.isLoading.value, read.isReady.value]).toEqual([true, false])
    fetches.at(-1)!.land(['one'])
    await read
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, ['one']])

    id.value = 2
    // The payload still holds the first read: shown, but not as the answer for these arguments.
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([true, false, ['one']])
    expect(fetches.map(fetch => fetch.args)).toEqual([{ id: 1 }, { id: 2 }])
    fetches.at(-1)!.land(['two'])
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, ['two']])
  })

  it('reads on the server as ready with nothing while paused, and reads once arguments arrive', async () => {
    const id = ref<number | null>(null)
    const read = inSetup(() => useLiveQuery(query, () => (id.value === null ? 'skip' : { id: id.value }), { server: true }))
    expect([read.isLoading.value, read.isReady.value]).toEqual([false, true])
    id.value = 3
    expect([read.isLoading.value, read.isReady.value]).toEqual([true, false])
    fetches.at(-1)!.land(['three'])
    expect([read.isLoading.value, read.isReady.value, read.data.value]).toEqual([false, true, ['three']])
  })

  it('can be awaited, resolving with refs that destructure and no `then` of their own', async () => {
    answers.set('things:list', ['a'])
    const read = inSetup(() => useLiveQuery(query, {}))
    const { data, isReady } = await read
    expect(data.value).toEqual(['a'])
    expect(isReady.value).toBe(true)
    expect('then' in (await read)).toBe(false)
    expect(Object.keys(read).sort()).toEqual(['data', 'error', 'isLoading', 'isReady', 'refresh'])
  })
})

describe('awaitable', () => {
  it('resolves once the read settles, and never rejects', async () => {
    let settle!: (value: unknown) => void
    let refuse!: (reason: unknown) => void
    const settled = new Promise((resolve) => {
      settle = resolve
    })
    const failed = new Promise((_resolve, reject) => {
      refuse = reject
    })
    const result = { value: 1 }
    const seen: string[] = []
    void awaitable(result, settled).then(() => seen.push('settled'))
    await Promise.resolve()
    expect(seen).toEqual([])
    settle(undefined)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(seen).toEqual(['settled'])
    refuse(new Error('read failed'))
    await expect(awaitable(result, failed)).resolves.toEqual({ value: 1 })
  })
})

describe('useActions', () => {
  const heard = vi.fn()
  let unhook: () => void
  beforeEach(() => {
    heard.mockClear()
    unhook = useNuxtApp().hook('backend:error', heard)
  })
  afterEach(() => unhook())

  it('rejects with what the call threw, keeps the failure in a read-only `error`, and tells the hook', async () => {
    const actions = inSetup(() => useActions())
    const cause = backendError('rate_limited', { retryAfter: 1000 })
    await expect(actions.run(() => Promise.reject(cause))).rejects.toBe(cause)
    expect(actions.error.value?.code).toBe('rate_limited')
    expect(heard).toHaveBeenCalledOnce()
    // @ts-expect-error `error` is read-only
    actions.error.value = null
    actions.clear()
    expect(actions.error.value).toBeNull()
  })

  it('runs a step that never rejects and that the hook never hears, nor the calls it makes', async () => {
    const actions = inSetup(() => useActions())
    const inner = inSetup(() => useActions())
    const cause = backendError('unauthenticated')
    await expect(actions.attempt(() => inner.run(() => Promise.reject(cause)))).resolves.toBeUndefined()
    expect(actions.error.value?.code).toBe('unauthenticated')
    expect(inner.error.value?.code).toBe('unauthenticated')
    expect(heard).not.toHaveBeenCalled()
  })

  it('keeps a step quiet until it settles: the calls it makes after an await too, and nothing once it has settled', async () => {
    const step = inSetup(() => useActions())
    const auth = inSetup(() => useActions())
    // A refusal the step reads as its next step, sent after the step's first await.
    await step.attempt(async () => {
      await Promise.resolve()
      await auth.run(() => Promise.reject(backendError('forbidden', { reason: 'two_factor_required' }))).catch(() => undefined)
    })
    expect(heard).not.toHaveBeenCalled()
    await auth.run(() => Promise.reject(backendError('unauthenticated'))).catch(() => undefined)
    expect(heard).toHaveBeenCalledOnce()
  })

  it('tells the hook once of an error two actions fail with, one running the other', async () => {
    const outer = inSetup(() => useActions())
    const inner = inSetup(() => useActions())
    const cause = backendError('unauthenticated')
    await expect(outer.run(() => inner.run(() => Promise.reject(cause)))).rejects.toBe(cause)
    expect(heard).toHaveBeenCalledOnce()
  })

  it('drops the failure once the session ends', async () => {
    const out = ref(false)
    const actions = inSetup(() => useActions({ signedOut: () => out.value }))
    await actions.run(() => Promise.reject(backendError('unauthenticated'))).catch(() => {})
    out.value = true
    await nextTick()
    expect(actions.error.value).toBeNull()
  })
})

describe('the public useActionState', () => {
  it('reads `isPending`, keeps `error` read-only, and its failure reaches the hook', async () => {
    const heard = vi.fn()
    const unhook = useNuxtApp().hook('backend:error', heard)
    const action = inSetup(() => useActionState(() => Promise.reject(backendError('unauthenticated'))))
    const running = action.run()
    expect(action.isPending.value).toBe(true)
    await expect(running).resolves.toBeUndefined()
    expect(action.isPending.value).toBe(false)
    expect(action.error.value?.code).toBe('unauthenticated')
    unhook()
    expect(heard).toHaveBeenCalledOnce()
  })
})

describe('combineState', () => {
  const read = (state: { isLoading?: boolean, isReady?: boolean, error?: string }) => ({
    isLoading: computed(() => state.isLoading ?? false),
    isReady: computed(() => state.isReady ?? false),
    error: computed(() => (state.error ? { code: state.error, data: {}, message: state.error } as never : null)),
  })

  it('loads while any read loads or the session settles, and is ready once every read landed', () => {
    const settling = ref(false)
    const first = reactive({ isLoading: true, isReady: false })
    const state = combineState({ reads: [read(first), read({ isReady: true })], session: { isLoading: settling } })
    expect([state.isLoading.value, state.isReady.value]).toEqual([true, false])
    Object.assign(first, { isLoading: false, isReady: true })
    expect([state.isLoading.value, state.isReady.value]).toEqual([false, true])
    settling.value = true
    expect([state.isLoading.value, state.isReady.value]).toEqual([true, false])
    expect(combineState({}).isReady.value).toBe(false)
  })

  it('holds the last action\'s failure first, else the first read\'s that failed', () => {
    const failure = ref<string | null>(null)
    const actions = { isPending: computed(() => false), error: computed(() => (failure.value ? { code: failure.value } as never : null)) }
    const state = combineState({ reads: [read({}), read({ error: 'unavailable' }), read({ error: 'forbidden' })], actions })
    expect(state.error.value?.code).toBe('unavailable')
    failure.value = 'rate_limited'
    expect(state.error.value?.code).toBe('rate_limited')
  })
})

describe('defineBindings', () => {
  it('makes an element with no argument a getter, read fresh as its state changes, and keeps one with an item a function', () => {
    const busy = ref(false)
    const build = vi.fn(() => ({ 'aria-disabled': busy.value ? 'true' : undefined }))
    const bind = defineBindings({ root: build, row: (item: { id: string }) => ({ 'data-id': item.id }) })
    expect(Object.keys(bind)).toEqual(['root', 'row'])
    expect(bind.root['aria-disabled']).toBeUndefined()
    // Cached until what it reads changes.
    void bind.root
    expect(build).toHaveBeenCalledOnce()
    busy.value = true
    expect(bind.root['aria-disabled']).toBe('true')
    expect(bind.row({ id: 'a' })).toEqual({ 'data-id': 'a' })
  })
})
