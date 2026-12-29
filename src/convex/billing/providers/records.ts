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
 * Dodo and Creem find a customer by it, so it is one the payer confirmed, or
 * empty for the buyer to type.
 */
export interface ProviderEntity {
  id: string
  kind: 'user' | 'workspace'
  email: string
  /**
   * A workspace's name and who owns it, where the app knows them: Polar's
   * customer is made with them, and the others know it by `email`. A person's
   * `owner` is the person, at their account's own address: `email` may be
   * one the client sent to prefill, which proves nothing.
   */
  name?: string
  owner?: { email: string, name?: string }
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
 * - `paused`: Polar, Stripe and Creem `paused`, and Stripe `unpaid`, read
 *   with no period end: Stripe stopped charging and the features go, and
 *   paying the latest invoice brings it back to `active`, so it is never
 *   `ended`. Polar pauses at the
 *   period's end: until then the subscription stays `active`. Dodo pauses
 *   by keeping the subscription `active` with a collection pause, which
 *   its adapter reads as `paused`.
 * - `ended`: over for good. Polar and Stripe `canceled`, Stripe
 *   `incomplete_expired`, Dodo `cancelled`, `failed` and `expired`, Creem
 *   `canceled` only: Creem's docs keep `expired` open to payment retries
 *   (its adapter reads it as `past_due`). A row that reached it never
 *   leaves it.
 */
export type SubscriptionStatus = 'incomplete' | 'trialing' | 'active' | 'past_due' | 'paused' | 'ended'

/** A plan change the provider holds for a later date: a downgrade at the period's end. */
export interface PendingChange {
  productId: string
  appliesAt: number
}

/** A subscription as an adapter reads one, from a webhook or from the API. */
export interface ProviderSubscription {
  /** The provider's id: Polar a UUID, Stripe `sub_…`, Dodo `sub_…`, Creem `sub_…`. */
  id: string
  /** The provider's customer. Always present on a subscription the provider returns whole. */
  customerId: string
  /**
   * The entity the checkout named, as the provider carries it back: the
   * customer's external id on Polar, the `entity_id` metadata key on the
   * others. A claim, not a fact: the pipeline checks it against the app's
   * own records before it writes anything by it (S15). `null` when
   * the provider's object names none (a subscription made in its dashboard).
   */
  entityId: string | null
  /** The `billingCheckouts` key of the app's checkout it was paid through: absent for one sold outside the app, and what proves the claim where the provider knows a customer by the address (Dodo, Creem). */
  checkoutKey?: string
  /** The buyer took an ended plan again in the provider's own portal, which copies the metadata of the old subscription, its `checkoutKey` too (Creem): no checkout of the app's sold this one. */
  resubscribed?: true
  productId: string
  status: SubscriptionStatus
  /** Whether it ends at the period's end instead of renewing. */
  cancelAtPeriodEnd: boolean
  /** Why the customer cancelled, where the provider's object says: Polar, Stripe and Dodo. Not kept with the subscription: its cancellation's event carries it. */
  cancellationReason?: string
  /** When it started: Polar `started_at`, Stripe `start_date`, Dodo and Creem `created_at`. Absent where the provider's object does not say. */
  startedAt?: number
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
  /** When the trial ends, while one runs or after it did; `null` for none, and for one that never ran: the first payment was declined or never made (http.ts `trialEndOf`). */
  trialEnd: number | null
  /** When it ended; `null` while it runs. */
  endedAt: number | null
  /** What each renewal charges before tax, as the provider bills it; `null` where its payload does not say (Creem). */
  amount: number | null
  currency: string | null
  /** The scheduled plan change, `null` for none. Stripe keeps it on a subscription schedule the adapter reads with the subscription. */
  pendingChange: PendingChange | null
  /** When a paused subscription resumes: Polar's pause always has a date, Dodo's and Creem's none (`null` until resumed by a call). Polar pauses at the period's end: an `active` subscription with a date here has a pause scheduled. */
  resumesAt: number | null
  /**
   * The provider's own time of the last change to this object, when the
   * object carries one: Polar `modified_at` (`created_at` on an object
   * never modified), Creem `updated_at`. `null` on Dodo and Stripe, whose
   * objects carry none. It is what a read of the object is ordered by
   * (else when the read started); a delivery is ordered by its event's
   * `version`, which the adapter sets.
   */
  updatedAt: number | null
}

/** Why an order was charged. Every paid one grants (the only grant there is): a renewal's credits are the plan's cycle, a plan change's the difference to the new plan's for the time left, or the new plan's in full where it starts a new period. */
export type OrderReason = 'purchase' | 'subscription_create' | 'subscription_cycle' | 'subscription_update'

/** What became of a paid order's money: kept, given back in part or whole, or disputed (a chargeback open or lost). */
export type OrderStatus = 'paid' | 'partially_refunded' | 'refunded' | 'disputed'

/** A paid charge: a one-time purchase, or one invoice of a subscription. */
export interface ProviderOrder {
  /** Polar the order's UUID, Stripe the invoice id for a subscription's charge and the PaymentIntent for a one-time one, Dodo `pay_…`, Creem the transaction of `subscription.paid` or the order of `checkout.completed`. */
  id: string
  customerId: string
  /** As {@link ProviderSubscription.entityId}: a claim the pipeline checks. */
  entityId: string | null
  /** As {@link ProviderSubscription.checkoutKey}. */
  checkoutKey?: string
  productId: string | null
  subscriptionId: string | null
  /** The checkout that led to it, where the provider says: closes the open `billingCheckouts` row. */
  checkoutId: string | null
  reason: OrderReason
  /** Charged, tax included. A €0 order is real on Polar (a trial's start, a 100 % discount) and never a card update: Dodo's zero-amount `payment.succeeded` for a new payment method reads as `ignored`. */
  amount: number
  taxAmount: number | null
  currency: string
  /** The number on the order's invoice, where the provider gives one with the order: Polar, and Stripe for a subscription's charge. */
  invoiceNumber: string | null
  /** What the order's own lines span, where the provider says: a fact of the order, for its history. Never the key of the plan's grant, which is the subscription's current period start: a plan change's lines start on the day of the change. */
  periodStart: number | null
  /** The end of that span. */
  periodEnd: number | null
  paidAt: number
  /** The checkout's own metadata, strings only: the gift, the referral and who opened it ride here. */
  metadata: Record<string, string>
  /** As {@link ProviderSubscription.updatedAt}. */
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
export type Invoice = { state: 'ready', kind: 'link', url: string } | { state: 'ready', kind: 'pdf', bytes: ArrayBuffer } | { state: 'pending' }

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
 *   `history` marks an order that is paid and is not news: the provider's
 *   "order updated" (Polar sends one before the payment's own event, and
 *   for any later touch of an old order). It is recorded and announces
 *   nothing; the payment's own event grants.
 * - `order.refunded` and `order.disputed`: a {@link Refund} in any status.
 * - `customer.deleted`: the provider deleted the customer (Polar, Stripe).
 * - `checkout.expired`: an open checkout ended unpaid (Polar, Stripe), with
 *   what it would have charged where the provider says (`amount`: none is
 *   abandoned at 0, which a code made free).
 * - `checkout.completed`: a checkout was paid, where its order does not
 *   name it (a Creem subscription's: its first charge comes as
 *   `subscription.paid`, with no checkout), and the subscription it
 *   started, whose renewal consent it confirms.
 * - `ignored`: verified, and nothing the package keeps. `type` is the
 *   provider's own name, for the delivery log.
 * - `unreadable`: verified, an event the package keeps, and an object the
 *   adapter could not read whole (a status it has no word for, a field
 *   missing). Never `ignored`: nothing is applied, and the delivery log
 *   holds it as a failure under the object's id, where a state dropped
 *   in silence would look like no change. With `refetch`, the object is
 *   read by id in its place, and applied when the API's answer can be read.
 *
 * `version` is the one thing a state is ordered by: the provider's own
 * time for the object's state, set by the adapter: Polar `modified_at`,
 * Creem `updated_at`. Never the signed time of the attempt
 * ({@link VerifiedDelivery.sentAt}), which a retry moves. `null` only with
 * `refetch`.
 *
 * Dodo has no such time. Its envelope's `timestamp` is when the event
 * occurred, and its docs say a delivery carries "the latest payload state
 * at delivery time" (docs.dodopayments.com/developer-resources/webhooks,
 * read 2026-12-10): a retry keeps the event's time and may carry a later
 * state, so the time does not version the state it arrives with. Dodo is
 * `refetch`, like Stripe, unless a retry recorded on its sandbox shows the
 * payload is the event's own snapshot (checked with Dodo's adapter).
 *
 * `refetch` names what the pipeline must read from the API before it
 * applies the event: set by an adapter whose provider cannot order its
 * events (Stripe, always) or whose payload is partial. The read is
 * ordered by the object's own time, else by when the read started.
 * Nothing of the payload of an event with `version: null` is applied: the
 * read stands in for it. An `ignored` event may name one too, for a
 * payload that holds nothing the package keeps and says an object moved
 * (a Stripe subscription schedule names its subscription).
 */
export type ProviderEvent = (
  | { type: 'subscription.updated', subscription: ProviderSubscription, version: number | null }
  | { type: 'order.paid', order: ProviderOrder, subscription?: ProviderSubscription, version: number | null, history?: true }
  | { type: 'order.refunded', refund: Refund, version: number | null }
  | { type: 'order.disputed', refund: Refund, version: number | null }
  | { type: 'customer.deleted', customerId: string }
  | { type: 'checkout.expired', checkoutId: string, amount?: number | null }
  | { type: 'checkout.completed', checkoutId: string, orderId: string | null, subscriptionId: string | null }
  | { type: 'ignored' }
  | { type: 'unreadable', objectId: string | null }
) & {
  /** The provider's own event name (`customer.subscription.updated`, `subscription.on_hold`, …). */
  providerType: string
  /** The object the pipeline reads again before applying, when the event cannot be trusted to be the newest. */
  refetch?: { kind: 'subscription' | 'order' | 'refund', id: string }
}

/**
 * A delivery whose signature verified.
 *
 * - `deliveryId`: from signed material only. The `webhook-id` header on
 *   Polar and Dodo (Standard Webhooks signs `id.timestamp.body`), the
 *   event's `id` inside the signed body on Stripe and Creem. Never a header
 *   the signature does not cover: a replay with a fresh id would run twice.
 *   A manual resend keeps the id on Polar, Stripe and Dodo and gets a new
 *   one on Creem, where only the transition-keyed effects stop a second run.
 * - `sentAt`: the signed timestamp (`webhook-timestamp`, Stripe's `t=`),
 *   or the body's `created_at` on Creem's own scheme, which signs no time.
 *   It says the delivery is fresh, and nothing else: a retry is sent, and
 *   signed, later, so no state is ever ordered by it.
 * - `ordering`: `timestamp` when each event carries a `version` the
 *   provider vouches for (Polar `modified_at`, Creem `updated_at`);
 *   `refetch` when they cannot be ordered (Stripe says never to order by
 *   `created`; Dodo's event time does not version its payload), so each
 *   named object is read again and ordered by when that read started.
 */
export interface VerifiedDelivery {
  provider: BillingProviderName
  deliveryId: string
  sentAt: number
  ordering: 'timestamp' | 'refetch'
  events: ProviderEvent[]
}
