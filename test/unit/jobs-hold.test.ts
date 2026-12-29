import { expect, it, vi } from 'vitest'
import { createBilling } from '../../src/convex/ai/jobs/billing'
import { BILLING_SETTLE } from '../../src/convex/billing/context'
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

// The low-balance notice of a canceled job's charge is scheduled once the
// charge settled: one that can't be scheduled leaves the charge as it is.
it('keeps a canceled job\'s charge when its low-balance notice cannot be scheduled', async () => {
  const hold = { entityId: 'org_1', meter: 'credits', meterId: 'm_1', externalId: 'job:1', reserved: true, value: 10 }
  const billing = { reserveCredits: vi.fn(async () => hold), releaseSpend: vi.fn(async () => {}) }
  BILLING_SETTLE.set(billing, async () => ({ settled: true, released: 0, balance: 0, balanceBefore: 10 }))
  const scheduleBalance = vi.fn(async () => {
    throw new Error('Too many functions scheduled.')
  })
  const { chargeMade } = createBilling({ billing, aiConfig: {}, scheduleBalance, fn: { action: vi.fn() } } as unknown as QueueCore)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

  await expect(chargeMade({} as never, { _id: '1', owner: 'org_1', userId: 'user_1', cost: 10, hold } as never, hold, 10)).resolves.toBe(10)
  expect(scheduleBalance).toHaveBeenCalledOnce()
  expect(billing.releaseSpend).not.toHaveBeenCalled()
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('ai.balance_hook_failed'), expect.any(Error))
  logged.mockRestore()
})
