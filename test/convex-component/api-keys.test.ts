/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { ENDED_KEY_RETENTION_MS, eraseKeys, REPLY_RETENTION_MS } from '../../src/convex/components/backend/apiKeys'
import { MAINTENANCE_TASKS } from '../../src/convex/components/backend/maintenance'
import type { MutationCtx } from '../../src/convex/components/backend/_generated/server'

// The API keys of workspaces, on the component run as the root app: what a
// key opens and for how long, and what is left of it afterwards.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const MAX = 3
/** The deployment's clock runs a tick ahead of a frozen test clock per commit: past an end means a little past it. */
const TICK = 1000

let t: ReturnType<typeof convexTest>
let workspaceId: string
let ada: string

beforeEach(async () => {
  vi.useFakeTimers()
  t = convexTest(schema, component.modules)
  const now = Date.now()
  ada = await t.run(ctx => ctx.db.insert('user', { name: 'Ada', email: 'ada@example.com', emailVerified: true, createdAt: now, updatedAt: now }))
  workspaceId = await t.run(ctx => ctx.db.insert('organization', { name: 'Acme', slug: 'acme', createdAt: now }))
})
afterEach(() => {
  vi.useRealTimers()
})

const secret = (hash: string) => ({ hash, start: 'app_live_ab', end: hash.slice(-4) })

const create = (hash: string, more: Record<string, unknown> = {}) =>
  t.mutation(api.apiKeys.create, { workspaceId, name: `Key ${hash}`, permissions: ['strips:read'], createdBy: ada, secret: secret(hash), maxLive: MAX, ...more })

const admit = (hash: string) => t.mutation(api.apiKeys.admit, { hash })
const list = () => t.query(api.apiKeys.list, { workspaceId, makerPays: false })
const caller = (id: string, makerPays = false) => t.query(api.apiKeys.caller, { id, makerPays })
const count = (table: 'apiKeys' | 'apiKeySecrets' | 'apiKeySpends' | 'apiReplies') => t.run(async ctx => (await ctx.db.query(table).collect()).length)
const sweep = (task: 'apiKeys' | 'apiKeySecrets' | 'apiReplies') => t.run(ctx => MAINTENANCE_TASKS[task](ctx as unknown as MutationCtx, Date.now()))

describe('a key', () => {
  test('opens its workspace, and says who it is', async () => {
    const id = await create('hash-one', { monthlyCredits: 500 })
    expect(await admit('hash-one')).toEqual({ id, workspaceId })
    expect(await caller(id!)).toEqual({
      id, name: 'Key hash-one', permissions: ['strips:read'], createdBy: ada,
      workspace: { id: workspaceId, slug: 'acme', name: 'Acme' },
    })
    expect(await admit('hash-other')).toEqual({ refused: 'unknown' })
  })

  test('is listed with who made it and when it was last used, and never with its hash', async () => {
    const id = await create('hash-one')
    expect(await list()).toEqual([expect.objectContaining({ id, creator: 'Ada', lastUsedAt: null, start: 'app_live_ab', end: '-one', replaced: null })])
    await admit('hash-one')
    const [first] = await list()
    expect(first!.lastUsedAt).toBeTypeOf('number')
    // A busy key notes its use once in five minutes, not on every call.
    vi.advanceTimersByTime(60_000)
    await admit('hash-one')
    expect((await list())[0]!.lastUsedAt).toBe(first!.lastUsedAt)
    vi.advanceTimersByTime(5 * 60_000)
    await admit('hash-one')
    expect((await list())[0]!.lastUsedAt).toBeGreaterThan(first!.lastUsedAt!)
    expect(JSON.stringify(await list())).not.toContain('"hash"')
  })

  test('is refused past the workspace\'s limit, which ended keys don\'t count toward', async () => {
    const first = await create('one')
    await create('two', { expiresAt: Date.now() + HOUR })
    await create('three')
    expect(await create('four')).toBeNull()
    await t.mutation(api.apiKeys.revoke, { workspaceId, id: first!, by: ada })
    expect(await create('four')).not.toBeNull()
    vi.advanceTimersByTime(HOUR + TICK)
    expect(await create('five')).not.toBeNull()
    expect(await create('six')).toBeNull()
  })

  test('is listed however many later ones have ended, so none works unseen', async () => {
    const id = await create('one')
    const expiresAt = Date.now() + TICK
    await t.run(async (ctx) => {
      for (let made = 0; made < 120; made++) await ctx.db.insert('apiKeys', { workspaceId, name: `Key ${made}`, permissions: [], createdBy: ada, createdAt: 1, expiresAt })
    })
    vi.advanceTimersByTime(2 * TICK)
    const rows = await list()
    expect(rows).toHaveLength(51)
    expect(rows[0]).toMatchObject({ id, revokedAt: null })
  })

  test('changes its name, permissions and cap while it works', async () => {
    const id = (await create('one', { monthlyCredits: 10 }))!
    expect(await t.mutation(api.apiKeys.update, { workspaceId, id, name: 'Zapier' })).toEqual({ name: 'Key one', permissions: ['strips:read'] })
    expect(await caller(id)).toMatchObject({ name: 'Zapier', permissions: ['strips:read'] })
    expect((await list())[0]).toMatchObject({ monthlyCredits: 10 })
    expect(await t.mutation(api.apiKeys.update, { workspaceId, id, permissions: [], monthlyCredits: null })).toEqual({ name: 'Zapier', permissions: ['strips:read'] })
    expect(await caller(id)).toMatchObject({ name: 'Zapier', permissions: [] })
    expect((await list())[0]).toMatchObject({ monthlyCredits: null })
    await t.mutation(api.apiKeys.revoke, { workspaceId, id, by: ada })
    expect(await t.mutation(api.apiKeys.update, { workspaceId, id, name: 'Late' })).toBeNull()
  })

  test('is another workspace\'s to nobody', async () => {
    const id = (await create('one'))!
    const elsewhere = { workspaceId: 'other', id }
    expect(await t.mutation(api.apiKeys.update, { ...elsewhere, name: 'Mine' })).toBeNull()
    expect(await t.mutation(api.apiKeys.revoke, { ...elsewhere, by: 'eve' })).toBeNull()
    expect(await t.mutation(api.apiKeys.replace, { ...elsewhere, secret: secret('eve'), overlap: 0, by: ada, makerPays: false, withheld: [] })).toBeNull()
    expect(await t.mutation(api.apiKeys.revoke, { workspaceId, id: ada, by: ada })).toBeNull()
    expect(await admit('one')).toEqual({ id, workspaceId })
  })
})

describe('the maker of a key', () => {
  const grace = async () => t.run(ctx => ctx.db.insert('user', { name: 'Grace', email: 'grace@example.com', emailVerified: true, createdAt: 1, updatedAt: 1 }))
  const ban = (banned: boolean, banExpires?: number) => t.run(ctx => ctx.db.patch('user', ada as never, { banned, banExpires } as never))

  test('stops it while the app bans them, and somebody else\'s replacement starts it again', async () => {
    const id = (await create('one'))!
    await ban(true)
    expect(await caller(id)).toBeNull()
    expect((await list())[0]).toMatchObject({ stopped: true })
    await ban(true, Date.now() - 1)
    expect(await caller(id)).toMatchObject({ id })
    await ban(true)
    const by = await grace()
    // However long an overlap is asked, the secret the banned account knows stays shut.
    await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('two'), overlap: 7 * DAY, by, makerPays: false, withheld: [] })
    expect(await admit('one')).toEqual({ refused: 'expired' })
    expect(await admit('two')).toEqual({ id, workspaceId })
    expect(await caller(id)).toMatchObject({ createdBy: by })
    expect((await list())[0]).toMatchObject({ stopped: false, creator: 'Grace' })
  })

  test('leaves it working when they leave the workspace, unless they pay for it', async () => {
    const id = (await create('one'))!
    expect(await caller(id)).toMatchObject({ id })
    expect(await caller(id, true)).toBeNull()
    await t.run(ctx => ctx.db.insert('member', { organizationId: workspaceId, userId: ada, role: 'admin', createdAt: 1 }))
    expect(await caller(id, true)).toMatchObject({ id })
  })
})

describe('what a key spends', () => {
  const debit = (externalId: string, amount: number, more: Record<string, unknown> = {}) => t.mutation(api.billing.debit, { userId: workspaceId, meterId: 'credits', amount, externalId, ...more })
  const settle = (externalId: string, amount: number, apiKey: string) =>
    t.mutation(api.billing.finalize, { userId: workspaceId, externalId, finalAmount: amount, spend: { meterId: 'credits', name: 'panels', amount }, apiKey })

  beforeEach(async () => {
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    await t.mutation(api.billing.upsert, { userId: workspaceId, activeProductIds: [], benefits: [], meters: [{ meterId: 'credits', balance: 1000, creditedUnits: 1000, consumedUnits: 0 }] })
  })

  test('counts against its cap from the moment it is held, and what it did not spend comes back', async () => {
    const apiKey = (await create('one', { monthlyCredits: 100 }))!
    expect(await debit('a', 70, { apiKey })).toMatchObject({ ok: true })
    expect(await debit('b', 40, { apiKey })).toMatchObject({ ok: false, reason: 'key-cap', cap: { limit: 100, used: 70 } })
    await settle('a', 50, apiKey)
    expect((await list())[0]).toMatchObject({ spent: 50, monthlyCredits: 100 })
    expect(await debit('b', 50, { apiKey })).toMatchObject({ ok: true })
    // The workspace's other spends are none of the key's.
    expect(await debit('c', 200)).toMatchObject({ ok: true })
  })

  test('starts again with the month, and a hold that lapsed is charged to it all the same', async () => {
    const apiKey = (await create('one', { monthlyCredits: 100 }))!
    await debit('a', 100, { apiKey })
    vi.advanceTimersByTime(HOUR)
    // The run outlived its hold: its credits went back, and are taken as it settles.
    await settle('a', 100, apiKey)
    expect(await debit('b', 1, { apiKey })).toMatchObject({ reason: 'key-cap' })
    vi.setSystemTime(new Date('2027-01-01T00:00:01Z'))
    expect((await list())[0]).toMatchObject({ spent: 0 })
    expect(await debit('b', 100, { apiKey })).toMatchObject({ ok: true })
  })

  test('is counted without a cap too, and goes with the key', async () => {
    const apiKey = (await create('one'))!
    await debit('a', 700, { apiKey })
    await settle('a', 700, apiKey)
    expect((await list())[0]).toMatchObject({ spent: 700, monthlyCredits: null })
    await t.mutation(internal.apiKeys.dropWorkspace, { workspaceId })
    expect(await count('apiKeySpends')).toBe(0)
    // A key that is gone spends nothing more.
    expect(await debit('b', 1, { apiKey })).toMatchObject({ ok: false, reason: 'key-cap' })
  })
})

describe('a key that ends', () => {
  test('turned off, it opens nothing from that moment', async () => {
    const id = (await create('one'))!
    expect(await t.mutation(api.apiKeys.revoke, { workspaceId, id, by: ada })).toEqual({ name: 'Key one' })
    expect(await t.mutation(api.apiKeys.revoke, { workspaceId, id, by: ada })).toBeNull()
    expect(await admit('one')).toEqual({ refused: 'revoked' })
    expect(await caller(id)).toBeNull()
    expect(await list()).toEqual([expect.objectContaining({ id, revokedAt: expect.any(Number) })])
  })

  test('past its date, it says it ran out', async () => {
    const expiresAt = Date.now() + DAY
    const id = (await create('one', { expiresAt }))!
    expect(await t.query(api.apiKeys.ending, { id, expiresAt })).toEqual({ name: 'Key one', workspaceId })
    // The reminder of an end the key no longer has says nothing.
    expect(await t.query(api.apiKeys.ending, { id, expiresAt: expiresAt - 1 })).toBeNull()
    vi.advanceTimersByTime(DAY)
    expect(await admit('one')).toEqual({ refused: 'expired' })
    expect(await caller(id)).toBeNull()
    expect(await t.query(api.apiKeys.ending, { id, expiresAt })).toBeNull()
  })

  test('live keys are listed first, newest on top, then the ones that ended last', async () => {
    const [one] = [await create('one'), await create('two', { expiresAt: Date.now() + HOUR })]
    vi.advanceTimersByTime(HOUR + TICK)
    await t.mutation(api.apiKeys.revoke, { workspaceId, id: one!, by: ada })
    await create('three')
    vi.advanceTimersByTime(1)
    await create('four')
    expect((await list()).map(key => key.name)).toEqual(['Key four', 'Key three', 'Key one', 'Key two'])
  })
})

describe('a replaced secret', () => {
  test('works on until its overlap ends, and the list says so', async () => {
    const id = (await create('old!'))!
    await admit('old!')
    expect(await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('new!'), overlap: DAY, by: ada, makerPays: false, withheld: [] })).toEqual({ name: 'Key old!' })
    expect(await admit('old!')).toEqual({ id, workspaceId })
    expect(await admit('new!')).toEqual({ id, workspaceId })
    expect(await list()).toEqual([expect.objectContaining({ id, end: 'new!', replaced: { end: 'old!', expiresAt: expect.closeTo(Date.now() + DAY, -2), lastUsedAt: expect.any(Number) } })])
    vi.advanceTimersByTime(DAY + TICK)
    expect(await admit('old!')).toEqual({ refused: 'expired' })
    expect(await admit('new!')).toEqual({ id, workspaceId })
    expect((await list())[0]).toMatchObject({ replaced: null })
  })

  test('is nobody\'s who may do less than the key, and the old one works on as it was', async () => {
    const id = (await create('one', { permissions: ['strips:read', 'strips:write'] }))!
    const replace = (withheld: string[]) => t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('two'), overlap: 0, by: 'eve', makerPays: false, withheld })
    expect(await replace(['site:close', 'strips:write'])).toEqual({ refused: 'beyond' })
    expect(await admit('two')).toEqual({ refused: 'unknown' })
    expect(await admit('one')).toEqual({ id, workspaceId })
    expect(await caller(id)).toMatchObject({ createdBy: ada })
    expect(await replace(['site:close'])).toEqual({ name: 'Key one' })
  })

  test('with no overlap, it stops at once, one already running out too', async () => {
    const id = (await create('one'))!
    await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('two'), overlap: 7 * DAY, by: ada, makerPays: false, withheld: [] })
    await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('three'), overlap: 0, by: ada, makerPays: false, withheld: [] })
    expect(await admit('one')).toEqual({ refused: 'expired' })
    expect(await admit('two')).toEqual({ refused: 'expired' })
    expect(await admit('three')).toEqual({ id, workspaceId })
  })

  test('gets a new end with its new secret, and the old one never outlives its own', async () => {
    const id = (await create('one', { expiresAt: Date.now() + DAY }))!
    const expiresAt = Date.now() + 90 * DAY
    await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('two'), overlap: 7 * DAY, by: ada, expiresAt, makerPays: false, withheld: [] })
    expect((await list())[0]).toMatchObject({ expiresAt })
    vi.advanceTimersByTime(DAY + TICK)
    expect(await admit('one')).toEqual({ refused: 'expired' })
    expect(await admit('two')).toEqual({ id, workspaceId })
  })

  test('replaced over and over, a key keeps its ten newest secrets and its last use', async () => {
    const id = (await create('secret-0'))!
    await admit('secret-0')
    const used = (await list())[0]!.lastUsedAt
    for (let made = 1; made <= 12; made++) await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret(`secret-${made}`), overlap: DAY, by: ada, makerPays: false, withheld: [] })
    expect(await count('apiKeySecrets')).toBe(10)
    expect(await admit('secret-0')).toEqual({ refused: 'unknown' })
    expect(await admit('secret-12')).toEqual({ id, workspaceId })
    expect((await list())[0]!.lastUsedAt).toBeGreaterThanOrEqual(used!)
  })
})

describe('what is left behind', () => {
  test('retention removes a key 90 days after it ended, and a replaced secret once it stopped', async () => {
    const [off, out] = [(await create('off'))!, await create('out', { expiresAt: Date.now() + HOUR }), await create('live')]
    await admit('off')
    await t.mutation(api.apiKeys.revoke, { workspaceId, id: off, by: ada })
    expect(out).not.toBeNull()
    vi.advanceTimersByTime(ENDED_KEY_RETENTION_MS - HOUR)
    expect(await sweep('apiKeys')).toEqual({ pruned: 0, done: true })
    vi.advanceTimersByTime(3 * HOUR)
    expect(await sweep('apiKeys')).toEqual({ pruned: 2, done: true })
    expect((await list()).map(key => key.name)).toEqual(['Key live'])
    expect(await count('apiKeySecrets')).toBe(1)

    const { id } = (await list())[0]!
    await admit('live')
    const { lastUsedAt } = (await list())[0]!
    await t.mutation(api.apiKeys.replace, { workspaceId, id, secret: secret('next'), overlap: HOUR, by: ada, makerPays: false, withheld: [] })
    vi.advanceTimersByTime(HOUR + TICK)
    expect(await sweep('apiKeySecrets')).toEqual({ pruned: 1, done: true })
    expect((await list())[0]).toMatchObject({ end: 'next', lastUsedAt })
  })

  test('the member who made a key is named by the keys that still work', async () => {
    const [one] = [(await create('one'))!, await create('two', { createdBy: 'grace' }), await create('three')]
    await t.mutation(api.apiKeys.revoke, { workspaceId, id: one, by: ada })
    expect(await t.query(api.apiKeys.madeBy, { workspaceId, userId: ada })).toEqual([{ id: expect.any(String), name: 'Key three' }])
  })

  test('a deleted workspace takes its keys along', async () => {
    const id = (await create('one'))!
    await create('two')
    const elsewhere = await create('three', { workspaceId: 'other' })
    await t.mutation(api.adapter.deleteOne, { input: { model: 'organization', where: [{ field: '_id', value: workspaceId }] } } as never)
    // From that moment, before its rows go.
    expect(await caller(id)).toBeNull()
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await t.run(async ctx => (await ctx.db.query('apiKeys').collect()).map(key => key._id))).toEqual([elsewhere])
    expect(await count('apiKeySecrets')).toBe(1)
  })

  test('a workspace with many keys is emptied in batches', async () => {
    await t.run(async (ctx) => {
      for (let i = 0; i < 230; i++) await ctx.db.insert('apiKeys', { workspaceId, name: `Key ${i}`, permissions: [], createdBy: ada, createdAt: 1, revokedAt: 2 })
    })
    await t.mutation(internal.apiKeys.dropWorkspace, { workspaceId })
    expect(await count('apiKeys')).toBe(130)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await count('apiKeys')).toBe(0)
  })

  test('an erased account leaves its pseudonym on the keys a workspace keeps', async () => {
    const id = (await create('one'))!
    const mine = await create('two', { workspaceId: 'personal' })
    const other = (await create('three', { createdBy: 'grace' }))!
    await t.mutation(api.apiKeys.revoke, { workspaceId, id: other, by: ada })
    const erase = (budget: number) => t.run(ctx => eraseKeys(ctx as unknown as MutationCtx, { userId: ada, alias: 'erased-1', deleted: ['personal'] }, budget))
    // One row a batch: the workspace's keys first, then the ones it made, then the ones it turned off.
    expect([await erase(1), await erase(1), await erase(1), await erase(1)]).toEqual([true, true, true, false])
    const keys = await t.run(ctx => ctx.db.query('apiKeys').collect())
    expect(keys.map(key => key._id)).not.toContain(mine)
    expect(keys).toEqual([expect.objectContaining({ createdBy: 'erased-1' }), expect.objectContaining({ createdBy: 'grace', revokedBy: 'erased-1' })])
    expect(await admit('one')).toEqual({ id, workspaceId })
    expect((await list())[0]).toMatchObject({ creator: null })
  })
})

describe('the answer to a repeated write', () => {
  const kept = { caller: 'key:1', token: 'order-1', request: 'digest', reply: '{"status":200}' }
  const reply = (caller = 'key:1', token = 'order-1') => t.query(api.apiKeys.reply, { caller, token })

  test('is kept a day, for that caller and that token', async () => {
    await t.mutation(api.apiKeys.keepReply, kept)
    expect(await reply()).toEqual({ request: 'digest', reply: '{"status":200}' })
    expect(await reply('key:2')).toBeNull()
    expect(await reply('key:1', 'order-2')).toBeNull()
    vi.advanceTimersByTime(REPLY_RETENTION_MS + TICK)
    expect(await reply()).toBeNull()
    // The same token a day later is a new write, and its answer takes the old one's place.
    await t.mutation(api.apiKeys.keepReply, { ...kept, request: 'other' })
    expect(await reply()).toMatchObject({ request: 'other' })
    expect(await count('apiReplies')).toBe(1)
    vi.advanceTimersByTime(REPLY_RETENTION_MS + TICK)
    expect(await sweep('apiReplies')).toEqual({ pruned: 1, done: true })
  })
})
