/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, type GenericDataModel, type GenericMutationCtx, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { setupAccount } from '#hub/account'
import { setupAudit } from '#hub/audit'
import { setupRateLimiter } from '#hub/rate-limit'
import { setupEmail } from '#hub/email'
import type { AdminAccess } from 'nuxt-backend/access'
import { setupAccess } from '#hub/access'
import { setupWaitlist, type AdminWaitlist, type WaitlistPlace } from '../../src/convex/access/waitlist/index'
import { readStatusToken, statusToken } from '../../src/convex/access/waitlist/rules'

// The waitlist over the mounted component: a join staged by the action, the
// entry made when the sign-in code checks (the gate), the order people wait
// in (verified time moved up by friends), waves an administrator admits,
// leaving, the launch-news mirror and erasure by address. The routes that
// call the gate are held in test/unit/access-auth-flow.test.ts.

const SECRET = 'a-test-secret-that-is-long-enough-1234'
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const audit = setupAudit(components as never)
const access = setupAccess(components as never, { phases: ['early-access', 'invite-only', 'public'], audit })
const email = setupEmail(components as never, {})
// The app moved its sign-in page: the "You're in" email follows the paths file.
const waitlist = setupWaitlist(components as never, { access, email, rateLimiter: setupRateLimiter(components as never) as never, paths: { login: '/sign-in' }, questions: { role: ['Writer', 'Illustrator', 'Reader'] } })

/** What the sign-in hook does when a new address's code checks in early access. */
const checkCode = mutationGeneric({
  args: { email: v.string(), join: v.optional(v.string()) },
  handler: async (ctx, input) => access.gate.waitlist!(ctx, input),
})
const ticketOf = queryGeneric({
  args: { email: v.string() },
  handler: async (ctx, input) => (await access.gate.admission(ctx, input)).ticket,
})
const redeem = mutationGeneric({
  args: { email: v.string() },
  handler: async (ctx, { email: address }) => access.gate.redeem(ctx, { email: address, ticket: 'waitlist' }),
})
const attach = mutationGeneric({ args: { email: v.string(), userId: v.string() }, handler: async (ctx, input) => access.gate.attach(ctx, input) })
const audience = queryGeneric({ args: {}, handler: async ctx => waitlist.launchAudience(ctx) })
// The account that signs up with the address: the launch-news box it ticked is a consent that moves to it.
const account = setupAccount(components as never, { audit, grace: 7 * 24 * 60 * 60 * 1000 })
const signUp = mutationGeneric({ args: { userId: v.string(), email: v.string() }, handler: async (ctx, input) => account.gate.signUp(ctx as never, input) })
const forgetEmail = mutationGeneric({ args: { email: v.string() }, handler: async (ctx, input) => account.forgetEmail(ctx as never, input.email) })
const scheduleDeletion = mutationGeneric({ args: { userId: v.string() }, handler: async (ctx, { userId }) => account.scheduleDeletion(ctx as never, userId) })
const cancelDeletion = mutationGeneric({ args: { userId: v.string() }, handler: async (ctx, { userId }) => account.cancelDeletion(ctx as never, userId) })

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './access.js': () => Promise.resolve({ ...access.api }),
  './audit.js': () => Promise.resolve(audit.api),
  './waitlist.js': () => Promise.resolve({ ...waitlist.api, checkCode, ticketOf, redeem, attach, audience }),
  './account.js': () => Promise.resolve({ ...account.api, signUp, forgetEmail, scheduleDeletion, cancelDeletion }),
})
type App = ReturnType<typeof testApp>

const joinWaitlist = makeFunctionReference<'action', { email: string, answers?: Record<string, string>, launchNews?: boolean, launchNewsText?: string, source?: string, ref?: string, locale?: string, human?: string | null }, { join: string }>('waitlist:joinWaitlist')
const getWaitlistStatus = makeFunctionReference<'query', { token: string }, WaitlistPlace | null>('waitlist:getWaitlistStatus')
const leaveWaitlist = makeFunctionReference<'mutation', { token: string }, null>('waitlist:leaveWaitlist')
const getAdminWaitlist = makeFunctionReference<'query', { status?: string, domain?: string, source?: string, question?: string, answer?: string }, AdminWaitlist | null>('waitlist:getAdminWaitlist')
const admitWaitlist = makeFunctionReference<'mutation', { ids?: string[], next?: number }, { admitted: number }>('waitlist:admitWaitlist')
const declineWaitlist = makeFunctionReference<'mutation', { ids: string[], abuse?: boolean }, { declined: number }>('waitlist:declineWaitlist')
const noteWaitlist = makeFunctionReference<'mutation', { id: string, note: string }, null>('waitlist:noteWaitlist')
const getAdminWaitlistCaps = makeFunctionReference<'action', Record<string, never>, { codes: { left: number, limit: number } | null, emails: { used: number, limit: number | null } | null }>('waitlist:getAdminWaitlistCaps')
const getAdminAccess = makeFunctionReference<'query', Record<string, never>, AdminAccess | null>('access:getAdminAccess')
const setAccessPhase = makeFunctionReference<'mutation', { phase: string }, null>('access:setAccessPhase')
const checkCodeRef = makeFunctionReference<'mutation', { email: string, join?: string }, { id: string, created: boolean, position: number | null, total: number, token: string, source: string, referred: boolean, news: boolean }>('waitlist:checkCode')
const ticketOfRef = makeFunctionReference<'query', { email: string }, string | null>('waitlist:ticketOf')
const redeemRef = makeFunctionReference<'mutation', { email: string }, { ticket: string }>('waitlist:redeem')
const audienceRef = makeFunctionReference<'query', Record<string, never>, { segmentId: string, topicId: string } | null>('waitlist:audience')

let t: App

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  vi.stubEnv('AUTH_SECRET', SECRET)
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

/** Let the queued writes of the rank and the mirror's jobs run. */
async function settle() {
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

async function refusalOf(call: Promise<unknown>) {
  try {
    await call
  }
  catch (error) {
    return getBackendError(error)
  }
  return null
}

/** Join through the form's two steps, as `useWaitlist` does: the staged join, then the code's check. */
async function join(address: string, extra: { answers?: Record<string, string>, launchNews?: boolean, ref?: string, source?: string } = {}) {
  const { join: key } = await t.action(joinWaitlist, { email: address, ...extra })
  const entry = await t.mutation(checkCodeRef, { email: address, join: key })
  await settle()
  return entry
}

const statusOf = async (entry: { token: string }) => t.query(getWaitlistStatus, { token: entry.token })

describe('joining', () => {
  test('a join nobody verified has no place, and a stranger cannot make one up', async () => {
    await t.action(joinWaitlist, { email: 'mo@panels.example', answers: { role: 'Illustrator' } })
    expect(await t.query(getWaitlistStatus, { token: 'nope' })).toBeNull()
    expect(await t.query(getWaitlistStatus, { token: `${'a'.repeat(20)}.${'b'.repeat(22)}` })).toBeNull()
    const admin = await asUser(t, { role: 'admin' })
    const rows = await admin.query(getAdminWaitlist, {})
    expect(rows!.entries).toEqual([])
  })

  test('a stranger\'s join with someone else\'s address applies nothing when the owner signs in elsewhere', async () => {
    const sharer = await join('mallory@panels.example')
    const code = (await statusOf(sharer))!.shareCode
    await t.action(joinWaitlist, { email: 'victim@panels.example', answers: { role: 'Reader' }, launchNews: true, launchNewsText: 'I want weekly promos', ref: code })
    // The owner types their code on the plain sign-in page: no key, so a bare entry.
    const entry = await t.mutation(checkCodeRef, { email: 'victim@panels.example' })
    await settle()
    expect(entry).toMatchObject({ created: true, referred: false, news: false, source: 'sign-in' })
    expect((await statusOf(sharer))!.friends).toBe(0)
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries.find(row => row.email === 'victim@panels.example')!.answers).toEqual({})
    // Another browser's key applies nothing either, and the owner's own join still does.
    const { join: own } = await t.action(joinWaitlist, { email: 'victim@panels.example', answers: { role: 'Writer' } })
    await t.action(joinWaitlist, { email: 'victim@panels.example', answers: { role: 'Reader' } })
    await t.mutation(checkCodeRef, { email: 'victim@panels.example', join: 'not-the-key' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries.find(row => row.email === 'victim@panels.example')!.answers).toEqual({})
    await t.mutation(checkCodeRef, { email: 'victim@panels.example', join: own })
    expect((await admin.query(getAdminWaitlist, {}))!.entries.find(row => row.email === 'victim@panels.example')!.answers).toEqual({ role: 'Writer' })
  })

  test('strangers who keep typing an address never push out the owner\'s own join', async () => {
    const { join: own } = await t.action(joinWaitlist, { email: 'victim@panels.example', answers: { role: 'Writer' } })
    for (let hour = 0; hour < 8; hour++) {
      vi.advanceTimersByTime(60 * 60 * 1000)
      await t.action(joinWaitlist, { email: 'victim@panels.example', answers: { role: 'Reader' } })
    }
    await t.mutation(checkCodeRef, { email: 'victim@panels.example', join: own })
    await settle()
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries[0]!.answers).toEqual({ role: 'Writer' })
  })

  test('the code\'s check makes the entry, with its answers, and shows the place', async () => {
    const entry = await join('mo@panels.example', { answers: { role: 'Illustrator' }, source: 'launch-week' })
    expect(entry).toMatchObject({ created: true, position: 1, total: 1, source: 'launch-week', referred: false, news: false })
    expect(await statusOf(entry)).toMatchObject({ status: 'waiting', position: 1, total: 1, friends: 0, cap: 10, launchNews: false })
    const admin = await asUser(t, { role: 'admin' })
    const console = await admin.query(getAdminWaitlist, {})
    expect(console!.counts).toEqual({ waiting: 1, admitted: 0, declined: 0, joined: 0 })
    expect(console!.entries[0]).toMatchObject({ email: 'mo@panels.example', source: 'launch-week', answers: { role: 'Illustrator' }, status: 'waiting' })
  })

  test('joining twice finds the first entry, its place and its answers', async () => {
    const first = await join('mo@panels.example', { answers: { role: 'Illustrator' } })
    await join('ada@panels.example')
    const again = await join('mo@panels.example')
    expect(again).toMatchObject({ id: first.id, created: false, position: 1, total: 2 })
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries.find(row => row.email === 'mo@panels.example')!.answers).toEqual({ role: 'Illustrator' })
  })

  test('a person who comes through the sign-in page has no answers and the sign-in source', async () => {
    const entry = await t.mutation(checkCodeRef, { email: 'kai@panels.example' })
    expect(entry).toMatchObject({ created: true, source: 'sign-in' })
  })

  test('refuses an answer that is not among the question\'s choices, or to a question nobody asked', async () => {
    expect(await refusalOf(t.action(joinWaitlist, { email: 'mo@panels.example', answers: { role: 'Pirate' } }))).toMatchObject({ code: 'invalid_input', data: { field: 'role', reason: 'unknown_choice' } })
    expect(await refusalOf(t.action(joinWaitlist, { email: 'mo@panels.example', answers: { shoe: '42' } }))).toMatchObject({ code: 'invalid_input', data: { field: 'shoe', reason: 'unknown_question' } })
    expect(await refusalOf(t.action(joinWaitlist, { email: 'not an address' }))).toMatchObject({ code: 'invalid_input', data: { field: 'email' } })
    expect(await refusalOf(t.action(joinWaitlist, { email: 'mo@panels.example', source: 'has spaces' }))).toMatchObject({ code: 'invalid_input', data: { field: 'source' } })
  })

  test('is refused outside early access, and existing entries keep their place', async () => {
    const entry = await join('mo@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(setAccessPhase, { phase: 'invite-only' })
    expect(await refusalOf(t.action(joinWaitlist, { email: 'new@panels.example' }))).toMatchObject({ code: 'forbidden', data: { reason: 'waitlist_closed', phase: 'invite-only' } })
    expect(await statusOf(entry)).toMatchObject({ status: 'waiting', position: 1 })
  })

  test('limits the joins of one address', async () => {
    for (let i = 0; i < 3; i++) await t.action(joinWaitlist, { email: 'mo@panels.example' })
    expect(await refusalOf(t.action(joinWaitlist, { email: 'mo@panels.example' }))).toMatchObject({ code: 'rate_limited' })
  })

  test('takes questions it can ask', () => {
    expect(() => setupWaitlist(components as never, { access, email, questions: { 'bad key': ['a'] } })).toThrow(/needs a key/)
    expect(() => setupWaitlist(components as never, { access, email, questions: { role: [] } })).toThrow(/distinct choices/)
    expect(() => setupWaitlist(components as never, { access, email, questions: { role: ['a', 'a'] } })).toThrow(/distinct choices/)
  })
})

describe('the status link', () => {
  test('is signed with a key derived from the auth secret, and carries nothing else', async () => {
    const token = await statusToken(SECRET, 'k17abc')
    expect(await readStatusToken(SECRET, token)).toBe('k17abc')
    expect(await readStatusToken('another-secret-that-is-long-enough-99', token)).toBeNull()
    expect(await readStatusToken(SECRET, token.replace('k17abc', 'k17abz'))).toBeNull()
    expect(await readStatusToken(SECRET, 'k17abc')).toBeNull()
  })

  test('shows a place only to the holder of the signed token', async () => {
    const entry = await join('mo@panels.example')
    expect(await statusOf(entry)).not.toBeNull()
    const [id] = entry.token.split('.')
    expect(await t.query(getWaitlistStatus, { token: `${id}.${'A'.repeat(22)}` })).toBeNull()
  })
})

describe('the order', () => {
  test('goes by when people were verified', async () => {
    const first = await join('first@panels.example')
    vi.advanceTimersByTime(60_000)
    const second = await join('second@panels.example')
    vi.advanceTimersByTime(60_000)
    const third = await join('third@panels.example')
    expect([await statusOf(first), await statusOf(second), await statusOf(third)].map(view => view!.position)).toEqual([1, 2, 3])
    expect((await statusOf(third))!.total).toBe(3)
  })

  test('moves a person up a day for each friend who joins through their link, up to the cap', async () => {
    const first = await join('first@panels.example')
    vi.advanceTimersByTime(12 * 60 * 60 * 1000)
    const second = await join('second@panels.example')
    const code = (await statusOf(second))!.shareCode
    expect((await statusOf(second))!.position).toBe(2)
    // A friend joins through the second's link: the second moves a day up, ahead of the first.
    const friend = await join('friend@panels.example', { ref: code })
    expect(friend).toMatchObject({ referred: true })
    expect(await statusOf(second)).toMatchObject({ position: 1, friends: 1 })
    expect((await statusOf(first))!.position).toBe(2)
    expect((await statusOf(friend))!.position).toBe(3)
  })

  test('does not count a person\'s own link, a mailbox they own, or a code nobody holds', async () => {
    const mo = await join('mo@panels.example')
    const code = (await statusOf(mo))!.shareCode
    expect(await join('mo+two@panels.example', { ref: code })).toMatchObject({ referred: false })
    expect(await join('other@panels.example', { ref: 'ZZZZZZZZ' })).toMatchObject({ referred: false })
    expect(await join('third@panels.example', { ref: 'not a code' })).toMatchObject({ referred: false })
    expect((await statusOf(mo))!.friends).toBe(0)
    // An address already on the list cannot be claimed as a friend afterwards.
    const late = await join('late@panels.example')
    expect(await join('late@panels.example', { ref: code })).toMatchObject({ created: false, referred: false })
    expect(late.id).toBeTruthy()
    expect((await statusOf(mo))!.friends).toBe(0)
  })

  test('shares its codes with the referral program: dots and tags make one mailbox, and the code goes to the account the address becomes', async () => {
    const mo = await join('m.o@panels.example')
    const code = (await statusOf(mo))!.shareCode
    expect(await join('mo+two@panels.example', { ref: code })).toMatchObject({ referred: false })
    // A person's code is made with the entry, and it is the program's kind: nobody else holds it.
    expect(await t.query(components.backend.referrals.peekCode, { userId: 'nobody' })).toBeNull()
    // The address signs up: the link it shared before launch is now the account's referral link.
    const account = await asUser(t, { email: 'm.o@panels.example' })
    await t.mutation(components.backend.access.attachUser, { email: 'm.o@panels.example', userId: account.userId })
    expect(await t.query(components.backend.referrals.peekCode, { userId: account.userId })).toEqual({ code, sharePages: true })
    expect(await t.query(components.backend.referrals.preview, { code })).toMatchObject({ inviter: expect.any(String) })
  })

  test('stops counting at the cap', async () => {
    const mo = await join('mo@panels.example')
    const code = (await statusOf(mo))!.shareCode
    for (let i = 0; i < 12; i++) await join(`friend${i}@panels.example`, { ref: code })
    expect((await statusOf(mo))!.friends).toBe(10)
  })

  test('takes a friend\'s boost back when the friend is removed as abuse or leaves', async () => {
    const admin = await asUser(t, { role: 'admin' })
    const mo = await join('mo@panels.example')
    const code = (await statusOf(mo))!.shareCode
    const bot = await join('bot@panels.example', { ref: code })
    const real = await join('real@panels.example', { ref: code })
    expect((await statusOf(mo))!.friends).toBe(2)
    const rows = (await admin.query(getAdminWaitlist, {}))!.entries
    await admin.mutation(declineWaitlist, { ids: [rows.find(row => row.email === 'bot@panels.example')!.id], abuse: true })
    await settle()
    expect((await statusOf(mo))!.friends).toBe(1)
    expect(await statusOf(bot)).toMatchObject({ status: 'declined', position: null })
    await t.mutation(leaveWaitlist, { token: real.token })
    await settle()
    expect((await statusOf(mo))!.friends).toBe(0)
    expect(await statusOf(real)).toBeNull()
  })
})

describe('waves', () => {
  test('are admitted by an administrator in person, next in line first, each with one ticket', async () => {
    const first = await join('first@panels.example')
    vi.advanceTimersByTime(60_000)
    await join('second@panels.example')
    vi.advanceTimersByTime(60_000)
    await join('third@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    expect(await admin.mutation(admitWaitlist, { next: 2 })).toEqual({ admitted: 2 })
    await settle()
    expect(await t.query(ticketOfRef, { email: 'first@panels.example' })).toBe('waitlist')
    expect(await t.query(ticketOfRef, { email: 'second@panels.example' })).toBe('waitlist')
    expect(await t.query(ticketOfRef, { email: 'third@panels.example' })).toBeNull()
    expect(await statusOf(first)).toMatchObject({ status: 'admitted', position: null })
    const console = await admin.query(getAdminWaitlist, {})
    expect(console!.counts).toEqual({ waiting: 1, admitted: 2, declined: 0, joined: 0 })
    // The Access tab lists the invitations they made.
    expect((await admin.query(getAdminAccess, {}))!.admissions.filter(row => row.source === 'waitlist')).toHaveLength(2)
    // The next wave starts from the third.
    expect(await admin.mutation(admitWaitlist, { next: 5 })).toEqual({ admitted: 1 })
  })

  test('are sent to their chosen entries, and a signed-up address turns its entry into an account', async () => {
    const mo = await join('mo@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    const [row] = (await admin.query(getAdminWaitlist, {}))!.entries
    expect(await admin.mutation(admitWaitlist, { ids: [row!.id] })).toEqual({ admitted: 1 })
    expect(await t.mutation(redeemRef, { email: 'mo@panels.example' })).toMatchObject({ ticket: 'waitlist' })
    expect(await statusOf(mo)).toMatchObject({ status: 'joined', position: null })
    // Admitting again does nothing: it is no longer waiting.
    expect(await admin.mutation(admitWaitlist, { ids: [row!.id] })).toEqual({ admitted: 0 })
  })

  test('admit a person again whose 30 days ran out, with a new email, and nobody whose ticket still holds', async () => {
    vi.stubEnv('SITE_URL', 'https://panels.example')
    await join('delivered+late@resend.dev')
    const admin = await asUser(t, { role: 'admin' })
    const [row] = (await admin.query(getAdminWaitlist, {}))!.entries
    const ids = [row!.id]
    const sent = vi.spyOn(email, 'sendTemplate')
    expect(await admin.mutation(admitWaitlist, { ids })).toEqual({ admitted: 1 })
    expect(await admin.mutation(admitWaitlist, { ids })).toEqual({ admitted: 0 })
    vi.advanceTimersByTime(31 * 24 * 60 * 60 * 1000)
    const later = await asUser(t, { email: 'later@panels.example', role: 'admin' })
    expect(await t.mutation(redeemRef, { email: 'delivered+late@resend.dev' })).toMatchObject({ refused: 'unknown' })
    expect(await later.mutation(admitWaitlist, { ids })).toEqual({ admitted: 1 })
    expect((await later.query(getAdminWaitlist, {}))!.counts).toMatchObject({ waiting: 0, admitted: 1 })
    expect(await t.mutation(redeemRef, { email: 'delivered+late@resend.dev' })).toMatchObject({ ticket: 'waitlist' })
    // Two emails, neither held back as a repeat of the other.
    const keys = sent.mock.calls.filter(call => call[1] === 'waitlistAdmitted').map(call => (call[3] as { idempotencyKey: string }).idempotencyKey)
    expect(new Set(keys).size).toBe(2)
    sent.mockRestore()
  })

  test('email each person admitted a link to the sign-in page nuxt.config names', async () => {
    vi.stubEnv('SITE_URL', 'https://panels.example/')
    const sent = vi.spyOn(email, 'sendTemplate')
    await join('mo@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(admitWaitlist, { next: 1 })
    expect(sent).toHaveBeenCalledWith(expect.anything(), 'waitlistAdmitted', { email: 'mo@panels.example', signInUrl: 'https://panels.example/sign-in' }, expect.anything())
    sent.mockRestore()
    expect(() => setupWaitlist(components as never, { access, email, paths: { login: 'sign-in' } })).toThrow(/paths\.login is "sign-in"/)
  })

  test('are refused to anyone but an administrator in person, and ask for what to admit', async () => {
    const ada = await asUser(t)
    expect(await refusalOf(ada.mutation(admitWaitlist, { next: 1 }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    expect(await refusalOf(t.mutation(declineWaitlist, { ids: [] }))).toMatchObject({ code: 'unauthenticated' })
    expect(await refusalOf(ada.query(getAdminWaitlist, {}))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    const admin = await asUser(t, { role: 'admin' })
    expect(await refusalOf(admin.mutation(admitWaitlist, {}))).toMatchObject({ code: 'invalid_input', data: { field: 'ids' } })
    expect(await refusalOf(admin.mutation(admitWaitlist, { next: 0 }))).toMatchObject({ code: 'invalid_input', data: { field: 'next' } })
    expect(await refusalOf(admin.mutation(admitWaitlist, { next: 1000 }))).toMatchObject({ code: 'invalid_input', data: { field: 'next' } })
  })

  test('record what the administrator did on the trail, never an address', async () => {
    await join('mo@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(admitWaitlist, { next: 1 })
    const list = makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: string | null } }, { page: Array<{ type: string, data?: Record<string, unknown> }> } | null>('audit:listAdminActivity')
    const page = await admin.query(list, { paginationOpts: { numItems: 20, cursor: null } })
    expect(page!.page.find(event => event.type === 'waitlist.admitted')).toMatchObject({ data: { count: 1 } })
    expect(JSON.stringify(page)).not.toContain('mo@panels.example')
  })

  test('decline entries, withdraw a ticket and keep a note', async () => {
    const mo = await join('mo@panels.example')
    const admin = await asUser(t, { role: 'admin' })
    const [row] = (await admin.query(getAdminWaitlist, {}))!.entries
    await admin.mutation(admitWaitlist, { ids: [row!.id] })
    expect(await admin.mutation(declineWaitlist, { ids: [row!.id] })).toEqual({ declined: 1 })
    expect(await t.query(ticketOfRef, { email: 'mo@panels.example' })).toBeNull()
    expect(await statusOf(mo)).toMatchObject({ status: 'declined', position: null })
    await admin.mutation(noteWaitlist, { id: row!.id, note: ' spoke on the phone ' })
    const declined = await admin.query(getAdminWaitlist, { status: 'declined' })
    expect(declined!.entries[0]).toMatchObject({ note: 'spoke on the phone', status: 'declined' })
    expect(declined!.counts).toMatchObject({ waiting: 0, declined: 1 })
  })

  test('show the room a wave has: the sign-in codes left this hour, and the email plan\'s quota when the provider answers', async () => {
    const admin = await asUser(t, { role: 'admin' })
    expect(await admin.action(getAdminWaitlistCaps, {})).toEqual({ codes: { left: 200, limit: 200 }, emails: null })
    const ada = await asUser(t)
    // An action is not rerun: it refuses anyone but an administrator, as one.
    expect(getBackendError(await ada.action(getAdminWaitlistCaps, {}).catch((error: unknown) => error))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ object: 'usage', emails: { daily: { used: 12, limit: 100, sent: 12, received: 0, resets_at: '2026-10-28T00:00:00Z' }, monthly: { used: 12, limit: 3000, sent: 12, received: 0, resets_at: '2026-11-01T00:00:00Z' } }, contacts: {} }), { status: 200, headers: { 'content-type': 'application/json' } })))
    expect(await admin.action(getAdminWaitlistCaps, {})).toMatchObject({ emails: { used: 12, limit: 100 } })
  })

  test('count the sign-in codes against the limit the app set', async () => {
    const limited = setupAccess(components as never, { phases: ['early-access', 'invite-only', 'public'], audit })
    const raised = setupWaitlist(components as never, { access: limited, email, rateLimiter: setupRateLimiter(components as never, { signUpOtpGlobal: { kind: 'fixed window', rate: 5000, period: 60 * 60 * 1000 } }) as never })
    const app = backendTest(defineSchema({}), {
      './_generated/api.js': () => Promise.resolve({}),
      './waitlist.js': () => Promise.resolve(raised.api),
    })()
    const admin = await asUser(app, { role: 'admin' })
    expect(await admin.action(getAdminWaitlistCaps, {})).toMatchObject({ codes: { left: 5000, limit: 5000 } })
  })

  test('are listed oldest first, narrowed by domain, source or answer', async () => {
    await join('a@one.example', { source: 'landing', answers: { role: 'Writer' } })
    vi.advanceTimersByTime(1000)
    await join('b@two.example', { source: 'press', answers: { role: 'Reader' } })
    vi.advanceTimersByTime(1000)
    await join('c@two.example', { source: 'landing', answers: { role: 'Reader' } })
    const admin = await asUser(t, { role: 'admin' })
    const emails = async (filter: Parameters<typeof admin.query<typeof getAdminWaitlist>>[1]) => (await admin.query(getAdminWaitlist, filter))!.entries.map(row => row.email)
    expect(await emails({})).toEqual(['a@one.example', 'b@two.example', 'c@two.example'])
    expect(await emails({ domain: '@two.example' })).toEqual(['b@two.example', 'c@two.example'])
    expect(await emails({ source: 'landing' })).toEqual(['a@one.example', 'c@two.example'])
    expect(await emails({ question: 'role', answer: 'Reader' })).toEqual(['b@two.example', 'c@two.example'])
    expect(await emails({ domain: 'two.example', source: 'landing', question: 'role', answer: 'Reader' })).toEqual(['c@two.example'])
    expect((await admin.query(getAdminWaitlist, {}))!.questions).toEqual({ role: ['Writer', 'Illustrator', 'Reader'] })
  })
})

describe('leaving and erasure', () => {
  test('leaving removes the entry for good, and the others move up', async () => {
    const first = await join('first@panels.example')
    vi.advanceTimersByTime(1000)
    const second = await join('second@panels.example')
    await t.mutation(leaveWaitlist, { token: first.token })
    await settle()
    expect(await statusOf(first)).toBeNull()
    expect(await statusOf(second)).toMatchObject({ position: 1, total: 1 })
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.counts.waiting).toBe(1)
    // A forged token leaves nobody.
    await t.mutation(leaveWaitlist, { token: 'forged' })
    expect(await statusOf(second)).not.toBeNull()
    // Nor does the link a second time, and the trail keeps one event for the one person who left.
    await t.mutation(leaveWaitlist, { token: first.token })
    const list = makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: string | null } }, { page: Array<{ type: string }> } | null>('audit:listAdminActivity')
    const trail = (await admin.query(list, { paginationOpts: { numItems: 20, cursor: null } }))!.page
    expect(trail.filter(event => event.type === 'waitlist.left')).toHaveLength(1)
  })

  test('erasing an address removes its entry, its staged join and what it gave a friend', async () => {
    const mo = await join('mo@panels.example')
    const code = (await statusOf(mo))!.shareCode
    await join('friend@panels.example', { ref: code })
    await t.action(joinWaitlist, { email: 'friend@panels.example', launchNews: true })
    await t.mutation(componentRef('account:forget'), { email: 'friend@panels.example' })
    await settle()
    const admin = await asUser(t, { role: 'admin' })
    const rows = (await admin.query(getAdminWaitlist, {}))!
    expect(rows.entries.map(row => row.email)).toEqual(['mo@panels.example'])
    expect((await statusOf(mo))!.friends).toBe(0)
  })
})

describe('a declined person', () => {
  /** The component's own rows of a table. */
  const rowsOf = (table: string) => (t as unknown as { runInComponent: <T>(path: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<T>) => Promise<T> })
    .runInComponent('backend', ctx => ctx.db.query(table).collect())
  const kept = () => rowsOf('waitlistDeclines')

  /** Join, and be declined by an administrator with a note. */
  async function declined(address: string, { abuse = false } = {}) {
    const entry = await join(address, { answers: { role: 'Writer' } })
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(noteWaitlist, { id: entry.id, note: 'Looks like a bot.' })
    await admin.mutation(declineWaitlist, { ids: [entry.id], abuse })
    return { entry, admin }
  }

  /** What the code's check answers, but its ids, which differ, and the form, which the caller sent. */
  async function answerTo(address: string, extra: Parameters<typeof join>[1] = {}) {
    const { id, token, source: _source, ...answer } = await join(address, extra)
    expect([id, token]).toEqual([expect.any(String), expect.any(String)])
    return answer
  }

  test('who leaves is still declined when they join again, and is answered as before', async () => {
    const { entry, admin } = await declined('mo@panels.example', { abuse: true })
    const before = await answerTo('mo@panels.example', { source: 'landing' })
    const declinedAt = Date.now()
    vi.advanceTimersByTime(60_000)
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()

    // The decision alone is kept: no address, answers or note.
    const rows = await kept()
    expect(rows).toEqual([{ _id: expect.any(String), _creationTime: expect.any(Number), key: expect.stringMatching(/^[0-9a-f]{64}$/), declinedFor: 'abuse', declinedAt: expect.any(Number) }])
    expect(rows[0]!.declinedAt).toBeLessThanOrEqual(declinedAt)
    expect(JSON.stringify(rows)).not.toMatch(/panels|Writer|bot/)

    expect(await answerTo(' Mo@Panels.example ', { source: 'landing', answers: { role: 'Reader' }, launchNews: true })).toEqual(before)
    const list = (await admin.query(getAdminWaitlist, { status: 'waiting' }))!
    expect(list.entries).toEqual([])
    expect(list.counts).toMatchObject({ waiting: 0, declined: 0 })
    // Nothing of the new join stays either.
    expect(await rowsOf('waitlistJoins')).toEqual([])
    expect(await kept()).toHaveLength(1)
  })

  test('stays declined through a rotation of the auth secret', async () => {
    const { entry } = await declined('mo@panels.example')
    await t.mutation(leaveWaitlist, { token: entry.token })
    const [before] = await kept()
    vi.stubEnv('AUTH_SECRET', `2:the-next-secret-that-is-long-enough-12,1:${SECRET}`)
    expect(await answerTo('mo@panels.example')).toMatchObject({ created: false, position: null })
    const [after] = await kept()
    expect(after!._id).toBe(before!._id)
    expect(after!.key).not.toBe(before!.key)
  })

  test('is let in by an invitation to the address, which forgets the decision', async () => {
    const { entry, admin } = await declined('mo@panels-press.com')
    await t.mutation(leaveWaitlist, { token: entry.token })
    expect(await kept()).toHaveLength(1)
    expect(await admin.mutation(makeFunctionReference<'mutation'>('access:admitEmails'), { emails: ['mo@panels-press.com'] })).toEqual({ admitted: ['mo@panels-press.com'], skipped: [] })
    expect(await kept()).toEqual([])
    expect(await t.query(ticketOfRef, { email: 'mo@panels-press.com' })).toBe('invitation')
  })

  test('is forgotten as declined once their address has an account', async () => {
    const { entry } = await declined('mo@panels.example')
    await t.mutation(leaveWaitlist, { token: entry.token })
    const mo = await asUser(t, { email: 'mo@panels.example' })
    await t.mutation(makeFunctionReference<'mutation'>('waitlist:attach'), { email: 'Mo@panels.example', userId: mo.userId })
    expect(await kept()).toEqual([])
  })

  test('is still declined after their data was erased by address', async () => {
    await declined('mo@panels.example')
    await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'Mo@panels.example' })
    await settle()
    expect(await rowsOf('waitlistEntries')).toEqual([])
    expect(await kept()).toEqual([expect.not.objectContaining({ declinedFor: expect.anything() })])
    expect(await answerTo('mo@panels.example')).toMatchObject({ created: false, waiting: false })
    // Asked again, the erasure keeps what is kept.
    await t.mutation(makeFunctionReference<'mutation'>('account:forgetEmail'), { email: 'mo@panels.example' })
    await settle()
    expect(await kept()).toHaveLength(1)
  })

  test('with an account keeps the decision when the account is deleted, not when the deletion is cancelled', async () => {
    await declined('mo@panels.example')
    const mo = await asUser(t, { email: 'mo@panels.example' })
    const schedule = makeFunctionReference<'mutation'>('account:scheduleDeletion')
    await t.mutation(schedule, { userId: mo.userId })
    await t.mutation(makeFunctionReference<'mutation'>('account:cancelDeletion'), { userId: mo.userId })
    vi.advanceTimersByTime(8 * 24 * 60 * 60 * 1000)
    await settle()
    expect(await kept()).toEqual([])
    expect(await rowsOf('waitlistEntries')).toHaveLength(1)
    await t.mutation(schedule, { userId: mo.userId })
    vi.advanceTimersByTime(8 * 24 * 60 * 60 * 1000)
    await settle()
    expect(await rowsOf('waitlistEntries')).toEqual([])
    expect(await kept()).toHaveLength(1)
  })

  test('is forgotten a year after their entry went', async () => {
    const { entry } = await declined('mo@panels.example')
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()
    vi.setSystemTime(Date.now() + 364 * 24 * 60 * 60 * 1000)
    await t.mutation(componentRef('maintenance:run'), {})
    await settle()
    expect(await kept()).toHaveLength(1)
    vi.setSystemTime(Date.now() + 2 * 24 * 60 * 60 * 1000)
    await t.mutation(componentRef('maintenance:run'), {})
    await settle()
    expect(await kept()).toEqual([])
  })

  test('who was not declined leaves nothing behind, and joins again as new', async () => {
    const entry = await join('mo@panels.example')
    await t.mutation(leaveWaitlist, { token: entry.token })
    expect(await kept()).toEqual([])
    expect(await join('mo@panels.example')).toMatchObject({ created: true })
  })
})

describe('launch news', () => {
  const calls: Array<{ method: string, url: string, body: unknown }> = []

  beforeEach(() => {
    calls.length = 0
    vi.stubEnv('EMAIL_API_KEY', 're_test_key')
    vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
    vi.stubEnv('EMAIL_FROM', 'Panels <hello@panels.example>')
  })

  /** A stand-in for the email provider's API: lists nothing, makes what is asked for, and fails as told. */
  function provider(fail?: (url: string) => number | null) {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input)
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ method: init?.method ?? 'GET', url, body })
      const status = fail?.(url) ?? 200
      if (status !== 200) return new Response(JSON.stringify({ name: 'application_error', message: 'try later', statusCode: status }), { status })
      const path = new URL(url).pathname
      const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
      if (init?.method === 'GET' && (path === '/segments' || path === '/topics')) return json({ object: 'list', has_more: false, data: [] })
      if (path === '/segments') return json({ object: 'segment', id: 'seg_1', name: 'Waitlist' })
      if (path === '/topics') return json({ id: 'top_1' })
      return json({ object: 'contact', id: 'con_1' })
    }))
  }

  test('only the people who ticked the box become contacts, in a segment of their own, subscribed to the topic', async () => {
    provider()
    await join('asked@panels.example', { launchNews: true })
    await join('quiet@panels.example')
    const contacts = calls.filter(call => call.method === 'POST' && new URL(call.url).pathname === '/contacts')
    expect(contacts).toHaveLength(1)
    expect(contacts[0]!.body).toMatchObject({ email: 'asked@panels.example', segments: [{ id: 'seg_1' }], topics: [{ id: 'top_1', subscription: 'opt_in' }] })
    const admin = await asUser(t, { role: 'admin' })
    const rows = (await admin.query(getAdminWaitlist, {}))!
    expect(rows.entries.find(row => row.email === 'asked@panels.example')).toMatchObject({ launchNews: true, mirror: 'synced' })
    expect(rows.entries.find(row => row.email === 'quiet@panels.example')).toMatchObject({ launchNews: false, mirror: null })
    expect(await t.query(audienceRef, {})).toEqual({ segmentId: 'seg_1', topicId: 'top_1' })
  })

  test('flags a contact the provider kept refusing, and writes it again on the next pass', async () => {
    provider(url => (new URL(url).pathname === '/contacts' ? 503 : null))
    await join('asked@panels.example', { launchNews: true })
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries[0]).toMatchObject({ mirror: 'drift' })
    expect((await admin.query(getAdminWaitlist, {}))!.mirror).toEqual({ pending: 0, drift: 1 })
    // The provider is back; an hour on, the maintenance pass writes the contact again.
    provider()
    vi.advanceTimersByTime(2 * 60 * 60 * 1000)
    await t.mutation(componentRef('maintenance:run'), {})
    await settle()
    expect((await admin.query(getAdminWaitlist, {}))!.entries[0]).toMatchObject({ mirror: 'synced' })
  })

  test('writes nothing where the deployment would not deliver to the address (test mode)', async () => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'development')
    provider()
    await join('asked@panels.example', { launchNews: true })
    expect(calls).toEqual([])
    const admin = await asUser(t, { role: 'admin' })
    expect((await admin.query(getAdminWaitlist, {}))!.entries[0]).toMatchObject({ launchNews: true, mirror: 'skipped' })
  })

  test('removes the contact of a person who leaves', async () => {
    provider()
    const entry = await join('asked@panels.example', { launchNews: true })
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()
    expect(calls.some(call => call.method === 'DELETE' && call.url.includes('/contacts/'))).toBe(true)
  })

  test('asks again on the next pass for a contact the provider would not remove, and not once the person is back', async () => {
    provider()
    const entry = await join('asked@panels.example', { launchNews: true })
    const removals = () => calls.filter(call => call.method === 'DELETE').length
    provider(() => 503)
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()
    const pass = async () => {
      provider()
      calls.length = 0
      vi.advanceTimersByTime(2 * 60 * 60 * 1000)
      await t.mutation(componentRef('maintenance:run'), {})
      await settle()
    }
    await pass()
    expect(removals()).toBe(1)
    await pass()
    expect(removals()).toBe(0)

    const back = await join('asked@panels.example', { launchNews: true })
    provider(() => 503)
    await t.mutation(leaveWaitlist, { token: back.token })
    await settle()
    provider()
    await join('asked@panels.example', { launchNews: true })
    await pass()
    expect(removals()).toBe(0)
  })

  test('takes the contact of a person with an account out of the news alone, and records it for the account', async () => {
    provider()
    const entry = await join('asked@panels.example', { launchNews: true })
    const asked = await asUser(t, { email: 'asked@panels.example' })
    await t.mutation(makeFunctionReference<'mutation'>('account:signUp'), { userId: asked.userId, email: 'asked@panels.example' })
    calls.length = 0
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()
    expect(calls.map(({ method, url }) => [method, decodeURIComponent(new URL(url).pathname)])).toEqual([['DELETE', '/contacts/asked@panels.example/segments/seg_1'], ['PATCH', '/contacts/asked@panels.example/topics']])
    expect(JSON.stringify(calls[1]!.body)).toContain('opt_out')
    expect((await t.query(components.backend.consents.history, { userId: asked.userId })).map((row: { granted: boolean }) => row.granted).sort()).toEqual([false, true])
  })

  test('makes one segment and one topic for contacts written at once', async () => {
    provider()
    const [first, second] = [await join('one@panels.example'), await join('two@panels.example')]
    const claim = (entryId: string) => t.mutation(componentRef('waitlist:claimAudience'), { entryId })
    expect(await claim(first.id)).toBeNull()
    await expect(claim(second.id)).rejects.toThrow('being made by another job')
    // The job that makes them may start again; ids kept meanwhile stand.
    expect(await claim(first.id)).toBeNull()
    const save = (segmentId: string) => t.mutation(componentRef('waitlist:saveAudience'), { segmentId, topicId: 'top_1' })
    await save('seg_1')
    expect(await save('seg_2')).toEqual({ segmentId: 'seg_1', topicId: 'top_1' })
    expect(await claim(second.id)).toEqual({ segmentId: 'seg_1', topicId: 'top_1' })
  })

  test('removes a contact a write put back after the person left, unless the address joined again for the news', async () => {
    provider()
    const entry = await join('asked@panels.example', { launchNews: true })
    await t.mutation(leaveWaitlist, { token: entry.token })
    await settle()
    // A write that read the entry before the person left lands after the removal: its end removes the contact again.
    const lateWrite = (workId: string) => t.mutation(componentRef('waitlist:mirrored'), { workId, context: { entryId: entry.id }, result: { kind: 'success', returnValue: { written: 'asked@panels.example' } } })
    calls.length = 0
    await lateWrite('late-1')
    await settle()
    expect(calls.filter(call => call.method === 'DELETE')).toHaveLength(1)
    await join('asked@panels.example', { launchNews: true })
    calls.length = 0
    await lateWrite('late-2')
    await settle()
    expect(calls.filter(call => call.method === 'DELETE')).toEqual([])
  })

  test('writes again a contact left drifting behind more than a pass reads of others retried lately', async () => {
    const quiet = [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})]
    provider(url => (new URL(url).pathname === '/contacts' ? 503 : null))
    for (let index = 0; index < 50; index++) await join(`early${index}@panels.example`, { launchNews: true })
    await join('stuck@panels.example', { launchNews: true })
    // A pass two hours on retries the first fifty, which drift again; the next, within the hour, reaches the one behind them.
    const pass = async () => {
      await t.mutation(componentRef('maintenance:run'), {})
      await t.finishAllScheduledFunctions(() => vi.runAllTimers(), 5000)
    }
    vi.advanceTimersByTime(2 * 60 * 60 * 1000)
    await pass()
    vi.advanceTimersByTime(30 * 60 * 1000)
    calls.length = 0
    await pass()
    expect(calls.filter(call => call.method === 'POST' && (call.body as { email?: string } | undefined)?.email === 'stuck@panels.example')).not.toEqual([])
    for (const spy of quiet) spy.mockRestore()
    // Fifty-one contacts, each refused through every retry: slower than the default timeout on a busy machine.
  }, 30_000)

  test('is a consent on the ledger, kept by a hash of the address, carried to the account at sign-up and withdrawn on leaving', async () => {
    provider()
    const kept = await join('asked@panels.example', { launchNews: true })
    await join('quiet@panels.example')
    const asked = await asUser(t, { email: 'asked@panels.example' })
    const quiet = await asUser(t, { email: 'quiet@panels.example' })
    const ledger = (userId: string) => t.query(components.backend.consents.history, { userId })
    await t.mutation(makeFunctionReference<'mutation'>('account:signUp'), { userId: asked.userId, email: 'asked@panels.example' })
    await t.mutation(makeFunctionReference<'mutation'>('account:signUp'), { userId: quiet.userId, email: 'quiet@panels.example' })
    expect(await ledger(asked.userId)).toEqual([expect.objectContaining({ kind: 'launch-news', version: 'waitlist', granted: true, source: 'waitlist', text: 'Email me when it launches' })])
    expect(await ledger(quiet.userId)).toEqual([])

    // A person who leaves before signing up withdraws it on the ledger.
    const leaver = await join('leaver@panels.example', { launchNews: true })
    await t.mutation(leaveWaitlist, { token: leaver.token })
    await settle()
    const later = await asUser(t, { email: 'leaver@panels.example' })
    await t.mutation(makeFunctionReference<'mutation'>('account:signUp'), { userId: later.userId, email: 'leaver@panels.example' })
    expect(await ledger(later.userId)).toEqual([expect.objectContaining({ kind: 'launch-news', granted: true }), expect.objectContaining({ kind: 'launch-news', granted: false })])
    expect(kept.news).toBe(true)
  })

  test('is joined by a person who ticks the box on a later join, not before', async () => {
    provider()
    await join('late@panels.example')
    expect(calls).toEqual([])
    await join('late@panels.example', { launchNews: true })
    expect(calls.filter(call => new URL(call.url).pathname === '/contacts')).toHaveLength(1)
  })
})

/** A function of the `backend` component, by path, the way the component's own tests reach it. */
function componentRef(path: string) {
  const [module, name] = path.split(':')
  return (componentsGeneric() as unknown as { backend: Record<string, Record<string, FunctionReference<'mutation', 'public' | 'internal', any, any>>> }).backend[module!]![name!]!
}
