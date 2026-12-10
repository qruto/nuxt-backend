/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anyApi } from 'convex/server'
import { asUser, defineBackendTestApp } from 'nuxt-backend/test'
import { getBackendError } from '#hub/errors'
import type { api as Api, internal as Internal } from '../fixtures/zero-scaffold/backend/_generated/api'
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
const testApp = defineBackendTestApp(schema, {
  ...modules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${APP}_generated/api.js`]: () => Promise.resolve({}),
})
// What codegen types an app's references as; at runtime they are names.
const api = anyApi as unknown as typeof Api
const internal = anyApi as unknown as typeof Internal

/** The refusal a call rejects with, as a client reads it. */
async function refusal(call: Promise<unknown>) {
  const error = await call.then(() => undefined, (thrown: unknown) => thrown)
  expect(error, 'the call was answered').toBeDefined()
  const read = getBackendError(error)
  return read ? { code: read.code, ...read.data, message: undefined } : { thrown: String(error) }
}

let t: ReturnType<typeof testApp>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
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
    expect(await response.json()).toMatchObject({ status: expect.any(String) })
  })

  test('answers 404 off its routes', async () => {
    expect((await t.fetch('/nowhere')).status).toBe(404)
  })

  test('mounts the webhooks: an unsigned delivery is refused, not unrouted', async () => {
    const email = await t.fetch('/email/events', { method: 'POST', body: '{}' })
    const billing = await t.fetch('/billing/events', { method: 'POST', body: '{}' })
    expect([email.status, billing.status]).not.toContain(404)
    expect(email.status).toBeGreaterThanOrEqual(400)
    expect(billing.status).toBeGreaterThanOrEqual(400)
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
    expect(await refusal(ada.mutation(api.backend.getReferralCode, {}))).toMatchObject(unconfigured('referrals'))
    expect(await refusal(ada.action(api.backend.cancelSubscription, {}))).toMatchObject(unconfigured('billing'))
    expect(await refusal(ada.query(api.backend.getCosts, { since: 0 }))).toMatchObject(unconfigured('ai'))
  })

  test('refuses its helpers the same way, when the app\'s own code calls one', async () => {
    const ada = await asUser(t)
    expect(await refusal(ada.query(api.notes.plans, {}))).toMatchObject({ code: 'unavailable', service: 'billing', reason: 'unconfigured' })
  })

  test('leaves its internal functions to the package', async () => {
    // The component's cron wakes the sweep whether or not the app sells gifts: nothing is due, and it ends.
    expect(await t.action(internal.backend.runGiftSweep, {})).toBeNull()
  })
})

describe('no `access` key', () => {
  test('is an open app: the one phase `public`, and nobody needs a ticket to sign up', async () => {
    expect(await t.query(api.backend.getAccessPhase, {})).toEqual({ phase: 'public', phases: ['public'] })
    expect(await t.query(api.notes.admission, { email: 'first@example.com' })).toMatchObject({ phase: 'public' })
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
