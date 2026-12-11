/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'

// The credit grant ledger the billing pipeline and the cycle write
// (components/backend/ledger.ts): plan months lapsing as the next lands,
// packs kept, revocations against what is held and spent, through
// convex-test.

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

describe('the credit grant ledger', () => {
  const ledger = api.ledger
  const balance = async (userId: string) => (await t.query(api.billing.getByUser, { userId }))?.meters.find(meter => meter.meterId === 'credits')?.balance
  const spend = async (userId: string, amount: number, externalId: string) => {
    expect((await t.mutation(api.billing.debit, { userId, meterId: 'credits', amount, externalId })).ok).toBe(true)
    await t.mutation(api.billing.settle, { userId, externalId })
  }
  const grant = (userId: string, externalId: string, amount: number, source: 'plan' | 'pack', rollover = source === 'pack') =>
    t.mutation(ledger.grantCredits, { userId, meterId: 'credits', amount, externalId, source, rollover })

  test('lapses what is left of a plan\'s month as the next lands, what was spent taken from it first', async () => {
    await grant('w1', 'm1', 100, 'plan')
    await spend('w1', 30, 's1')
    await grant('w1', 'm2', 100, 'plan')
    expect(await balance('w1')).toBe(100)
    // A redelivered grant grants nothing.
    expect(await grant('w1', 'm2', 100, 'plan')).toEqual({ granted: false, balance: 100 })
  })

  test('keeps another plan\'s grant of the same month on a shared meter, and lapses both at the next', async () => {
    const month = ['basic:m1', 'pro:m1']
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w6', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await grant('w6', 'free:m1', 30, 'plan')
    // The second plan's month first, as a retry after a run that stopped would: the free month lapses, neither plan's does.
    await cycleGrant('pro:m1', month)
    await cycleGrant('basic:m1', month)
    expect(await balance('w6')).toBe(200)
    expect(await cycleGrant('pro:m1', month)).toEqual({ granted: false, balance: 200 })
    // A spend comes out of the two months once.
    await spend('w6', 50, 'w6-s1')
    // The next month lapses all that is left of both of this one's.
    const next = ['basic:m2', 'pro:m2']
    await cycleGrant('basic:m2', next)
    await cycleGrant('pro:m2', next)
    expect(await balance('w6')).toBe(200)
  })

  test('reads a pack on top of a plan that lapses as rolling over, and lapses only the plan\'s leftover at the cycle\'s end', async () => {
    const meter = async () => (await t.query(api.billing.getByUser, { userId: 'w7' }))?.meters.find(entry => entry.meterId === 'credits')
    const month = (externalId: string, cycleStart: number, cycleEnd: number) =>
      t.mutation(ledger.grantCredits, { userId: 'w7', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, cycleStart, cycleEnd })
    await month('m1', 1_000, 2_000)
    // The plan alone: every credit on the meter expires at the cycle's end.
    expect(await meter()).toMatchObject({ balance: 100, rollover: false, cycleEnd: 2_000 })
    await grant('w7', 'p1', 50, 'pack')
    // The pack carries, so the meter no longer reads as expiring whole; the cycle stays the plan's.
    expect(await meter()).toMatchObject({ balance: 150, rollover: true, cycleEnd: 2_000 })
    await spend('w7', 30, 'w7-s1')
    // The next month lapses the 70 left of the plan's, never the pack's 50.
    await month('m2', 2_000, 3_000)
    expect(await meter()).toMatchObject({ balance: 150, rollover: true, cycleEnd: 3_000 })
    // The plan's month spent first, then the pack: the next month's credits alone expire again.
    await spend('w7', 150, 'w7-s2')
    await month('m3', 3_000, 4_000)
    expect(await meter()).toMatchObject({ balance: 100, rollover: false, cycleEnd: 4_000 })
  })

  test('keeps a pack\'s credits through a plan\'s new month, and takes them back on a refund once', async () => {
    await grant('w2', 'm1', 100, 'plan')
    await grant('w2', 'p1', 50, 'pack')
    await spend('w2', 120, 's1')
    // The plan's hundred went first; the thirty left are the pack's, and stay.
    await grant('w2', 'm2', 100, 'plan')
    expect(await balance('w2')).toBe(130)
    // A refund takes back what the balance still holds of the pack, once.
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w2', externalId: 'p1' })).toBe(50)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w2', externalId: 'p1' })).toBe(0)
    expect(await balance('w2')).toBe(80)
  })

  test('takes back what an open reservation holds of a revoked grant, so releasing it restores nothing', async () => {
    await grant('w5', 'p1', 50, 'pack')
    expect((await t.mutation(api.billing.debit, { userId: 'w5', meterId: 'credits', amount: 50, externalId: 'held' })).ok).toBe(true)
    expect(await balance('w5')).toBe(0)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w5', externalId: 'p1' })).toBe(50)
    await t.mutation(api.billing.release, { userId: 'w5', externalId: 'held' })
    expect(await balance('w5')).toBe(0)
  })

  test('takes each spend once from the grants open when it settled, however they were staggered', async () => {
    const month = ['a:m1', 'b:m1', 'c:m1']
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w8', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await cycleGrant('a:m1', month)
    await cycleGrant('b:m1', month)
    await spend('w8', 150, 'w8-s1')
    await cycleGrant('c:m1', month)
    await spend('w8', 50, 'w8-s2')
    expect(await balance('w8')).toBe(100)
    const next = ['a:m2', 'b:m2', 'c:m2']
    for (const key of next) await cycleGrant(key, next)
    expect(await balance('w8')).toBe(300)
  })

  test('does not charge an open grant again for what a closed one took', async () => {
    const cycleGrant = (externalId: string, keep: string[]) =>
      t.mutation(ledger.grantCredits, { userId: 'w9', meterId: 'credits', amount: 100, externalId, source: 'plan', rollover: false, keep })
    await cycleGrant('a:m1', ['a:m1', 'b:m1'])
    await cycleGrant('b:m1', ['a:m1', 'b:m1'])
    await spend('w9', 50, 'w9-s1')
    // A ends; C's month lands beside B's, A's last 50 lapsing.
    await cycleGrant('c:m1', ['b:m1', 'c:m1'])
    expect(await balance('w9')).toBe(200)
    const next = ['b:m2', 'c:m2']
    for (const key of next) await cycleGrant(key, next)
    expect(await balance('w9')).toBe(200)
  })

  test('lapses a plan month however many packs landed after it', async () => {
    await grant('w10', 'w10-m1', 100, 'plan')
    for (let at = 0; at < 210; at++) await grant('w10', `w10-p${at}`, 1, 'pack')
    await grant('w10', 'w10-m2', 100, 'plan')
    expect(await balance('w10')).toBe(310)
  })

  test('leaves another grant\'s reservation alone when it revokes a grant already spent', async () => {
    await grant('w7', 'pA', 50, 'pack')
    await spend('w7', 50, 'w7-s1')
    await grant('w7', 'pB', 50, 'pack')
    expect((await t.mutation(api.billing.debit, { userId: 'w7', meterId: 'credits', amount: 50, externalId: 'w7-held' })).ok).toBe(true)
    expect(await t.mutation(ledger.revokeGrant, { userId: 'w7', externalId: 'pA' })).toBe(0)
    await t.mutation(api.billing.release, { userId: 'w7', externalId: 'w7-held' })
    expect(await balance('w7')).toBe(50)
  })

  test('keeps a plan grant that rolls over, and forgets the entity\'s grants on erasure', async () => {
    await grant('w3', 'm1', 100, 'plan', true)
    await grant('w3', 'm2', 100, 'plan', true)
    expect(await balance('w3')).toBe(200)
    await t.mutation(ledger.forgetEntity, { entityId: 'w3' })
    expect(await t.query(ledger.grantedTo, { externalId: 'm1' })).toBeNull()
  })

  test('forgets a dissolved workspace\'s usage, checkouts and outbox effects with its records, and 0.6\'s adapter rows of it; another entity\'s stay', async () => {
    const rows = (entityId: string) => ({
      billingUsage: { userId: entityId, meterId: 'credits', name: 'credits', amount: 1, externalId: `use-${entityId}`, at: 1 },
      billingCheckouts: { provider: 'dodo' as const, entityId, productId: 'pdt_pro', key: `key-${entityId}`, fingerprint: 'f', status: 'completed' as const, createdAt: 1, expiresAt: 2 },
      billingEffects: { effectId: `order:dodo:${entityId}:paid`, kind: 'order.paid', provider: 'dodo' as const, entityId, data: {}, status: 'done' as const, attempts: 1, nextAttemptAt: 1, createdAt: 1 },
      billingCommerceCustomers: { entityId, provider: 'dodo', customerId: `cus-${entityId}` },
      billingCommerceOrders: { orderId: `ord-${entityId}`, provider: 'dodo', entityId, amount: 500, currency: 'usd', status: 'paid' as const, refundedAmount: 0, refundIds: [], createdAt: 1 },
    })
    const tables = Object.keys(rows('')) as Array<keyof ReturnType<typeof rows>>
    await t.run(async (ctx) => {
      for (const entityId of ['w9', 'other']) {
        for (const [table, row] of Object.entries(rows(entityId))) await ctx.db.insert(table as never, row as never)
      }
    })
    await t.mutation(ledger.forgetEntity, { entityId: 'w9' })
    const left = await t.run(async ctx => Object.fromEntries(await Promise.all(tables.map(async table => [table, (await ctx.db.query(table).collect() as Array<{ entityId?: string, userId?: string }>).map(row => row.entityId ?? row.userId)]))))
    expect(left).toEqual(Object.fromEntries(tables.map(table => [table, ['other']])))
  })
})

describe('the meter mirror\'s records', () => {
  const records = api.records
  // convex-test runs a scheduled function on a real timer, so a run due now
  // could start between a spend and the count. With the timers held still, it
  // waits: the runs are counted, and none runs. Any function's handle serves.
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const runner = 'function://;pipeline:nextEffectAt'
  const spend = (externalId: string, mirror?: { customerId: string, runner: string }) =>
    t.mutation(records.recordUsage, { userId: 'w1', meterId: 'credits', name: 'credits', amount: 2, externalId, ...(mirror ? { mirror } : {}) })
  const waiting = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').length)

  test('queues a spend for the mirror under the entity\'s customer, one run waiting however many spends, and marks what the provider took', async () => {
    await spend('s1', { customerId: 'cus_1', runner })
    await spend('s2', { customerId: 'cus_1', runner })
    // A spend of an entity the provider does not know stays here alone.
    await spend('s3')
    // A settle recorded twice queues it once.
    await spend('s1', { customerId: 'cus_1', runner })
    expect(await waiting()).toBe(1)
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => [row.externalId, row.customerId, row.amount])).toEqual([['s1', 'cus_1', 2], ['s2', 'cus_1', 2]])
    await t.mutation(records.markMirrored, { externalIds: ['s1'] })
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => row.externalId)).toEqual(['s2'])
    // The usage history reads every spend, mirrored or not.
    expect((await t.query(records.usageOf, { userId: 'w1', paginationOpts: { numItems: 10, cursor: null } })).page).toHaveLength(3)
  })

  test('counts the spends left pending or refused past a moment as the drift, with the oldest one\'s time', async () => {
    // A moment past every spend here: each transaction's clock may step a millisecond on from the test's.
    const later = Date.now() + 60_000
    // Nothing spent through the mirror yet: it has nothing to report on.
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 0, oldestAt: null, mirrored: false })
    await spend('s3')
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 0, oldestAt: null, mirrored: false })
    await spend('s1', { customerId: 'cus_1', runner })
    const at = (await t.query(records.unmirroredUsage, { limit: 1 }))[0]!.at
    await spend('s2', { customerId: 'cus_1', runner })
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 2, oldestAt: at, mirrored: true })
    expect(await t.query(records.mirrorDrift, { before: at })).toEqual({ pending: 0, oldestAt: null, mirrored: true })
    // A3c: one the provider refused for good is out of the mirror's way, and still drift.
    await t.mutation(records.markMirrored, { externalIds: ['s1'], refused: true })
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => row.externalId)).toEqual(['s2'])
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 2, oldestAt: at, mirrored: true })
    await t.mutation(records.markMirrored, { externalIds: ['s2'] })
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 1, oldestAt: at, mirrored: true })
  })
})
