import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#imports'
import { type Component, defineComponent, h, isReadonly, nextTick, provide } from 'vue'
import { createError } from 'h3'
import { backendError } from '#hub/errors'
import { HEALTH_ROUTE } from '#hub/constants'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { useAccessDenied } from '../../src/runtime/shell/composables/use-access-denied'
import { useBackendNotices } from '../../src/runtime/shell/composables/use-backend-notices'
import { useLegalProcessors, useLegalStorage, useLegalVersion } from '../../src/runtime/shell/composables/use-legal'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { useConnectionStatus } from '../../src/runtime/data/composables/use-connection-status'

// The shell's headless composables, over the backend mock: each one's
// loading, ready and failed states, and how its actions end.

let backend: MockBackend
let health: () => unknown = () => ({ status: 'ok', capabilities: { auth: 'live', data: 'live' } })
registerEndpoint(HEALTH_ROUTE, () => health())

async function setup<T>(use: () => T, child: Component | string = 'p'): Promise<T> {
  let value!: T
  await mountSuspended(defineComponent({
    setup() {
      value = use()
      return () => h(child)
    },
  }))
  return value
}

beforeEach(() => {
  clearNuxtData()
  health = () => ({ status: 'ok', capabilities: { auth: 'live', data: 'live' } })
  backend = mockBackend({ user: { email: 'ada@example.com' } })
})
afterEach(() => mockBackend().reset())

describe('useAccessDenied', () => {
  it('rejects when the sign-out fails, with the failure in error, and keeps isPending read-only', async () => {
    backend.fail('signOut', backendError('unavailable', { service: 'auth', reason: 'down' }))
    const denied = await setup(() => useAccessDenied({ reason: 'role' }))
    await flushPromises()
    expect(isReadonly(denied.isPending)).toBe(true)
    expect(denied.email.value).toBe('ada@example.com')
    // The session is known: the email is the signed-in person's.
    expect([denied.isLoading.value, denied.isReady.value]).toEqual([false, true])
    const switching = denied.switchAccount()
    expect(denied.isPending.value).toBe(true)
    await expect(switching).rejects.toBeDefined()
    expect(denied.isPending.value).toBe(false)
    expect(denied.error.value?.code).toBe('unavailable')
    expect(denied.errorText.value).toEqual(expect.any(String))
  })
})

describe('useLegalProcessors and useLegalStorage', () => {
  it('load the capabilities the app uses, then are ready', async () => {
    const processors = await setup(() => useLegalProcessors())
    const storage = await setup(() => useLegalStorage())
    await flushPromises()
    for (const table of [processors, storage]) {
      expect(table.isLoading.value).toBe(false)
      expect(table.isReady.value).toBe(true)
      expect(table.error.value).toBeNull()
    }
    expect(Array.isArray(processors.processors.value)).toBe(true)
  })

  it('hold the failure when the deployment cannot say', async () => {
    // The route failed, or the app answered for a backend it could not reach.
    const failed = () => {
      throw createError({ statusCode: 503 })
    }
    for (const answer of [failed, () => ({ status: 'failing', capabilities: { data: 'failing' } })]) {
      clearNuxtData()
      health = answer
      const processors = await setup(() => useLegalProcessors())
      await flushPromises()
      expect(processors.isReady.value).toBe(false)
      expect(processors.error.value).not.toBeNull()
    }
  })
})

describe('useLegalVersion', () => {
  it('is undefined while the versions load, then the version, then null for a kind the app does not declare', async () => {
    const terms = await setup(() => useLegalVersion('terms'))
    expect(terms.isLoading.value).toBe(true)
    expect(terms.text.value).toBeUndefined()
    backend.state.queries['backend:getConsentTerms'] = { documents: [{ kind: 'terms', version: '2026-11-04' }] }
    await flushPromises()
    expect(terms.isReady.value).toBe(true)
    expect(terms.text.value).toBe('2026-11-04')
    const other = await setup(() => useLegalVersion('cookies'))
    await flushPromises()
    expect(other.text.value).toBeNull()
  })

  it('holds a failed read in error, with no version', async () => {
    backend.fail('backend:getConsentTerms', backendError('unavailable', { service: 'backend', reason: 'unexpected' }))
    const terms = await setup(() => useLegalVersion('terms'))
    await flushPromises()
    expect(terms.error.value?.code).toBe('unavailable')
    expect(terms.text.value).toBeUndefined()
  })
})

describe('useConnectionStatus', () => {
  it('is online, and offline as soon as the browser is', async () => {
    const connection = await setup(() => useConnectionStatus())
    await nextTick()
    expect(connection.status.value).toBe('online')
    const original = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    window.dispatchEvent(new Event('offline'))
    await nextTick()
    expect(connection.status.value).toBe('offline')
    delete (navigator as { onLine?: boolean }).onLine
    if (original) Object.defineProperty(Navigator.prototype, 'onLine', original)
    window.dispatchEvent(new Event('online'))
  })
})

describe('useBackendNotices', () => {
  it('shows the notices in the first region mounted only, in their order', async () => {
    const regions = await setup(() => [useBackendNotices(), useBackendNotices()])
    const [first, second] = regions as [ReturnType<typeof useBackendNotices>, ReturnType<typeof useBackendNotices>]
    await nextTick()
    expect(first.isShown.value).toBe(true)
    expect(second.isShown.value).toBe(false)
    expect(first.notices[0]).toBe('impersonation')
    expect(first.notices).toEqual(['impersonation', 'maintenance', 'past-due', 'deletion', 'low-credits', 'gift', 'announcement'])
  })

  it('leaves billing\'s notices out of an app without billing', async () => {
    let notices!: ReturnType<typeof useBackendNotices>['notices']
    const Region = defineComponent({ setup: () => {
      notices = useBackendNotices().notices
      return () => h('p')
    } })
    await setup(() => provide(BackendApiKey, { flags: {}, email: {} }), Region)
    expect(notices).toEqual(['impersonation', 'maintenance', 'deletion', 'announcement'])
  })
})
