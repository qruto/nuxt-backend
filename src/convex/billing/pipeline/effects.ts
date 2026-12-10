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

/** What runs an effect. A throw counts an attempt; the effect runs again with the next batch. */
export type EffectHandler = (effect: PendingEffect) => Promise<void>

/** What the runner reads and writes, bound to the app's component by the caller. */
export interface EffectOutbox {
  /** The pending effects, oldest first (`pipeline.pendingEffects`). */
  pending: (limit: number) => Promise<PendingEffect[]>
  /** Settle one run (`pipeline.settleEffect`): no error for done. Answers whether it is still pending. */
  settle: (effectId: string, error?: string) => Promise<boolean>
}

/** One batch's account. `more`: the batch was full, or an effect is to run again, so the runner is to be scheduled again. */
export interface EffectRun {
  done: number
  retried: number
  more: boolean
}

/** The effects a batch takes. */
const BATCH = 50

/**
 * Run one batch of the outbox: each effect through every handler of its
 * kind, then the ones for any kind (`'*'`: the activity trail, the app's
 * hook), in the order they were written. One handler's throw settles the
 * effect as an attempt with the error; the others of the batch still run.
 */
export async function runEffects(outbox: EffectOutbox, handlers: Record<string, EffectHandler[]>, limit = BATCH): Promise<EffectRun> {
  const batch = await outbox.pending(limit)
  const run: EffectRun = { done: 0, retried: 0, more: batch.length === limit }
  for (const effect of batch) {
    const error = await attempt(effect, [...handlers[effect.kind] ?? [], ...handlers['*'] ?? []])
    const pending = await outbox.settle(effect.effectId, error)
    if (error === undefined) run.done += 1
    else if (pending) {
      run.retried += 1
      run.more = true
    }
  }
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

/** The activity trail's event for an effect: the 0.6 names, where the trail has one. */
const ACTIVITY: Record<string, BackendEventType> = {
  'subscription.created': 'billing.subscription_created',
  'subscription.plan_changed': 'billing.plan_changed',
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
