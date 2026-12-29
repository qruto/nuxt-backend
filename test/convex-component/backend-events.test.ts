/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineSchema, makeFunctionReference } from 'convex/server'
import { Webhook } from 'standardwebhooks'
import { asUser, backendTest } from 'nuxt-backend/test'
import { defineBackend } from 'nuxt-backend/server'

// What `defineBackend` hands each domain: an event of the email domain
// reaches the app's own `'event:recorded'` hook and the person's inbox, as every other domain's does. The
// domains are wired by the call itself, so nothing is passed here by hand.

const SECRET = `whsec_${btoa('e'.repeat(24))}`
const heard: Array<{ type: string, subjectId?: string }> = []
/** How often the app's `email:event` hook throws before it takes an event. */
let failures = 0

const backend = defineBackend({
  hooks: {
    'event:recorded': (_ctx, event) => heard.push(event),
    'email:event': () => {
      if (failures-- > 0) throw new Error('The app is not ready.')
    },
  },
})

const listNotifications = makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: null } }, { page: Array<{ type: string }> }>('backend:listNotifications')

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './backend.js': async () => ({ ...await import('nuxt-backend/api'), backend }),
  './http.js': () => import('nuxt-backend/http'),
})

beforeEach(() => {
  heard.length = 0
  failures = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  vi.stubEnv('EMAIL_API_KEY', 're_test_key')
  vi.stubEnv('EMAIL_WEBHOOK_SECRET', SECRET)
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

test('a bounced email reaches the app\'s `event:recorded` hook once, and tells its account in the inbox', async () => {
  const t = testApp()
  const ada = await asUser(t, { email: 'ada@example.com' })
  const body = JSON.stringify({
    type: 'email.bounced',
    created_at: new Date().toISOString(),
    data: { email_id: 're_1', created_at: new Date().toISOString(), from: 'hello@example.com', to: ['ada@example.com'], subject: 'Hello', bounce: { message: 'No such mailbox', subType: 'General', type: 'Permanent' } },
  })
  const deliver = () => t.fetch('/email/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'svix-id': 'msg_1', 'svix-timestamp': String(Math.floor(Date.now() / 1000)), 'svix-signature': new Webhook(SECRET).sign('msg_1', new Date(), body) },
    body,
  })
  // The app's own hook throws, so the provider delivers the bounce again.
  failures = 1
  await expect(deliver()).rejects.toThrow('The app is not ready.')
  vi.advanceTimersByTime(5000)
  expect((await deliver()).ok).toBe(true)
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  expect(heard.filter(event => event.type === 'email.bounced')).toEqual([expect.objectContaining({ subjectId: ada.userId })])
  const inbox = await ada.query(listNotifications, { paginationOpts: { numItems: 10, cursor: null } })
  expect(inbox.page.map(row => row.type)).toEqual(['email.bounced'])
})
