import { planChangeRule, trialRunsAt } from '../../../convex/billing/plan-change.js'
import type { PricedTrial, Subscription } from '../../../convex/billing/types/records.js'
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

/**
 * What a switch of `subscription` to `price` would do
 * (`useBilling().changeOf`). `from` is what a renewal costs now, in the
 * currency of `price.amount`: where either is unknown, no price reads as
 * cheaper. `endsTrial` is the provider's capability: without it a switch
 * keeps a running trial whatever the new price grants.
 */
export function previewPlanChange(
  subscription: Subscription | null | undefined,
  price: Required<PlanPrice> & { amount?: number, trial?: PricedTrial | null },
  from: number | null | undefined,
  endsTrial: boolean,
): PlanChangePreview | null {
  if (!subscription || subscription.free === true || subscription.pass) return null
  const { interval } = price
  if (subscription.plan === price.plan && (subscription.interval ?? 'month') === interval) return null
  const fromInterval = subscription.interval ?? undefined
  const now = Date.now()
  const trial = subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > now
  const rule = planChangeRule({ interval: fromInterval, amount: from }, { interval, amount: price.amount }, trial)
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
