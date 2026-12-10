import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, type ComputedRef } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { makeFunctionReference } from 'convex/server'
import { ConvexError } from 'convex/values'
import { createBackendMock, resetBackendMock } from 'nuxt-backend/test-utils'
import { useAdminQuery } from '../../src/runtime/core/utils/admin-query'
import type { BackendError } from '../../src/runtime/core/utils/backend-error'
import { useAdminAccess } from '../../src/runtime/access/composables/use-access'
import { useAdminWaitlist } from '../../src/runtime/access/composables/use-admin-waitlist'
import { useAdminFlags } from '../../src/runtime/flags/composables/use-flags'
import { useAdminReferrals } from '../../src/runtime/billing/composables/use-admin-referrals'
import { useAdminAnnouncements } from '../../src/runtime/email/composables/use-announcements'
import { useAdminInbox } from '../../src/runtime/email/composables/use-admin-inbox'
import { useAdminSuppressions } from '../../src/runtime/email/composables/use-admin-suppressions'
import { useWebhookLog } from '../../src/runtime/auth/composables/use-webhook-log'

// An administrator's read refuses a caller who is no administrator with
// `forbidden`, and each administrator's composable reads it from `error`:
// nothing to show, no error to a visitor who is signed out, and not ready.
// Billing's reads still answer `null` until B2c, and `useAdminQuery` turns
// that `null` into the same refusal.

enableAutoUnmount(afterEach)
afterEach(() => resetBackendMock())

/** Run a composable inside a page of the test's Nuxt app. */
async function inPage<T>(composable: () => T): Promise<T> {
  let result!: T
  await mountSuspended(defineComponent({
    setup() {
      result = composable()
      return () => h('div')
    },
  }))
  return result
}

const FORBIDDEN = { code: 'forbidden', data: { reason: 'admin_only' } }
/** What the server throws to a caller who is no administrator. */
const refusal = () => new ConvexError({ code: 'forbidden', reason: 'admin_only' })

describe('useAdminQuery', () => {
  const listFlags = makeFunctionReference<'query', Record<string, never>, { key: string }[] | null>('flags:listFlags')

  it('reads a null answer as forbidden, with nothing in data and not ready, and an answer as it is', async () => {
    const backend = createBackendMock({ user: {}, queries: { 'flags:listFlags': null } })
    const read = await inPage(() => useAdminQuery(listFlags, {}))
    expect([read.data.value, read.isLoading.value, read.isReady.value]).toEqual([undefined, false, false])
    expect(read.error.value).toMatchObject(FORBIDDEN)

    // The role changes: the same read now answers.
    backend.state.queries['flags:listFlags'] = [{ key: 'pause_checkout' }]
    await nextTick()
    expect([read.data.value, read.isReady.value, read.error.value]).toEqual([[{ key: 'pause_checkout' }], true, null])
  })

  it('keeps a failure the read itself reports', async () => {
    const backend = createBackendMock({ user: {} })
    backend.fail('flags:listFlags', new Error('read failed'))
    const read = await inPage(() => useAdminQuery(listFlags, {}))
    await flushPromises()
    expect(read.error.value?.code).not.toBe('forbidden')
    expect(read.isReady.value).toBe(false)
  })
})

describe('an administrator\'s composable whose page is refused after an action failed', () => {
  it('says forbidden, not the older failure', async () => {
    const backend = createBackendMock({ user: {}, queries: { 'flags:listFlags': [{ key: 'pause_checkout' }] } })
    backend.fail('flags:setFlag', new ConvexError({ code: 'invalid_input', field: 'key' }))
    const flags = await inPage(() => useAdminFlags())
    await expect(flags.setFlag('pause_checkout', { enabled: true })).rejects.toBeTruthy()
    expect(flags.error.value?.code).toBe('invalid_input')

    // The role is taken away: the page is refused now, and that is what error says.
    backend.fail('flags:listFlags', refusal())
    await nextTick()
    expect(flags.error.value).toMatchObject(FORBIDDEN)
  })
})

describe('an administrator\'s composable for someone who is no administrator', () => {
  /** What each case reads: the refusal, the readiness and what the composable shows. */
  const view = <R extends { error: ComputedRef<BackendError | null>, isReady: ComputedRef<boolean> }>(result: R, shown: (result: R) => unknown) => ({ error: result.error, isReady: result.isReady, shown: () => shown(result) })
  const cases = [
    { name: 'useAdminAccess', query: 'access:getAccessConsole', run: () => view(useAdminAccess(), r => r.console.value), empty: null, throws: true },
    { name: 'useAdminWaitlist', query: 'waitlist:getWaitlistConsole', run: () => view(useAdminWaitlist(), r => r.console.value), empty: null, throws: true },
    { name: 'useAdminFlags', query: 'flags:listFlags', run: () => view(useAdminFlags(), r => r.flags.value), empty: [], throws: true },
    // Billing's read answers `null` until B2c.
    { name: 'useAdminReferrals', query: 'referrals:getReferralConsole', run: () => view(useAdminReferrals(), r => r.console.value), empty: null, throws: false },
    { name: 'useAdminAnnouncements', query: 'email:getAnnouncementsConsole', run: () => view(useAdminAnnouncements(), r => r.console.value), empty: null, throws: true },
    { name: 'useAdminInbox', query: 'email:getInboxConsole', run: () => view(useAdminInbox(), r => r.console.value), empty: null, throws: true },
    { name: 'useAdminSuppressions', query: 'email:getSuppressions', run: () => view(useAdminSuppressions(), r => r.suppressions.value), empty: null, throws: true },
    { name: 'useWebhookLog', query: 'webhooks:getWebhookDeliveries', run: () => view(useWebhookLog(), r => r.deliveries.value), empty: null, throws: true },
  ] as const

  for (const { name, query, run, empty, throws } of cases) {
    it(`${name}: shows nothing, with forbidden in error, and is not ready; a visitor signed out sees no error`, async () => {
      const backend = createBackendMock({ user: {}, queries: throws ? {} : { [query]: null } })
      if (throws) backend.fail(query, refusal())
      const result = await inPage(run)
      expect(result.shown()).toEqual(empty)
      expect(result.error.value).toMatchObject(FORBIDDEN)
      expect(result.isReady.value).toBe(false)

      backend.signOut()
      await nextTick()
      expect(result.error.value).toBeNull()
      expect(result.isReady.value).toBe(true)
    })

    it(`${name}: is never forbidden while its read loads or the session settles`, async () => {
      const backend = createBackendMock({ user: {}, isLoading: true, queries: { [query]: undefined } })
      const result = await inPage(run)
      expect(result.error.value).toBeNull()
      backend.state.isLoading = false
      await nextTick()
      expect(result.error.value).toBeNull()
      expect(result.isReady.value).toBe(false)
    })
  }
})
