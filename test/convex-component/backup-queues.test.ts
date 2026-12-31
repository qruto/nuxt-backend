import aggregate from '@convex-dev/aggregate/test'
import batchWorker from '@convex-dev/batch-worker/test'
import rateLimiter from '@convex-dev/rate-limiter/test'
import resend from '@convex-dev/resend/test'
import workpool from '@convex-dev/workpool/test'
import { convexTest } from 'convex-test'
import { anyApi, defineSchema, type FunctionReference, type GenericDataModel, type GenericMutationCtx, makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOST_RUNS, QUEUE_OWNERS } from '../../src/cli/backup/resume'

// Why `backup restore` starts the job queues again (src/cli/backup/resume.ts),
// on the queue library's own code: a copy holds a queue's rows, and not the
// run it had scheduled. When this fails because the library starts such a
// queue by itself, the restore no longer has to.

const QUEUE = { name: 'main', workQuery: 'query', workerMutation: 'mutation' }

const deployment = () => convexTest(batchWorker.schema, batchWorker.modules)

// The clock stands still: what is scheduled is counted, never run.
beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const waiting = (t: ReturnType<typeof deployment>) => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect()).filter(run => run.state.kind === 'pending').map(run => run.name))

describe('a queue that was running when the copy was made', () => {
  it('ignores every job that asks it to start, until it is kicked', async () => {
    const copied = deployment()
    await copied.mutation(anyApi.lib!.ping!, { ...QUEUE, config: { debounceMs: 3_600_000 } })
    expect(await waiting(copied)).toHaveLength(2)
    const rows = await copied.run(async ctx => ({ worker: (await ctx.db.query('workers').unique())!, state: (await ctx.db.query('workerState').unique())! }))
    expect(rows.worker.status).toEqual({ kind: 'running' })

    const restored = deployment()
    await restored.run(async (ctx) => {
      const { _id, _creationTime, ...state } = rows.state
      const { _id: _worker, _creationTime: _made, ...worker } = rows.worker
      await ctx.db.insert('workers', { ...worker, stateId: await ctx.db.insert('workerState', state) })
    })
    await restored.mutation(anyApi.lib!.ping!, QUEUE)
    expect(await waiting(restored)).toEqual([])

    await restored.mutation(anyApi.lib!.kick!, { name: QUEUE.name })
    expect(await waiting(restored)).toHaveLength(2)
  })
})

type Inside = GenericMutationCtx<GenericDataModel>
/** An app with nothing of its own, and a way to act in the components registered on it. */
function app() {
  const t = convexTest(defineSchema({}), { './_generated/api.js': () => Promise.resolve({}) })
  const inside = <Result>(component: string, run: (ctx: Inside) => Promise<Result>) => (t as unknown as { runInComponent: (path: string, run: (ctx: Inside) => Promise<Result>) => Promise<Result> }).runInComponent(component, run)
  return { t, inside }
}
/** A component's internal mutation, as the Convex CLI calls it. */
const own = (name: string) => makeFunctionReference<'mutation'>(name) as unknown as FunctionReference<'mutation', 'internal'>

// The functions `backup restore` asks are the libraries' own, and no part of
// their documented surface: when one goes, this fails before a restore does.
describe('a queue put back in another deployment than the copy\'s', () => {
  it.each([
    ['main', workpool],
    ['ops', aggregate],
    ['rateLimiter', rateLimiter],
  ] as const)('%s is given its owner\'s functions here', async (name, owner) => {
    const { t, inside } = app()
    owner.register(t as never, 'owner')
    if (owner === aggregate) batchWorker.register(t as never, 'owner/batchWorker')
    const stale = { workQuery: 'function://elsewhere;loop:query', workerMutation: 'function://elsewhere;loop:mutation' }
    await inside('owner/batchWorker', async ctx => void await ctx.db.insert('workers', { name, ...stale, config: {}, status: { kind: 'running' }, stateId: await ctx.db.insert('workerState', { generation: 0n, lastWorkTs: 0 }) }))

    const [fn, args] = QUEUE_OWNERS[name]!
    await inside('owner', ctx => ctx.runMutation(own(fn), args))
    const [row] = await inside('owner/batchWorker', ctx => ctx.db.query('workers').collect())
    expect(row).toMatchObject({ name, workQuery: expect.stringMatching(/^function:\/\/owner;/), workerMutation: expect.stringMatching(/^function:\/\/owner;/) })
  })
})

// What was running when the copy was made, put back in the same deployment:
// Convex says its run is long over, and the pool waits for it.
describe('a pool that was running something when the copy was made', () => {
  type Run = { _id: string, state: { kind: string } }
  const lostRuns = async (): Promise<(ctx: Inside) => Promise<Array<Record<string, unknown>>>> => (await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(`export default async (ctx) => {${LOST_RUNS}}`)}`) as { default: (ctx: Inside) => Promise<Array<Record<string, unknown>>> }).default

  it.each([
    ['pool', workpool],
    // Its own copy of the pool, an older one.
    ['resend/emailWorkpool', resend],
  ] as const)('%s: a run that is over is ended, and gives its place back', async (pool, library) => {
    const { t, inside } = app()
    library.register(t as never, pool.split('/')[0]!)
    const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // One run that is over, and one still ahead.
    const over = await inside(pool, ctx => ctx.scheduler.runAfter(0, own('loop:main') as never, {}))
    await settle()
    const ahead = await inside(pool, ctx => ctx.scheduler.runAfter(3_600_000, own('loop:main') as never, {}))
    expect(await inside(pool, async ctx => await Promise.all([over, ahead].map(async id => (await ctx.db.system.get(id) as Run).state.kind)))).toEqual(['success', 'pending'])

    const work = { fnType: 'action', fnHandle: 'function://;trial:step', fnName: 'trial:step', fnArgs: {}, attempts: 0 }
    const [once, again, underWay] = await inside(pool, async (ctx) => {
      await ctx.db.insert('globals', { maxParallelism: 10, logLevel: 'ERROR' })
      const ids = [await ctx.db.insert('work', work), await ctx.db.insert('work', { ...work, retryBehavior: { maxAttempts: 3, initialBackoffMs: 3_600_000, base: 2 } }), await ctx.db.insert('work', work)]
      for (const row of await ctx.db.query('internalState').collect()) await ctx.db.delete(row._id as never)
      await ctx.db.insert('internalState', {
        generation: 0n,
        segmentCursors: { incoming: 0n, completion: 0n, cancelation: 0n, ...(library === workpool ? { sweep: 0n } : {}) },
        lastRecovery: 0n,
        report: { completed: 0, succeeded: 0, failed: 0, retries: 0, canceled: 0, lastReportTs: 0 },
        running: [over, over, ahead].map((scheduledId, index) => ({ workId: ids[index], scheduledId, started: Date.now() - 3_600_000 })),
      })
      return ids
    })
    const jobs = await inside(pool, await lostRuns())
    expect(jobs).toMatchObject([{ workId: once, attempt: 0, runResult: { kind: 'failed' } }, { workId: again, attempt: 0 }])

    await inside(pool, ctx => ctx.runMutation(own('complete:complete'), { jobs }))
    await vi.advanceTimersByTimeAsync(60_000)
    await t.finishInProgressScheduledFunctions()
    const running = await inside(pool, async ctx => (await ctx.db.query('internalState').unique())!.running as Array<{ workId: string }>)
    expect(running.map(({ workId }) => workId)).toEqual([underWay])
    // One without retries is over. The other waits for its second attempt.
    expect(await inside(pool, async ctx => (await ctx.db.query('work').collect()).map(row => [row._id, row.attempts]))).toEqual([[again, 1], [underWay, 0]])
  })

  it('uses the result of a run that was done and had only not reported it', async () => {
    const { t, inside } = app()
    workpool.register(t as never, 'pool')
    const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())
    // The report ran after the copy was made: the copy holds the work as it was before.
    const workId = await inside('pool', ctx => ctx.db.insert('work', { fnType: 'mutation', fnHandle: 'function://;trial:step', fnName: 'trial:step', fnArgs: {}, attempts: 9 }))
    const result = { workId, attempt: 0, runResult: { kind: 'success', returnValue: { drawn: 3n } } }
    const scheduledId = await inside('pool', ctx => ctx.scheduler.runAfter(0, own('complete:complete') as never, { jobs: [result] } as never))
    await settle()
    await inside('pool', async (ctx) => {
      await ctx.db.patch(workId, { attempts: 0, completionId: scheduledId })
      await ctx.db.insert('internalState', { segmentCursors: { incoming: 0n, completion: 0n, cancelation: 0n, sweep: 0n }, lastRecovery: 0n, report: { completed: 0, succeeded: 0, failed: 0, retries: 0, canceled: 0, lastReportTs: 0 }, running: [{ workId, scheduledId, started: 0 }] })
    })
    expect(await inside('pool', await lostRuns())).toEqual([result])
  })
})
