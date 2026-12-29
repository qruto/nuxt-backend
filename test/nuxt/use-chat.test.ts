import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { computed, type MaybeRef, provide, ref, unref } from 'vue'
import { makeFunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import type { OptimisticLocalStore } from 'convex/browser'
import { ConvexAuthStateKey, ConvexVueClient } from 'nuxt-convex-module/client'
import { mountWithConvex } from '../helpers/vue_test_utils'
import { silentConnectLogger } from '../helpers/silent-logger'
import { type ChatApiRefs, useChat } from '../../src/runtime/ai/composables/use-chat'

// useChat against a real client: the threads and the messages are seeded as
// optimistic results, the send and the remove are spied on.

const refs = {
  threads: makeFunctionReference<'query'>('chat:threads'),
  messages: makeFunctionReference<'query'>('chat:messages'),
  send: makeFunctionReference<'mutation'>('chat:send'),
  remove: makeFunctionReference<'mutation'>('chat:remove'),
}
const api = refs as unknown as ChatApiRefs
const seedRef = makeFunctionReference<'mutation'>('seed:default')

let client: ConvexVueClient

/** Mount useChat with a session, or without one: `signedIn: false` provides a signed-out state, `null` none at all. */
function mount<T>(composable: () => T, signedIn: MaybeRef<boolean> | null = true) {
  return mountWithConvex(client, composable, signedIn === null ? {} : { provide: () => provide(ConvexAuthStateKey, { isAuthenticated: computed(() => unref(signedIn)), isLoading: computed(() => false) } as never) })
}

/** Whose session it is. */
const user = ref<{ id: string } | null>(null)
vi.mock('nuxt-convex-module/better-auth/client', () => ({ useBetterAuth: () => ({ user }) }))

function seed(setup: (store: OptimisticLocalStore) => void) {
  void client.mutation(seedRef, {}, { optimisticUpdate: setup })
}

const firstPage = (threadId: string, numItems = 20) => ({ threadId, paginationOpts: { numItems, cursor: null } })

/** A page as the server answers it: newest first. */
const page = (...messages: Array<{ id: string, role: 'user' | 'assistant', text: string, status: string }>) => ({ page: [...messages].reverse(), isDone: true, continueCursor: '' })

beforeEach(() => {
  client = new ConvexVueClient('https://127.0.0.1:3001', { logger: silentConnectLogger })
  user.value = { id: 'ada' }
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('useChat', () => {
  it('shows the threads, and the open thread oldest first with the reply being written', async () => {
    seed((store) => {
      store.setQuery(refs.threads, {}, [{ id: 't1', title: 'A fox', updatedAt: 1 }])
      store.setQuery(refs.messages, firstPage('t1'), page(
        { id: 'm1', role: 'user', text: 'A fox', status: 'done' },
        { id: 'm2', role: 'assistant', text: 'Once upon', status: 'streaming' },
      ))
    })
    const { result } = await mount(() => useChat(api, { threadId: 't1' }))
    await flushPromises()

    expect(result.threads.value).toEqual([{ id: 't1', title: 'A fox', updatedAt: 1 }])
    expect(result.messages.value.map(message => message.text)).toEqual(['A fox', 'Once upon'])
    expect(result.status.value).toBe('streaming')
    expect(result.error.value).toBeNull()
  })

  it('grows the reply being written by what each read gained, past a hundred deltas, until it is saved', async () => {
    const asked = (cursors: Array<{ streamId: string, cursor: number }>) => ({ threadId: 't1', paginationOpts: { numItems: 0, cursor: null }, streamArgs: { cursors } })
    const gained = (start: number, end: number, text: string) => ({ page: [], isDone: true, continueCursor: '', streams: [{ streamId: 's1', messageId: 't1-0-1', start, end, text }] })
    const question = { id: 't1-0-0', role: 'user' as const, text: 'A fox', status: 'done' }
    seed((store) => {
      store.setQuery(refs.threads, {}, [])
      store.setQuery(refs.messages, firstPage('t1'), page(question))
      store.setQuery(refs.messages, asked([]), gained(0, 100, 'Once '))
      store.setQuery(refs.messages, asked([{ streamId: 's1', cursor: 100 }]), gained(100, 150, 'upon'))
      store.setQuery(refs.messages, asked([{ streamId: 's1', cursor: 150 }]), gained(150, 150, ''))
    })
    const { result } = await mount(() => useChat(api, { threadId: 't1' }))
    await flushPromises()
    expect(result.messages.value.at(-1)).toEqual({ id: 't1-0-1', role: 'assistant', text: 'Once upon', status: 'streaming' })
    expect(result.status.value).toBe('streaming')

    // More lands under the cursor held, then the reply is saved.
    seed(store => store.setQuery(refs.messages, asked([{ streamId: 's1', cursor: 150 }]), gained(150, 151, ' a time')))
    await flushPromises()
    expect(result.messages.value.at(-1)!.text).toBe('Once upon a time')
    seed(store => store.setQuery(refs.messages, firstPage('t1'), page(question, { id: 't1-0-1', role: 'assistant', text: 'Once upon a time.', status: 'done' })))
    await flushPromises()
    expect(result.messages.value.map(message => message.text)).toEqual(['A fox', 'Once upon a time.'])
    expect(result.status.value).toBe('idle')
  })

  it('reads no threads and no messages signed out, or with no auth state at all', async () => {
    const watched = vi.spyOn(client, 'watchQuery')
    for (const signedIn of [false, null]) {
      const { result } = await mount(() => useChat(api, { threadId: 't1' }), signedIn)
      await flushPromises()
      expect(result.threads.value).toEqual([])
      expect(result.messages.value).toEqual([])
      expect(result.error.value).toBeNull()
    }
    expect(watched).not.toHaveBeenCalled()
  })

  it('starts a thread on the first send, and opens it', async () => {
    const mutation = vi.spyOn(client, 'mutation').mockResolvedValue('t9')
    const { result } = await mount(() => useChat(api))

    expect(result.threadId.value).toBeUndefined()
    expect(await result.send('Hello')).toBe('t9')
    expect(mutation).toHaveBeenCalledWith(api.send, { text: 'Hello' }, expect.anything())
    expect(result.threadId.value).toBe('t9')

    await result.send('Again')
    expect(mutation).toHaveBeenLastCalledWith(api.send, { text: 'Again', threadId: 't9' }, expect.anything())

    result.newThread()
    expect(result.threadId.value).toBeUndefined()
  })

  it('leaves the thread opened meanwhile alone when a send is answered late', async () => {
    const answers: Array<{ resolve: (id: string) => void, reject: (error: unknown) => void }> = []
    vi.spyOn(client, 'mutation').mockImplementation(() => new Promise((resolve, reject) => answers.push({ resolve, reject })) as never)
    const { result: chat } = await mount(() => useChat(api, { threadId: 't1' }))

    const answered = chat.send('A fox')
    chat.threadId.value = 't2'
    expect(chat.status.value).toBe('idle')
    answers[0]!.resolve('t1')
    expect(await answered).toBe('t1')
    expect(chat.threadId.value).toBe('t2')

    const refused = chat.send('A hare')
    chat.newThread()
    answers[1]!.reject(new ConvexError({ code: 'insufficient_credits', message: 'x', need: 1, balance: 0 }))
    await expect(refused).rejects.toThrow()
    expect([chat.threadId.value, chat.error.value]).toEqual([undefined, null])
  })

  it('takes what was shown as refused away with the thread it was refused in', async () => {
    vi.spyOn(client, 'mutation').mockRejectedValue(new ConvexError({ code: 'insufficient_credits', message: 'x', need: 1, balance: 0 }))
    const { result: chat } = await mount(() => useChat(api, { threadId: 't1' }))
    await expect(chat.send('A fox')).rejects.toThrow()
    expect(chat.status.value).toBe('error')
    chat.threadId.value = 't2'
    expect([chat.status.value, chat.error.value]).toEqual(['idle', null])
  })

  it('sends two messages of a new chat to one thread', async () => {
    const mutation = vi.spyOn(client, 'mutation').mockResolvedValue('t9')
    const { result: chat } = await mount(() => useChat(api))
    await Promise.all([chat.send('A fox'), chat.send('And a hare')])
    expect(mutation.mock.calls.map(([, args]) => args)).toEqual([{ text: 'A fox' }, { text: 'And a hare', threadId: 't9' }])
    expect([chat.threadId.value, chat.status.value]).toEqual(['t9', 'idle'])
  })

  it('rejects a refused send with what the server threw, and shows it in error', async () => {
    const refusal = new ConvexError({ code: 'insufficient_credits', meter: 'credits', balance: 5, need: 20 })
    vi.spyOn(client, 'mutation').mockRejectedValue(refusal)
    const { result } = await mount(() => useChat(api))

    await expect(result.send('Too dear')).rejects.toBe(refusal)
    expect(result.status.value).toBe('error')
    expect(result.error.value).toMatchObject({ code: 'insufficient_credits', data: { balance: 5, need: 20 } })
  })

  it('reads a reply that could not be written as an error', async () => {
    seed(store => store.setQuery(refs.messages, firstPage('t1'), page(
      { id: 'm1', role: 'user', text: 'Hello?', status: 'done' },
      { id: 'm2', role: 'assistant', text: '', status: 'failed' },
    )))
    const { result } = await mount(() => useChat(api, { threadId: 't1' }))
    await flushPromises()

    expect(result.status.value).toBe('error')
    expect(result.error.value).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
  })

  it('follows the thread a getter names, and loads older messages on demand', async () => {
    seed(store => store.setQuery(refs.messages, firstPage('t2'), { page: [{ id: 'm3', role: 'user', text: 'Newest', status: 'done' }], isDone: false, continueCursor: 'c' }))
    const open = ref<string | undefined>('t1')
    const { result } = await mount(() => useChat(api, { threadId: () => open.value }))

    open.value = 't2'
    await flushPromises()
    expect(result.threadId.value).toBe('t2')
    expect(result.hasMore.value).toBe(true)
    expect(result.isLoadingMore.value).toBe(false)
    const watched = vi.spyOn(client, 'watchQuery')
    result.loadMore()
    await flushPromises()
    expect(watched).toHaveBeenCalledWith(api.messages, firstPage('t2', 40), expect.anything())
    // The list grows: the page shown stays while the larger one loads.
    expect([result.isLoadingMore.value, result.hasMore.value, result.messages.value.map(message => message.id)]).toEqual([true, true, ['m3']])

    seed(store => store.setQuery(refs.messages, firstPage('t2', 40), { page: [{ id: 'm3', role: 'user', text: 'Newest', status: 'done' }, { id: 'm2', role: 'assistant', text: 'Older', status: 'done' }], isDone: true, continueCursor: 'd' }))
    await flushPromises()
    expect([result.isLoadingMore.value, result.hasMore.value, result.messages.value.map(message => message.id)]).toEqual([false, false, ['m2', 'm3']])
  })

  it('forgets the conversation and its failure at sign-out, and shows the next person none of it', async () => {
    const question = { id: 'm1', role: 'user' as const, text: 'A private question', status: 'done' }
    const written = { threadId: 't1', paginationOpts: { numItems: 0, cursor: null }, streamArgs: { cursors: [] } }
    seed((store) => {
      store.setQuery(refs.messages, firstPage('t1'), page(question))
      store.setQuery(refs.messages, written, { page: [], isDone: true, continueCursor: '', streams: [{ streamId: 's1', messageId: 'm2', start: 0, end: 1, text: 'A private answer' }] })
    })
    const signedIn = ref(true)
    vi.spyOn(client, 'mutation').mockResolvedValueOnce('t1').mockRejectedValue(new ConvexError({ code: 'insufficient_credits', meter: 'credits', balance: 5, need: 20 }))
    const { result } = await mount(() => useChat(api), signedIn)
    await result.send('A private question')
    await flushPromises()
    await expect(result.send('More')).rejects.toBeTruthy()
    expect(result.messages.value.map(message => message.text)).toEqual(['A private question', 'A private answer'])
    expect(result.error.value).toMatchObject({ code: 'insufficient_credits' })

    signedIn.value = false
    user.value = null
    await flushPromises()
    expect(result.messages.value).toEqual([])
    expect(result.error.value).toBeNull()

    // Another person signs in, in the same tab: their chat starts empty, and never asks for the last one.
    vi.mocked(client.mutation).mockRestore()
    seed(store => store.setQuery(refs.messages, firstPage('t1'), undefined))
    user.value = { id: 'bob' }
    signedIn.value = true
    await flushPromises()
    expect(result.messages.value).toEqual([])
    expect(result.threadId.value).toBeUndefined()
  })

  it('shows a person nothing of the last one\'s while the thread the page names is read again', async () => {
    const signedIn = ref(true)
    seed(store => store.setQuery(refs.messages, firstPage('t1'), page({ id: 'm1', role: 'assistant', text: 'A private answer', status: 'done' })))
    const { result } = await mount(() => useChat(api, { threadId: 't1' }), signedIn)
    await flushPromises()
    expect(result.messages.value).toHaveLength(1)

    signedIn.value = false
    await flushPromises()
    expect(result.messages.value).toEqual([])
    seed(store => store.setQuery(refs.messages, firstPage('t1'), undefined))
    user.value = { id: 'bob' }
    signedIn.value = true
    await flushPromises()
    expect(result.messages.value).toEqual([])
    expect(result.threadId.value).toBe('t1')
  })

  it('keeps the open thread when the same person signs in again', async () => {
    const signedIn = ref(true)
    vi.spyOn(client, 'mutation').mockResolvedValue('t1')
    const { result } = await mount(() => useChat(api), signedIn)
    await result.send('Hello')
    signedIn.value = false
    user.value = null
    await flushPromises()
    user.value = { id: 'ada' }
    signedIn.value = true
    await flushPromises()
    expect(result.threadId.value).toBe('t1')
  })

  it('removes a thread, closing it when it was open', async () => {
    const mutation = vi.spyOn(client, 'mutation').mockResolvedValue(null)
    const { result } = await mount(() => useChat(api, { threadId: 't1' }))

    await result.remove('t1')
    expect(mutation).toHaveBeenCalledWith(api.remove, { threadId: 't1' }, expect.anything())
    expect(result.threadId.value).toBeUndefined()
  })
})
