/// <reference types="vite/client" />
import { beforeEach, describe, expect, test } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { getBackendError } from '#hub/errors'
import { setupBilling } from '#hub/billing'
import { DEFAULT_LIMITS, setupRateLimiter } from '#hub/rate-limit'
import { type RateLimitState, setupLimits } from '../../src/convex/core/limits'
import { SENSITIVE_ACTIONS } from '../../src/convex/core/sensitive-actions'

// What `useRateLimit` reads: one named limit as it stands for the caller,
// over the mounted rate limiter. The key is worked out on the server, so the
// page can name a limit and nothing else.

const components = componentsGeneric() as never
const own = { sendMessage: { kind: 'token bucket', rate: 10, period: 60_000, capacity: 5 }, generate: { kind: 'fixed window', rate: 3, period: 3_600_000 } } as const
const limiter = setupRateLimiter(components, own)
const names = Object.keys({ ...DEFAULT_LIMITS, ...own })
const billing = setupBilling(components, { email: { sendTemplate: async () => 'email_1' } as never })
const limits = setupLimits(components, { limiter: limiter as never, names, billing })
const withoutBilling = setupLimits(components, { limiter: limiter as never, names })

const spend = mutationGeneric({
  args: { name: v.string(), key: v.string(), count: v.number() },
  returns: v.null(),
  handler: async (ctx, { name, ...options }) => {
    await limiter.limit(ctx, name as 'sendMessage', { ...options, throws: true })
    return null
  },
})

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './limits.js': () => Promise.resolve({ ...limits.api, spend }),
  './plain.js': () => Promise.resolve(withoutBilling.api),
})

const read = makeFunctionReference<'query', { name: string }, RateLimitState | null>('limits:getRateLimit')
const readPlain = makeFunctionReference<'query', { name: string }, RateLimitState | null>('plain:getRateLimit')
const spendRef = makeFunctionReference<'mutation', { name: string, key: string, count: number }, null>('limits:spend')

let t: ReturnType<typeof testApp>

beforeEach(() => {
  t = testApp()
})

/** The refusal a read threw, as the client reads it. */
const refusalOf = (call: Promise<unknown>) => call.then(() => null, error => ({ ...getBackendError(error)!, detail: String(error.message) }))

describe('getRateLimit', () => {
  test('answers a limit nobody has spent as full, with the backend\'s clock', async () => {
    const before = Date.now()
    const state = await (await asUser(t)).query(read, { name: 'sendMessage' })
    expect(state).toMatchObject({ kind: 'token bucket', rate: 10, period: 60_000, capacity: 5, value: 5 })
    expect(state!.now).toBeGreaterThanOrEqual(before)
  })

  test('reads the caller\'s own count, and never somebody else\'s', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    await t.mutation(spendRef, { name: 'sendMessage', key: ada.userId, count: 2 })
    expect((await ada.query(read, { name: 'sendMessage' }))!.value).toBe(3)
    expect((await grace.query(read, { name: 'sendMessage' }))!.value).toBe(5)
  })

  test('reads a limit a metered call counts per workspace, for everyone in it', async () => {
    const workspace = await seedWorkspace(t)
    const ada = await asUser(t, { workspace })
    const grace = await asUser(t, { workspace })
    const elsewhere = await asUser(t)
    await t.mutation(spendRef, { name: 'generate', key: workspace, count: 3 })
    expect((await ada.query(read, { name: 'generate' }))!.value).toBe(0)
    expect((await grace.query(read, { name: 'generate' }))!.value).toBe(0)
    expect((await elsewhere.query(read, { name: 'generate' }))!.value).toBe(3)
    // Without billing nothing is counted per workspace, so only the account's own count is read.
    expect((await ada.query(readPlain, { name: 'generate' }))!.value).toBe(3)
  })

  test('still reads the account\'s own count for someone with no workspace to bill', async () => {
    const ada = await asUser(t, { workspace: false })
    await t.mutation(spendRef, { name: 'sendMessage', key: ada.userId, count: 1 })
    expect((await ada.query(read, { name: 'sendMessage' }))!.value).toBe(4)
  })

  test('answers nobody signed in with null, whatever the name', async () => {
    expect(await t.query(read, { name: 'sendMessage' })).toBeNull()
    expect(await t.query(read, { name: 'nothing' })).toBeNull()
  })

  test('refuses a name that is no limit, a shared ceiling and a limit counted by address, saying which', async () => {
    const ada = await asUser(t)
    expect(await refusalOf(ada.query(read, { name: 'sendMessages' }))).toMatchObject({ code: 'invalid_input', data: { field: 'name' } })
    expect(await refusalOf(ada.query(read, { name: 'constructor' }))).toMatchObject({ code: 'invalid_input' })
    expect(await refusalOf(ada.query(read, { name: 'emailOtpGlobal' }))).toMatchObject({ code: 'invalid_input' })
    expect(await refusalOf(ada.query(read, { name: 'emailOtp' }))).toMatchObject({ code: 'invalid_input' })
  })

  test('reads every package limit the caller spends by their account, and none that is keyed otherwise', async () => {
    const ada = await asUser(t)
    const readable = new Set<string>()
    for (const name of Object.keys(DEFAULT_LIMITS)) {
      if (await refusalOf(ada.query(read, { name })) === null) readable.add(name)
    }
    expect([...readable].sort()).toEqual(['accountDelete', 'admin', 'agentCall', 'agentRequest', 'ai', 'aiBudget', 'billingSync', 'contact', 'emailChange', 'invitation', 'inviteCheck', 'report', 'upload', 'workspaceCreate', 'write'])
    // The sensitive actions' own table says how each of theirs is keyed. One a
    // signed-in caller spends is readable, but for the attempts at a code,
    // which every route but one counts by address.
    const rows = Object.values(SENSITIVE_ACTIONS).map(({ limit }) => limit)
    const spentByCaller = new Set(rows.flatMap(limit => limit?.caller ?? []))
    for (const name of spentByCaller) expect(readable.has(name), name).toBe(name !== 'emailOtpAttempt')
    for (const name of rows.flatMap(limit => [limit?.address, limit?.client, limit?.global])) {
      if (name && !spentByCaller.has(name)) expect(readable.has(name), name).toBe(false)
    }
  })
})
