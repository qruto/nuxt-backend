import type { GenericActionCtx, GenericDataModel } from 'convex/server'

// The context shapes and the provider vocabulary every other billing type
// and module builds on.

/** A minimal Convex context (just `runQuery`), kept DataModel-independent so any app query or action ctx is assignable. */
export type RunQueryCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>
/** A context that can both read and write (sync + upsert the cache). */
export type RunWriteCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation'>

/**
 * A structural rate limiter for throttling `syncEntitlements` — satisfied by
 * `setupRateLimiter(...)` from `nuxt-backend/rate-limit`, which seeds the
 * `billingSync` limit by default. Kept structural (rather than importing the
 * rate-limiter's own type) so any compatible limiter is assignable.
 */
export interface BillingRateLimiter {
  // A method signature, not a function-typed property: methods are compared
  // bivariantly, so a limiter whose `ctx` is upstream's own union of
  // mutation and action contexts still assigns to this shape.
  limit(
    ctx: RunWriteCtx,
    name: 'billingSync',
    options?: { key?: string, throws?: boolean },
  ): Promise<{ ok: boolean, retryAfter?: number }>
}

/** A subscription as a lifecycle change left it at the provider, read back. Times are epoch ms, as in every billing read. */
export interface UpdatedSubscription {
  id: string
  productId: string
  status: 'incomplete' | 'trialing' | 'active' | 'past_due' | 'paused' | 'ended'
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: number | null
  /** When it ends: now for one ended, the period's end for one set to cancel, else `null`. */
  endsAt: number | null
  /** The plan change the provider holds for the period's end, `null` for none. */
  pendingChange: { productId: string, appliesAt: number } | null
  /** When a paused subscription resumes by itself, `null` when nothing is scheduled. */
  resumesAt: number | null
  /** When the provider answered the change. */
  updatedAt: number
}

/** One discount as the provider's discounts API lists it: its catalog key, when the package made it. */
export interface ProviderDiscount {
  id: string
  code: string | null
  key: string | null
}

/**
 * How the provider settles the money difference when a subscription switches
 * product mid-period (`proration_behavior`). Omit to use the organization's
 * configured default.
 */
export type ProrationBehavior = 'invoice' | 'prorate' | 'next_period' | 'reset'

/**
 * The subset of {@link ProrationBehavior} a **client** may choose. `invoice`
 * and `prorate` both settle the difference now; `next_period` and `reset`
 * hand over the new plan's credits and features immediately while deferring
 * (or waiving) the charge, so letting a caller pick one is letting them
 * upgrade themselves for free. Those two stay server-side: pass them from
 * app code through `billing.updateSubscription(ctx, …)`, or make them the
 * organization's configured default.
 */
export type ClientProrationBehavior = 'invoice' | 'prorate'

/**
 * The provider's churn-reason enum, recorded with a cancellation. Only set it
 * when the customer actually told you — it surfaces to them in their purchases
 * library, so it is their words, not an internal note.
 */
export type CancellationReason
  = | 'customer_service'
    | 'low_quality'
    | 'missing_features'
    | 'switched_service'
    | 'too_complex'
    | 'too_expensive'
    | 'unused'
    | 'other'

/** Why an order was refunded (provider `refunds.create` reason). */
export type RefundReason
  = | 'duplicate'
    | 'fraudulent'
    | 'customer_request'
    | 'service_disruption'
    | 'satisfaction_guarantee'
    | 'other'
