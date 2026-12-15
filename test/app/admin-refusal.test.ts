import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, type ComputedRef } from 'vue'
import { enableAutoUnmount } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { ConvexError } from 'convex/values'
import { createBackendMock, resetBackendMock } from 'nuxt-backend/test-utils'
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

describe('an administrator\'s composable whose page is refused after an action failed', () => {
  it('says forbidden, not the older failure', async () => {
    const backend = createBackendMock({ user: {}, queries: { 'backend:listFlags': [{ key: 'pause_checkout' }] } })
    backend.fail('backend:setFlag', new ConvexError({ code: 'invalid_input', field: 'key' }))
    const flags = await inPage(() => useAdminFlags())
    await expect(flags.setFlag('pause_checkout', { enabled: true })).rejects.toBeTruthy()
    expect(flags.error.value?.code).toBe('invalid_input')

    // The role is taken away: the page is refused now, and that is what error says.
    backend.fail('backend:listFlags', refusal())
    await nextTick()
    expect(flags.error.value).toMatchObject(FORBIDDEN)
  })
})

describe('an administrator\'s composable for someone who is no administrator', () => {
  /** What each case reads: the refusal, the readiness and what the composable shows. */
  const view = <R extends { error: ComputedRef<BackendError | null>, isReady: ComputedRef<boolean> }>(result: R, shown: (result: R) => unknown) => ({ error: result.error, isReady: result.isReady, shown: () => shown(result) })
  const cases = [
    { name: 'useAdminAccess', query: 'backend:getAccessConsole', run: () => view(useAdminAccess(), r => r.console.value), empty: null },
    { name: 'useAdminWaitlist', query: 'backend:getWaitlistConsole', run: () => view(useAdminWaitlist(), r => r.console.value), empty: null },
    { name: 'useAdminFlags', query: 'backend:listFlags', run: () => view(useAdminFlags(), r => r.flags.value), empty: [] },
    { name: 'useAdminReferrals', query: 'backend:getAdminReferrals', run: () => view(useAdminReferrals(), r => r.console.value), empty: null },
    { name: 'useAdminAnnouncements', query: 'backend:getAnnouncementsConsole', run: () => view(useAdminAnnouncements(), r => r.console.value), empty: null },
    { name: 'useAdminInbox', query: 'backend:getInboxConsole', run: () => view(useAdminInbox(), r => r.console.value), empty: null },
    { name: 'useAdminSuppressions', query: 'backend:getSuppressions', run: () => view(useAdminSuppressions(), r => r.suppressions.value), empty: null },
    { name: 'useWebhookLog', query: 'backend:getWebhookDeliveries', run: () => view(useWebhookLog(), r => r.deliveries.value), empty: null },
  ] as const

  for (const { name, query, run, empty } of cases) {
    it(`${name}: shows nothing, with forbidden in error, and is not ready; a visitor signed out sees no error`, async () => {
      const backend = createBackendMock({ user: {} })
      backend.fail(query, refusal())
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
