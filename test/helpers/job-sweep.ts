import { vi } from 'vitest'
import { sweep } from '../../src/convex/components/backend/jobs'

/**
 * Run `drain` with the job queue's own sweep standing still. The sweep arms
 * itself once a job is put in line (jobs.ts), and a drain that jumps the
 * fake clock past every timer would have it read each running job's lease
 * as run out. A suite that tests the stall sweep calls it by hand instead.
 */
export async function withoutJobSweep<T>(drain: () => Promise<T>): Promise<T> {
  const handler = vi.spyOn(sweep as unknown as { _handler: () => Promise<null> }, '_handler').mockResolvedValue(null)
  try {
    return await drain()
  }
  finally {
    handler.mockRestore()
  }
}
