import batchWorker from '@convex-dev/batch-worker/test'
import { convexTest } from 'convex-test'
import { anyApi } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Why `backup restore` starts the job queues again (src/cli/backup/restore.ts),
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
