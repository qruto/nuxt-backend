import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { makeFunctionReference } from 'convex/server'
import { backendError } from '#hub/errors'
import { createBackendMock, resetBackendMock } from 'nuxt-backend/test-utils'
import { type ChatApiRefs, useChat } from '../../src/runtime/ai/composables/use-chat'

// What useChat says about its reads: loading until the threads and the open
// one's messages are there, and a failure told apart from an empty chat.
// Sending and the reply are in test/nuxt/use-chat.test.ts.

enableAutoUnmount(afterEach)
afterEach(() => resetBackendMock())

const api = {
  threads: makeFunctionReference<'query'>('chat:threads'),
  messages: makeFunctionReference<'query'>('chat:messages'),
  send: makeFunctionReference<'mutation'>('chat:send'),
  remove: makeFunctionReference<'mutation'>('chat:remove'),
} as unknown as ChatApiRefs

async function chat(threadId: string) {
  let result!: ReturnType<typeof useChat>
  await mountSuspended(defineComponent({
    setup() {
      result = useChat(api, { threadId })
      return () => h('div')
    },
  }))
  return result
}
const page = { page: [{ id: 'm1', role: 'assistant', text: 'Hello', status: 'done' }], isDone: true, continueCursor: '' }

describe('useChat', () => {
  it('is loading until the threads and the open one\'s messages are read, then ready', async () => {
    const backend = createBackendMock({ user: {} })
    backend.stub('chat:threads', () => [])
    backend.stub('chat:messages', () => undefined)
    const view = await chat('t1')
    await flushPromises()
    expect([view.isLoading.value, view.isReady.value, view.error.value]).toEqual([true, false, null])
    backend.stub('chat:messages', () => page)
    await flushPromises()
    expect([view.isLoading.value, view.isReady.value]).toEqual([false, true])
    expect(view.messages.value.map(message => message.text)).toEqual(['Hello'])
  })

  it('says a list that could not be read, rather than show an empty one', async () => {
    for (const failing of ['chat:threads', 'chat:messages']) {
      const backend = createBackendMock({ user: {} })
      backend.stub('chat:threads', () => [])
      backend.stub('chat:messages', () => page)
      backend.fail(failing, backendError('unavailable', { service: 'ai', reason: 'down' }))
      const view = await chat('t1')
      await flushPromises()
      expect([view.isLoading.value, view.isReady.value], failing).toEqual([false, false])
      expect(view.error.value?.code, failing).toBe('unavailable')
      // The last message is not what failed.
      expect(view.status.value, failing).toBe('idle')
      resetBackendMock()
    }
  })
})
