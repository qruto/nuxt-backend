import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { PUSH_OWNER_KEY, type PushOwner, watchPushOwner } from '../../src/runtime/email/utils/push-device'

// Who this device's push belongs to, on a browser that takes Declarative Web
// Push (a push manager on the window), with the session underneath as a
// stand-in: what the auth server last answered (`undefined` while pending,
// `null` signed out), as Better Auth's `useSession()` state.

type Session = { id: string, user: string, impersonatedBy?: string }

const unsubscribe = vi.fn(async () => true)
const attach = vi.fn(async (_target: unknown) => null)
const session = ref<Session | null | undefined>()
const connected = ref(true)
let held: { unsubscribe: typeof unsubscribe, toJSON: () => unknown } | null
let scope: EffectScope

/** The Better Auth session state the watch reads. */
const state = () => ({
  isPending: session.value === undefined,
  data: session.value ? { session: { id: session.value.id, impersonatedBy: session.value.impersonatedBy ?? null }, user: { id: session.value.user } } : null,
})

const owner = () => JSON.parse(localStorage.getItem(PUSH_OWNER_KEY) ?? 'null') as PushOwner | null

/** A page load, with this browser's memory of who turned push on. */
async function open(first: Session | null | undefined, kept?: PushOwner): Promise<void> {
  if (kept) localStorage.setItem(PUSH_OWNER_KEY, JSON.stringify(kept))
  session.value = first
  scope = effectScope()
  scope.run(() => watchPushOwner({ session: state, connected: () => connected.value, attach }))
  await flushPromises()
}

async function settle(value: Session | null | undefined): Promise<void> {
  session.value = value
  await nextTick()
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  unsubscribe.mockClear()
  attach.mockReset().mockResolvedValue(null)
  connected.value = true
  held = { unsubscribe, toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'BKey', auth: 'secret' } }) }
  ;(window as Window & { pushManager?: unknown }).pushManager = { getSubscription: async () => held }
})

afterEach(() => {
  scope.stop()
  localStorage.clear()
  delete (window as Window & { pushManager?: unknown }).pushManager
})

const ada = { userId: 'ada', sessionId: 'session-1' }

describe('watchPushOwner', () => {
  it('hands the device over again when the same person signs in again', async () => {
    await open({ id: 'session-1', user: 'ada' }, ada)
    expect(attach).not.toHaveBeenCalled()
    await settle(null)
    expect(unsubscribe).not.toHaveBeenCalled()
    await settle({ id: 'session-2', user: 'ada' })
    expect(attach).toHaveBeenCalledExactlyOnceWith({ endpoint: 'https://push.example/1', p256dh: 'BKey', auth: 'secret' })
    expect(owner()).toEqual({ userId: 'ada', sessionId: 'session-2' })
  })

  it('does so on a later visit too, when the session ended while no page was open', async () => {
    await open({ id: 'session-2', user: 'ada' }, ada)
    expect(attach).toHaveBeenCalledTimes(1)
    expect(owner()?.sessionId).toBe('session-2')
  })

  it('drops the subscription when somebody else signs in, and turns push on for nobody', async () => {
    await open({ id: 'session-9', user: 'grace' }, ada)
    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(attach).not.toHaveBeenCalled()
    expect(owner()).toBeNull()
  })

  it('gives a device that says nothing of its owner to the person signed in', async () => {
    await open({ id: 'session-1', user: 'ada' })
    expect(attach).toHaveBeenCalledTimes(1)
    expect(owner()).toEqual(ada)
  })

  it('waits for the live connection to take the new session up', async () => {
    await open({ id: 'session-1', user: 'ada' }, ada)
    connected.value = false
    await settle({ id: 'session-2', user: 'ada' })
    expect(attach).not.toHaveBeenCalled()
    connected.value = true
    await flushPromises()
    expect(attach).toHaveBeenCalledTimes(1)
  })

  it('leaves the device alone through a pending answer and an administrator\'s visit', async () => {
    await open({ id: 'session-1', user: 'ada' }, ada)
    await settle(undefined)
    await settle({ id: 'visit', user: 'grace', impersonatedBy: 'ada' })
    await settle({ id: 'session-1', user: 'ada' })
    expect(attach).not.toHaveBeenCalled()
    expect(unsubscribe).not.toHaveBeenCalled()
    expect(owner()).toEqual(ada)
  })

  it('tries again on the next visit when the deployment did not take the device', async () => {
    attach.mockRejectedValueOnce(new Error('offline'))
    await open({ id: 'session-2', user: 'ada' }, ada)
    expect(owner()).toEqual(ada)
    scope.stop()
    await open({ id: 'session-2', user: 'ada' })
    expect(attach).toHaveBeenCalledTimes(2)
    expect(owner()?.sessionId).toBe('session-2')
  })
})

describe('watchDevicePush', () => {
  // A fresh module each time: the watch starts once per page.
  async function load() {
    vi.resetModules()
    return (await import('../../src/runtime/email/utils/push-device')).watchDevicePush
  }
  const client = () => vi.fn(async () => ({ useBetterAuth: () => ({ session: { value: { isPending: false, data: null } } }) }))

  it('starts nothing on a device that holds no subscription', async () => {
    held = null
    const run = vi.fn()
    const loaded = client()
    await (await load())(run, loaded)
    expect(run).not.toHaveBeenCalled()
    expect(loaded).not.toHaveBeenCalled()
  })

  it('starts once on a device that holds one, however often it is asked', async () => {
    const watchDevicePush = await load()
    const run = vi.fn()
    const loaded = client()
    await Promise.all([watchDevicePush(run, loaded), watchDevicePush(run, loaded)])
    await watchDevicePush(run, loaded)
    expect(run).toHaveBeenCalledTimes(1)
    expect(loaded).toHaveBeenCalledTimes(1)
  })
})
