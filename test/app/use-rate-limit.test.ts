import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { RateLimitState } from '../../src/convex/core/limits'
import { useRateLimit, type UseRateLimitOptions, type UseRateLimitReturn } from '../../src/runtime/protection/composables/use-rate-limit'

// useRateLimit over the backend mock: what is left of a limit as the seconds
// pass, on a page whose clock may be off, and what it says while it has
// nothing to read.

enableAutoUnmount(afterEach)

let backend: MockBackend

/** Six a minute, three at once: one back every ten seconds. */
const bucket = (value: number, over: Partial<RateLimitState> = {}): RateLimitState => ({ kind: 'token bucket', rate: 6, period: 60_000, capacity: 3, value, ts: Date.now(), now: Date.now(), ...over })

async function inPage(name: Parameters<typeof useRateLimit>[0], state: RateLimitState | null | undefined, options?: UseRateLimitOptions): Promise<UseRateLimitReturn> {
  if (state !== undefined) backend.state.queries['backend:getRateLimit'] = state
  let result!: UseRateLimitReturn
  await mountSuspended(defineComponent({
    setup() {
      result = useRateLimit(name, options)
      return () => h('p')
    },
  }))
  await flushPromises()
  return result
}

/** Let `seconds` pass on the page. */
async function pass(seconds: number) {
  vi.advanceTimersByTime(seconds * 1000)
  await nextTick()
}

beforeEach(() => {
  backend = mockBackend({ user: {} })
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
})

afterEach(() => {
  vi.useRealTimers()
  mockBackend().reset()
})

describe('useRateLimit', () => {
  it('counts down to the next call, then lets it through and fills up again', async () => {
    const limit = await inPage('sendMessage', bucket(0))
    expect([limit.isLimited.value, limit.remaining.value, limit.retryAfter.value]).toEqual([true, 0, 10])
    await pass(4)
    expect([limit.isLimited.value, limit.retryAfter.value]).toEqual([true, 6])
    await pass(6)
    expect([limit.isLimited.value, limit.remaining.value, limit.retryAfter.value]).toEqual([false, 1, null])
    await pass(60)
    expect(limit.remaining.value).toBe(3)
  })

  it('runs no timer while the limit is full, and starts one when something is spent', async () => {
    const limit = await inPage('sendMessage', bucket(3))
    expect(vi.getTimerCount()).toBe(0)
    backend.state.queries['backend:getRateLimit'] = bucket(2)
    await flushPromises()
    expect(limit.remaining.value).toBe(2)
    expect(vi.getTimerCount()).toBe(1)
    await pass(11)
    expect(limit.remaining.value).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([['ahead', 5], ['behind', -5]])('waits the same ten seconds on a page whose clock is five minutes %s', async (_, minutes) => {
    const backendNow = Date.now() - minutes * 60_000
    const limit = await inPage('sendMessage', bucket(1, { ts: backendNow, now: backendNow }))
    backend.state.queries['backend:getRateLimit'] = bucket(0, { ts: backendNow, now: backendNow })
    await flushPromises()
    expect(limit.retryAfter.value).toBe(10)
    await pass(10)
    expect(limit.isLimited.value).toBe(false)
  })

  it('counts no wait from an answer the page read minutes ago', async () => {
    const then = Date.now() - 10 * 60_000
    const limit = await inPage('sendMessage', bucket(0, { ts: then, now: then }))
    expect([limit.isLimited.value, limit.remaining.value, limit.retryAfter.value]).toEqual([false, 3, null])
  })

  it('opens a fixed window whole when it starts over', async () => {
    const limit = await inPage('generate', { kind: 'fixed window', rate: 3, period: 60_000, capacity: 3, value: 0, ts: Date.now() - 50_000, now: Date.now() })
    expect([limit.remaining.value, limit.retryAfter.value]).toEqual([0, 10])
    await pass(10)
    expect([limit.remaining.value, limit.isLimited.value]).toEqual([3, false])
  })

  it('asks for as much as the next call spends', async () => {
    const count = ref(1)
    const limit = await inPage('aiBudget', bucket(1), { count })
    expect(limit.isLimited.value).toBe(false)
    count.value = 2
    expect([limit.isLimited.value, limit.retryAfter.value]).toEqual([true, 10])
    // More than the limit ever holds: no wait makes it pass.
    count.value = 4
    expect([limit.isLimited.value, limit.retryAfter.value]).toEqual([true, null])
  })

  it('limits nothing for a signed-out visitor, before the read, and for a name it cannot read', async () => {
    const visitor = await inPage('sendMessage', null)
    expect([visitor.isLimited.value, visitor.remaining.value, visitor.retryAfter.value, visitor.isReady.value]).toEqual([false, undefined, null, true])
    delete backend.state.queries['backend:getRateLimit']
    const loading = await inPage('sendMessage', undefined)
    expect([loading.isLimited.value, loading.remaining.value, loading.isLoading.value]).toEqual([false, undefined, true])
    backend.state.queries['backend:getRateLimit'] = backendError('invalid_input', { field: 'name' }, 'no such limit') as never
    const refused = await inPage('nothing', undefined)
    expect([refused.isLimited.value, refused.remaining.value, refused.error.value?.code]).toEqual([false, undefined, 'invalid_input'])
  })

  it('pauses while it has no name', async () => {
    const limit = await inPage(() => '', bucket(0))
    expect([limit.isLimited.value, limit.isLoading.value, limit.isReady.value]).toEqual([false, false, true])
  })
})
