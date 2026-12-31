import aggregate from '@convex-dev/aggregate/test'
import batchWorker from '@convex-dev/batch-worker/test'
import rateLimiter from '@convex-dev/rate-limiter/test'
import workpool from '@convex-dev/workpool/test'
import { convexTest } from 'convex-test'
import { anyApi, defineSchema, type FunctionReference, type GenericDataModel, type GenericMutationCtx, makeFunctionReference } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QUEUE_OWNERS } from '../../src/cli/backup/resume'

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

// The functions `backup restore` asks are the libraries' own, and no part of
// their documented surface: when one goes, this fails before a restore does.
describe('a queue put back in another deployment than the copy\'s', () => {
  it.each([
    ['main', workpool],
    ['ops', aggregate],
    ['rateLimiter', rateLimiter],
  ] as const)('%s is given its owner\'s functions here', async (name, owner) => {
    const t = convexTest(defineSchema({}), { './_generated/api.js': () => Promise.resolve({}) })
    owner.register(t as never, 'owner')
    if (owner === aggregate) batchWorker.register(t as never, 'owner/batchWorker')
    const inside = <Result>(component: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<Result>) => (t as unknown as { runInComponent: (path: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<Result>) => Promise<Result> }).runInComponent(component, run)
    const stale = { workQuery: 'function://elsewhere;loop:query', workerMutation: 'function://elsewhere;loop:mutation' }
    await inside('owner/batchWorker', async ctx => void await ctx.db.insert('workers', { name, ...stale, config: {}, status: { kind: 'running' }, stateId: await ctx.db.insert('workerState', { generation: 0n, lastWorkTs: 0 }) }))

    const [fn, args] = QUEUE_OWNERS[name]!
    await inside('owner', ctx => ctx.runMutation(makeFunctionReference<'mutation'>(fn) as unknown as FunctionReference<'mutation', 'internal'>, args))
    const [row] = await inside('owner/batchWorker', ctx => ctx.db.query('workers').collect())
    expect(row).toMatchObject({ name, workQuery: expect.stringMatching(/^function:\/\/owner;/), workerMutation: expect.stringMatching(/^function:\/\/owner;/) })
  })
})
