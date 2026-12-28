import { addMonths } from '../../../convex/billing/catalog.js'
import { planChangeRule } from '../../../convex/billing/plan-change.js'
import type { PricedTrial, Subscription } from '../../../convex/billing/types/records.js'
import { toDate } from '../../core/utils/format'
import type { PlanChangePreview, PlanPrice } from '../composables/use-billing'

/** A price's own trial, as the pricing lists it. */
interface PriceTrial { interval: 'day' | 'week' | 'month' | 'year', count: number }

/** The trial a price grants, or `null` for none. */
function priceTrial(trial: PricedTrial | null | undefined): PriceTrial | null {
  const interval = trial?.interval
  if (interval !== 'day' && interval !== 'week' && interval !== 'month' && interval !== 'year') return null
  return { interval, count: trial!.count > 0 ? trial!.count : 1 }
}

/** Whether `trial`, started at `start`, still runs at `now`: a trial whose start is not known does. */
function trialRunsAt(trial: PriceTrial | null, start: Date | null, now: number): boolean {
  if (!trial) return false
  if (!start) return true
  const from = start.getTime()
  const day = 24 * 60 * 60 * 1000
  const end = trial.interval === 'day'
    ? from + trial.count * day
    : trial.interval === 'week'
      ? from + trial.count * 7 * day
      : addMonths(from, trial.interval === 'year' ? trial.count * 12 : trial.count)
  return end > now
}

/**
 * What a switch of `subscription` to `price` would do
 * (`useBilling().changeOf`). `from` is what a renewal costs now, in the
 * currency of `price.amount`: where either is unknown, no price reads as
 * cheaper.
 */
export function previewPlanChange(
  subscription: Subscription | null | undefined,
  price: Required<PlanPrice> & { amount?: number, trial?: PricedTrial | null },
  from: number | null | undefined,
): PlanChangePreview | null {
  if (!subscription || subscription.free === true || subscription.pass) return null
  const { interval } = price
  if (subscription.plan === price.plan && (subscription.interval ?? 'month') === interval) return null
  const fromInterval = subscription.interval ?? undefined
  const now = Date.now()
  const trial = subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > now
  const rule = planChangeRule({ interval: fromInterval, amount: from }, { interval, amount: price.amount }, trial)
  const waits = rule !== null
  // During a trial the provider carries it over to a plan with a trial of
  // its own, counted from the trial's start; else the trial ends and the
  // new plan's first period is charged. A price whose trial is not given keeps it.
  const trialCarries = price.trial === undefined || trialRunsAt(priceTrial(price.trial), toDate(subscription.startedAt), now)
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
