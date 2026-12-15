import type { CancellationReason, ProrationBehavior, ProviderDiscount, RefundReason } from './base.js'
import type { CatalogInterval, MeterUnit } from '../catalog.js'

// What the subscription, order, usage, refund, discount and checkout
// operations take and return.

/** Shared addressing for the subscription-lifecycle operations. */
export interface SubscriptionTarget {
  /**
   * Which subscription to act on. Omit for the account's single live
   * subscription — required once `multipleSubscriptions` ({@link SetupBillingConfig})
   * is on and an entity can hold several at once.
   */
  subscriptionId?: string
}

/** Options for `billing.updateSubscription` (upgrade / downgrade). */
export interface UpdateSubscriptionOptions extends SubscriptionTarget {
  /** The product to switch to. */
  productId?: string
  /** How to settle the mid-period money difference. */
  proration?: ProrationBehavior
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
 * provider: every date an ISO string (Convex cannot serialize `Date`).
 * `listOrders` answers these fields and no other.
 */
export interface BillingOrder {
  id: string
  createdAt: string
  status: string
  /** Amount in the currency's minor unit (cents), after discounts and taxes. */
  totalAmount: number
  currency: string
  paid: boolean
  /** Assigned when the invoice is finalized; `null` on draft orders. */
  invoiceNumber: string | null
  /** Whether an invoice PDF exists yet — `billing.getInvoiceUrl` needs one. */
  isInvoiceGenerated: boolean
  /** How much of it was refunded, in the same minor unit. */
  refundedAmount: number
  /** The tax in it, in the same minor unit, where the provider reported it. */
  taxAmount?: number
  /** The provider's product the order bought; `null` for one that names none. */
  productId: string | null
  /** The subscription the order paid for; `null` for a one-time purchase. */
  subscriptionId: string | null
}

/** A page of provider records, plus the token that reads the next one. */
export interface BillingPage<Item> {
  items: Item[]
  pagination: { totalCount: number, maxPage: number }
  /** Pass back as `cursor` to read the next page; absent on the last one. */
  nextCursor?: string
}

/** Options for `billing.getUsageHistory`. */
export interface UsageHistoryOptions {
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
 * when the catalog names it, and `metadata.meterId` the meter it was spent on.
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
  /**
   * Withdraw the order's benefits as well. The provider only allows this for
   * one-time purchases — a subscription's benefits are withdrawn when the
   * subscription itself is revoked.
   */
  revokeBenefits?: boolean
  /** Extra key-value data stored on the refund. */
  metadata?: Record<string, string | number | boolean>
}

/** The outcome of `billing.refundOrder`, JSON-normalized. */
export interface RefundRecord {
  id: string
  orderId: string
  status: string
  reason: string
  /** Refunded amount in the currency's minor unit (cents). */
  amount: number
  currency: string
  revokeBenefits: boolean
}

/** Filters for {@link BillingDiscounts.list}. */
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
   * for another. The provider keeps it for the subscriptions that hold it:
   * they keep taking it off for its duration.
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
 * default the customer can still change — the provider owns the form.
 */
export interface CheckoutPrefill {
  /** Sent where the provider's checkout takes a name (`capabilities.prefillName`). */
  name?: string
  email?: string
}

/**
 * Campaign attribution a checkout carries, as a campaign link's UTM
 * parameters. Stored on the order or subscription as flat `utm_source`,
 * `utm_medium`, … metadata, the way the provider's own checkout links store
 * it; each value is trimmed and cut to 100 characters.
 */
export interface CampaignAttribution {
  source?: string
  medium?: string
  campaign?: string
  term?: string
  content?: string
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
 * Everything `createCheckout` accepts from a
 * client. A type alias rather than an interface so it can type the
 * registered action itself (Convex's `DefaultFunctionArgs` needs an implicit
 * index signature, which only aliases get).
 *
 * What is bought and where the buyer lands are checked on the server: one
 * item of the app's catalog, a plan by `plan` and `interval` or a pack
 * by `pack`, and `origin` and `successUrl` on
 * the site's own origin (`SITE_URL`) or one of `trustedOrigins`. The trial
 * is the product's own, and a discount is the code the customer types,
 * `discountCode`, or a public promotion of the catalog by its key
 * (`discount`): a different trial, a promotion only the server applies and
 * a discount by id are the server's choice, through `billing.checkout`.
 */
export type CheckoutOptions = {
  /** The plan's catalog key: a paid plan, never the free one. */
  plan?: string
  /** The interval of the plan's price; its monthly one when omitted, else its only one. */
  interval?: CatalogInterval
  /** A credit pack's catalog key, instead of a plan. */
  pack?: string
  /** The origin of the page embedding the checkout (for the iframe handshake). */
  origin: string
  /** Where the buyer lands after paying. */
  successUrl: string
  /**
   * Upgrade one of the entity's own free subscriptions instead of starting
   * a new one. A plan's checkout upgrades the entity's free plan without
   * it: the server names it.
   */
  subscriptionId?: string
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
   * A public promotion of the catalog to apply, by its key (`'launch'`):
   * one with a `code`, for a product it applies to. Any other key is
   * refused as `invalid_input` (`discount`), and so is one the provider
   * no longer redeems (ended, used up), so the caller can check out
   * without it. One discount per checkout: not beside `discountCode`.
   */
  discount?: string
  /** Campaign attribution, stored as `utm_*` metadata. */
  utm?: CampaignAttribution
  /**
   * The EU soft opt-in's box, where the checkout showed one (a topic of
   * `setupEmail` has `softOptIn`): `true` when the person ticked "Don't
   * email me", `false` when they left it. Paid, a checkout with `false`
   * joins the person who opened it to those topics, recorded on the consent
   * ledger with the checkout. Omit it where no box was shown: the order then
   * joins nothing.
   */
  emailOptOut?: boolean
}

/**
 * What `billing.checkout` takes from server code: everything a client
 * may send, plus what only the server chooses. Its `discount` may name any
 * discount of the catalog, one without a code included.
 */
export type ServerCheckoutOptions = Omit<CheckoutOptions, 'plan' | 'interval' | 'pack'> & {
  /** Provider product ids, each one from the app's catalog. */
  productIds: string[]
  /**
   * The trial for this checkout: `false` removes the product's own, an
   * override grants at most 30 days. Omit to keep the product's own trial.
   */
  trial?: CheckoutTrial | false
  /**
   * Pre-apply a discount by **id** — the form the provider's checkout
   * payload takes, and the server's to choose: a 100% discount minted for
   * one claim must never be a client's to name. Prefer `discount` for a
   * catalog promotion.
   */
  discountId?: string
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
