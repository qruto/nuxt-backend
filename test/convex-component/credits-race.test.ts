/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest, type TestConvex } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { MAINTENANCE_TASKS } from '../../src/convex/components/backend/maintenance'

// The reserve → settle / release protocol of the entitlement cache, driven as
// the root app (see billing.test.ts). Invariant under test: cache = last
// provider state − active reservations, where a reservation is active until
// settled, released, or older than the pending-spend TTL.
let t: TestConvex<typeof schema>

/** Mirrors `PENDING_SPEND_TTL_MS` in the component (10 minutes). */
const PENDING_SPEND_TTL_MS = 10 * 60 * 1000
const USER = 'u1'
const METER = 'm1'

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

afterEach(() => {
  vi.restoreAllMocks()
  clockOffset = 0
})

/** Provider truth for one meter (what a sync / webhook refresh would write). */
function providerMeter(balance: number, consumedUnits = 0, creditedUnits = balance + consumedUnits) {
  return { meterId: METER, consumedUnits, creditedUnits, balance }
}

async function seed(balance: number) {
  await t.mutation(api.billing.upsert, {
    userId: USER, activeProductIds: [], benefits: [], meters: [providerMeter(balance)],
  })
}

async function refresh(...meters: Array<ReturnType<typeof providerMeter>>) {
  await t.mutation(api.billing.upsert, { userId: USER, activeProductIds: [], benefits: [], meters })
}

const debit = (externalId: string, amount = 1) =>
  t.mutation(api.billing.debit, { userId: USER, meterId: METER, amount, externalId })

async function meter(meterId = METER) {
  const row = await t.query(api.billing.getByUser, { userId: USER })
  return row?.meters.find(entry => entry.meterId === meterId)
}

/** The raw reservation list — not part of the public read model. */
async function pendingIds(): Promise<string[]> {
  return t.run(async (ctx) => {
    const row = await ctx.db
      .query('billingEntitlements')
      .withIndex('userId', q => q.eq('userId', USER))
      .unique()
    return (row?.pendingSpends ?? []).map(entry => entry.externalId)
  })
}

/**
 * Move the component's clock forward (it reads `Date.now()` on every touch).
 * Cumulative within a test; reset with the mocks in `afterEach`.
 */
const realNow = Date.now
let clockOffset = 0
function advanceClock(ms: number) {
  clockOffset += ms
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset)
}

describe('concurrent reservations against balance for one spend', () => {
  test('exactly one of two simultaneous debits wins; the loser sees the decremented balance', async () => {
    await seed(1)

    const [a, b] = await Promise.all([debit('spend-a'), debit('spend-b')])

    const winners = [a, b].filter(result => result.ok)
    const losers = [a, b].filter(result => !result.ok)
    expect(winners).toHaveLength(1)
    expect(winners[0]).toStrictEqual({ ok: true, balance: 0 })
    expect(losers).toStrictEqual([{ ok: false, balance: 0, reason: 'insufficient' }])
    expect(await meter()).toMatchObject({ balance: 0, consumedUnits: 1 })
    // Exactly one reservation is held — the winner's.
    const winnerId = a.ok ? 'spend-a' : 'spend-b'
    expect(await pendingIds()).toStrictEqual([winnerId])
  })

  test('a burst of spends never over-commits the balance', async () => {
    await seed(3)

    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => debit(`burst-${i}`)))

    expect(results.filter(result => result.ok)).toHaveLength(3)
    expect(await meter()).toMatchObject({ balance: 0, consumedUnits: 3 })
    expect(await pendingIds()).toHaveLength(3)
  })
})

describe('settle / release are idempotent per externalId', () => {
  test('settle drops the reservation once; repeats and unknown ids are no-ops', async () => {
    await seed(2)
    await debit('s1')

    await t.mutation(api.billing.finalize, { userId: USER, externalId: 's1' })
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 's1' })
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'never-reserved' })

    expect(await meter()).toMatchObject({ balance: 1, consumedUnits: 1 })
    expect(await pendingIds()).toStrictEqual([])
    // A settled id cannot be released back — the spend is final.
    await t.mutation(api.billing.release, { userId: USER, externalId: 's1' })
    expect(await meter()).toMatchObject({ balance: 1, consumedUnits: 1 })
  })

  test('release re-credits exactly once; repeats and unknown ids are no-ops', async () => {
    await seed(2)
    await debit('r1')
    expect(await meter()).toMatchObject({ balance: 1, consumedUnits: 1 })

    await t.mutation(api.billing.release, { userId: USER, externalId: 'r1' })
    await t.mutation(api.billing.release, { userId: USER, externalId: 'r1' })
    await t.mutation(api.billing.release, { userId: USER, externalId: 'never-reserved' })

    expect(await meter()).toMatchObject({ balance: 2, consumedUnits: 0 })
    expect(await pendingIds()).toStrictEqual([])
  })

  test('settle and release only touch their own reservation', async () => {
    await seed(4)
    await debit('keep')
    await debit('settle-me')
    await debit('release-me')

    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'settle-me' })
    await t.mutation(api.billing.release, { userId: USER, externalId: 'release-me' })

    expect(await meter()).toMatchObject({ balance: 2, consumedUnits: 2 })
    expect(await pendingIds()).toStrictEqual(['keep'])
  })

  test('both are safe for a user that has never synced', async () => {
    expect(await t.mutation(api.billing.finalize, { userId: 'nobody', externalId: 'x' })).toMatchObject({ settled: false })
    expect(await t.mutation(api.billing.release, { userId: 'nobody', externalId: 'x' })).toBeNull()
  })
})

describe('upsert re-subtracts active reservations (cache = provider − reservations)', () => {
  test('a provider refresh landing mid-spend does not resurrect reserved balance', async () => {
    await seed(5)
    await debit('inflight', 2)

    // Pre-spend provider truth arrives (e.g. a webhook-driven refresh).
    await refresh(providerMeter(5))

    expect(await meter()).toMatchObject({ balance: 3, consumedUnits: 2 })
    expect(await pendingIds()).toStrictEqual(['inflight'])
  })

  test('after settle the provider state stands as-is; after release it is restored', async () => {
    await seed(5)
    await debit('a', 2)
    await debit('b', 1)

    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'a' })
    // Provider ingested spend `a` (consumed 2, balance 3) but not yet `b`.
    await refresh(providerMeter(3, 2))
    expect(await meter()).toMatchObject({ balance: 2, consumedUnits: 3 })

    await t.mutation(api.billing.release, { userId: USER, externalId: 'b' })
    await refresh(providerMeter(3, 2))
    expect(await meter()).toMatchObject({ balance: 3, consumedUnits: 2 })
    expect(await pendingIds()).toStrictEqual([])
  })

  test('reservations are applied per meter; other meters pass through untouched', async () => {
    await refresh(providerMeter(5), { meterId: 'm2', consumedUnits: 0, creditedUnits: 7, balance: 7 })
    await debit('only-m1', 3)

    await refresh(providerMeter(5), { meterId: 'm2', consumedUnits: 0, creditedUnits: 7, balance: 7 })

    expect(await meter()).toMatchObject({ balance: 2, consumedUnits: 3 })
    expect(await meter('m2')).toMatchObject({ balance: 7, consumedUnits: 0 })
  })
})

describe('pending-spend TTL', () => {
  test('reservations older than the TTL are pruned on the next touch (a crashed flow self-heals)', async () => {
    await seed(5)
    await debit('stale', 2)
    expect(await meter()).toMatchObject({ balance: 3 })

    advanceClock(PENDING_SPEND_TTL_MS + 1000)

    // The stale reservation no longer holds balance back from provider truth…
    await refresh(providerMeter(5))
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 0 })
    expect(await pendingIds()).toStrictEqual([])
    // …and can neither be released nor settled — nothing is left to undo.
    await t.mutation(api.billing.release, { userId: USER, externalId: 'stale' })
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 0 })
  })

  test('only entries past the TTL are dropped; fresh reservations survive the prune', async () => {
    await seed(5)
    await debit('old', 1)

    advanceClock(PENDING_SPEND_TTL_MS - 1000)
    await debit('fresh', 1)
    // Within the TTL both still count.
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'unrelated' })
    expect(await pendingIds()).toStrictEqual(['old', 'fresh'])

    // `old` is now past the TTL; `fresh` is two seconds old.
    advanceClock(2000)
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'unrelated' })
    expect(await pendingIds()).toStrictEqual(['fresh'])
  })

  test('an expired reservation id can be reserved again: its first hold went back, so it takes the credits once', async () => {
    await seed(3)
    expect(await debit('same', 1)).toStrictEqual({ ok: true, balance: 2 })
    // Within the TTL the same id is idempotent — no second decrement.
    expect(await debit('same', 1)).toStrictEqual({ ok: true, balance: 2 })

    advanceClock(PENDING_SPEND_TTL_MS + 1000)
    expect(await debit('same', 1)).toStrictEqual({ ok: true, balance: 2 })
    expect(await pendingIds()).toStrictEqual(['same'])
  })
})

describe('settling at the actual amount (an estimate reserves, the run finalizes)', () => {
  test('releases the difference between what was reserved and what was spent', async () => {
    await seed(10)
    await debit('estimate', 5)
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 5 })

    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'estimate', finalAmount: 2 })

    // 5 reserved, 2 spent, 3 back.
    expect(await meter()).toMatchObject({ balance: 8, consumedUnits: 2 })
    expect(await pendingIds()).toStrictEqual([])
  })

  test('reports what it released, where the balance landed, and where it started', async () => {
    await seed(10)
    await debit('reported', 5)

    const outcome = await t.mutation(api.billing.finalize, { userId: USER, externalId: 'reported', finalAmount: 2 })

    expect(outcome).toStrictEqual({ settled: true, released: 3, balance: 8, balanceBefore: 10 })
    // `balanceBefore - balance` is exactly what the spend consumed.
    expect(outcome.balanceBefore - outcome.balance).toBe(2)
  })

  test('the reservation is the ceiling: a larger final amount cannot debit again', async () => {
    await seed(10)
    await debit('over', 5)

    const outcome = await t.mutation(api.billing.finalize, { userId: USER, externalId: 'over', finalAmount: 9 })

    expect(outcome).toMatchObject({ settled: true, released: 0, balance: 5 })
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 5 })
  })

  test('a zero final amount gives the whole reservation back', async () => {
    await seed(10)
    await debit('free', 4)

    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'free', finalAmount: 0 }))
      .toMatchObject({ settled: true, released: 4, balance: 10 })
    expect(await meter()).toMatchObject({ balance: 10, consumedUnits: 0 })
  })

  test('a negative final amount is refused, not read as zero — the reservation stays held', async () => {
    await seed(10)
    await debit('negative', 4)

    await expect(t.mutation(api.billing.finalize, { userId: USER, externalId: 'negative', finalAmount: -3 }))
      .rejects.toThrow(/`finalAmount` must be a finite number of zero or more/)
    expect(await meter()).toMatchObject({ balance: 6, consumedUnits: 4 })
    expect(await pendingIds()).toStrictEqual(['negative'])
  })

  test('without a final amount it settles the full reservation, as settle always did', async () => {
    await seed(10)
    await debit('whole', 4)

    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'whole' }))
      .toMatchObject({ settled: true, released: 0, balance: 6, balanceBefore: 10 })
  })

  test('nothing to settle is not an error — it reports that it did nothing', async () => {
    await seed(10)
    await debit('gone', 4)
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'gone' })

    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'gone', finalAmount: 1 }))
      .toStrictEqual({ settled: false, released: 0, balance: 0, balanceBefore: 0 })
    expect(await t.mutation(api.billing.finalize, { userId: 'nobody', externalId: 'gone' }))
      .toStrictEqual({ settled: false, released: 0, balance: 0, balanceBefore: 0 })
    // The settled spend stands.
    expect(await meter()).toMatchObject({ balance: 6, consumedUnits: 4 })
  })
})

describe('the scheduled auto-release of an abandoned reservation', () => {
  test('settling hands back the job id so the caller can cancel the timer', async () => {
    await seed(5)
    await debit('stream', 2)

    await t.mutation(api.billing.attachReleaseJob, { userId: USER, externalId: 'stream', jobId: 'job_1' })

    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'stream', finalAmount: 1 }))
      .toStrictEqual({ settled: true, released: 1, balance: 4, balanceBefore: 5, releaseJobId: 'job_1' })
  })

  test('attaching to a reservation that is already gone changes nothing', async () => {
    await seed(5)
    await debit('done', 2)
    await t.mutation(api.billing.finalize, { userId: USER, externalId: 'done' })

    expect(await t.mutation(api.billing.attachReleaseJob, { userId: USER, externalId: 'done', jobId: 'job_2' })).toBeNull()
    expect(await t.mutation(api.billing.attachReleaseJob, { userId: 'nobody', externalId: 'x', jobId: 'job_3' })).toBeNull()
    expect(await pendingIds()).toStrictEqual([])
  })

  test('the timer firing on an abandoned reservation re-credits it exactly once', async () => {
    await seed(5)
    await debit('abandoned', 2)
    await t.mutation(api.billing.attachReleaseJob, { userId: USER, externalId: 'abandoned', jobId: 'job_4' })

    // What the scheduled job runs.
    await t.mutation(api.billing.release, { userId: USER, externalId: 'abandoned' })

    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 0 })
    // And a late settle that names no spend finds nothing left to unwind.
    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'abandoned', finalAmount: 2 }))
      .toMatchObject({ settled: false, released: 0 })
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 0 })
  })
})

describe('deliberate overage (a meter with nothing prepaid behind it)', () => {
  test('allowOverage debits past zero; the same spend is refused without it', async () => {
    await seed(1)

    expect(await debit('refused', 3)).toStrictEqual({ ok: false, balance: 1, reason: 'insufficient' })
    expect(await t.mutation(api.billing.debit, {
      userId: USER, meterId: METER, amount: 3, externalId: 'allowed', allowOverage: true,
    })).toStrictEqual({ ok: true, balance: -2 })
    expect(await meter()).toMatchObject({ balance: -2, consumedUnits: 3 })
  })

  test('an overage spend settles and finalizes like any other', async () => {
    await refresh({ meterId: METER, consumedUnits: 0, creditedUnits: 0, balance: 0 })

    await t.mutation(api.billing.debit, {
      userId: USER, meterId: METER, amount: 4, externalId: 'pay-as-you-go', allowOverage: true,
    })
    const outcome = await t.mutation(api.billing.finalize, {
      userId: USER, externalId: 'pay-as-you-go', finalAmount: 3, spend: { meterId: METER, name: 'credits', amount: 3 },
    })

    expect(outcome).toStrictEqual({ settled: true, released: 1, balance: -3, balanceBefore: 0 })
    // All of it past the balance: the overage the meter mirror sends.
    expect(await t.run(ctx => ctx.db.query('billingUsage').collect())).toMatchObject([{ amount: 3, overage: 3 }])
    // consumed − credited is the overage the provider invoices.
    expect(await meter()).toMatchObject({ balance: -3, consumedUnits: 3, creditedUnits: 0 })
  })
})

describe('cycle + rollover ride along with the meter', () => {
  const CYCLE = { cycleStart: 1_700_000_000_000, cycleEnd: 1_702_592_000_000, rollover: false }

  test('a sync stores them and reads them back for the credits UI', async () => {
    await refresh({ ...providerMeter(20), ...CYCLE })

    expect(await meter()).toStrictEqual({ ...providerMeter(20), ...CYCLE })
  })

  test('they survive a spend, and provider truth replaces them (a pack has no cycle)', async () => {
    await refresh({ ...providerMeter(20), ...CYCLE })
    await debit('mid-cycle', 5)
    expect(await meter()).toMatchObject({ balance: 15, cycleEnd: CYCLE.cycleEnd, rollover: false })

    // The next sync is the truth: a meter that lost its subscription loses its cycle.
    await refresh(providerMeter(20))
    expect(await meter()).toMatchObject({ balance: 15, consumedUnits: 5 })
    expect(await meter()).not.toHaveProperty('cycleEnd')
  })
})

describe('a metered stream\'s request is claimed by one dispatch', () => {
  const request = { name: 'answer', entityId: USER, userId: USER, args: '{}', meterId: METER, cost: 5, externalId: 'stream-1' }
  let streamId: string
  const status = async () => (await t.query(api.ai.getByStream, { streamId }))?.status
  const text = async () => (await t.query(api.ai.readStream, { streamId })).status

  beforeEach(async () => {
    await seed(100)
    await debit('stream-1', 5)
    streamId = await t.mutation(api.ai.createRequest, request)
  })

  test('its timer gives the credits back while nobody opened it, and it can\'t be opened then', async () => {
    await t.mutation(internal.ai.expireRequest, { streamId })
    expect(await meter()).toMatchObject({ balance: 100 })
    expect(await status()).toBe('released')
    expect(await text()).toBe('timeout')
    expect(await t.mutation(api.ai.claimRequest, { streamId })).toBe('taken')
  })

  test('its credits stay held for the whole run once it is opened, however late', async () => {
    advanceClock(9 * 60 * 1000)
    expect(await t.mutation(api.ai.claimRequest, { streamId })).toBe('claimed')
    advanceClock(9 * 60 * 1000)
    expect(await pendingIds()).toStrictEqual(['stream-1'])
    await debit('another', 1)
    expect(await meter()).toMatchObject({ balance: 94 })
    // A run that died gives them back.
    advanceClock(60 * 1000)
    await debit('later', 1)
    expect(await pendingIds()).not.toContain('stream-1')
  })

  test('one whose hold lapsed expires, and one that holds nothing never does', async () => {
    const free = await t.mutation(api.ai.createRequest, { ...request, meterId: undefined, externalId: 'free-1' })
    advanceClock(PENDING_SPEND_TTL_MS)
    expect(await t.mutation(api.ai.claimRequest, { streamId })).toBe('expired')
    expect(await status()).toBe('released')
    expect(await text()).toBe('timeout')
    expect(await t.mutation(api.ai.claimRequest, { streamId: free })).toBe('claimed')
  })

  test('the first claim wins, every other loses, and the run still settles', async () => {
    const claims = await Promise.all([1, 2, 3].map(() => t.mutation(api.ai.claimRequest, { streamId })))
    expect(claims.sort()).toEqual(['claimed', 'taken', 'taken'])
    expect(await status()).toBe('streaming')
    expect(await t.mutation(api.ai.claimRequest, { streamId: 'unknown' })).toBe('taken')
    await t.mutation(api.ai.finishRequest, { streamId, credits: 'settled', text: 'done' })
    expect(await status()).toBe('settled')
    // A finished request is claimed by no one.
    expect(await t.mutation(api.ai.claimRequest, { streamId })).toBe('taken')
  })
})

describe('a long hold settled at what a job made (a queued job charged by output)', () => {
  const HOUR = 60 * 60 * 1000

  test('outlives the pending-spend TTL, settles below what it held, and gives the rest back once', async () => {
    await seed(100)
    await t.mutation(api.billing.debit, { userId: USER, meterId: METER, amount: 30, externalId: 'job-1', hold: 7 * 24 * HOUR })
    // An hour in line and at work: far past the TTL a plain reservation lives.
    advanceClock(HOUR)
    expect(await pendingIds()).toStrictEqual(['job-1'])
    // A debit again under the same id, as the job's first step takes its hold again, holds nothing twice.
    await t.mutation(api.billing.debit, { userId: USER, meterId: METER, amount: 30, externalId: 'job-1', hold: 7 * 24 * HOUR })
    expect(await meter()).toMatchObject({ balance: 70 })

    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'job-1', finalAmount: 10 }))
      .toMatchObject({ settled: true, released: 20, balance: 90 })
    // A charge run again finds nothing left to close.
    expect(await t.mutation(api.billing.finalize, { userId: USER, externalId: 'job-1', finalAmount: 10 }))
      .toMatchObject({ settled: false })
    expect(await meter()).toMatchObject({ balance: 90, consumedUnits: 10 })
  })
})

// A run that died between its reserve and its settle kept the person's
// credits for good: the hold was dropped on the next touch, its debit not.
describe('a hold whose run crashed', () => {
  const spendOf = (amount: number) => ({ meterId: METER, name: 'credits', amount })
  const settle = (externalId: string, amount: number) => t.mutation(api.billing.finalize, { userId: USER, externalId, finalAmount: amount, spend: spendOf(amount) })
  const usage = () => t.run(async ctx => (await ctx.db.query('billingUsage').collect()).map(({ externalId, amount, overage }) => ({ externalId, amount, ...(overage ? { overage } : {}) })))
  // The hourly maintenance's task.
  const sweep = () => t.run(ctx => MAINTENANCE_TASKS.creditHolds(ctx as never, Date.now()))

  test('gives its credits back with the next spend, or at the sweep when nothing touches the balance', async () => {
    await seed(5)
    await debit('crashed', 3)
    expect(await sweep()).toStrictEqual({ pruned: 0, done: true })
    advanceClock(PENDING_SPEND_TTL_MS + 1000)

    // All five are there again for a spend of four.
    expect(await debit('next', 4)).toStrictEqual({ ok: true, balance: 1 })
    expect(await pendingIds()).toStrictEqual(['next'])

    advanceClock(PENDING_SPEND_TTL_MS + 1000)
    expect(await sweep()).toStrictEqual({ pruned: 1, done: true })
    expect(await meter()).toMatchObject({ balance: 5, consumedUnits: 0 })
    // Given back once: another pass finds nothing.
    expect(await sweep()).toStrictEqual({ pruned: 0, done: true })
    expect(await meter()).toMatchObject({ balance: 5 })
  })

  test('charges a run that settles after all once, however often it settles', async () => {
    await seed(5)
    await debit('late', 3)
    advanceClock(PENDING_SPEND_TTL_MS + 1000)
    await sweep()
    expect(await meter()).toMatchObject({ balance: 5 })

    expect(await settle('late', 2)).toStrictEqual({ settled: true, released: 0, balance: 3, balanceBefore: 5 })
    expect(await settle('late', 2)).toMatchObject({ settled: false })
    expect(await meter()).toMatchObject({ balance: 3, consumedUnits: 2 })
    expect(await usage()).toStrictEqual([{ externalId: 'late', amount: 2 }])
    await sweep()
    expect(await meter()).toMatchObject({ balance: 3 })
  })

  test('charges a late settle past a balance spent meanwhile, the shortfall as its overage', async () => {
    await seed(5)
    await debit('late', 3)
    advanceClock(PENDING_SPEND_TTL_MS + 1000)
    await debit('other', 4)

    expect(await settle('late', 3)).toMatchObject({ settled: true, balance: -2, balanceBefore: 1 })
    expect(await usage()).toStrictEqual([{ externalId: 'late', amount: 3, overage: 2 }])
  })

  test('comes to the same balance when its settle and the sweep land at the same moment', async () => {
    for (const first of ['settle', 'sweep']) {
      const id = `race-${first}`
      await seed(5)
      await debit(id, 3)
      advanceClock(PENDING_SPEND_TTL_MS + 1000)
      const both = [() => settle(id, 2), sweep]
      if (first === 'sweep') both.reverse()
      await Promise.all(both.map(run => run()))
      expect(await meter(), first).toMatchObject({ balance: 3, consumedUnits: 2 })
      expect(await pendingIds(), first).toStrictEqual([])
    }
  })

  test('takes nothing twice when a run that died after its settle is tried again', async () => {
    await seed(5)
    await debit('job', 3)
    await settle('job', 3)
    // The step runs again from its start: reserve, then settle.
    expect(await debit('job', 3)).toStrictEqual({ ok: true, balance: 2 })
    expect(await settle('job', 3)).toMatchObject({ settled: false })
    expect(await meter()).toMatchObject({ balance: 2, consumedUnits: 3 })
    expect(await pendingIds()).toStrictEqual([])
  })

  test('stays held while its run goes on: a job that starts renews a hold near its end', async () => {
    const DAY = 24 * 60 * 60 * 1000
    const hold = (externalId: string) => t.mutation(api.billing.debit, { userId: USER, meterId: METER, amount: 3, externalId, hold: 7 * DAY })
    await seed(5)
    await hold('job')
    advanceClock(7 * DAY - 60_000)
    expect(await hold('job')).toStrictEqual({ ok: true, balance: 2 })
    advanceClock(DAY)
    await sweep()
    expect(await pendingIds()).toStrictEqual(['job'])
    expect(await meter()).toMatchObject({ balance: 2 })
  })

  test('brings nothing back for an entity whose data was erased', async () => {
    await seed(5)
    await debit('gone', 3)
    await t.mutation(api.billing.deleteByUser, { userId: USER })
    expect(await settle('gone', 3)).toMatchObject({ settled: false })
    expect(await usage()).toStrictEqual([])
  })
})
