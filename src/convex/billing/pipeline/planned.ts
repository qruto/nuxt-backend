import type { PendingChange } from '../providers/records.js'
import type { SubscriptionRow } from './apply.js'

// A plan change that waits for the end of the paid period, where the
// provider keeps none for later (`scheduledChanges: false`: Creem): the
// component keeps it (`billingPlannedChanges`), every state of the
// subscription reads back with it, and the outbox runner makes it shortly
// before the period ends, with nothing prorated, so the renewal charges the
// new price. To the person and the app it is the scheduled change of any
// other provider.

/** A plan change the backend keeps for a subscription. */
export interface PlannedChange {
  /** The product the subscription had when the change was asked for: moved to any other, there is nothing left to change. */
  fromProductId: string
  productId: string
  /** The end of the period paid for. */
  appliesAt: number
}

/**
 * How long before the period ends the change is made: an hour. The provider
 * renews at the end, by its own clock, and a renewal that comes first charges
 * the old price for one more period, a whole year on a yearly plan. An hour
 * holds six tries and an outage of most of it. It costs the person little:
 * at the same interval nothing is charged before the renewal, and the new
 * plan's features start up to an hour early. From a yearly price to a monthly
 * one Creem charges the first month at the change itself and starts it then,
 * so the person loses at most that hour of the year they paid for.
 */
export const PLANNED_LEAD_MS = 60 * 60_000

/** How close to the period's end no change is made any more: the renewal may be under way, and a change made after it would drop the plan that renewal paid for. */
const PLANNED_STOP_MS = 5 * 60_000

/** How long a try waits for the next one. A declined card is asked again no more often than that: six times in the hour. */
const PLANNED_RETRY_MS = 10 * 60_000

/** Past the period's end nothing is changed, only read, hourly, until the provider says the next period started. */
const PLANNED_RECHECK_MS = 60 * 60_000

/** How long past the period's end the subscription is still read: then only a delivery, or a new state, moves the change on. */
const PLANNED_GIVE_UP_MS = 3 * 86_400_000

type SubscriptionState = Pick<SubscriptionRow, 'status' | 'productId' | 'cancelAtPeriodEnd' | 'currentPeriodEnd'>

/**
 * The change kept for a subscription as its state leaves it, at the end of
 * the period it is in now: kept through a pause, gone (`null`) once the
 * subscription ended, is set to cancel, or moved to another product, the
 * change's own included.
 */
export function plannedChangeOf(planned: PlannedChange | null, state: SubscriptionState): PendingChange | null {
  if (!planned || state.status === 'ended' || state.cancelAtPeriodEnd || state.productId !== planned.fromProductId) return null
  return { productId: planned.productId, appliesAt: state.currentPeriodEnd ?? planned.appliesAt }
}

/** Whether the change is to be made at `now`: inside its hour, and not while the subscription is paused. */
export function isPlannedDue(planned: PlannedChange, state: SubscriptionState, now: number): boolean {
  return state.status !== 'paused' && plannedChangeOf(planned, state) !== null
    && now >= planned.appliesAt - PLANNED_LEAD_MS && now < planned.appliesAt - PLANNED_STOP_MS
}

/** When a change is looked at first: an hour before it applies. */
export const plannedRunAt = (appliesAt: number): number => appliesAt - PLANNED_LEAD_MS

/** When a change looked at now is looked at again if it is still kept then, which is also how long a run holds it; `undefined` once it waits for a delivery. */
export function plannedRetryAt(appliesAt: number, now: number): number | undefined {
  if (now < appliesAt) return now + PLANNED_RETRY_MS
  return now - appliesAt > PLANNED_GIVE_UP_MS ? undefined : now + PLANNED_RECHECK_MS
}
