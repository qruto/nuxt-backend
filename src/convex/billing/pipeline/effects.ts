import { getBackendError } from '../../core/errors.js'
import { logBackend } from '../../core/log.js'
import type { BackendEventType } from '../../events/catalog.js'
import type { Effect } from './apply.js'

// The outbox's runner: what a change of a billing row owes the rest of the
// app (the activity trail, the app's `billing:event` hook, an email, a
// notification, a referral's reward) runs here, after the transaction that
// wrote the change, from `billingEffects`. Each effect runs until it is
// done or out of attempts, as named steps: a step that finished is noted on
// the effect, and a retry resumes at the first step not noted, so a step
// that went through runs once. A step sees the effect's id, which names the
// change and never the delivery: one that fails after it sent something
// keys what it sends by it, and sends it once however often it runs.

/** An effect as the outbox holds it: the change, and how often it ran. */
export type PendingEffect = Omit<Effect, 'id' | 'kind'> & { effectId: string, kind: string, attempts: number, createdAt: number, /** The steps that finished in an earlier run. */ done: string[] }

/** What runs an effect. A throw counts an attempt; the effect runs again after its backoff. */
export type EffectHandler = (effect: PendingEffect) => Promise<void>

/**
 * The steps of each effect kind, by name in the order they run, and `'*'`
 * for the ones every kind runs after its own. A name is what a finished
 * step is noted by: unique across a kind's steps and `'*'`'s.
 */
export type EffectHandlers = Record<string, Record<string, EffectHandler>>

/** What the runner reads and writes, bound to the app's component and scheduler by the caller. */
export interface EffectOutbox {
  /** Lease the effects due now (`pipeline.leaseEffects`): a second runner skips them until the lease runs out. */
  lease: (limit: number) => Promise<{ leaseUntil: number, effects: PendingEffect[] }>
  /** Settle one run under the lease (`pipeline.settleEffect`): no code for done, else why it failed. Answers whether it is still pending. */
  settle: (effectId: string, leaseUntil: number, errorCode?: string) => Promise<boolean>
  /** Note a step of a leased effect as finished (`pipeline.markEffectStep`). */
  progress: (effectId: string, leaseUntil: number, step: string) => Promise<void>
  /** When the next pending effect is due (`pipeline.nextEffectAt`), or `null`. */
  nextAt: () => Promise<number | null>
  /** Run the runner again at `at`, unless a run already waits for then or sooner (`pipeline.scheduleEffectRunner`). */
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
 * every step of its kind, then the ones for any kind (`'*'`: the
 * activity trail, the app's hook), in the order they came due, and settle
 * it under the lease. A step's throw settles the effect as an attempt
 * with the error's code, its message going to the deployment's log alone, due again after its backoff, when it resumes at that
 * step; the others of the batch still run. Then the runner schedules itself for the earliest effect
 * still pending: at once for a full batch's rest, later for a retry.
 */
export async function runEffects(outbox: EffectOutbox, handlers: EffectHandlers, limit = BATCH): Promise<EffectRun> {
  const { leaseUntil, effects } = await outbox.lease(limit)
  const run: EffectRun = { done: 0, retried: 0, failed: 0, nextAt: null }
  for (const effect of effects) {
    const steps = [...Object.entries(handlers[effect.kind] ?? {}), ...Object.entries(handlers['*'] ?? {})]
    const errorCode = await attempt(effect, steps, step => outbox.progress(effect.effectId, leaseUntil, step))
    const pending = await outbox.settle(effect.effectId, leaseUntil, errorCode)
    if (errorCode === undefined) run.done += 1
    else if (pending) run.retried += 1
    else run.failed += 1
  }
  run.nextAt = await outbox.nextAt()
  if (run.nextAt !== null) await outbox.schedule(run.nextAt)
  return run
}

/** Why an effect's run failed, as the outbox stores it: a refusal's code, with its reason (`unavailable/provider_refused`), else `unexpected`. Never the message, which can name a person or the provider's internals. */
export function effectErrorCode(error: unknown): string {
  const refusal = getBackendError(error)
  if (!refusal) return 'unexpected'
  const reason = (refusal.data as { reason?: unknown }).reason
  return typeof reason === 'string' ? `${refusal.code}/${reason}` : refusal.code
}

/** Run an effect's steps in turn, past the ones an earlier run finished, noting each that finishes; the first failure's code, as the outbox stores it, its error logged. */
async function attempt(effect: PendingEffect, steps: Array<[string, EffectHandler]>, finished: (step: string) => Promise<void>): Promise<string | undefined> {
  for (const [step, handler] of steps) {
    if (effect.done.includes(step)) continue
    try {
      await handler(effect)
      await finished(step)
    }
    catch (error) {
      const errorCode = effectErrorCode(error)
      logBackend('warn', 'billing.effect_failed', `The \`${step}\` step of the effect ${effect.effectId} failed (${errorCode}) on attempt ${effect.attempts + 1}.`, error)
      return errorCode
    }
  }
  return undefined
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
