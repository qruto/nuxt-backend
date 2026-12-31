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
    await t.mutation(api.billing.finalize, { userId, externalId })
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

  test('gives refunded credits back to what they were spent from: the plan\'s month, which ends with them, then the rest', async () => {
    const giveBack = (userId: string, amount: number, externalId: string) => t.mutation(ledger.grantCredits, { userId, meterId: 'credits', amount, externalId, source: 'grant', rollover: true, unspends: true })
    await grant('w11', 'w11-pack', 50, 'pack')
    await grant('w11', 'w11-m1', 100, 'plan')
    await spend('w11', 120, 'w11-s1')
    expect(await giveBack('w11', 60, 'refund:w11')).toEqual({ granted: true, balance: 90 })
    expect(await giveBack('w11', 60, 'refund:w11')).toEqual({ granted: false, balance: 90 })
    // The pack holds its 50 again; the month's 40 end with it.
    await grant('w11', 'w11-m2', 100, 'plan')
    expect(await balance('w11')).toBe(150)
    // Spent in a month that is over: nothing of it is open to go back to.
    expect(await giveBack('w11', 10, 'refund:w11-late')).toEqual({ granted: true, balance: 160 })
    await grant('w11', 'w11-m3', 100, 'plan')
    expect(await balance('w11')).toBe(160)
  })

  test('forgets an entity with more rows than one transaction takes', async () => {
    vi.useFakeTimers()
    await t.run(async (ctx) => {
      for (let at = 0; at < 1100; at++) await ctx.db.insert('billingUsage', { userId: 'w12', meterId: 'credits', name: 'credits', amount: 1, externalId: `w12-${at}`, at })
    })
    await t.mutation(ledger.forgetEntity, { entityId: 'w12' })
    const left = () => t.run(async ctx => (await ctx.db.query('billingUsage').collect()).length)
    expect(await left()).toBe(600)
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await left()).toBe(0)
    vi.useRealTimers()
  })

  test('keeps a plan grant that rolls over, and forgets the entity\'s grants on erasure', async () => {
    await grant('w3', 'm1', 100, 'plan', true)
    await grant('w3', 'm2', 100, 'plan', true)
    expect(await balance('w3')).toBe(200)
    await t.mutation(ledger.forgetEntity, { entityId: 'w3' })
    expect(await t.query(ledger.grantedTo, { externalId: 'm1' })).toBeNull()
  })

  test('forgets a dissolved workspace\'s usage, checkouts and outbox effects with its records; another entity\'s stay', async () => {
    const rows = (entityId: string) => ({
      billingUsage: { userId: entityId, meterId: 'credits', name: 'credits', amount: 1, externalId: `use-${entityId}`, at: 1 },
      billingCheckouts: { provider: 'dodo' as const, entityId, productId: 'pdt_pro', key: `key-${entityId}`, fingerprint: 'f', status: 'completed' as const, createdAt: 1, expiresAt: 2 },
      billingEffects: { effectId: `order:dodo:${entityId}:paid`, kind: 'order.paid', provider: 'dodo' as const, entityId, data: {}, status: 'done' as const, attempts: 1, nextAttemptAt: 1, createdAt: 1 },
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

describe('credits held as their plan\'s period ends', () => {
  const DAY = 86_400_000
  const userId = 'held'
  const balance = async () => (await t.query(api.billing.getByUser, { userId }))?.meters.find(meter => meter.meterId === 'credits')?.balance
  const plan = (externalId: string, amount = 1000) => t.mutation(api.ledger.grantCredits, { userId, meterId: 'credits', amount, externalId, source: 'plan', rollover: false })
  const pack = (externalId: string, amount: number) => t.mutation(api.ledger.grantCredits, { userId, meterId: 'credits', amount, externalId, source: 'pack', rollover: true })
  const hold = async (externalId: string, amount: number) => expect((await t.mutation(api.billing.debit, { userId, meterId: 'credits', amount, externalId, hold: 7 * DAY })).ok).toBe(true)
  const release = (externalId: string, keep?: number) => t.mutation(api.billing.release, { userId, externalId, ...(keep === undefined ? {} : { keep }) })
  const settle = (externalId: string, finalAmount: number) => t.mutation(api.billing.finalize, { userId, externalId, finalAmount })
  const later = (ms = DAY) => vi.advanceTimersByTime(ms)

  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 1) })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test('lapse with the month they came from when the hold is released after the next one landed, at every renewal', async () => {
    await plan('m1')
    for (const month of ['m2', 'm3', 'm4']) {
      later()
      await hold(`job-${month}`, 1000)
      later()
      await plan(month)
      expect(await balance()).toBe(1000)
      later()
      await release(`job-${month}`)
      expect(await balance()).toBe(1000)
    }
  })

  test('lapse when the hold runs out by itself too', async () => {
    await plan('m1')
    later()
    await hold('job', 1000)
    later()
    await plan('m2')
    later(8 * DAY)
    // The next spend lets the lapsed hold go first.
    await hold('next', 100)
    expect(await balance()).toBe(900)
  })

  test('lapse when the subscription ended, or the pass, before the release', async () => {
    await t.mutation(api.ledger.grantCredits, { userId, meterId: 'credits', amount: 500, externalId: 'cycle:sub_1:pro:0', source: 'plan', rollover: false, paidBy: { subscriptionId: 'sub_1', since: 0 } })
    later()
    await hold('job-1', 500)
    await t.mutation(api.ledger.lapseSubscription, { provider: 'stripe', entityId: userId, subscriptionId: 'sub_1' })
    await release('job-1')
    expect(await balance()).toBe(0)

    // A pass's credits go with it even when they roll over.
    await t.mutation(api.ledger.grantCredits, { userId, meterId: 'credits', amount: 300, externalId: 'pass:gift_1:0', source: 'plan', rollover: true })
    later()
    await hold('job-2', 300)
    await t.mutation(api.ledger.lapsePass, { entityId: userId })
    await release('job-2')
    expect(await balance()).toBe(0)
  })

  test('pay for the work first when it settles, and only what it left of them lapses', async () => {
    await plan('m1')
    later()
    await hold('job', 800)
    later()
    await plan('m2')
    expect(await settle('job', 600)).toMatchObject({ settled: true, released: 0, balance: 1000, balanceBefore: 1000 })
    // The whole of the new month is there, and it alone lapses at the next.
    await pack('p1', 50)
    await hold('spend', 1000)
    await settle('spend', 1000)
    later()
    await plan('m3')
    expect(await balance()).toBe(1050)
  })

  test('give back what a pack covered of them, in one release or in two', async () => {
    await plan('m1', 100)
    await pack('p1', 50)
    later()
    await hold('job', 120)
    later()
    await plan('m2', 100)
    // What nobody held of the pack.
    expect(await balance()).toBe(130)
    await release('job', 110)
    expect(await balance()).toBe(140)
    await release('job')
    expect(await balance()).toBe(150)
    // The pack is whole through the next month too.
    later()
    await plan('m3', 100)
    expect(await balance()).toBe(150)
  })

  test('taken back by a refund of the new month, are not taken from the balance a second time', async () => {
    await plan('m1')
    later()
    await hold('job', 1000)
    later()
    await plan('m2')
    await hold('spend', 400)
    await settle('spend', 400)
    // The refund takes the 600 left, never what the lapsed hold holds.
    expect(await t.mutation(api.ledger.revokeGrant, { userId, externalId: 'm2' })).toBe(600)
    await release('job')
    expect(await balance()).toBe(0)
  })
})

describe('the meter mirror\'s records', () => {
  const records = api.records
  // convex-test runs a scheduled function on a real timer, so a run due now
  // could start between a spend and the count. With the timers held still, it
  // waits: the runs are counted, and none runs. Any function's handle serves.
  beforeEach(async () => {
    vi.useFakeTimers()
    // Each entity's row, and w1's customer at the provider.
    for (const userId of ['w1', 'w2']) await t.mutation(api.ledger.setPlanState, { userId, activeProductIds: [], benefits: [] })
    await t.run(ctx => ctx.db.insert('billingCustomers', { provider: 'polar', customerId: 'cus_1', entityId: 'w1', kind: 'workspace', createdAt: Date.now() }))
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  const runner = 'function://;pipeline:nextEffectAt'
  // A spend mirrored is one past its credits: the overage is the part the mirror sends.
  const spend = (externalId: string, userId = 'w1', amount = 2) =>
    t.mutation(api.billing.finalize, { userId, externalId, finalAmount: amount, spend: { meterId: 'credits', name: 'credits', amount, mirror: { provider: 'polar', runner } } })
  const mirrored = async (externalId: string, refused?: boolean) => {
    const ids = (await t.query(records.unmirroredUsage, { limit: 10 })).filter(row => row.externalId === externalId).map(row => row.id)
    await t.mutation(records.markMirrored, { ids: ids as never, ...(refused ? { refused } : {}) })
  }
  const waiting = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.state.kind === 'pending').length)

  test('queues a spend for the mirror under the entity\'s customer, one run waiting however many spends, and marks what the provider took', async () => {
    await spend('s1')
    await spend('s2')
    // A spend of an entity the provider does not know stays here alone.
    await spend('s3', 'w2')
    // A settle recorded twice queues it once.
    await spend('s1')
    expect(await waiting()).toBe(1)
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => [row.externalId, row.customerId, row.amount])).toEqual([['s1', 'cus_1', 2], ['s2', 'cus_1', 2]])
    await mirrored('s1')
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => row.externalId)).toEqual(['s2'])
    // The usage history reads every spend, mirrored or not.
    expect((await t.query(records.usageOf, { userId: 'w1', paginationOpts: { numItems: 10, cursor: null } })).page).toHaveLength(2)
    expect((await t.query(records.usageOf, { userId: 'w2', paginationOpts: { numItems: 10, cursor: null } })).page).toHaveLength(1)
  })

  test('marks the spend it is given, though another entity has one of the same id', async () => {
    // Two entities may name their spends alike: the first one's stays here, as the provider does not know it.
    await spend('strip:1', 'w2')
    await spend('strip:1')
    const [row, ...rest] = await t.query(records.unmirroredUsage, { limit: 10 })
    expect(rest).toEqual([])
    expect(row).toMatchObject({ entityId: 'w1', externalId: 'strip:1' })
    await t.mutation(records.markMirrored, { ids: [row!.id] as never })
    expect(await t.query(records.unmirroredUsage, { limit: 10 })).toEqual([])
  })

  test('counts the spends left pending or refused past a moment as the drift, with the oldest one\'s time', async () => {
    // A moment past every spend here: each transaction's clock may step a millisecond on from the test's.
    const later = Date.now() + 60_000
    // Nothing spent through the mirror yet: it has nothing to report on.
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 0, oldestAt: null, mirrored: false })
    await spend('s3', 'w2')
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 0, oldestAt: null, mirrored: false })
    await spend('s1')
    const at = (await t.query(records.unmirroredUsage, { limit: 1 }))[0]!.at
    await spend('s2')
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 2, oldestAt: at, mirrored: true })
    expect(await t.query(records.mirrorDrift, { before: at })).toEqual({ pending: 0, oldestAt: null, mirrored: true })
    // A3c: one the provider refused for good is out of the mirror's way, and still drift.
    await mirrored('s1', true)
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => row.externalId)).toEqual(['s2'])
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 2, oldestAt: at, mirrored: true })
    await mirrored('s2')
    expect(await t.query(records.mirrorDrift, { before: later })).toEqual({ pending: 1, oldestAt: at, mirrored: true })
  })

  test('mirrors only the overage of a spend: none of one its credits covered, and the units past them of one that went over', async () => {
    await t.mutation(api.ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 1000, externalId: 'studio:m1', source: 'plan', rollover: false })
    await spend('covered', 'w1', 500)
    await spend('over', 'w1', 520)
    expect((await t.query(records.unmirroredUsage, { limit: 10 })).map(row => [row.externalId, row.amount])).toEqual([['over', 20]])
    // The usage history keeps the whole spend of each.
    expect((await t.query(records.usageOf, { userId: 'w1', paginationOpts: { numItems: 10, cursor: null } })).page.map(row => row.amount).sort()).toEqual([500, 520])
  })
})

describe('a spend\'s overage, as the reservation counts it', () => {
  const cache = api.billing
  const ledger = api.ledger
  const reserve = (externalId: string, amount: number) => t.mutation(cache.debit, { userId: 'w1', meterId: 'credits', amount, externalId, allowOverage: true })
  const settle = (externalId: string, amount: number) => t.mutation(cache.finalize, { userId: 'w1', externalId, finalAmount: amount, spend: { meterId: 'credits', name: 'credits', amount } })
  const overages = () => t.run(async ctx => Object.fromEntries((await ctx.db.query('billingUsage').collect()).map(row => [row.externalId, row.overage ?? 0])))

  test('is what the balance lacked as it reserved, so two spends side by side count it once', async () => {
    await t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId: 'studio:m1', source: 'plan', rollover: false })
    await reserve('a', 400)
    await reserve('b', 120)
    await settle('a', 400)
    await settle('b', 120)
    expect(await overages()).toEqual({ a: 0, b: 20 })
  })

  test('takes what a settle under the reservation hands back off the overage first', async () => {
    await t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId: 'studio:m1', source: 'plan', rollover: false })
    await reserve('a', 530)
    await settle('a', 505)
    expect(await overages()).toEqual({ a: 5 })
  })
})

describe('a pack owned for good', () => {
  const { ledger, packs } = api
  const owned = (entityId: string) => t.query(packs.owned, { entityId })

  test('is given once per gift, to whoever claimed it first', async () => {
    expect(await t.mutation(packs.own, { entityId: 'w1', pack: 'lifetime', at: 1, giftId: 'gift_1' })).toBe('w1')
    expect(await t.mutation(packs.own, { entityId: 'w2', pack: 'lifetime', at: 2, giftId: 'gift_1' })).toBe('w1')
    expect([(await owned('w1')).length, await owned('w2')]).toEqual([1, []])
  })

  test('has a month of credits only while it is owned', async () => {
    await t.mutation(packs.own, { entityId: 'w1', pack: 'lifetime', at: 1, giftId: 'gift_1' })
    const { id } = (await owned('w1'))[0]!
    const month = (externalId: string) => t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId, source: 'plan', rollover: false, owned: id })
    expect((await month(`owned:${id}:1`)).granted).toBe(true)
    // Given back while the cycle read it as owned.
    await t.run(async ctx => ctx.db.patch('billingOwnedPacks', id as never, { endedAt: 2 }))
    expect((await month(`owned:${id}:2`)).granted).toBe(false)
    expect((await t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId: 'owned:none:1', source: 'plan', rollover: false, owned: 'none' })).granted).toBe(false)
  })
})

describe('a plan pass\'s credits and its end', () => {
  const gifts = api.gifts
  const ledger = api.ledger
  const DAY = 86_400_000
  const balance = async (userId: string) => (await t.query(api.billing.getByUser, { userId }))?.meters.find(meter => meter.meterId === 'credits')?.balance
  const reward = (rewardId: string, entityId: string, endsAt: number) =>
    t.mutation(gifts.startRewardPass, { rewardId, userId: 'u1', entityId, plan: 'pro', months: 1, productId: 'prod_pro', endsAt })
  const giftOf = async (rewardId: string) => (await t.run(async ctx => ctx.db.query('billingGifts').filter(q => q.eq(q.field('rewardId'), rewardId)).first()))!._id as string

  afterEach(() => {
    vi.useRealTimers()
  })

  test('lapse with the pass, rollover included, while a paid plan\'s rollover is kept', async () => {
    expect(await reward('r1', 'w1', Date.now() + 30 * DAY)).toBe(true)
    const giftId = await giftOf('r1')
    await t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 300, externalId: 'cycle:sub_1:pro:1', source: 'plan', rollover: true })
    await t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId: `pass:${giftId}:1`, source: 'plan', rollover: true })
    expect(await balance('w1')).toBe(800)
    await t.mutation(ledger.lapsePass, { entityId: 'w1', giftId })
    expect(await balance('w1')).toBe(300)
  })

  test('are granted for a month only while the pass runs: not once it ended, nor past its end date', async () => {
    vi.useFakeTimers()
    expect(await reward('r1', 'w1', Date.now() + 30 * DAY)).toBe(true)
    const giftId = await giftOf('r1')
    const month = (externalId: string) => t.mutation(ledger.grantCredits, { userId: 'w1', meterId: 'credits', amount: 500, externalId, source: 'plan', rollover: false, pass: giftId })
    expect((await month(`pass:${giftId}:1`)).granted).toBe(true)
    // Past its end date, before the sweep recorded it.
    vi.setSystemTime(Date.now() + 31 * DAY)
    expect((await month(`pass:${giftId}:2`)).granted).toBe(false)
    // Ended (a paid plan started) while the cycle read it as running.
    expect(await reward('r2', 'w2', Date.now() + 30 * DAY)).toBe(true)
    const other = await giftOf('r2')
    await t.mutation(gifts.notePass, { giftId: other as never, step: 'ended' })
    expect((await t.mutation(ledger.grantCredits, { userId: 'w2', meterId: 'credits', amount: 500, externalId: `pass:${other}:1`, source: 'plan', rollover: false, pass: other })).granted).toBe(false)
  })

  test('past its end date and not yet swept, holds no later pass back: a reward and a claim go through', async () => {
    vi.useFakeTimers()
    expect(await reward('r1', 'w1', Date.now() + 30 * DAY)).toBe(true)
    // Still running, it holds both back.
    expect(await reward('r2', 'w1', Date.now() + 60 * DAY)).toBe(false)
    vi.setSystemTime(Date.now() + 31 * DAY)
    expect(await t.query(gifts.activePass, { entityId: 'w1' })).toBeNull()
    expect(await reward('r2', 'w1', Date.now() + 30 * DAY)).toBe(true)
    // A claim's hold on the next gift, after the reward's end, unswept too.
    vi.setSystemTime(Date.now() + 31 * DAY)
    const gift = await t.mutation(gifts.create, { recipientEmail: 'delivered@resend.dev', purchaserUserId: 'u2', productIds: ['prod_pro'], plan: 'pro', months: 1 })
    await t.run(async ctx => ctx.db.patch('billingGifts', gift as never, { status: 'paid' }))
    expect(await t.mutation(gifts.reservePass, { giftId: gift as never, userId: 'u1', entityId: 'w1', until: Date.now() + 60_000, email: 'delivered@resend.dev', provider: 'polar' })).toBe('reserved')
  })
})
