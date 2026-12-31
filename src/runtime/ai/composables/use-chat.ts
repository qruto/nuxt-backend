import type { FunctionReference } from 'convex/server'
import { computed, ref, shallowRef, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import { useBetterAuth } from 'nuxt-convex-module/better-auth/client'
import type { ChatMessage, ChatMessagePage, ChatStreamArgs, ChatThread } from '../../../convex/ai/chat'
import { type BackendError, getBackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { combineState } from '../../core/utils/state'
import { useAuthState } from '../../core/utils/session-gate'

export type { ChatMessage, ChatThread } from '../../../convex/ai/chat'

/** How many messages load first, and how many more each `loadMore` asks for. */
const PAGE = 20

/** The chat functions your chat's module exports (`ai.chat`): pass the whole module, as `api.chat`. */
export interface ChatApiRefs {
  threads: FunctionReference<'query', 'public', Record<string, never>, ChatThread[]>
  messages: FunctionReference<'query', 'public', { threadId: string, paginationOpts: { numItems: number, cursor: string | null }, streamArgs?: ChatStreamArgs }, ChatMessagePage>
  send: FunctionReference<'mutation', 'public', { text: string, threadId?: string }, string>
  remove: FunctionReference<'mutation', 'public', { threadId: string }, null>
}

export interface UseChatOptions {
  /** The thread to open first, from a ref or a getter; it follows the getter as it changes. */
  threadId?: MaybeRefOrGetter<string | null | undefined>
}

export interface UseChatReturn {
  /** The person's threads in the active workspace, live, newest first. */
  threads: ComputedRef<ChatThread[]>
  /** The open thread. Set it to open another; `undefined` until the first `send` starts one. */
  threadId: Ref<string | undefined>
  /** The open thread's messages, oldest first, live; a reply being written grows with `status: 'streaming'`. */
  messages: ComputedRef<ChatMessage[]>
  /** Send a message to the open thread, or start one; resolves with the thread's id, rejects with what the server threw. */
  send: (text: string) => Promise<string>
  /** Clear the open thread, so the next `send` starts one. */
  newThread: () => void
  /** Delete a thread for good; the open one closes with it. */
  remove: (threadId: string) => Promise<void>
  /** Load older messages of a long thread. */
  loadMore: () => void
  /** Whether older messages are left to load. */
  hasMore: ComputedRef<boolean>
  /** `true` while older messages load. */
  isLoadingMore: ComputedRef<boolean>
  /** `true` until the threads, and the open one's messages, are read; `false` once a read failed. Older messages load under `isLoadingMore`. */
  isLoading: ComputedRef<boolean>
  /** `true` once both are read: an empty list is a new chat then. */
  isReady: ComputedRef<boolean>
  /** Where the last message stands. */
  status: ComputedRef<'idle' | 'sending' | 'streaming' | 'error'>
  /** Why the last message failed, as a catalog error whose message is safe to show, else why the threads or the messages could not be read; `null` otherwise. */
  error: ComputedRef<BackendError | null>
}

/** What the page holds of a reply being written: its message, its text so far, and how far into the stream that is. */
interface WrittenReply {
  messageId: string
  text: string
  cursor: number
}

/**
 * The replies being written in a thread, by their streams: each read asks
 * for what came after the text already here, so a long reply is read once,
 * not again from its start at every word. Emptied when `thread` is
 * `undefined` or another one.
 */
function useWrittenReplies(query: ChatApiRefs['messages'], thread: () => string | undefined): ComputedRef<ReadonlyMap<string, WrittenReply>> {
  const replies = shallowRef<ReadonlyMap<string, WrittenReply>>(new Map())
  watch(thread, () => {
    replies.value = new Map()
  }, { flush: 'sync' })
  const { data } = useLiveQuery(query, () => {
    const threadId = thread()
    if (!threadId) return 'skip'
    return { threadId, paginationOpts: { numItems: 0, cursor: null }, streamArgs: { cursors: [...replies.value].map(([streamId, { cursor }]) => ({ streamId, cursor })) } }
  })
  watch(data, (gained) => {
    const next = new Map(replies.value)
    for (const { streamId, messageId, start, end, text } of gained?.streams ?? []) {
      const held = next.get(streamId) ?? { text: '', cursor: 0 }
      if (start === held.cursor && end > start) next.set(streamId, { messageId, text: held.text + text, cursor: end })
    }
    if ((gained?.streams ?? []).some(({ streamId }) => next.get(streamId) !== replies.value.get(streamId))) replies.value = next
  }, { immediate: true })
  return computed(() => replies.value)
}

/** The saved messages, each reply being written with its text so far; one that ended reads as it was saved. */
function withReplies(saved: ChatMessage[], written: ReadonlyMap<string, WrittenReply>): ChatMessage[] {
  const messages = [...saved]
  for (const { messageId, text } of written.values()) {
    const index = messages.findIndex(message => message.id === messageId)
    if (index === -1) messages.push({ id: messageId, role: 'assistant', text, status: 'streaming' })
    else if (messages[index]!.status === 'streaming') messages[index] = { ...messages[index]!, text }
  }
  return messages
}

/** What a reply that could not be written reads as: the model refused it, and nothing was charged. */
const FAILED_REPLY = { code: 'unavailable', service: 'ai', reason: 'provider_refused' }

/**
 * A chat with a model, live: the person's threads, the open thread's
 * messages with the reply streaming into them, and sending. Takes the
 * functions `ai.chat` returns, as your chat's module exports them.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { api } from '#backend/api'
 * const chat = useChat(api.chat, { threadId: () => route.query.thread as string | undefined })
 * </script>
 * <template>
 *   <p v-for="message in chat.messages.value" :key="message.id">{{ message.text }}</p>
 * </template>
 * ```
 *
 * @experimental
 */
export function useChat(chat: ChatApiRefs, options: UseChatOptions = {}): UseChatReturn {
  if (!chat?.messages || !chat.send) throw new Error('[nuxt-backend] useChat() takes the functions ai.chat returns: pass your chat\'s module, such as `useChat(api.chat)`.')
  const auth = useAuthState()
  // No auth state is no session: the reads refuse a caller signed out.
  const signedIn = () => auth?.isAuthenticated.value === true
  const threadId = ref<string | undefined>(toValue(options.threadId) || undefined)
  if (options.threadId !== undefined) {
    watch(() => toValue(options.threadId), (id) => {
      threadId.value = id || undefined
    })
  }
  const size = ref(PAGE)
  watch(threadId, () => {
    size.value = PAGE
  })

  const listed = useLiveQuery(chat.threads, () => (signedIn() ? {} : 'skip'))
  const read = useLiveQuery(chat.messages, () => (threadId.value && signedIn() ? { threadId: threadId.value, paginationOpts: { numItems: size.value, cursor: null } } : 'skip'))
  const runSend = useMutation(chat.send)
  const runRemove = useMutation(chat.remove)
  const sending = ref(0)
  const refused = shallowRef<BackendError | null>(null)

  // What a send says belongs to the chat it was sent from: once another one
  // is open, a late answer neither opens its thread nor shows its refusal.
  let visit = 0
  /** The thread the first message of a new chat makes: one sent before it is answered goes there too. */
  let making: Promise<string | undefined> | undefined
  let adopting = false
  const leave = () => {
    visit++
    making = undefined
    sending.value = 0
    refused.value = null
  }
  watch(threadId, () => {
    if (!adopting) leave()
  }, { flush: 'sync' })

  // The last page that landed for the open thread: shown while a larger one
  // loads, so the list grows instead of blanking.
  const landed = shallowRef<{ threadId: string, data: NonNullable<typeof read.data.value> } | null>(null)
  watch(() => read.data.value, (data) => {
    if (data && threadId.value) landed.value = { threadId: threadId.value, data }
  }, { flush: 'sync' })
  const shown = computed(() => read.data.value ?? (read.isLoading.value && landed.value?.threadId === threadId.value ? landed.value?.data : undefined))

  // A chat in a layout outlives a sign-out: what one person read, was refused
  // or had open is not the next one's. The same person back in goes on.
  const { user } = useBetterAuth()
  const account = computed(() => (user.value as { id?: string } | null)?.id)
  let person = account.value
  watch(account, (id) => {
    if (person && id !== person) {
      landed.value = null
      leave()
      if (id && options.threadId === undefined) threadId.value = undefined
    }
    person = id ?? person
  }, { flush: 'sync' })
  const saved = computed(() => (threadId.value ? [...(shown.value?.page ?? [])].reverse() : []))
  // A message waiting for its reply, or a reply being written: read only then.
  const isWriting = computed(() => saved.value.at(-1)?.role === 'user' || saved.value.at(-1)?.status === 'streaming')
  const written = useWrittenReplies(chat.messages, () => (isWriting.value && signedIn() ? threadId.value : undefined))
  const messages = computed(() => withReplies(saved.value, written.value))
  const last = computed(() => messages.value.at(-1))
  const failedReply = computed(() => (last.value?.role === 'assistant' && last.value.status === 'failed' ? getBackendError({ name: 'ConvexError', data: FAILED_REPLY }) : null))
  const messageError = computed(() => refused.value ?? failedReply.value)
  // A larger page of the open thread is `isLoadingMore`: what is shown stays read.
  const open = {
    isLoading: computed(() => read.isLoading.value && !shown.value),
    isReady: computed(() => read.isReady.value || (read.isLoading.value && Boolean(shown.value))),
    error: read.error,
  }
  const reading = combineState({ reads: [listed, open], ...(auth ? { session: auth } : {}) })

  return {
    threads: computed(() => listed.data.value ?? []),
    threadId,
    messages,
    send: async (text) => {
      const from = visit
      const open = threadId.value
      const first = open ? undefined : making
      refused.value = null
      sending.value++
      const sent = (async () => {
        const thread = open ?? (first && await first)
        return runSend({ text, ...(thread ? { threadId: thread } : {}) })
      })()
      if (!open) making = sent.catch(() => first)
      try {
        const id = await sent
        if (from === visit) {
          adopting = true
          threadId.value = id
          adopting = false
        }
        return id
      }
      catch (caught) {
        if (from === visit) refused.value = getBackendError(caught) ?? getBackendError({ name: 'ConvexError', data: { code: 'unavailable', service: 'backend', reason: 'unexpected' } })
        throw caught
      }
      finally {
        if (from === visit) sending.value--
      }
    },
    newThread: () => {
      leave()
      threadId.value = undefined
    },
    remove: async (id) => {
      await runRemove({ threadId: id })
      if (threadId.value === id) threadId.value = undefined
    },
    loadMore: () => {
      if (shown.value && !shown.value.isDone && !read.isLoading.value) size.value += PAGE
    },
    hasMore: computed(() => shown.value?.isDone === false),
    isLoadingMore: computed(() => size.value > PAGE && read.isLoading.value),
    status: computed(() => {
      if (sending.value > 0) return 'sending'
      if (messageError.value) return 'error'
      // A message waiting for its reply, or a reply being written.
      if (last.value?.role === 'user' || last.value?.status === 'streaming') return 'streaming'
      return 'idle'
    }),
    isLoading: reading.isLoading,
    isReady: reading.isReady,
    error: computed(() => messageError.value ?? reading.error.value),
  }
}
