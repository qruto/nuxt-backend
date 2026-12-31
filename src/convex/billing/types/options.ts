import type { Campaign } from '../../events/funnel.js'
import type { CancellationReason, ProviderDiscount, RefundReason } from './base.js'
import type { CatalogInterval, MeterUnit } from '../catalog.js'
import type { OrderReason, OrderStatus } from '../providers/records.js'

// What the subscription, order, usage, refund, discount and checkout
// operations take and return. `useBilling` has types of the same names for a
// page's own calls: they are never imported from one path.
// fallow-ignore-file duplicate-export -- a page's own calls have types of the same names (`useBilling`), under another path

/** Shared addressing for the subscription-lifecycle operations. */
export interface SubscriptionTarget {
  /**
   * Which subscription to act on. Omit for the account's single live
   * subscription — required once `multipleSubscriptions` (the `billing` key)
   * is on and an entity can hold several at once.
   */
  subscriptionId?: string
}

/** What `backend.billing.changePlan` takes. */
export interface ChangePlanOptions extends SubscriptionTarget {
  /** The plan to switch to, by its catalog key. */
  plan: string
  /** The plan's interval; its monthly price without one, else its only one. */
  interval?: CatalogInterval
  /**
   * Keep the switch for the end of the period paid for. Without it, a
   * dearer price starts now and settles the difference at once; a cheaper
   * one waits either way.
   */
  atPeriodEnd?: true
}

/** Options for `billing.cancelSubscription`. */
export interface CancelSubscriptionOptions extends SubscriptionTarget {
  /**
   * Keep the subscription running until the period it is paid for ends
   * (default). `false` revokes it immediately — benefits are withdrawn on the
   * spot and the remainder is not refunded.
   */
  atPeriodEnd?: boolean
  /** The customer's own churn reason. */
  reason?: CancellationReason
  /** The customer's own words. Never an internal note — they can read it back. */
  comment?: string
}

/** Options for `billing.pauseSubscription`. */
export interface PauseSubscriptionOptions extends SubscriptionTarget {
  /**
   * When the paused subscription resumes by itself (must be after the current
   * period ends). Omit to pause until it is resumed by hand.
   */
  resumesAt?: Date
}

/** Options for `billing.getOrders`. */
export interface OrdersOptions {
  /** Orders per page (1–100, default 10). */
  limit?: number
  /** An opaque page token from a previous page's `nextCursor`. */
  cursor?: string
  /** The provider's 1-based page number — the raw form of `cursor`. */
  page?: number
}

/**
 * A past charge, as the records the backend keeps hold it, on every
 * provider. `backend.billing.listOrders` answers these fields and no
 * other: what the provider was sent with the checkout, and its own ids of
 * the customer and the checkout, stay on the server (`ProviderOrder`).
 */
export interface Order {
  id: string
  /** Why it was charged: a one-time purchase, a subscription's start, its renewal, or a plan change. */
  reason: OrderReason
  /** `partially_refunded` and `refunded` once money went back, `disputed` while a chargeback is open or lost. */
  status: OrderStatus
  /** What was charged, tax included, in the currency's minor unit (cents). */
  amount: number
  /** The tax in it, `null` where the provider reported none. */
  taxAmount: number | null
  /** How much of it was given back. */
  refundedAmount: number
  currency: string
  /** When it was paid, in epoch milliseconds. */
  paidAt: number
  /** The first day it paid for, in epoch milliseconds; `null` for a one-time purchase. */
  periodStart: number | null
  /** The end of what it paid for. */
  periodEnd: number | null
  /** The provider's product it bought; `null` for one that names none. */
  productId: string | null
  /** That product's name in your catalog; `null` for one the catalog does not hold. */
  name: string | null
  /** The subscription it paid for; `null` for a one-time purchase. */
  subscriptionId: string | null
  /** The number on its invoice: Polar's, and Stripe's for a subscription's charge; `null` where the provider gives none with the order. */
  invoiceNumber: string | null
  /** Whether `backend.billing.getInvoiceUrl` has an invoice to link. Not on Creem, which emails each receipt, nor for a one-time order on Stripe that charged nothing. */
  hasInvoice: boolean
}

/** A page of provider records, plus the token that reads the next one. */
export interface BillingPage<Item> {
  items: Item[]
  pagination: { totalCount: number, maxPage: number }
  /** Pass back as `cursor` to read the next page; absent on the last one. */
  nextCursor?: string
}

/** Options for `billing.getUsageHistory`. */
export interface UsageOptions {
  /**
   * Which meter's consumption to read: a configured credit-meter name
   * (`'credits'`) or a raw meter id. Omit for every spend on the account.
   */
  meter?: string
  /** Events per page (1–100, default 10). */
  limit?: number
  /** An opaque page token from a previous page's `nextCursor`. */
  cursor?: string
  /** The provider's 1-based page number — the raw form of `cursor`. */
  page?: number
  /** Only events at or after this moment. */
  startTimestamp?: Date
  /** Only events at or before this moment. */
  endTimestamp?: Date
}

/**
 * One spend as the credit ledger settled it, normalized for a Convex
 * action's return value (dates as ISO strings): its `externalId` as `id`,
 * its name and its `units`. `unit` is what the meter counts, beside `units`
 * when the catalog names it. `metadata` is what the spend was given (an AI
 * call and a job add `userId`, who spent it), with `meterId`, the meter it was
 * spent on.
 */
export interface UsageEvent {
  id: string
  timestamp: string
  name: string
  units?: number
  unit?: MeterUnit
  metadata?: Record<string, string | number | boolean>
}

/** Options for `billing.refundOrder`. */
export interface RefundOrderOptions {
  orderId: string
  /**
   * Amount to refund in the currency's minor unit (cents). Omit to refund
   * everything still refundable on the order.
   */
  amount?: number
  reason: RefundReason
}

/** Filters for `backend.billing.discounts.list`. */
export interface DiscountListOptions {
  /**
   * Match part of the discount's catalog key or its code, letter case aside.
   */
  query?: string
  /** Discounts per page (1–100, default 10). */
  limit?: number
  /** The provider's 1-based page number. */
  page?: number
}

/**
 * Discount (coupon) management. Privileged by design — a public action that
 * mints discounts would let anyone create a 100%-off code — so these are
 * server-side methods, not registered functions: call them from an
 * `internalAction` or an admin-tier action of your own.
 */
export interface BillingDiscounts {
  /** List the provider's discounts, one page at a time. A discount is made by declaring it in the catalog, then `billing sync`. */
  list: (options?: DiscountListOptions) => Promise<BillingPage<ProviderDiscount>>
  /**
   * Delete a discount: nobody redeems it any more, and its code is free
   * for another. On Polar and Stripe the subscriptions that hold it keep
   * taking it off for its duration; Dodo and Creem do not say.
   */
  remove: (discountId: string) => Promise<void>
}

/** What `billing.applyDiscount` takes. */
export interface ApplyDiscountOptions {
  /**
   * The billing entity whose subscription takes the discount, by id: the
   * workspace id (`billTo: 'workspace'`, the default) or the user id.
   * Server code that passes it has decided the entity qualifies; never pass
   * an id a caller sent.
   */
  entityId: string
  /** A catalog discount's key, or `null` to remove the subscription's discount. */
  discount: string | null
  /** The subscription, when the entity holds several (`multipleSubscriptions`). */
  subscriptionId?: string
}

/**
 * Pre-filled customer details for a checkout session. Every field is only a
 * default: the provider owns the form, and on Polar the customer's address is
 * the one it was made with. Dodo and Creem know a customer by the address, so
 * there the checkout takes the account's confirmed one, and no `email` here.
 */
export interface CheckoutPrefill {
  /** Sent where the provider's checkout takes a name (`capabilities.prefillName`). */
  name?: string
  email?: string
}

/**
 * A trial the server grants at checkout in place of the product's own: 1 to
 * 30 days, in days or weeks. No months: the provider counts a month as a
 * calendar month, up to 31 days.
 */
export interface CheckoutTrial {
  interval: 'day' | 'week'
  /** Number of intervals. Defaults to 1. */
  count?: number
}

/**
 * What a checkout takes: `backend.billing.checkout` from server code, and
 * the `createCheckout` function a client calls, which refuses a `trial`.
 *
 * What is bought and where the buyer lands are checked on the server: one
 * item of the app's catalog, a plan by `plan` and `interval` or a pack
 * by `pack`, and `origin` and `successUrl` on the site's own origin
 * (`SITE_URL`) or one of `trustedOrigins`.
 */
// A type alias rather than an interface, so it can type the registered action itself: Convex's `DefaultFunctionArgs` needs an implicit index signature, which only aliases get.
export type CheckoutOptions = {
  /** The plan's catalog key: a paid plan, never the free one. */
  plan?: string
  /** The interval of the plan's price; its monthly one when omitted, else its only one. */
  interval?: CatalogInterval
  /** A pack's catalog key, instead of a plan. */
  pack?: string
  /** The origin of the page embedding the checkout (for the iframe handshake). */
  origin: string
  /** Where the buyer lands after paying. */
  successUrl: string
  /** The app's own keys: none the package reads back (see `RESERVED_METADATA_KEYS`). */
  metadata?: Record<string, string>
  /** BCP-47 language tag for the checkout UI. */
  locale?: string
  /**
   * The currency to pay in, lower-case ISO 4217: one the catalog prices
   * every product of the checkout in (`getPricing` lists them), else the
   * checkout is refused as `invalid_input` (`currency`). Omit for the
   * catalog's own.
   */
  currency?: string
  /**
   * The visitor's IP address, a location hint for Polar alone: Polar picks
   * the currency and pre-fills the billing country from the address that
   * creates the checkout, which is otherwise the deployment's. A hint only:
   * the buyer can change both, and it sets no price, entitlement or
   * identity. The `useBilling` checkout reads it from the app's server
   * (`/api/backend/visitor-ip`) and sends it; nothing keeps it, and
   * Stripe, Dodo and Creem never receive it.
   */
  customerIpAddress?: string
  /** Pre-filled customer details. */
  prefill?: CheckoutPrefill
  /**
   * Let the customer type a discount code into the provider's own checkout
   * (default `true`). The provider validates it against the live catalog.
   */
  allowDiscountCodes?: boolean
  /**
   * A discount code to apply up front: a campaign link's code, say. The
   * provider checks it like one the customer typed, and a code it does not
   * know refuses the checkout as `invalid_input` (`discountCode`).
   */
  discountCode?: string
  /**
   * A discount of the catalog to apply, by its key (`'launch'`), for a
   * product it applies to. From a client only a public promotion, one with a
   * `code`; server code may apply one without. Any other key is refused as
   * `invalid_input` (`discount`), and so is one the provider no longer
   * redeems (ended, used up): check out again without it to sell at the
   * regular price. One discount per checkout: not beside `discountCode`.
   */
  discount?: string
  /** Campaign attribution, stored as `utm_*` metadata. */
  utm?: Campaign
  /**
   * The EU soft opt-in's box, where the checkout showed one (when
   * `email.topics` has a `softOptIn` topic): `true` when the person ticked "Don't
   * email me", `false` when they left it. Paid, a checkout with `false`
   * joins the person who opened it to those topics, recorded on the consent
   * ledger with the checkout. Omit it where no box was shown: the order then
   * joins nothing.
   */
  emailOptOut?: boolean
  /**
   * For a credit pack whose use starts at once, sold to people in the EU:
   * `true` once the buyer ticked the box that says so (its label is
   * `DIGITAL_CONSENT.text`): they keep their 14 days for the credits they
   * don't use. `'content'` for a pack that is digital content, such as an
   * e-book, under `DIGITAL_CONTENT_CONSENT.text`: they lose the right to
   * withdraw. For a plan: `true` for a box labelled `PLAN_CONSENT.text`, that
   * it starts at once; a buyer who withdraws then pays for what they used.
   * The server writes the proof, the wording's
   * version and the time, into the checkout, the provider and the paid order
   * keep it, and the buyer is emailed a confirmation that states it
   * (`purchaseConfirmation`). `false` is refused as `invalid_input`
   * (`digitalConsent`), and so is `'content'` for a plan, or for a pack
   * that sells one, and `true` for a pack that sells a feature or a plan for
   * good. Omit it where no box was shown: the buyer keeps their 14 days,
   * whatever they use.
   */
  digitalConsent?: boolean | 'content'
  /**
   * The trial for this checkout, the server's to choose: `false` removes
   * the product's own, and one of yours grants at most 30 days. Omit to keep
   * the product's own trial. `createCheckout` refuses it from a client.
   */
  trial?: CheckoutTrial | false
}

/**
 * What `billing.hasFeature` and `billing.requireFeature` take
 * beside the feature, and the quota reads and counts beside the quota.
 */
export interface FeatureCheckOptions {
  /**
   * The billing entity to check, by id: the workspace id
   * (`billTo: 'workspace'`, the default) or the user id. Server code that
   * passes it has decided whose features these are, so nobody is checked:
   * never pass an id a caller sent, which would tell anyone whether any
   * entity has the feature.
   * Omit it to check the caller's own entity, checked the way the billing
   * reads check it: signed in, an account not banned, a member of the
   * workspace that pays (read fresh).
   */
  userId?: string
}
