/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anyApi } from 'convex/server'
import { asUser, backendTest } from 'nuxt-backend/test'
import { ADMINISTRATOR_CLAIM, AUTH_TIME_CLAIM } from '#hub/constants'
import { getBackendError } from '#hub/errors'
import { signDelivery } from '../fixtures/polar-fake/deliver'
import { signingSecret } from '../helpers/secrets'
import schema from '../fixtures/zero-scaffold/backend/schema'

// An app on the zero-scaffold layout, run as it is written:
// test/fixtures/zero-scaffold/backend is one `defineBackend` call, the
// packaged functions through `export * from 'nuxt-backend/api'`, and the
// app's own functions beside them. test/helpers/scaffold-backend.ts resolves
// its imports to the build, so what answers here is what an app installs:
// every packaged function reached through its forwarder, by the one name
// `backend:<name>`.

const APP = '../fixtures/zero-scaffold/backend/'
// The deployment config is no module of functions, and its component imports
// are for the Convex bundler only.
const modules = import.meta.glob(['../fixtures/zero-scaffold/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(schema, {
  ...modules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${APP}_generated/api.js`]: () => Promise.resolve({}),
})
// References by name, as at runtime. Untyped here: the app's codegen types
// declare its data model on `Register`, and this program already has the
// website's (test/types/define-backend.test-d.ts checks the app's types).
const api = anyApi as any
const internal = anyApi as any

/** The refusal a call rejects with, as a client reads it. */
async function refusal(call: Promise<unknown>) {
  const error = await call.then(() => undefined, (thrown: unknown) => thrown)
  expect(error, 'the call was answered').toBeDefined()
  const read = getBackendError(error)
  return read ? { code: read.code, ...read.data, message: undefined } : { thrown: String(error) }
}

/** The secret a deployment that once had billing still holds: the provider signs its deliveries with it. */
const BILLING_SECRET = signingSecret()

let t: ReturnType<typeof testApp>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  // Billing's variables are still on the deployment, one of them stale: the app has no `billing` key, so none is read.
  vi.stubEnv('BILLING_WEBHOOK_SECRET', BILLING_SECRET)
  vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_left_behind')
  vi.stubEnv('BILLING_PROVIDER', 'a-provider-long-gone')
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('the packaged functions, through the star', () => {
  test('a public query answers anyone', async () => {
    expect(await t.query(api.backend.getAccessPhase, {})).toEqual({ phase: 'public', phases: ['public'] })
  })

  test('a query reads the caller\'s session', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    expect(await refusal(t.query(api.backend.getAuthUser, {}))).toMatchObject({ code: 'unauthenticated' })
    expect(await ada.query(api.backend.getAuthUser, {})).toMatchObject({ email: 'ada@example.com' })
  })

  test('a mutation runs, on the components the managed convex.config mounts', async () => {
    // `checkInvite` spends the `inviteCheck` limit: the rate limiter, by its fixed mount name.
    expect(await t.mutation(api.backend.checkInvite, { code: 'ABCD-EFGH-JKLM' })).toEqual({ status: 'unknown' })
  })

  // With the ceiling alone, one signed-out script would spend it and refuse everyone else's code.
  test('a signed-out caller\'s invite checks are limited by client address, so one client never spends everyone\'s', async () => {
    const check = (client: Pick<typeof t, 'mutation'>) => client.mutation(api.backend.checkInvite, { code: 'ABCD-EFGH-JKLM' })
    const script = t.withRequestMetadata({ ip: '203.0.113.7' })
    for (let call = 0; call < 10; call++) expect(await check(script)).toEqual({ status: 'unknown' })
    expect(await refusal(check(script))).toMatchObject({ code: 'rate_limited' })
    // Another client, an account behind the same address, and a call whose address the platform does not give go through.
    expect(await check(t.withRequestMetadata({ ip: '203.0.113.8' }))).toEqual({ status: 'unknown' })
    expect(await check((await asUser(t)).withRequestMetadata({ ip: '203.0.113.7' }))).toEqual({ status: 'unknown' })
    expect(await check(t)).toEqual({ status: 'unknown' })
  })

  test('an action runs', async () => {
    const ada = await asUser(t)
    const started = await ada.action(api.backend.exportAccountData, {})
    expect(started).toMatchObject({ parts: [], url: expect.any(String) })
    // Signed out, it refuses from inside the function, with the catalog's code.
    expect(await refusal(t.action(api.backend.exportAccountData, {}))).toMatchObject({ code: 'unauthenticated' })
  })

  test('an internal function is reached by the same name', async () => {
    const ada = await asUser(t)
    expect(await t.action(internal.backend.emailInvitations, { ids: [] })).toBeNull()
    await t.mutation(internal.backend.setUserRole, { email: ada.email, role: 'admin' })
    expect(await ada.query(api.notes.countAllNotes, {})).toBe(0)
  })

  test('validates arguments with the function\'s own validator', async () => {
    await expect(t.mutation(api.backend.checkInvite, { code: 1 } as never)).rejects.toThrow(/Validator error/)
  })

  test('the package schedules its own functions as backend:<name>', async () => {
    const boss = await asUser(t, { role: 'admin' })
    const result = await boss.mutation(api.backend.admitEmails, { emails: ['grace@resend.dev'], email: true })
    expect(result.admitted).toEqual(['grace@resend.dev'])
    const scheduled = await t.run(async ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(scheduled.map(job => job.name)).toContain('backend:emailInvitations')
    // And the name resolves: the scheduled run finds the function and finishes.
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const after = await t.run(async ctx => ctx.db.system.query('_scheduled_functions').collect())
    expect(after.filter(job => job.name === 'backend:emailInvitations').map(job => job.state.kind)).toEqual(['success'])
  })
})

describe('the packaged router', () => {
  test('serves the backend\'s health at its fixed path', async () => {
    const response = await t.fetch('/backend/health')
    expect(response.status).toBe(200)
    // What this app was built with: it has neither billing nor AI.
    expect(await response.json()).toMatchObject({ status: expect.any(String), uses: ['notifications', 'analytics'] })
  })

  test('answers 404 off its routes', async () => {
    expect((await t.fetch('/nowhere')).status).toBe(404)
  })

  test('mounts the email webhook: an unsigned delivery is refused, not unrouted', async () => {
    const email = await t.fetch('/email/events', { method: 'POST', body: '{}' })
    expect(email.status).not.toBe(404)
    expect(email.status).toBeGreaterThanOrEqual(400)
  })

  test('fails the billing webhook closed while the app has no `billing` key: a correctly signed delivery is refused and nothing is done with it', async () => {
    // What the provider would send, signed with the secret the deployment holds: on an app with
    // billing, this signature is what lets a delivery in (test/convex-component/billing-provider-records.test.ts).
    const id = 'msg_2yZ8XoQ4nB1cR7dL0aWk'
    const at = new Date()
    const body = JSON.stringify({ type: 'subscription.active', timestamp: at.toISOString(), data: { id: 'sub_1', status: 'active', customerId: 'cus_1', productId: 'prod_1' } })
    const response = await t.fetch('/billing/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': signDelivery(BILLING_SECRET, id, at, body) },
      body,
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
    // Nothing was logged as delivered, and nothing was queued to act on it.
    const boss = await asUser(t, { role: 'admin' })
    expect(await boss.query(api.backend.listAdminWebhooks, {})).toEqual([])
    expect(await t.run(async ctx => ctx.db.system.query('_scheduled_functions').collect())).toEqual([])
    // Unsigned, it answers the same: the refusal comes before the delivery is read.
    const unsigned = await t.fetch('/billing/events', { method: 'POST', body: '{}' })
    expect([unsigned.status, await unsigned.json()]).toEqual([503, { code: 'unavailable', service: 'billing', reason: 'unconfigured' }])
  })

  test('answers the AI stream as unconfigured while the app has no `ai` key', async () => {
    const response = await t.fetch('/ai/stream', { method: 'POST', body: '{}' })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'unavailable', service: 'ai', reason: 'unconfigured' })
  })
})

describe('a domain the options leave out', () => {
  test('refuses its public query, mutation and action as unconfigured, from inside a function', async () => {
    const ada = await asUser(t)
    const unconfigured = (service: string) => ({ code: 'unavailable', service, reason: 'unconfigured' })
    expect(await refusal(t.query(api.backend.getPricing, {}))).toMatchObject(unconfigured('billing'))
    expect(await refusal(ada.mutation(api.backend.ensureReferralCode, {}))).toMatchObject(unconfigured('referrals'))
    expect(await refusal(ada.action(api.backend.cancelSubscription, {}))).toMatchObject(unconfigured('billing'))
    expect(await refusal(ada.query(api.backend.getAdminCosts, { since: 0 }))).toMatchObject(unconfigured('ai'))
    expect(await refusal(ada.query(api.backend.listRoomMembers, { roomToken: 'room' }))).toMatchObject(unconfigured('presence'))
  })

  test('refuses its helpers the same way, when the app\'s own code calls one', async () => {
    const ada = await asUser(t)
    expect(await refusal(ada.query(api.notes.plans, {}))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
  })

  test('refuses its internal functions too: nothing was built to stand behind them', async () => {
    // Nothing of the package calls one on an app without the domain; `npx convex run` gets the reason.
    expect(await refusal(t.action(internal.backend.runGiftSweep, {}))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
    expect(await refusal(t.action(internal.backend.resyncEntitlements, {}))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
  })

  test('refuses the functions of an option left out, by the domain the option belongs to', async () => {
    // No `admin.reports`: the report functions are deployed and say what is missing.
    expect(await refusal(t.query(api.backend.getAdminReports, {}))).toMatchObject({ code: 'unavailable', service: 'admin', reason: 'unconfigured' })
    expect(await refusal(t.mutation(api.backend.reportContent, {} as never))).toMatchObject({ code: 'unavailable', service: 'admin', reason: 'unconfigured' })
    // No `email.contact`: the contact form's public write stores nothing and sends nothing.
    expect(await refusal(t.action(api.backend.submitContactMessage, { name: 'Ada', email: 'ada@example.com', message: 'Hello there.' }))).toMatchObject({ code: 'unavailable', service: 'email', reason: 'unconfigured' })
  })
})

describe('no `access` key', () => {
  test('is an open app: the one phase `public`, and nobody needs a ticket to sign up', async () => {
    expect(await t.query(api.backend.getAccessPhase, {})).toEqual({ phase: 'public', phases: ['public'] })
    expect(await t.query(api.notes.admission, { email: 'first@example.com' })).toMatchObject({ phase: 'public' })
  })
})

describe('what `backend` defines for the app', () => {
  async function withNotes() {
    const ada = await asUser(t)
    for (const body of ['tea one', 'tea two', 'tea three', 'coffee']) await ada.mutation(api.notes.addNote, { body })
    return ada
  }

  test('a search asks for a session, and answers its own `limit` of rows unless the call names one', async () => {
    const ada = await withNotes()
    expect(await refusal(t.query(api.notes.searchNotes, { query: 'tea' }))).toMatchObject({ code: 'unauthenticated' })
    expect(await ada.query(api.notes.searchNotes, { query: 'tea' })).toHaveLength(2)
    expect(await ada.query(api.notes.searchNotes, { query: 'tea', limit: 3 })).toHaveLength(3)
    expect(await ada.query(api.notes.searchNotes, { query: '  ' })).toEqual([])
  })

  test('a search with `access: \'public\'` answers anyone', async () => {
    await withNotes()
    expect((await t.query(api.notes.searchPublicNotes, { query: 'coffee' })).map((note: { body: string }) => note.body)).toEqual(['coffee'])
  })

  test.each([0, -1, 1.5, 101])('a search refuses a limit of %s: a caller never reads the table out', async (limit) => {
    expect(await refusal(t.query(api.notes.searchPublicNotes, { query: 'tea', limit }))).toMatchObject({ code: 'invalid_input', field: 'limit' })
  })

  test('a retention rule deletes what is past its age', async () => {
    const ada = await withNotes()
    expect(await t.mutation(internal.notes.pruneNotes, {})).toEqual({ deleted: 0, more: false })
    expect(await t.mutation(internal.notes.pruneNotes, { now: Date.now() + 31 * 24 * 60 * 60_000 })).toEqual({ deleted: 4, more: false })
    expect(await ada.query(api.notes.listNotes, {})).toEqual([])
  })
})

describe('the app\'s builders', () => {
  test('`user` asks for a session and types ctx.db by the app\'s schema', async () => {
    expect(await refusal(t.query(api.notes.listNotes, {}))).toMatchObject({ code: 'unauthenticated' })
    const ada = await asUser(t)
    const grace = await asUser(t)
    const id = await ada.mutation(api.notes.addNote, { body: 'Ship it' })
    expect(await ada.query(api.notes.listNotes, {})).toEqual([{ _id: id, body: 'Ship it' }])
    expect(await grace.query(api.notes.listNotes, {})).toEqual([])
  })

  test('`member` asks for a workspace and injects it', async () => {
    const loner = await asUser(t, { workspace: false })
    expect(await refusal(loner.mutation(api.notes.addWorkspaceNote, { body: 'Mine' }))).toMatchObject({ code: 'no_workspace' })
    const ada = await asUser(t, { workspace: true })
    const id = await ada.mutation(api.notes.addWorkspaceNote, { body: 'Ours' })
    expect(await t.run(async ctx => ctx.db.get(id))).toMatchObject({ authorId: ada.userId, workspaceId: ada.workspaceId })
  })

  test('`admin.adminRoles` names the administrators of every domain and of the app\'s own `admin`', async () => {
    const operator = await asUser(t, { role: 'operator' })
    const page = { paginationOpts: { numItems: 10, cursor: null } }
    expect(await operator.query(api.backend.listAdminActivity, page)).toMatchObject({ page: expect.any(Array) })
    expect(await operator.query(api.backend.listAdminFlags, {})).toEqual(expect.any(Array))
    expect(await operator.query(api.backend.listAdminWebhooks, { limit: 10 })).toEqual(expect.anything())
    expect(await operator.query(api.backend.listAdminSuppressions, page)).toMatchObject({ page: expect.any(Array) })
    expect(await operator.query(api.notes.countAllNotes, {})).toBe(0)
    const ada = await asUser(t)
    expect(await refusal(ada.query(api.backend.listAdminActivity, page))).toMatchObject({ code: 'forbidden' })
  })

  test('the token\'s `administrator` claim opens nothing: an account that lost the role is refused at once', async () => {
    // The role went after the token was minted: the token still says both, the account no longer does.
    const demoted = await asUser(t, { role: 'user' })
    const stale = t.withIdentity({ subject: demoted.userId, issuer: process.env.CONVEX_SITE_URL!, email: demoted.email, role: 'operator', [ADMINISTRATOR_CLAIM]: true, sessionId: demoted.sessionId, [AUTH_TIME_CLAIM]: Date.now() })
    const page = { paginationOpts: { numItems: 10, cursor: null } }
    expect(await refusal(stale.query(api.backend.listAdminUsers, page))).toMatchObject({ code: 'forbidden', reason: 'admin_only' })
    expect(await refusal(stale.query(api.notes.countAllNotes, {}))).toMatchObject({ code: 'forbidden' })
  })

  test('`admin` asks for the role', async () => {
    const ada = await asUser(t)
    await ada.mutation(api.notes.addNote, { body: 'One' })
    expect(await refusal(ada.query(api.notes.countAllNotes, {}))).toMatchObject({ code: 'forbidden' })
    const boss = await asUser(t, { role: 'admin' })
    expect(await boss.query(api.notes.countAllNotes, {})).toBe(1)
  })

  test('a write spends the `write` limit, and the app\'s own limit is on the one limiter', async () => {
    const ada = await asUser(t)
    for (let index = 0; index < 10; index++) await ada.mutation(api.notes.addLimitedNote, { body: `Note ${index}` })
    expect(await refusal(ada.mutation(api.notes.addLimitedNote, { body: 'One too many' }))).toMatchObject({ code: 'rate_limited', limit: 'noteWrite' })
  })

  test('the app\'s flag reads through `backend.flags`', async () => {
    const ada = await asUser(t)
    expect(await ada.query(api.notes.sharedNotesOn, {})).toBe(false)
  })

  test('the app\'s own internal function sits beside the packaged ones', async () => {
    const ada = await asUser(t)
    await ada.mutation(api.notes.addNote, { body: 'One' })
    expect(await t.mutation(internal.backend.forgetNotes, { userId: ada.userId })).toBe(1)
  })
})
