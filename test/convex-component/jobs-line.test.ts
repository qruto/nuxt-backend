/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { getDocumentSize } from 'convex/values'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api } from '#hub/component-api'

// The queue's rows on their own, as the component keeps them: the line a
// pick reads past one owner's backlog, and a job's charge as it lands
// around a failure and an administrator's retry. The app's half runs end
// to end in jobs.test.ts.

const MINUTE = 60_000
const NOW = Date.UTC(2026, 9, 27, 15)
const POLICY = { concurrency: 4, perOwner: 1, stallAfter: 10 * MINUTE, tiers: [] }

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  vi.setSystemTime(NOW)
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A job row of `owner`, as `join` writes it, with the fields given. */
function job(owner: string, score: number, fields: Record<string, unknown> = {}) {
  return { kind: 'strips:render', args: {}, owner, status: 'queued' as const, rank: 0, score, joinedAt: score, cost: 1, budgetCounted: 0, charged: false, refunded: false, attempts: 0, retries: 0, ...fields }
}

describe('the line', () => {
  test('one owner\'s backlog past the scan never hides another owner\'s job from the pick or its place in line', async () => {
    const other = await t.run(async (ctx) => {
      for (let index = 0; index < 2100; index++) await ctx.db.insert('jobs', job('workspace-busy', NOW - 100_000 + index))
      return await ctx.db.insert('jobs', job('workspace-quiet', NOW))
    })
    const { started } = await t.mutation(api.jobs.pick, { policy: POLICY, pausedAi: false })
    expect(started.map(entry => entry.jobId)).toContain(other)
    expect(started).toHaveLength(2)
  })

  test('a long line of lower tiers never hides a job from the slots kept for its tier', async () => {
    const tiers = [{ name: 'studio', feature: 'studio', dedicated: 1 }, { name: 'free' }]
    const studio = await t.run(async (ctx) => {
      await ctx.db.insert('jobs', job('workspace-running', NOW - 200_000, { rank: 1, tier: 'free', status: 'running', startedAt: NOW, leaseUntil: NOW + MINUTE }))
      for (let index = 0; index < 450; index++) await ctx.db.insert('jobs', job(`workspace-free-${index}`, NOW - 100_000 + index, { rank: 1, tier: 'free' }))
      return await ctx.db.insert('jobs', job('workspace-studio', NOW, { tier: 'studio' }))
    })
    const { started } = await t.mutation(api.jobs.pick, { policy: { ...POLICY, concurrency: 2, tiers }, pausedAi: false })
    expect(started.map(entry => entry.jobId)).toEqual([studio])
  })

  test('a plan that gives no tier is kept after the list of tiers got shorter while a job waits', async () => {
    const waiting = await t.run(ctx => ctx.db.insert('jobs', job('workspace-1', NOW, { rank: 2 })))
    const tiers = [{ name: 'studio', feature: 'studio' }]
    await t.mutation(api.jobs.pick, { policy: { ...POLICY, tiers }, pausedAi: true })
    await t.mutation(api.billing.upsert, { userId: 'workspace-1', activeProductIds: ['plan-basic'], benefits: [], meters: [] })
    expect(await t.query(api.billing.getByUser, { userId: 'workspace-1' })).toMatchObject({ activeProductIds: ['plan-basic'] })
    const row = await t.run(ctx => ctx.db.get('jobs', waiting))
    expect(row).toMatchObject({ rank: 1, score: NOW })
    expect(row).not.toHaveProperty('tier')
  })

  test('everyone who waits reads their place from what the last pick kept, never the line itself', async () => {
    const [first, held, next] = await t.run(async ctx => Promise.all([
      ctx.db.insert('jobs', job('workspace-1', NOW, { args: { idea: 'x'.repeat(10_000) } })),
      ctx.db.insert('jobs', job('workspace-1', NOW + 1)),
      ctx.db.insert('jobs', job('workspace-2', NOW + 2)),
    ]))
    const standing = (jobId: string) => t.query(api.jobs.standing, { jobId, policy: { ...POLICY, concurrency: 1 }, pausedAi: false, now: NOW })
    await t.mutation(api.jobs.pick, { policy: { ...POLICY, concurrency: 1 }, pausedAi: false })
    expect(await t.run(ctx => ctx.db.get('jobs', first!))).toMatchObject({ status: 'running' })
    expect(await standing(held!)).toEqual({ waitingOn: 'owner', position: null })
    expect(await standing(next!)).toEqual({ waitingOn: 'line', position: 2 })
    // One row of ids and times serves every viewer: no job's arguments in it, nor whose it is.
    const kept = await t.run(ctx => ctx.db.query('jobStarts').collect())
    expect(kept).toEqual([expect.objectContaining({ starts: [{ jobId: held, held: true }, { jobId: next }] })])
    // One that joined since has no place until the pick its joining runs.
    const late = await t.run(ctx => ctx.db.insert('jobs', job('workspace-3', NOW + 3)))
    expect(await standing(late)).toEqual({ waitingOn: 'line', position: null })
    await t.mutation(api.jobs.pick, { policy: { ...POLICY, concurrency: 1 }, pausedAi: false })
    expect(await standing(late)).toEqual({ waitingOn: 'line', position: 3 })
  })
})

// Jobs queued before their arguments had a limit: each up to a document's
// whole size, in a transaction that reads and writes 16 MiB at most.
describe('a line of large jobs', () => {
  const KIB = 1024
  /** The arguments of a large job, as an earlier version let it join. */
  const LARGE = { document: 'x'.repeat(980 * KIB) }
  /** The largest arguments a job joins with now. */
  const FULL = { document: 'x'.repeat(64 * KIB - 20) }

  beforeEach(() => {
    t = convexTest({ schema, modules: component.modules, transactionLimits: true })
    resendComponent.register(t, 'resend')
  })

  /** Rows of jobs, a few to a transaction, as they would have joined. */
  async function seed(rows: Array<ReturnType<typeof job>>) {
    const ids: string[] = []
    for (let from = 0; from < rows.length; from += 8) {
      ids.push(...await t.run(ctx => Promise.all(rows.slice(from, from + 8).map(row => ctx.db.insert('jobs', row)))))
    }
    return ids
  }

  /** A pick, and the ones it asks for after it, as the app's queue runs them: every job they started. */
  async function pickAll(policy: typeof POLICY) {
    const all: Array<{ jobId: string, args: unknown }> = []
    for (let picks = 0; picks < 50; picks++) {
      const { started, more } = await t.mutation(api.jobs.pick, { policy, pausedAi: false })
      all.push(...started)
      if (!more) return all
    }
    throw new Error('The picks never came to an end.')
  }

  test('one owner\'s large jobs never keep another owner\'s job from starting', async () => {
    const mine = await seed(Array.from({ length: 24 }, (_, index) => job('workspace-busy', NOW + index, { args: LARGE })))
    const [other] = await seed([job('workspace-quiet', NOW + 100)])
    const started = await pickAll(POLICY)
    expect(started.map(entry => entry.jobId)).toEqual([mine[0], other])
    // What runs still gets every byte it was queued with.
    expect(started[0]!.args).toEqual(LARGE)
  })

  test('large jobs of many owners who may start no more hide nobody behind them', async () => {
    const owners = Array.from({ length: 16 }, (_, index) => `workspace-${String(index).padStart(2, '0')}`)
    await seed(owners.map(owner => job(owner, NOW, { status: 'running', startedAt: NOW, leaseUntil: NOW + 10 * MINUTE })))
    await seed(owners.flatMap(owner => [job(owner, NOW + 1, { args: LARGE }), job(owner, NOW + 2, { args: LARGE })]))
    const [other] = await seed([job('workspace-99', NOW + 100)])
    expect((await pickAll({ ...POLICY, concurrency: 18 })).map(entry => entry.jobId)).toEqual([other])
  })

  test('jobs as large as may join take nothing from the pick: every free slot is filled, past owners who may start no more', async () => {
    const busy = Array.from({ length: 10 }, (_, index) => `workspace-0${index}`)
    await seed(busy.map(owner => job(owner, NOW, { args: FULL, status: 'running', startedAt: NOW, leaseUntil: NOW + 10 * MINUTE })))
    await seed(busy.flatMap(owner => Array.from({ length: 10 }, (_, index) => job(owner, NOW + index, { args: FULL }))))
    const others = await seed(Array.from({ length: 10 }, (_, index) => job(`workspace-1${index}`, NOW + 100 + index, { args: FULL })))
    const started = await pickAll({ ...POLICY, concurrency: 20 })
    expect(started.map(entry => entry.jobId).toSorted()).toEqual(others.toSorted())
  })

  test('large jobs run one at a time, and take no slot from the jobs behind them', async () => {
    const ids = await seed(Array.from({ length: 6 }, (_, index) => job(`workspace-${index}`, NOW + index, { args: LARGE })))
    const policy = { ...POLICY, concurrency: 2 }
    const small = await seed([job('workspace-8', NOW + 100), job('workspace-9', NOW + 101)])
    const pick = async () => (await pickAll(policy)).map(entry => entry.jobId)
    // One slot for a large job, one for the first small one.
    expect(await pick()).toEqual([ids[0], small[0]])
    await t.mutation(api.jobs.finish, { jobId: small[0]!, outcome: 'done' })
    expect(await pick()).toEqual([small[1]])
    await t.mutation(api.jobs.finish, { jobId: ids[0]!, outcome: 'done' })
    expect(await pick()).toEqual([ids[1]])
  })

  test('a job whose row has no room left to be marked running still leaves the line, with its arguments handed on', async () => {
    const bare = getDocumentSize(job('workspace-1', NOW, { args: { document: '' } }))
    const args = { document: 'x'.repeat(1024 * KIB - bare) }
    const [full] = await seed([job('workspace-1', NOW, { args })])
    const [other] = await seed([job('workspace-2', NOW + 1)])
    const { started } = await t.mutation(api.jobs.pick, { policy: POLICY, pausedAi: false })
    expect(started.map(entry => entry.jobId)).toEqual([full, other])
    expect(started[0]!.args).toEqual(args)
    expect(await t.mutation(api.jobs.finish, { jobId: full!, outcome: 'failed', error: { code: 'job_failed' } })).toMatchObject({ status: 'failed', deadLetter: true })
  })

  test('a plan that changes, the admin\'s Queue tab and a claim at sign-up read past them', async () => {
    const TIERED = { ...POLICY, tiers: [{ name: 'priority', feature: 'priority_queue', headStart: 10 * MINUTE }, { name: 'standard' }], plans: [{ productId: 'pro', features: ['priority_queue'] }] }
    const ids = await seed(Array.from({ length: 20 }, (_, index) => job('user-1', NOW + index, { args: LARGE, rank: 1, tier: 'standard', userId: 'user-1' })))
    await seed(Array.from({ length: 20 }, (_, index) => job('guest:visitor-1', NOW + index, { args: LARGE, rank: 2, visitor: 'visitor-1' })))
    // The pick keeps the tiers a plan change reads.
    await t.mutation(api.jobs.pick, { policy: { ...TIERED, concurrency: 0 }, pausedAi: true })
    await t.mutation(api.ledger.setPlanState, { userId: 'user-1', activeProductIds: ['pro'], benefits: [{ id: 'b1', benefitId: 'b1', type: 'feature_flag', metadata: { key: 'priority_queue' } }] })
    expect(await t.run(async ctx => (await ctx.db.get('jobs', ids[0] as never))?.tier)).toBe('priority')
    expect((await t.query(api.jobs.overview, { policy: TIERED, models: [] })).waiting).toBeGreaterThan(0)
    expect((await t.query(api.jobs.list, { paginationOpts: { numItems: 50, cursor: null } })).page.length).toBeGreaterThan(0)
    expect(await t.query(api.jobs.visitorJobs, { visitor: 'visitor-1' })).toBeGreaterThan(0)
    expect(await t.mutation(api.jobs.claimVisitor, { visitor: 'visitor-1', userId: 'user-2' })).toBeGreaterThan(0)
    expect((await t.mutation(api.jobs.moveClaimed, { userId: 'user-2', owner: 'user-2' })).length).toBeGreaterThan(0)
  })

  test('an erasure takes every one of them with the account, and its name off those of a workspace that stays', async () => {
    const gone = await seed(Array.from({ length: 20 }, (_, index) => job('user-1', NOW + index, { args: LARGE, userId: 'user-1' })))
    const kept = await seed(Array.from({ length: 20 }, (_, index) => job('workspace-stays', NOW + index, { args: LARGE, userId: 'user-1' })))
    await t.mutation(api.account.forget, { userId: 'user-1' })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // A few at a time: one read of them all is past what a transaction reads.
    const left: Array<{ _id: string, userId?: string }> = []
    for (const id of kept) left.push((await t.run(async ctx => await ctx.db.get('jobs', id as never)))!)
    expect(left.filter(row => row.userId === 'user-1')).toEqual([])
    for (const id of gone) expect(await t.run(async ctx => await ctx.db.get('jobs', id as never))).toBeNull()
  })
})

describe('the charge', () => {
  test('a charge that lands after a failed try leaves no error on the job', async () => {
    const jobId = await t.run(ctx => ctx.db.insert('jobs', job('workspace-1', NOW, { status: 'running', startedAt: NOW, leaseUntil: NOW + MINUTE })))
    expect(await t.mutation(api.jobs.claimCharge, { jobId })).toBe('claimed')
    await t.mutation(api.jobs.recordError, { jobId, error: { code: 'provider_refused' }, lastError: 'The billing provider answered 503.' })
    expect(await t.mutation(api.jobs.mark, { jobId, charged: true })).toEqual({ refund: false })
    const ended = await t.mutation(api.jobs.finish, { jobId, outcome: 'done', result: { ok: true } })
    expect(ended).not.toHaveProperty('error')
    // A later failure reads as itself, not as the charge's first try.
    const other = await t.run(ctx => ctx.db.insert('jobs', job('workspace-1', NOW, { status: 'running', startedAt: NOW, leaseUntil: NOW + MINUTE })))
    await t.mutation(api.jobs.claimCharge, { jobId: other })
    await t.mutation(api.jobs.recordError, { jobId: other, error: { code: 'provider_refused' } })
    await t.mutation(api.jobs.mark, { jobId: other, charged: true })
    expect(await t.mutation(api.jobs.finish, { jobId: other, outcome: 'failed', error: { code: 'model_failed' } })).toMatchObject({ error: { code: 'model_failed' } })
  })

  test('a refund whose try never answered is owed again an hour later, never while a try is on its way', async () => {
    const jobId = await t.run(ctx => ctx.db.insert('jobs', job('workspace-1', NOW, { status: 'failed', endedAt: NOW, deadLetter: true, charged: true, price: 5, refundOwed: 'pending', refundAt: NOW })))
    expect(await t.mutation(api.jobs.oweRefund, { jobId })).toBe(false)
    vi.setSystemTime(NOW + 61 * MINUTE)
    expect(await t.mutation(api.jobs.oweRefund, { jobId })).toBe(true)
    expect(await t.run(ctx => ctx.db.get('jobs', jobId))).toMatchObject({ refundOwed: 'pending', refundAt: NOW + 61 * MINUTE })
    // It is on its way again: a second retry sends no other.
    expect(await t.mutation(api.jobs.oweRefund, { jobId })).toBe(false)
  })

  test('a dead letter whose charge may still land goes back in line only once it no longer can', async () => {
    const jobId = await t.run(ctx => ctx.db.insert('jobs', job('workspace-1', NOW, { status: 'running', startedAt: NOW, leaseUntil: NOW + MINUTE, hold: { externalId: 'hold-1', reserved: true, value: 1 } })))
    expect(await t.mutation(api.jobs.claimCharge, { jobId })).toBe('claimed')
    // The stall sweep fails it while its charge is on its way.
    await t.mutation(api.jobs.finish, { jobId, outcome: 'failed', error: { code: 'stalled' } })
    const retry = { jobId, hold: { externalId: 'hold-2', reserved: true, value: 1 }, budgetCounted: 0, policy: POLICY }
    expect(await t.mutation(api.jobs.requeue, retry)).toBeNull()
    vi.setSystemTime(NOW + 16 * MINUTE)
    expect(await t.mutation(api.jobs.requeue, retry)).toMatchObject({ status: 'queued', hold: { externalId: 'hold-2' } })
  })
})
