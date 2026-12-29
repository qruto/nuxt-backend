import { planChangeRule, trialRunsAt } from '../../../convex/billing/plan-change.js'
import type { Billing, PricedTrial, Subscription } from '../../../convex/billing/types/records.js'
import { toDate } from '../../core/utils/format'
import type { PlanChangePreview, PlanPrice } from '../composables/use-billing'

/**
 * Whether a switch during a trial carries it over: to a plan with a trial
 * of its own, counted from the trial's start. Else the trial ends and the
 * new plan's first period is charged. A price whose trial is not given keeps it.
 */
function carriesTrial(subscription: Subscription, trial: PricedTrial | null | undefined, now: number): boolean {
  return trial === undefined || trialRunsAt(trial, toDate(subscription.startedAt)?.getTime() ?? null, now)
}

/** What a provider's capabilities stand at until they are read. */
const UNREAD = { endsTrial: true, scheduledChanges: true }

/**
 * What a switch of `subscription` to `price` would do
 * (`useBilling().changeOf`). `from` is what a renewal costs now, the
 * subscription's own amount unless given: where an amount is unknown, or
 * the two are in different currencies, no price reads as cheaper. Of the
 * provider's `capabilities`, one without `endsTrial` keeps a running trial
 * whatever the new price grants, and one without `scheduledChanges` makes a
 * change to a cheaper price at once.
 */
export function previewPlanChange(
  subscription: Subscription | null | undefined,
  price: Required<PlanPrice> & { amount?: number, currency?: string, trial?: PricedTrial | null },
  capabilities: Billing['capabilities'] | null | undefined,
  from: { amount?: number | null, currency?: string | null } | null | undefined = subscription,
): PlanChangePreview | null {
  if (!subscription || subscription.free === true || subscription.pass) return null
  const { interval } = price
  const { endsTrial, scheduledChanges } = { ...UNREAD, ...capabilities }
  if (subscription.plan === price.plan && (subscription.interval ?? 'month') === interval) return null
  const fromInterval = subscription.interval ?? undefined
  const now = Date.now()
  const trial = subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > now
  const rule = planChangeRule({ ...from, interval: fromInterval }, price, { trial, scheduledChanges })
  const waits = rule !== null
  const trialCarries = !endsTrial || carriesTrial(subscription, price.trial, now)
  return {
    plan: price.plan,
    interval,
    ...(fromInterval ? { fromInterval } : {}),
    applies: waits ? 'period_end' : 'now',
    appliesAt: waits ? toDate(subscription.currentPeriodEnd) : null,
    proration: waits || (trial && trialCarries) ? 'none' : 'now',
    trial,
    rule,
  }
}
