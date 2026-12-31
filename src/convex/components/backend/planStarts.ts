import { Workpool } from '@convex-dev/workpool'
import type { FunctionHandle } from 'convex/server'
import { v } from 'convex/values'
import { components } from './_generated/api.js'
import { mutation } from './_generated/server.js'

/** The queue the free plan's starts and welcome credits run on, and a workspace's change of owner, so a wave of sign-ups waits its turn. */
const pool = new Workpool(components.planStarts, {
  retryActionsByDefault: true,
  // The component's five attempts, spaced from two seconds rather than its quarter second.
  defaultRetryBehavior: { maxAttempts: 5, initialBackoffMs: 2000, base: 2 },
})

/** Queue one start: an action of the app's by its handle, run again when it fails. */
export const enqueue = mutation({
  args: { start: v.string(), args: v.record(v.string(), v.any()) },
  returns: v.null(),
  handler: async (ctx, { start, args }) => {
    await pool.enqueueAction(ctx, start as FunctionHandle<'action'>, args)
    return null
  },
})
