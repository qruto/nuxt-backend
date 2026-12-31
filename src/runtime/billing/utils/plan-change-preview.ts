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

/** Whether a subscription is in its trial. */
const inTrial = (subscription: Subscription, now: number): boolean => subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > now

/** Whether the provider changes no plan now, as the subscription's trial runs (Creem). Until its capabilities are read it is taken to. */
export function trialHoldsPlan(subscription: Subscription | null | undefined, capabilities: Billing['capabilities'] | null | undefined): boolean {
  return capabilities?.trialChanges === false && subscription != null && inTrial(subscription, Date.now())
}

/**
 * What a switch of `subscription` to `price` would do
 * (`useBilling().changeOf`). `from` is what a renewal costs now, the
 * subscription's own amount unless given: one that is unknown waits, as the
 * server does; a price given without an amount, or in another currency, is
 * not compared. `null` for
 * a switch there is none to make: from the free plan, a pass or a plan held for good, to the price
 * it is on, or in a trial where the provider's `capabilities` take none.
 */
export function previewPlanChange(
  subscription: Subscription | null | undefined,
  price: Required<PlanPrice> & { amount?: number, currency?: string, trial?: PricedTrial | null },
  capabilities: Billing['capabilities'] | null | undefined,
  from: { amount?: number | null, currency?: string | null } | null | undefined = subscription,
): PlanChangePreview | null {
  if (!subscription || subscription.free === true || subscription.pass || subscription.owned || trialHoldsPlan(subscription, capabilities)) return null
  const { interval } = price
  if (subscription.plan === price.plan && (subscription.interval ?? 'month') === interval) return null
  const fromInterval = subscription.interval ?? undefined
  const now = Date.now()
  const trial = inTrial(subscription, now)
  const rule = planChangeRule({ ...from, interval: fromInterval }, price, { trial })
  const waits = rule !== null
  return {
    plan: price.plan,
    interval,
    ...(fromInterval ? { fromInterval } : {}),
    applies: waits ? 'period_end' : 'now',
    appliesAt: waits ? toDate(subscription.currentPeriodEnd) : null,
    proration: waits || (trial && carriesTrial(subscription, price.trial, now)) ? 'none' : 'now',
    trial,
    rule,
  }
}
