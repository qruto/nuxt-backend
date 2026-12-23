import type { FunctionHandle } from 'convex/server'
import type { MutationCtx } from './_generated/server.js'
import type { vEventRow, vRecordedEvent } from './schema.js'
import { logBackend } from '../../core/log.js'

/**
 * Write an event's row on the audit trail, log its type and id, and
 * schedule the app's `'event:recorded'` hook with it (`forward`, the handle
 * of `runHooks`; none when the app declares no hook, and then nothing is scheduled).
 * Every row of `auditEvents` is written here, the component's own events
 * included, so none can miss the hook. An action that can't be scheduled
 * is logged and never fails the event. `at` is when it happened, for an
 * event recorded after the fact.
 */
export async function writeEvent(ctx: MutationCtx, event: typeof vEventRow.type, forward: string | undefined, at = Date.now()): Promise<typeof vRecordedEvent.type> {
  const id = await ctx.db.insert('auditEvents', { ...event, at })
  logBackend('info', 'audit.recorded', `${event.type} ${id}`)
  const recorded = { ...event, id, at }
  if (forward) {
    try {
      await ctx.scheduler.runAfter(0, forward as FunctionHandle<'action'>, { event: recorded })
    }
    catch (error) {
      logBackend('warn', 'audit.forward_failed', `The app's event:recorded hook could not be scheduled for ${event.type} ${id}; the event is recorded.`, error)
    }
  }
  return recorded
}
