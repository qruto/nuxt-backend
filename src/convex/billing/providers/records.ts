import type { BillingProviderName } from './types.js'

// The records every billing provider is read into: one shape per thing the
// package keeps (a customer, a subscription, an order, a refund, a
// checkout), in the package's words. An adapter (providers/<name>/) maps its
// provider's payloads onto these and nothing else leaves it; the pipeline
// (pipeline/apply.ts) and the tables (components/backend/schema/billing.tables.ts)
// read only these. Times are Unix milliseconds, amounts the currency's
// minor unit, currencies ISO 4217 in lowercase.

/**
 * Who pays: a user, or a workspace its managers pay for. `id` is the key
 * every billing table is read by (`entityId`); it rides to the provider as
 * the customer's external id where the provider has one (Polar
 * `external_customer_id`) and as the `entity_id` metadata key everywhere.
 * `email` is the address the provider's customer is created with: Stripe,
 * Dodo and Creem require one, and Creem identifies a customer by it.
 */
export interface BillingEntity {
  id: string
  kind: 'user' | 'workspace'
  email: string
}

/**
 * Where a subscription stands, in six words every provider maps onto:
 *
 * - `incomplete`: created, first payment not settled. Polar and Stripe
 *   `incomplete`, Dodo `pending`. Grants nothing.
 * - `trialing`: Polar, Stripe and Creem say so. Dodo has no trial status:
 *   its adapter derives it from an uncharged first period
 *   (`previous_billing_date == created_at`) and the trial's own end.
 * - `active`: paid up. One set to end at the period's end stays `active`
 *   with `cancelAtPeriodEnd` (Creem's `scheduled_cancel`, Dodo's
 *   `cancel_at_next_billing_date`, Polar's and Stripe's `cancel_at_period_end`).
 * - `past_due`: a renewal failed and the provider is retrying. Polar and
 *   Stripe `past_due`, Dodo `on_hold`, Creem `unpaid` (never observed live:
 *   Creem's test store cannot fail a renewal).
 * - `paused`: Polar, Stripe and Creem `paused`. Polar pauses at the
 *   period's end: until then the subscription stays `active`. Dodo pauses
 *   by keeping the subscription `active` with a collection pause, which
 *   its adapter reads as `paused`.
 * - `ended`: over for good. Polar and Stripe `canceled`, `unpaid` and
 *   `incomplete_expired`, Dodo `cancelled`, `failed` and `expired`, Creem
 *   `canceled` and `expired`. A row that reached it never leaves it.
 */
export type SubscriptionStatus = 'incomplete' | 'trialing' | 'active' | 'past_due' | 'paused' | 'ended'

/** A plan change the provider holds for a later date: a downgrade at the period's end. */
export interface PendingChange {
  productId: string
  appliesAt: number
}

/** A subscription as an adapter reads one, from a webhook or from the API. */
export interface Subscription {
  /** The provider's id: Polar a UUID, Stripe `sub_…`, Dodo `sub_…`, Creem `sub_…`. */
  id: string
  /** The provider's customer. Always present on a subscription the provider returns whole. */
  customerId: string
  /**
   * The entity the checkout named, as the provider carries it back: the
   * customer's external id on Polar, the `entity_id` metadata key on the
   * others. A claim, not a fact: the pipeline checks it against
   * `billingCustomers` before it writes anything by it (S15). `null` when
   * the provider's object names none (a subscription made in its dashboard).
   */
  entityId: string | null
  productId: string
  status: SubscriptionStatus
  /** Whether it ends at the period's end instead of renewing. */
  cancelAtPeriodEnd: boolean
  /**
   * When the current period started. A grant of plan credits is keyed by it
   * (`(subscriptionId, periodStart)`), so every adapter must report it:
   * Polar `current_period_start`, Stripe the item's `current_period_start`
   * (API 2025-03-31 moved it off the subscription), Dodo
   * `previous_billing_date`, Creem `current_period_start_date`.
   */
  currentPeriodStart: number
  /** When the period ends and the next charge falls; `null` once ended. */
  currentPeriodEnd: number | null
  /** When the trial ends, while one runs or after it did; `null` for none. Creem takes a trial from the product (`trial_period_days`), not the checkout. */
  trialEnd: number | null
  /** When it ended; `null` while it runs. */
  endedAt: number | null
  /** What each renewal charges before tax, as the provider bills it; `null` where its payload does not say (Creem). */
  amount: number | null
  currency: string | null
  /** The scheduled plan change, `null` for none. Stripe keeps it on a subscription schedule the adapter reads with the subscription. */
  pendingChange: PendingChange | null
  /** When a paused subscription resumes: Polar's pause always has a date, Dodo's and Creem's none (`null` until resumed by a call). */
  resumesAt: number | null
  /**
   * The provider's own time of the last change to this object, when the
   * object carries one: Polar `modified_at` (`null` on an object never
   * modified: the adapter falls back to `created_at`), Creem `updated_at`.
   * `null` on Dodo and Stripe, whose objects carry none: the delivery's
   * {@link BillingDelivery.sentAt} or the read's start orders them instead.
   */
  updatedAt: number | null
}

/** Why an order was charged. Every paid one grants (the only grant there is): a renewal's credits are the plan's cycle, a plan change's the new plan's in full. */
export type OrderReason = 'purchase' | 'subscription_create' | 'subscription_cycle' | 'subscription_update'

/** A paid charge: a one-time purchase, or one invoice of a subscription. */
export interface Order {
  /** Polar the order's UUID, Stripe the invoice id for a subscription's charge and the PaymentIntent for a one-time one, Dodo `pay_…`, Creem the transaction of `subscription.paid` or the order of `checkout.completed`. */
  id: string
  customerId: string
  /** As {@link Subscription.entityId}: a claim the pipeline checks. */
  entityId: string | null
  productId: string | null
  subscriptionId: string | null
  /** The checkout that led to it, where the provider says: closes the open `billingCheckouts` row. */
  checkoutId: string | null
  reason: OrderReason
  /** Charged, tax included. A €0 order is real on Polar (a trial's start, a 100 % discount) and never a card update: Dodo's zero-amount `payment.succeeded` for a new payment method reads as `ignored`. */
  amount: number
  taxAmount: number | null
  currency: string
  /** The period a subscription's charge pays for, where the provider says; the plan's grant is keyed by its start. */
  periodStart: number | null
  /** When that period ends: when the credits the charge granted expire. */
  periodEnd: number | null
  paidAt: number
  /** The checkout's own metadata, strings only: the gift, the referral and who opened it ride here. */
  metadata: Record<string, string>
  /** As {@link Subscription.updatedAt}. */
  updatedAt: number | null
}

/**
 * A refund, or a dispute (a chargeback): both take a paid order back.
 * Creem refunds a whole transaction only; a dispute exists on all four but
 * was never run live on any.
 */
export interface Refund {
  id: string
  kind: 'refund' | 'dispute'
  /** `null` when the provider's refund names a charge the adapter cannot resolve to an order without a read. */
  orderId: string | null
  /** Refunds: `pending` → `succeeded` | `failed`. A dispute is `pending` while open, `succeeded` when lost (the money left) and `failed` when won. */
  status: 'pending' | 'succeeded' | 'failed'
  amount: number
  currency: string
  /** The provider's reason code, lowercase, where it gives one. */
  reason: string | null
  createdAt: number
  updatedAt: number | null
}

/** A hosted checkout page. */
export interface Checkout {
  id: string
  url: string
  /** When the provider stops honoring the URL: Polar and Stripe say, Dodo and Creem do not (`null`: the pipeline assumes 24 hours). */
  expiresAt: number | null
}

/** Where an order's invoice is: a hosted page, a PDF to proxy, or not ready yet. Creem has no invoice API. */
export type Invoice = { state: 'ready', url: string, kind: 'link' | 'pdf' } | { state: 'pending' }

/**
 * One thing a verified delivery says, in the package's words. An adapter
 * turns a provider event into zero or more of these, never reading anything
 * the signature did not cover:
 *
 * - `subscription.updated`: the subscription's whole state. Every provider
 *   event about a subscription reads as this one; what changed is derived
 *   from the stored row, never from the event's name.
 * - `order.paid`: with its `subscription` where the delivery holds it whole
 *   (Creem's `subscription.paid`), which the pipeline applies first.
 * - `order.refunded` and `order.disputed`: a {@link Refund} in any status.
 * - `customer.deleted`: the provider deleted the customer (Polar, Stripe).
 * - `checkout.expired`: an open checkout ended unpaid (Polar, Stripe).
 * - `ignored`: verified, and nothing the package keeps. `type` is the
 *   provider's own name, for the delivery log.
 *
 * `refetch` names what the pipeline must read from the API before it
 * applies the event: set by an adapter whose provider cannot order its
 * events (Stripe, always) or whose payload is partial.
 */
export type BillingEvent = (
  | { type: 'subscription.updated', subscription: Subscription }
  | { type: 'order.paid', order: Order, subscription?: Subscription }
  | { type: 'order.refunded', refund: Refund }
  | { type: 'order.disputed', refund: Refund }
  | { type: 'customer.deleted', customerId: string }
  | { type: 'checkout.expired', checkoutId: string }
  | { type: 'ignored' }
) & {
  /** The provider's own event name (`customer.subscription.updated`, `subscription.on_hold`, …). */
  providerType: string
  /** The object the pipeline reads again before applying, when the event cannot be trusted to be the newest. */
  refetch?: { kind: 'subscription' | 'order', id: string }
}

/**
 * A delivery whose signature verified. Exported as `VerifiedDelivery` once
 * 0.6's type of that name (types.ts, `{ id, event }`) is removed with the
 * adapters that return it.
 *
 * - `deliveryId`: from signed material only. The `webhook-id` header on
 *   Polar and Dodo (Standard Webhooks signs `id.timestamp.body`), the
 *   event's `id` inside the signed body on Stripe and Creem. Never a header
 *   the signature does not cover: a replay with a fresh id would run twice.
 *   A manual resend keeps the id on Polar, Stripe and Dodo and gets a new
 *   one on Creem, where only the transition-keyed effects stop a second run.
 * - `sentAt`: the signed timestamp (`webhook-timestamp`, Stripe's `t=`),
 *   or the body's `created_at` on Creem's own scheme, which signs no time.
 * - `ordering`: `timestamp` when the events can be ordered by a time the
 *   provider vouches for (Polar `modified_at`, Creem `updated_at`, Dodo the
 *   envelope's `timestamp`); `refetch` when they cannot (Stripe says never
 *   to order by `created`), so each named object is read again and ordered
 *   by when that read started.
 */
export interface BillingDelivery {
  provider: BillingProviderName
  deliveryId: string
  sentAt: number
  ordering: 'timestamp' | 'refetch'
  events: BillingEvent[]
}
