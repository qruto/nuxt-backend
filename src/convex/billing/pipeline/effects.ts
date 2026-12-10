import type { BackendEventType } from '../../events/catalog.js'
import type { Effect } from './apply.js'

// The outbox's runner: what a change of a billing row owes the rest of the
// app (the activity trail, the app's `billing:event` hook, an email, a
// notification, a referral's reward) runs here, after the transaction that
// wrote the change, from `billingEffects`. Each effect runs until it is
// done or out of attempts; a handler sees an effect's id, which names the
// change and never the delivery, so a handler that keys what it sends by
// it sends once however often it runs.

/** An effect as the outbox holds it: the change, and how often it ran. */
export type PendingEffect = Omit<Effect, 'id' | 'kind'> & { effectId: string, kind: string, attempts: number, createdAt: number }

/** What runs an effect. A throw counts an attempt; the effect runs again after its backoff. */
export type EffectHandler = (effect: PendingEffect) => Promise<void>

/** What the runner reads and writes, bound to the app's component and scheduler by the caller. */
export interface EffectOutbox {
  /** Lease the effects due now (`pipeline.leaseEffects`): a second runner skips them until the lease runs out. */
  lease: (limit: number) => Promise<{ leaseUntil: number, effects: PendingEffect[] }>
  /** Settle one run under the lease (`pipeline.settleEffect`): no error for done. Answers whether it is still pending. */
  settle: (effectId: string, leaseUntil: number, error?: string) => Promise<boolean>
  /** When the next pending effect is due (`pipeline.nextEffectAt`), or `null`. */
  nextAt: () => Promise<number | null>
  /** Run the runner again at `at` (`ctx.scheduler.runAt`; a time already past runs it now). */
  schedule: (at: number) => Promise<void>
}

/** One batch's account: run to the end, to be run again, out of attempts (or no longer under this lease). `nextAt`: when the runner was scheduled to run again, or `null` with nothing left pending. */
export interface EffectRun {
  done: number
  retried: number
  failed: number
  nextAt: number | null
}

/** The effects a batch takes. */
const BATCH = 50

/**
 * Run one batch of the outbox: lease what is due, run each effect through
 * every handler of its kind, then the ones for any kind (`'*'`: the
 * activity trail, the app's hook), in the order they came due, and settle
 * it under the lease. One handler's throw settles the effect as an attempt
 * with the error, due again after its backoff; the others of the batch
 * still run. Then the runner schedules itself for the earliest effect
 * still pending: at once for a full batch's rest, later for a retry.
 */
export async function runEffects(outbox: EffectOutbox, handlers: Record<string, EffectHandler[]>, limit = BATCH): Promise<EffectRun> {
  const { leaseUntil, effects } = await outbox.lease(limit)
  const run: EffectRun = { done: 0, retried: 0, failed: 0, nextAt: null }
  for (const effect of effects) {
    const error = await attempt(effect, [...handlers[effect.kind] ?? [], ...handlers['*'] ?? []])
    const pending = await outbox.settle(effect.effectId, leaseUntil, error)
    if (error === undefined) run.done += 1
    else if (pending) run.retried += 1
    else run.failed += 1
  }
  run.nextAt = await outbox.nextAt()
  if (run.nextAt !== null) await outbox.schedule(run.nextAt)
  return run
}

/** Run an effect's handlers in turn; the first error, as the outbox records it. */
async function attempt(effect: PendingEffect, handlers: EffectHandler[]): Promise<string | undefined> {
  try {
    for (const handler of handlers) await handler(effect)
    return undefined
  }
  catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/**
 * The activity trail's event for an effect: the 0.6 names, where the trail
 * has one. A plan change is `subscription_updated`: `billing.plan_changed`
 * is the billing manager's own call, recorded where it is made.
 */
const ACTIVITY: Record<string, BackendEventType> = {
  'subscription.created': 'billing.subscription_created',
  'subscription.past_due': 'billing.subscription_past_due',
  'subscription.canceled': 'billing.subscription_canceled',
  'subscription.ended': 'billing.subscription_revoked',
  'order.paid': 'billing.order_paid',
  'order.refunded': 'billing.order_refunded',
}

/** The activity trail's event an effect records, or `billing.subscription_updated` for any other change of a subscription; `null` for none. */
export function activityOf(kind: string): BackendEventType | null {
  return ACTIVITY[kind] ?? (kind.startsWith('subscription.') ? 'billing.subscription_updated' : null)
}
