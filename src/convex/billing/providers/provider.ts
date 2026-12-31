import type { CheckoutFieldWrite, CheckoutLink, DiscountWrite, FeatureWrite, MeterWrite, ProviderOrganization, ProviderAccount, ProviderAccountSettings, HeldDiscount, ProviderFeature, ProviderMetadata, ProviderMeter } from './objects.js'
import type { VerifiedDelivery, ProviderEntity, Checkout, Invoice, ProviderOrder, Refund, ProviderSubscription } from './records.js'
import type { BillingProviderName, ProviderEnvironment, BillingHttpError } from './types.js'

// The one interface the four merchants of record are driven through. An
// adapter is a plain object of `fetch` calls over providers/http.ts: no
// provider SDK at runtime, no Convex, no clock of its own. Everything a
// provider cannot do is said twice: as a value in `capabilities`, which the
// UI and the server read before they offer the call, and as a
// `BillingUnsupportedError` from the call itself.

/**
 * What a provider's API can do, as values: how, not only whether. One
 * column of `BILLING_CAPABILITIES` (capabilities.ts), the only place the
 * runtime, the CLI's doctor and the docs read it from.
 */
export interface BillingCapabilities {
  /**
   * `until-date`: from the end of the period paid for until a date, which a
   * pause always carries (Polar, Dodo). `until-resumed`: at once, until a
   * call resumes it (Creem). `none`: no pause under Stripe Managed Payments.
   */
  pause: 'none' | 'until-resumed' | 'until-date'
  /** `partial`: any amount up to the order's (Polar, Stripe, Dodo). `full`: the whole transaction only (Creem, `POST /v1/refunds { transaction_id }`). */
  refunds: 'none' | 'full' | 'partial'
  /** `link`: a hosted page (Polar, Stripe). `pdf`: the bytes, which the package proxies (Dodo). `none`: Creem emails each receipt and has no endpoint. */
  invoices: 'none' | 'link' | 'pdf'
  /** `signed`: the provider signs the query it appends to the success URL (Creem), and `finishCheckout` verifies it. `plain`: nothing to verify; the checkout is read back by id. */
  redirect: 'plain' | 'signed'
  /** Whether the provider itself keeps a plan change that waits for the period's end. Where it doesn't (Creem changes a subscription at once), the backend keeps the change and makes it shortly before the period ends: the app and the customer see the same. */
  scheduledChanges: boolean
  /** Whether a plan can be changed while its trial runs. Creem refuses every change until the trial is over. */
  trialChanges: boolean
  /** Whether a plan can start with a trial: its days sent with the checkout (`trialDays`), only for an owner whose one trial is unused. */
  trials: boolean
  /**
   * Where a discount applies. Every provider's checkout takes a buyer's
   * code, and one of the catalog by its key (`billing sync` makes them).
   * `'subscription'`: one goes on a subscription that runs already too
   * (`applyDiscount`, and the cancel flow's offers).
   */
  discounts: 'checkout' | 'subscription'
  /** Whether the adapter keeps usage meters at the provider: `billing sync` makes them (`meters`) and the credit ledger mirrors its spends to them (`usage.ingest`). */
  meters: boolean
  /** Whether the adapter keeps the catalog's features at the provider, attached to its products (`features`), so its own customer portal lists them. */
  features: boolean
  /** Whether `catalog.upsert` and `catalog.archive` are implemented, so `billing sync` writes the catalog instead of checking it. */
  catalog: boolean
  /** Whether one product can be priced in several currencies and the checkout can pick one. */
  currencies: boolean
  /** Whether a pack or a plan pass can be sold as a gift. Not on Creem: its page always takes a discount code, so a gift could be bought for less and given whole. */
  gifts: boolean
  /** Whether the checkout takes the buyer's name to prefill beside the email (`CheckoutInput.name`): Polar `customer_name`, Dodo `customer.name`. Stripe's and Creem's checkouts take an email only. */
  prefillName: boolean
  /** Whether `customers.delete` exists: Polar (with `anonymize`) and Stripe. Dodo and Creem have no delete endpoint; an erasure records why the provider's copy stays. */
  erasure: boolean
  /** Whether the provider's API sends a webhook delivery again (`redeliver`): Polar's. The others resend from their dashboard only. */
  replay: boolean
  /** The day the column was last checked against the provider's docs or sandbox, `YYYY-MM-DD`. */
  checkedAt: string
}

/** What `createCheckout` takes: everything resolved, nothing left to look up. */
export interface CheckoutInput {
  /** The provider's product id, from the catalog's ids for this environment. */
  productId: string
  kind: 'subscription' | 'one_time'
  entity: ProviderEntity
  /** The provider's customer of the entity, when `billingCustomers` has one: without it the provider makes one (on Polar the adapter does, for a workspace), and the first delivery links it. */
  customerId?: string
  /** Where the buyer lands after paying, already carrying the package's return id. Creem refuses a URL with a port: its adapter leaves the URL out and the product's default applies. */
  successUrl: string
  /** The buyer's name, prefilled where `capabilities.prefillName`; the email is `entity.email`. Either is a default the buyer can change, except on Polar for a workspace, whose customer is made with them. */
  name?: string
  /** A code the provider checks itself. */
  discountCode?: string
  /** The provider's discount id, from a discount of the catalog. */
  discountId?: string
  /** Trial days, where `capabilities.trials`. */
  trialDays?: number
  /** ISO 4217, where `capabilities.currencies`. */
  currency?: string
  locale?: string
  /**
   * The visitor's IP address, a location hint for Polar alone: it prefills
   * the billing country and picks the currency on a session created
   * server-side, both of which the buyer can change. It sets no price,
   * entitlement or identity. Stripe, Dodo and Creem never send it: their
   * hosted checkout reads the buyer's location itself.
   */
  customerIpAddress?: string
  /**
   * Whether the page takes a code the buyer types, `true` when left out:
   * Polar `allow_discount_codes`, Stripe `allow_promotion_codes`, Dodo
   * `feature_flags.allow_discount_code`. Creem's page always takes one. A
   * code or a discount passed here applies either way.
   */
  allowDiscountCodes?: boolean
  /** Strings only. `entity_id` and `checkout_key` are added by the adapter and cannot be overridden. */
  metadata?: Record<string, string>
  /**
   * The key of the `billingCheckouts` row. Stripe and Dodo dedupe a retried
   * create by it (`Idempotency-Key`); Polar and Creem cannot, so the row
   * itself is what stops a second checkout: it is written before the call
   * and reused on a second click. The metadata carries it too
   * (`checkout_key`): it tells a subscription the app sold from one made
   * outside it, and proves the entity named there where the provider knows
   * a customer by the address (Dodo, Creem).
   */
  idempotencyKey: string
}

/** What `changePlan` takes. */
export interface ChangePlanInput {
  subscriptionId: string
  productId: string
  /**
   * `immediately`: switch now and settle the difference (Stripe
   * `always_invoice` with `pending_if_incomplete`, Polar `invoice`, Dodo
   * `prorated_immediately`, Creem `proration-charge-immediately`).
   * `next_period`: keep the old plan until the period ends (a Stripe
   * subscription schedule, Dodo `effective_at: next_billing_date`, Polar's
   * pending update). Creem has no schedule: it switches at once and bills
   * the new price from the renewal, so the backend asks for it shortly
   * before the period ends.
   */
  proration: 'immediately' | 'next_period'
  /**
   * What an immediate change does to a trial that runs: `keep` leaves its
   * end where it is and charges nothing (Stripe `trial_end`, Dodo
   * `do_not_bill`), `end` charges the new plan's first period now (Stripe
   * and Polar `trial_end: now`, Dodo `full_immediately`). Given only for a
   * subscription the caller has just read as in its trial, so `keep` never
   * turns into a charge. Polar's products hold their trials, so it keeps one
   * by itself. Never asked where `capabilities.trialChanges` is
   * `false` (Creem).
   */
  trial?: 'keep' | 'end'
}

/** What `refundOrder` takes. */
export interface RefundInput {
  orderId: string
  /** In the minor unit; the whole order without one. Refused where `capabilities.refunds` is `full`. */
  amount?: number
  reason?: string
  /** Stripe and Dodo dedupe by it. Polar and Creem take no key: the records let one ask through at a time, and read the provider's refunds before they repeat one that got no answer. */
  idempotencyKey: string
}

/** A page of a provider's list, with the cursor of the next one. */
export interface ProviderPage<T> {
  items: T[]
  next: string | null
}

/** The tag `billing sync` writes on every provider object it makes (`metadata.managedBy`): what tells the package's own objects from the merchant's. */
export const MANAGED_BY = 'nuxt-backend'

/** How long a trial runs. */
export interface ProductTrial {
  interval: 'day' | 'week' | 'month' | 'year'
  count: number
}

/** A product as the provider holds it, as far as `billing sync` and `billing check` compare it with the catalog. */
export interface ProviderProduct {
  id: string
  /** The catalog key the product carries in its metadata, `null` for one the catalog did not make. */
  key: string | null
  /** Whether `billing sync` made it ({@link MANAGED_BY}), where the adapter reads the tag: Polar. */
  managed?: boolean
  name: string
  archived: boolean
  /** `null` for a one-time product, and for one billed in an `otherPeriod`. */
  interval: 'month' | 'year' | null
  /** How often it is billed, in words, where that is no month or year (every day, every 3 months): nothing of a catalog is, so the sync refuses a key that names such a product. Stripe, Dodo, Creem. */
  otherPeriod?: string
  /** One price per currency, in the minor unit, with its tax treatment where the adapter reads one: Stripe. */
  prices: Array<{ currency: string, amount: number, taxBehavior?: 'inclusive' | 'exclusive' }>
  trialDays: number | null
  /** The tax code it is sold under, `null` for none, where the adapter reads one: Stripe, whose Managed Payments sells nothing without. */
  taxCode?: string | null
  /** The trial in its own unit, `null` for none, where a product carries one in other units than days: Polar, as the fields below. */
  trial?: ProductTrial | null
  /** Sold through a checkout the app opens alone, never listed by the provider. */
  private?: boolean
  /** How often its meters reset, where that is not its own interval. */
  meterCycle?: string | null
  /** What it grants its customers. */
  features?: ProviderFeature[]
  metadata?: ProviderMetadata
}

/** A fixed price of a product, as a write names it. */
export interface ProductPriceWrite {
  /** ISO 4217. Only Polar takes a price without one: it is in the organization's own. */
  currency?: string
  amount: number
  taxBehavior?: 'inclusive' | 'exclusive' | 'location'
}

/** A price per unit of a meter's usage, where `capabilities.meters`. */
export interface UsagePriceWrite extends Omit<ProductPriceWrite, 'amount'> {
  meterId: string
  unitAmount: number | string
  /** The most one cycle is billed. */
  cap?: number
}

/** A product of the catalog, as `catalog.upsert` takes it. What is optional here only Polar's adapter writes: the others ignore it. */
export interface ProductWrite extends Pick<ProviderProduct, 'name' | 'interval'>, Partial<Pick<ProviderProduct, 'trialDays' | 'trial' | 'private' | 'metadata'>> {
  id?: string
  /** The catalog key, kept in the product's metadata. */
  key: string
  prices: ProductPriceWrite[]
  description?: string
  usagePrices?: UsagePriceWrite[]
  meterCycle?: 'month'
  /** The checkout fields its buyers are asked, by id. */
  checkoutFields?: Array<{ id: string, required: boolean }>
}

/** The price a provider that sells a product at one takes: the first, in a currency it names. */
export function solePrice(provider: string, product: Pick<ProductWrite, 'key' | 'prices'>): { currency: string, amount: number } {
  const [price] = product.prices
  if (!price?.currency) throw new TypeError(`[nuxt-backend] billing sync: ${product.key} has no price to sell on ${provider}.`)
  return { currency: price.currency, amount: price.amount }
}

/** A webhook endpoint as the provider holds it. */
export interface WebhookEndpoint {
  id: string
  /** Off at the provider: it delivers nothing until it is turned back on. */
  enabled: boolean
  /** The events it is subscribed to, by the provider's own names. */
  events: string[]
  /** Its signing secret, where the provider reveals it on a read; `null` where it does not, which is all four today. */
  secret: string | null
  /** The API version its payloads come in, where that is older than the one the adapter reads (Polar): `ensure` moves it on. */
  outdated?: { from: string, to: string }
}

/** One spend of the credit ledger, mirrored to a provider meter. */
export interface UsageRecord {
  /** The ledger entry's own id: the provider dedupes by it (Polar `external_id`, Stripe `identifier`, Dodo `event_id`). */
  id: string
  customerId: string
  /** The meter's event name at the provider: what its filter matches. */
  meter: string
  /** Where a sum meter reads the units, `metadata[property]`; absent on a count meter, which counts events. */
  property?: string
  units: number
  at: number
  /** What the spend said of itself. The meter's own `property` wins over a key of the same name. */
  metadata?: Record<string, string | number | boolean>
}

/** What every adapter is built with. */
export interface BillingProviderOptions {
  /** The provider's secret API key. */
  apiKey: string
  environment: ProviderEnvironment
  /** The `fetch` to call the provider with: the global one by default, a recording fake in the conformance suite. */
  fetch?: typeof fetch
  /** How long one request may take before it is aborted and reported as retryable. Ten seconds by default: Polar gives a webhook handler ten, so the inline refetch gets less (the pipeline passes its own). */
  timeoutMs?: number
  /**
   * Told of each refusal with the body the provider sent, or of a request
   * with no answer and why, before the error is thrown. For the CLI, whose
   * own run it explains: an error never carries it by itself, as a body can
   * quote a customer and `fetch`'s own words can name a URL with an email.
   */
  onRefusal?: (error: BillingHttpError, said: string) => void
}

/**
 * The calls every billing provider answers. Every method is one or a few
 * HTTP requests; none reads or writes the app's own records. A failed
 * request throws `BillingHttpError`; a call the provider's API lacks
 * throws `BillingUnsupportedError`.
 *
 * `retryable` says the same request may pass later, never that it is safe
 * to repeat: a write that timed out may have been carried out. A read is
 * repeated freely; a write is repeated only under an idempotency key the
 * provider honors (Stripe, Dodo), and otherwise reconciled from the
 * provider's delivery.
 *
 * An answer the adapter cannot use throws `ProviderAnswerError`: a body
 * that is not JSON, an object it cannot read whole (a listing fails on
 * that object, named, and never leaves it out), a URL that is not a plain
 * `https:` one. Every URL an adapter returns (a checkout, a portal, an
 * invoice) passed that check.
 */
export interface BillingProvider {
  /** Which of the four. */
  readonly name: BillingProviderName
  /** The provider's sandbox or test mode, or production: picks the API host (Polar, Dodo, Creem) or is implied by the key (Stripe). */
  readonly environment: ProviderEnvironment
  /** What this provider can do. */
  readonly capabilities: BillingCapabilities

  /**
   * Open a hosted checkout for one product. Polar `POST /v1/checkouts`,
   * Stripe `POST /v1/checkout/sessions` with `managed_payments[enabled]=true`,
   * Dodo `POST /checkouts`, Creem `POST /v1/checkouts`. A permanent refusal
   * (a 4xx other than 408 and 429) is `retryable: false`, so the caller
   * drops the open `billingCheckouts` row instead of retrying.
   */
  createCheckout: (input: CheckoutInput) => Promise<Checkout>
  /**
   * Read a checkout back by id: what `finishCheckout` verifies a plain
   * return against, what a reuse and the outbox runner's sweep ask before
   * they hand one out again or call it abandoned. `amount` is what it
   * charges, a code taken off, where the read says (Stripe); `null` where
   * it does not.
   */
  getCheckout: (checkoutId: string) => Promise<{ status: 'open' | 'completed' | 'expired', orderId: string | null, subscriptionId: string | null, amount?: number | null }>
  /** A link into the provider's customer portal for one customer. Polar a customer session, Stripe a billing-portal session, Dodo and Creem a portal link. */
  createPortal: (customerId: string, options?: { returnUrl?: string }) => Promise<{ url: string }>
  /**
   * Whether the query on the success URL is the provider's own. Only where
   * `capabilities.redirect` is `signed` (Creem: SHA-256 over the pairs with
   * the API key as salt); the others throw `BillingUnsupportedError`.
   * Access is granted by `order.paid`, never by the redirect.
   */
  verifyRedirect: (search: string | URLSearchParams) => Promise<boolean>

  /** The provider's customer of a billing entity. */
  readonly customers: {
    /** Find the customer of an entity: by external id on Polar, by the `entity_id` metadata key on Stripe (search) and Dodo, by email on Creem. `null` for none. */
    find: (entity: ProviderEntity) => Promise<{ id: string } | null>
    /**
     * Create the customer of an entity, under a key derived from the entity
     * (`customer:<entityId>`): Stripe and Dodo return the first one to a
     * retry. Polar refuses a second customer with the same external id,
     * which the adapter reads as the first; Creem creates customers only at
     * checkout and throws `BillingUnsupportedError`.
     */
    create: (entity: ProviderEntity, idempotencyKey: string) => Promise<{ id: string }>
    /**
     * Put a workspace's new owner on its customer in place of the account at
     * `from`, so receipts and the portal are theirs: Polar the owner member
     * of a team (`PATCH /v1/customers/{id}/members/{id}`), Stripe the
     * customer's email. An address that was never `from`'s, one kept for the
     * company's invoices say, is left as it is; so is the payment method.
     * Absent on Dodo and Creem, which know a customer by the address.
     */
    handOver?: (customerId: string, owner: { email: string, name?: string, from: string | null }) => Promise<void>
    /** Delete the customer for an account's erasure, where `capabilities.erasure`: Polar `DELETE /v1/customers/{id}?anonymize=true`, Stripe `DELETE /v1/customers/{id}`. Dodo and Creem throw `BillingUnsupportedError`. */
    delete: (customerId: string) => Promise<void>
    /**
     * Delete the customer of an entity by the entity's id, where the
     * provider keys customers by it and no record links one: Polar
     * `DELETE /v1/customers/external/{entityId}?anonymize=true`, for a
     * customer a checkout made before the records kept it. One the provider
     * does not know is already gone.
     */
    deleteByEntity?: (entityId: string) => Promise<void>
    /**
     * Whether the provider knows a customer by its id: `false` for one of
     * another account's, and for one deleted there. What `doctor` and
     * `billing resync` check the linked customers with.
     */
    known: (customerId: string) => Promise<boolean>
    /**
     * The customer's address, `null` for a customer the provider does not
     * know: Dodo `GET /customers/{id}`, Creem `GET /v1/customers`. Only
     * where the provider knows a customer by it, which makes it the proof of
     * whose the customer is.
     */
    emailOf?: (customerId: string) => Promise<string | null>
  }

  /** A subscription as the provider holds it now: what the pipeline refetches. On Stripe the adapter reads its schedule with it, so `pendingChange` is whole. */
  getSubscription: (subscriptionId: string) => Promise<ProviderSubscription>
  /** Every subscription of a customer, ended ones included: what `billing resync` rebuilds `billingSubscriptions` from. One the adapter cannot read fails the page: a resync never reads it as absent. */
  listSubscriptions: (customerId: string, cursor?: string) => Promise<ProviderPage<ProviderSubscription>>
  /** A paid order as the provider holds it now: refetched when a delivery's state of one cannot be ordered against the stored one. */
  getOrder: (orderId: string) => Promise<ProviderOrder>
  /** Every paid order of a customer: what `billing resync` rebuilds `billingOrders` from. Creem lists transactions, not orders: its adapter maps them. */
  listOrders: (customerId: string, cursor?: string) => Promise<ProviderPage<ProviderOrder>>

  /**
   * Change the product. Answers the subscription as it is after the call,
   * which the caller applies like a refetch: the plan shows without waiting
   * for the delivery. One whose payment is declined fails as a 402, and the
   * plan stays as it was; one Stripe holds until its invoice is paid
   * (`pending_if_incomplete`) is refused as `not_ready`, reason `not_paid`. On Stripe a running schedule is released only
   * after the change is made, never before.
   */
  changePlan: (input: ChangePlanInput) => Promise<ProviderSubscription>
  /** Whether a discount on the subscription makes the provider refuse any change of its plan: asked before the backend keeps one for later. Absent where a discount stands in no change's way (all but Creem). */
  discountHoldsPlan?: (subscriptionId: string) => Promise<boolean>
  /** Take back a plan change scheduled for the period's end; answers the subscription unchanged when none is scheduled. */
  cancelPlanChange: (subscriptionId: string) => Promise<ProviderSubscription>
  /** Cancel at the period's end, or now with `immediately`. */
  cancelSubscription: (subscriptionId: string, options?: { immediately?: boolean, reason?: string, comment?: string }) => Promise<ProviderSubscription>
  /** Take a scheduled cancellation back. Dodo: `cancel_at_next_billing_date: false`. */
  uncancelSubscription: (subscriptionId: string) => Promise<ProviderSubscription>
  /** Pause. `until` is required where `capabilities.pause` is `until-date` and refused where it is `until-resumed`. */
  pauseSubscription: (subscriptionId: string, options?: { until?: number }) => Promise<ProviderSubscription>
  /** Resume now, on a new period that is charged. `scheduled`: the pause has not started, so it is taken back, at no charge. */
  resumeSubscription: (subscriptionId: string, options?: { scheduled?: boolean }) => Promise<ProviderSubscription>

  /** Refund an order, in full or (where `capabilities.refunds` is `partial`) in part. The answer may still be `pending`: the delivery settles it. */
  refundOrder: (input: RefundInput) => Promise<Refund>
  /** Every refund of an order, disputes left out: what an ask that got no answer is looked up in. Absent where the API lists none (Creem). */
  listRefunds?: (orderId: string) => Promise<Refund[]>
  /** A refund or a dispute as the provider holds it now: what the pipeline refetches when a delivery's state of one cannot be ordered against the stored one. Polar reads it from `GET /v1/refunds/?id=`. */
  getRefund: (refundId: string) => Promise<Refund>
  /** Where the order's invoice is. Polar generates one on the first ask and answers `pending` until it is ready. */
  getInvoice: (orderId: string) => Promise<Invoice>

  /** The provider's products, for `billing sync` and `billing check`. */
  readonly catalog: {
    list: () => Promise<ProviderProduct[]>
    /** Create the product of a catalog key, or bring the one that has it in line. Throws `BillingUnsupportedError` where `capabilities.catalog` is `false`. */
    upsert: (product: ProductWrite) => Promise<ProviderProduct>
    /** Change the trial of a product that exists, price it in more currencies, or put an archived one back on sale (`archived: false`), and nothing else of it: what it is sold at already stays, with whoever bought it. Polar, which never rewrites a product. */
    update?: (productId: string, change: { trial?: ProductTrial | null, addPrices?: ProductPriceWrite[], archived?: false }) => Promise<ProviderProduct>
    archive: (productId: string) => Promise<void>
  }

  /** The webhook endpoint, which `billing sync` makes: Polar, Stripe and Dodo. Absent on Creem, where the merchant makes it. */
  readonly webhooks?: {
    /** The endpoint at `url` (a trailing slash aside), or `null`: read, never written. What `billing sync` and `billing check` compare, and the one `env rotate` rotates. */
    find: (url: string) => Promise<WebhookEndpoint | null>
    /** Create the endpoint for `url`, or subscribe the existing one to `events` and turn it back on. `secret` is returned only when the provider reveals it (Stripe: once, at creation). */
    ensure: (url: string, events: readonly string[]) => Promise<{ id: string, secret: string | null }>
    /** Change an endpoint that exists, and never make one: the events it is subscribed to, and on again with `enabled`. What is left out stays as it is. Rejects where the provider has no endpoint with that id. */
    update: (endpointId: string, change: { events?: readonly string[], enabled?: true }) => Promise<void>
  }
  /** Discounts of the catalog. */
  readonly discounts: {
    list: () => Promise<HeldDiscount[]>
    /** Make a discount, or with an `id` change the terms named. A provider keeps some for good: Polar the kind and the duration always, the amount and the months once it is redeemed. */
    upsert: (discount: DiscountWrite) => Promise<HeldDiscount>
    /** Refuse what `upsert` refuses before it asks the provider, with nothing written: a dry run says so too. `held` is the discount the write would change. */
    check?: (held: HeldDiscount | undefined, discount: DiscountWrite) => Promise<void>
    /** Delete a discount: nobody redeems it any more. */
    remove: (discountId: string) => Promise<void>
    /** End a discount and free its code, and keep it for whoever redeemed it: its key finds it no more. Without it, a retired discount is deleted. */
    retire?: (discount: HeldDiscount) => Promise<void>
    /** The terms the provider has no field for: the sync refuses a start on a later day, and says that a limit per customer is left out. */
    missing?: ReadonlyArray<'startsAt' | 'perCustomer'>
  }
  /** The usage meters of the catalog, where `capabilities.meters`. A meter is never rewritten: its filter and aggregation decide what it counted. */
  readonly meters?: {
    list: () => Promise<ProviderMeter[]>
    create: (meter: MeterWrite) => Promise<ProviderMeter>
    /** What a meter took in whole UTC days, as Polar counts any window: `from` the midnight the first one starts at to `until`, the one the last ends at, at most 366 days on. */
    total: (meterId: string, window: { from: number, until: number }) => Promise<number>
  }
  /** The catalog's features, where `capabilities.features`: Polar's benefits. */
  readonly features?: {
    list: () => Promise<ProviderFeature[]>
    /** Make a feature, or with an `id` replace its metadata. */
    upsert: (feature: FeatureWrite) => Promise<ProviderFeature>
    /** Make `featureIds` the whole list a product grants: its customers gain the ones added and lose the ones left out. */
    attach: (productId: string, featureIds: string[]) => Promise<void>
  }
  /** The merchant's account, where its API reads and changes the settings `doctor` checks. */
  readonly account?: {
    read: () => Promise<ProviderAccount>
    /** Change the settings named, and no other. */
    update: (settings: Partial<ProviderAccountSettings>) => Promise<void>
  }
  /** Polar alone: what its organization sets beyond `account`. */
  readonly organization?: {
    read: () => Promise<ProviderOrganization>
  }
  /** Polar alone: the fields its checkout asks a buyer, objects of their own that products attach. */
  readonly checkoutFields?: {
    list: () => Promise<Array<{ id: string, key: string | null, managed: boolean }>>
    create: (field: CheckoutFieldWrite) => Promise<{ id: string }>
  }
  /** Polar alone: the checkout links made in its dashboard, which sell past the app's checkout. */
  readonly checkoutLinks?: {
    list: () => Promise<CheckoutLink[]>
  }
  /** Put a discount of the catalog on a subscription from its next payment, or take it off with `null`, where `capabilities.discounts` is `subscription`. */
  applyDiscount?: (subscriptionId: string, discountId: string | null) => Promise<ProviderSubscription>
  /** The meter mirror, where `capabilities.meters`: one way, ledger to provider, deduped by each record's id. */
  readonly usage?: {
    ingest: (records: UsageRecord[]) => Promise<void>
  }
  /** Send one webhook delivery again, by its id (the delivery's `webhook-id`), where `capabilities.replay`: Polar. */
  redeliver?: (deliveryId: string) => Promise<void>
  /** A new webhook signing secret for an endpoint, where the provider's API makes one. The old one keeps verifying through `BILLING_WEBHOOK_SECRET`'s accept-list until it is removed. */
  rotateSecret?: (endpointId: string) => Promise<{ secret: string }>

  /**
   * Verify a delivery against the accepted secrets (first entry primary,
   * the rest a rotation's old ones) and read it into billing events. Pure:
   * no request is made here, so a forged body costs one HMAC. `null` when
   * no secret verifies it, when the signed time is outside the tolerance
   * (300 s), or when a secret is shorter than 16 bytes (on Creem, than 20
   * characters); nothing of the body is read before that.
   *
   * Schemes: Standard Webhooks on Polar and Dodo (`webhook-id`,
   * `webhook-timestamp`, `webhook-signature`); `Stripe-Signature: t=,v1=`
   * on Stripe; on Creem `creem-signature`, an HMAC-SHA256 of the body alone
   * with no time in it, so freshness is the body's own `created_at`.
   */
  verifyWebhook: (body: string, headers: Headers, secrets: readonly string[], now?: number) => Promise<VerifiedDelivery | null>
}
