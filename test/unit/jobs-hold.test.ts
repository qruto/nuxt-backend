import { expect, it, vi } from 'vitest'
import { createBilling } from '../../src/convex/ai/jobs/billing'
import type { QueueCore } from '../../src/convex/ai/jobs/queue'

// A job canceled between the read of its row and the hold its first step
// takes: its end let the hold go already, so the step gives the new one back.
it('gives back a hold taken for a job that ended while it was taken', async () => {
  const hold = { meter: 'credits', meterId: 'm_1', externalId: 'job:1', reserved: true, value: 10 }
  const billing = { reserveCredits: vi.fn(async () => ({ ...hold, entityId: 'org_1' })), releaseSpend: vi.fn(async () => {}) }
  let running = true
  const billJob = createBilling({
    billing,
    queue: { get: 'get', holdTaken: 'holdTaken' },
    fn: { action: (_name: string, definition: { handler: unknown }) => definition.handler },
  } as unknown as QueueCore).billJob as unknown as (ctx: unknown, args: { op: 'hold', jobId: string }) => Promise<unknown>
  const ctx = {
    runQuery: async () => ({ _id: '1', status: 'running', owner: 'org_1', cost: 10, charged: false, hold }),
    runMutation: async (name: string) => name === 'holdTaken' && running,
  }

  await billJob(ctx, { op: 'hold', jobId: '1' })
  expect(billing.releaseSpend).not.toHaveBeenCalled()

  running = false
  await billJob(ctx, { op: 'hold', jobId: '1' })
  expect(billing.releaseSpend).toHaveBeenCalledExactlyOnceWith(ctx, expect.objectContaining({ externalId: 'job:1', reserved: true }))
})
