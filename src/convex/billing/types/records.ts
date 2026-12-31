// The entitlement, credit and gift records the billing modules pass around.

import type { CatalogInterval, MeterUnit } from '../catalog.js'
import type { BillingCapabilities } from '../providers/provider.js'
import type { SubscriptionStatus } from '../providers/records.js'
import type { BillingProviderName } from '../providers/types.js'

/**
 * What a granted benefit gives, in the package's own words rather than the
 * provider's benefit types: a license key, file downloads, a role in a
 * community server, access to a code repository, a shared chat channel, a
 * perk you deliver yourself (`custom`), prepaid credits, a feature of the
 * catalog, or `other` for a type newer than the package.
 */
export type BenefitKind
  = | 'license_key'
    | 'download'
    | 'community'
    | 'repository'
    | 'shared_channel'
    | 'custom'
    | 'credits'
    | 'feature'
    | 'other'

/** A single granted benefit (entitlement) in a customer's billing state. */
export interface EntitlementBenefit {
  /** The grant's id. */
  id: string
  benefitId: string
  /** The provider's own benefit type; `kind` says the same in neutral words. */
  type: string
  /** What the benefit gives (see {@link BenefitKind}). */
  kind?: BenefitKind
  /** The benefit's name, from the catalog: a feature's description, a plan's limits, its credits. Absent on a benefit the catalog does not name. */
  name?: string
  /** When it was granted (epoch ms). */
  grantedAt?: number
  /**
   * What the benefit carries: its catalog `key`, which every gate matches
   * (`useFeatures().has('premium')`), and a plan's limits as `quota_<key>`.
   * A plan's benefits are read from the catalog on each call, so a deploy
   * that changes the plan changes them at once.
   */
  metadata?: Record<string, string | number | boolean>
}

/** A credit-meter balance in a customer's billing state (prepaid credits). */
export interface EntitlementMeter {
  meterId: string
  /** What the meter counts, when the catalog names its unit (`getCredits` adds it). */
  unit?: MeterUnit
  consumedUnits: number
  creditedUnits: number
  balance: number
  /**
   * The granting subscription's current period (epoch ms) — a meter has no
   * period of its own in the provider's model. Absent for meters granted only
   * by one-time credit packs.
   */
  cycleStart?: number
  cycleEnd?: number
  /** Whether any of the balance carries into the next cycle: `false` only when all of it is a plan's month that expires at {@link cycleEnd}. */
  rollover?: boolean
}

/**
 * A user's full billing entitlement state — active plans, granted benefits, and
 * credit-meter balances — normalized for caching into the reactive component table.
 */
export interface Entitlements {
  customerId: string | null
  activeProductIds: string[]
  benefits: EntitlementBenefit[]
  /** The catalog keys of the packs it owns for good: a feature, or a plan, bought with one payment. */
  owned: string[]
  meters: EntitlementMeter[]
}

/**
 * A named credit meter: how a spend by friendly name (`meter: 'credits'`)
 * resolves to the provider meter and its ingestion shape. Declared in
 * `defineBackend({ billing: { credits } })` or generated into `billing.generated.ts` by
 * `nuxt-backend billing sync`.
 */
export interface CreditMeterConfig {
  /** The provider meter id the balance guard runs against. */
  meterId: string
  /** Event name the meter's filter matches. Defaults to the config key. */
  eventName?: string
  /**
   * For sum-aggregation meters: the metadata property carrying the amount —
   * ingested as `metadata[property] = value`. Omit for count meters (which
   * count events, so each spend is exactly 1 credit).
   */
  property?: string
  /** What the meter counts, as the catalog's `unit` names it: the packaged labels' word for its units. */
  unit?: MeterUnit
}

/**
 * A catalog discount as `billing sync` left it at the provider: its id and
 * its terms, which checkout applies by key and `getPricing` shows. Dates
 * are ISO strings, amounts in the currency's smallest unit.
 */
export interface Discount {
  /** The provider's discount id. */
  id: string
  /** The name the customer sees at checkout. */
  name: string
  /** Its code: a public promotion. Absent on one only the server applies. */
  code?: string
  /** Percent off, `20` for 20%. */
  percentOff?: number
  /** A fixed amount off per currency, lower-case ISO 4217 code → cents. */
  amountOff?: Record<string, number>
  duration: 'once' | 'forever' | 'repeating'
  /** The months a `repeating` discount lasts. */
  months?: number
  startsAt?: string
  endsAt?: string
  /** The products it applies to: every one a checkout may take it on. */
  productIds: string[]
}

/** A plan's gift products in the generated map: what a purchaser buys to give the plan for some months. */
export interface CatalogPassIds {
  /** The private purchase product per gift length in months, keyed `'3'`. */
  months: Record<string, string>
}

/** The environment-keyed id map `nuxt-backend billing sync` generates. */
export interface CatalogIds {
  /**
   * Product key → provider product id: packs by their catalog key, a plan's
   * monthly price by the plan's key and its yearly one as `<plan>:year`.
   * A retired plan's products stay listed, so a subscriber's plan still
   * reads back by its key; the checkout never sells them.
   */
  products?: Record<string, string>
  /** Plan key → its product per priced interval, retired plans included. */
  plans?: Record<string, Partial<Record<CatalogInterval, string>>>
  /** The keys of retired plans: archived at the provider, never sold again. */
  retired?: string[]
  /**
   * A provider id the catalog no longer sells → the product key it sold
   * (`pro`, `pro:year`, a pack's). Stripe makes a new price when a
   * price changes, and the subscribers of the old one stay on it: their
   * plan, its features, quotas and credits read through this map. Never
   * sold again.
   */
  superseded?: Record<string, string>
  /** The catalog keys of `products` that are credit packs: what a gift may buy. */
  packs?: string[]
  /**
   * Plan key → its gift: the private purchase product per length in months
   * (`months`, keyed `'3'`), never sold on its own. The claim holds the
   * plan in the backend's own records, so the pass needs no product, and
   * neither does a reverse trial.
   */
  passes?: Record<string, CatalogPassIds>
  /** Catalog key → credit meter config. */
  meters?: Record<string, CreditMeterConfig>
  /** Checkout field key → the field `billing sync --adopt` took over: the backend does not read it. */
  checkoutFields?: Record<string, string>
  /**
   * Quota key → what it counts, as the catalog's `description` says it:
   * each one is reported by `getFeatures` (as `useFeatures().quota()`
   * reads it), granted or not.
   *
   * @experimental
   */
  quotas?: Record<string, string>
  /**
   * The free plan's key (`plans` holds its product): every billing entity
   * starts on it, and returns to it when a paid plan ends.
   */
  free?: string
  /**
   * The free plan's welcome credits (`credits: { once: true }` in the catalog):
   * their meter, and how many. Each person gets them once, when the first
   * billing entity they own first starts on the free plan.
   */
  welcome?: { meter: string, units: number }
  /**
   * The currency a visitor pays in when the catalog does not price theirs,
   * lower-case ISO 4217: written for a catalog that prices more than one.
   */
  currency?: string
  /** Discount key → the discount and its terms. A retired one is left out: nothing applies it again. */
  discounts?: Record<string, Discount>
}

/** A prepaid-credit consumption event (drawn from the customer's meter balance). */
export interface SpendCreditsOptions {
  /**
   * The billing entity id — the workspace id (`billTo: 'workspace'`, the
   * default) or the auth user id (`billTo: 'user'`). Omit to resolve it from
   * the caller's identity (the active workspace / signed-in user).
   */
  userId?: string
  /**
   * A configured credit meter name (`defineBackend({ billing: { credits } })` / catalog key)
   * — the preferred spend target: resolves the meter id, event name, and
   * ingestion shape in one word.
   */
  meter?: string
  /** The meter event name. Defaults to the configured meter's `eventName`/key. */
  name?: string
  /**
   * A raw credit meter id to guard against (escape hatch when no named meter
   * config exists). When a meter resolves (by `meter` or `meterId`), the spend
   * is **reserved** against the cached balance first and **blocked** (throws)
   * if it is below `value` — keeping credits strictly prepaid (never billed
   * as overage). The reservation settles in the deployment's credit ledger,
   * or releases on failure, so a failed run never consumes credits. The
   * ledger mirrors a settled spend to the provider's meter later, one way.
   */
  meterId?: string
  /**
   * Credits required for this spend (default `1`): a finite number above
   * zero. Anything else is refused before the balance or the provider sees it.
   */
  value?: number
  /**
   * Let the balance go negative instead of refusing the spend — the
   * pay-as-you-go case: the meter has no credit benefit behind it, so every
   * unit is overage the provider invoices at the end of the cycle. Off by
   * default: credits stay strictly prepaid.
   */
  allowOverage?: boolean
  /**
   * Notes of your own on the spend (`{ stripId }`), kept with it in the usage
   * history and sent with its overage to the provider's meter: up to 49 keys
   * of at most 40 characters, with texts of up to 500. More is refused before
   * any credit is held.
   */
  metadata?: Record<string, string | number | boolean>
  /** Idempotency key to prevent double-counting (defaults to a random UUID). */
  externalId?: string
  /** When it was spent (defaults to now): the time the usage history shows, and the period the provider bills its overage in. A time to come counts as now. */
  timestamp?: Date
}

/**
 * A credit reservation's addressing data — serializable, so a spend can
 * reserve in one function and settle/release in another (the streaming HTTP
 * dispatcher does exactly that). Being plain data, it is checked again when it
 * settles: a `value` that is not a finite number above zero is refused.
 */
export interface Reservation {
  /** The billing entity the spend belongs to. */
  entityId: string
  /** Idempotency key shared by the reservation, the ledger's spend and its mirror at the provider. */
  externalId: string
  /** Whether a meter guard actually reserved cached balance. */
  reserved: boolean
  /** The configured meter name (when reserved via one). */
  meter?: string
  /** The raw meter id (when reserved). */
  meterId?: string
  /** Credits reserved. */
  value: number
  /** The API key that spends, by id: what it settles counts against the key's monthly cap. */
  apiKey?: string
}

/** A prepaid-credit refund: a grant in the credit ledger, on a sum meter. */
export interface RefundCreditsOptions {
  /** The billing entity id; omit to resolve from the caller's identity. */
  userId?: string
  /** The configured credit meter name to refund on (must be a sum meter). */
  meter: string
  /** Credits to give back: a finite number above zero. */
  value: number
  /** Idempotency key (defaults to a random UUID). */
  externalId?: string
}

/** The cached entitlement state served by the component (`getByUser` shape). */
export type CachedEntitlements = Omit<Entitlements, 'customerId'> & { customerId: string | null }

/**
 * A gift purchase record, as stored by the `backend` component
 * (`components.backend.gifts.*`).
 */
export interface Gift {
  id: string
  recipientEmail: string
  purchaserUserId: string
  purchaserName?: string
  /** The credit pack's provider product: what the recipient's claim grants. */
  productIds: string[]
  message?: string
  /**
   * `'pending'` (the purchaser's checkout is open) → `'paid'` (the purchase
   * is paid and claimable) → `'claimed'`, or `'refunded'` when the purchase
   * was refunded before the claim.
   */
  status: string
  /** The purchase order, on the purchaser's own customer. */
  billingOrderId?: string
  /** The billing entity that paid. */
  purchaserEntityId?: string
  /** The pack's catalog key. */
  pack?: string
  /** The private gift product the purchaser bought. */
  giftProductId?: string
  /** On an adapter provider, the pack's credits as bought: what the claim grants, whatever the catalog says by then. */
  packCredits?: { meter: string, units: number, rollover: boolean }
  /** What the purchase charged, in the currency's smallest unit. */
  amount?: number
  currency?: string
  claimingEntityId?: string
  claimingUserId?: string
  claimedByUserId?: string
  claimedEntityId?: string
  createdAt: number
  paidAt?: number
  /** When the recipient's notification email went out — stamped only after the send succeeded. */
  notifiedAt?: number
  claimedAt?: number
  refundedAt?: number
  /** When an adapter provider refused a cancellation's refund at once: the next cancellation asks under a new key. */
  refundFailedAt?: number
  /** A plan pass: the plan's catalog key, and the months the purchaser paid for. */
  plan?: string
  months?: number
  /** The date the purchaser chose for the notice (the payment's own moment when none), and when it went out: the recipient sees and claims the gift from then. */
  deliverAt?: number
  deliveredAt?: number
  /** The last notice sent (the first, the reminder or a resend), and how many, whoever got them. */
  noticedAt?: number
  noticeCount?: number
  /** How many times the purchaser changed the address: each address's notices carry their own idempotency keys. */
  recipientChanges?: number
  /** The one reminder, a week after delivery. */
  remindedAt?: number
  /** A claimed pass: its start and end, and the steps taken toward the end. */
  passStartedAt?: number
  passEndsAt?: number
  passNoticedAt?: number
  passEndedAt?: number
  /** A reverse trial's pass, which nobody bought: the workspace started on it. */
  reverseTrial?: boolean
}

/** A task the gift sweep found due. */
export interface GiftTask {
  kind: 'deliver' | 'remind' | 'end_pass' | 'pass_notice'
  giftId: string
}

/** Credits a price grants, as the catalog declares them. */
export interface PricedCredits {
  /** The catalog meter they land on; absent for a meter the catalog does not name. */
  meter?: string
  /** What that meter counts, when the catalog names its unit. */
  unit?: MeterUnit
  /** Units per billing cycle (a plan), or once (a pack). */
  units: number
  /** Whether unspent units carry over into the next cycle. */
  rollover: boolean
  /** How often a plan grants them: each month on a yearly price too, with the catalog's `meterCycle: 'month'`. Absent on a pack. */
  interval?: 'month' | 'year'
}

/** A free trial a plan's price opens with, as the provider holds it. */
export interface PricedTrial {
  /** `day` | `week` | `month` | `year`. */
  interval: string
  count: number
}

/** One of a plan's prices: its product, at one billing interval. */
export interface Price {
  productId: string
  /** What one interval costs, in the currency's smallest unit: in {@link Pricing.currency} when the product is priced in it. */
  amount: number
  /** Lower-case ISO 4217 code. */
  currency: string
  /** The same price per month (a year's divided by twelve, unrounded), so plans compare across intervals. */
  monthly: number
  /**
   * How many percent a yearly price saves against twelve monthly ones of
   * the same plan and currency, rounded down; absent when it saves nothing.
   */
  savings?: number
  credits?: PricedCredits
  trial?: PricedTrial
  /**
   * This price's product is archived, or its plan retired: sold to nobody
   * new. Listed so the people on it still see their card; nothing offers
   * it to anyone else. Absent on a price that sells.
   */
  archived?: true
  /** The asked-for promotion ({@link Pricing.promotion}) on this price, when it applies to it. */
  promotion?: PricedOffer
}

/** A price with a promotion: what one payment costs while it applies. */
export interface PricedOffer {
  /** What one payment costs with it, in the price's currency: never below zero. */
  amount: number
  /** What it takes off one payment, in the price's currency. */
  off: number
}

/**
 * A public promotion as a pricing page shows it: the catalog discount's
 * real terms, from what `billing sync` pushed. Never its code, and never
 * a countdown: the end is a date.
 */
export interface PricedPromotion {
  /** The catalog key. */
  key: string
  /** The name the customer sees at checkout. */
  name: string
  /** Percent off, `20` for 20%; absent on a fixed amount off. */
  percentOff?: number
  duration: 'once' | 'forever' | 'repeating'
  /** The months a `repeating` promotion lasts. */
  months?: number
  /** When it can first be redeemed (ISO); a page shows it from then on. */
  startsAt?: string
  /** When it can no longer be redeemed (ISO): the offer's real end. */
  endsAt?: string
}

/** A plan as a pricing page shows it, from its live products. */
export interface Plan {
  /** The catalog key. */
  key: string
  /** The product's name at the provider. */
  name: string
  description: string | null
  /**
   * A retired plan: archived, sold to nobody new. Listed so its
   * subscribers' card still shows; `<PricingTable>` shows it to them alone.
   */
  retired: boolean
  /**
   * The catalog's free plan: every billing entity is on it until it buys
   * another, and back on it when that one ends. Never checked out.
   */
  free?: true
  /**
   * The free plan's welcome credits: what each person gets once, as the
   * first billing entity they own first starts on it (`credits: { once:
   * true }` in the catalog).
   * Only on the catalog's free plan, and only when it grants some.
   */
  welcome?: Omit<PricedCredits, 'rollover'>
  /** One entry per interval the plan is priced at. */
  prices: Partial<Record<CatalogInterval, Price>>
  /**
   * The names of the feature benefits the plan grants, at the provider. A
   * benefit that carries quotas is listed in {@link Plan.quotas}
   * instead.
   */
  features: string[]
  /**
   * The key of every benefit the plan grants, its credits included: what
   * `billing.requireFeature`, `useFeatures().has()` and `<UpgradePrompt>`
   * match a feature by (its `key` metadata, else its benefit id). From the
   * prices that still sell, or from all of them for a retired plan.
   */
  featureKeys: string[]
  /**
   * How many of each quota the plan allows, by quota key: a whole number,
   * or `'unlimited'`. A quota the plan does not name allows none. From the
   * live benefits' metadata, as the gate reads it, and from the prices that
   * still sell (all of them for a retired plan). Absent from a backend
   * older than plan quotas.
   *
   * @experimental
   */
  quotas?: Record<string, number | 'unlimited'>
  /**
   * The plan as a gift (`gift: { months }` in the catalog): each length a
   * pass is sold for, at its live price. Absent for a plan that is not
   * giftable, a retired one, and until `billing sync` has loaded the gift
   * products. What `useGifts().send(plan, { months })` buys.
   *
   * @experimental
   */
  gift?: PricedPlanGift
}

/**
 * One length a plan is gifted for, as a pass, from its private purchase
 * product: what it costs, in {@link Pricing.currency} when the product is
 * priced in it.
 */
export interface PricedGiftLength {
  /** How many months the pass holds the plan: 1, 3 or 12. */
  months: number
  /** What the gift costs, in the currency's smallest unit. */
  amount: number
  /** Lower-case ISO 4217 code. */
  currency: string
  /** The same per month: the amount divided by the months, unrounded. */
  monthly: number
  /**
   * How many percent it saves against as many months at the plan's
   * monthly price in the same currency, rounded down; absent when it saves
   * nothing.
   */
  savings?: number
}

/**
 * A plan's gift as a pass: the lengths it is sold for.
 */
export interface PricedPlanGift {
  /** One entry per length on sale, shortest first. */
  lengths: PricedGiftLength[]
}

/** What a pricing page shows of a pack: credits, or a feature or a plan sold for good, with one payment. */
export interface Pack {
  key: string
  productId: string
  name: string
  description: string | null
  amount: number
  currency: string
  credits?: PricedCredits
  /** The names of the features its buyer owns from then on, those of the `plan` it sells first; none for a pack of credits alone. */
  features: string[]
  /** The catalog keys of those features: what gates check, to match a pack to a feature. */
  featureKeys: string[]
  /** The catalog key of the plan its buyer holds for good, for a pack that sells one. */
  plan?: string
  /** Beside `plan`: the plans its buyer need not pay for any more, by key, that one and those that give nothing more. A subscription to one of them ends with the period paid for. */
  covers?: string[]
  /**
   * What one credit costs, in the currency's smallest unit (unrounded).
   * Absent for a pack the comparison skips: no credits, a custom or $0
   * price, credits that do not roll over, or a feature or a plan beside them.
   */
  perCredit?: number
  /**
   * How many percent less per credit than the costliest pack on the same
   * meter and currency, rounded down; absent when it is no cheaper.
   */
  lessPerCredit?: number
  /** The one pack whose credits cost least, among two or more comparable ones. */
  isBestValue: boolean
  /** The asked-for promotion ({@link Pricing.promotion}) on this pack, when it applies to it. */
  promotion?: PricedOffer
}

/**
 * One quota of a billing entity: how many its plan allows and how many it
 * holds. `limit` is the most any grant allows — `0` when none names the
 * quota, so a quota fails closed — or `'unlimited'`.
 *
 * @experimental
 */
export interface Quota {
  limit: number | 'unlimited'
  /** How many are counted: what `requireQuota` claimed, less what `releaseQuota` gave back. */
  used: number
  /**
   * What the quota counts, as the catalog's `description` says it
   * (`'projects'`): absent for a quota the catalog does not declare, which
   * only a grant names.
   */
  description?: string
}

/** What `getPricing` answers: the plans and packs on sale, in catalog order. */
export interface Pricing {
  plans: Plan[]
  packs: Pack[]
  /**
   * The currency the prices are in, lower-case ISO 4217: the one asked
   * for when the catalog prices it, else the catalog's own. A product with
   * no price in it shows its price in the catalog's.
   */
  currency?: string
  /** Every currency the catalog prices its products in, its own first: what a currency switch offers. */
  currencies?: string[]
  /**
   * The public promotion `getPricing` was asked for (`discount`: its key
   * or its code), when the catalog has one by that name; each price and
   * pack it applies to carries its `PricedOffer`. Shown only between
   * its `startsAt` and `endsAt`, which the page compares with its own clock.
   */
  promotion?: PricedPromotion
  /**
   * What the catalog's quotas count, in catalog order: how a pricing page
   * names the limits in {@link Plan.quotas}. Absent when the catalog
   * declares none.
   *
   * @experimental
   */
  quotas?: Array<{ key: string, description: string }>
  /**
   * Whether billing sells on this deployment yet: `false` on a production
   * deployment with no provider token or no production catalog, where a
   * pricing page reads "Plans open soon" and every checkout is refused
   * (`unavailable`, reason `not_launched`). `getPricing` always answers
   * it; left out, it reads as launched.
   */
  launched?: boolean
  /**
   * What the provider can do, as `getBilling` returns it: a pricing page
   * read without a session hides what the provider cannot do, a pause
   * say. `getPricing` always answers it.
   */
  capabilities?: BillingCapabilities
}

/** A plan change scheduled for a later date, by catalog key: a downgrade at the period's end. */
export interface PlanChange {
  /** The plan's catalog key. */
  plan: string
  /** The interval of the price it moves to; `null` for a product the catalog no longer names. */
  interval: CatalogInterval | null
  /** When it applies, epoch ms. */
  appliesAt: number
}

/** A plan pass the billing entity holds: the plan, gifted until its end, with no card and no renewal. */
export interface PlanPass {
  /** The plan's catalog key. */
  plan: string
  /** The months it was gifted for; absent for a reverse trial. */
  months?: number
  /** Epoch ms. */
  startedAt: number
  /** Epoch ms. */
  endsAt: number
  /** The reverse trial's pass, not a gift. */
  trial?: true
}

/** A pack the billing entity owns for good: what one payment bought, a feature or a plan. */
export interface OwnedPack {
  /** The pack's catalog key. */
  pack: string
  /** Its name, as the catalog has it. */
  name: string
  /** Since when, epoch ms. */
  since: number
  /** The catalog key of the plan it holds, for a pack that sells one. */
  plan?: string
}

/**
 * A subscription as `getBilling` reads it, the same on every provider:
 * its plan by catalog key, times in epoch ms. Built from the
 * `billingSubscriptions` records, never from a provider's own shape.
 */
export interface Subscription {
  /** The provider's subscription id: what a lifecycle call's `subscriptionId` names. A plan pass reads as `pass:<giftId>`, a plan held for good as `owned:<pack>`. */
  id: string
  /** The plan's catalog key. A product the catalog no longer names reads as its provider product id. */
  plan: string
  /** The interval its price bills at; `null` for a product the catalog does not name. */
  interval: CatalogInterval | null
  /** `ended` is final. */
  status: SubscriptionStatus
  /** It ends at the period's end instead of renewing. */
  cancelAtPeriodEnd: boolean
  /** When it started, epoch ms. */
  startedAt: number
  currentPeriodStart: number
  /** When the period ends and the next charge falls; `null` once ended. */
  currentPeriodEnd: number | null
  /** When the trial ends, while one runs or after it did; `null` for none. */
  trialEnd: number | null
  /** When it ended; `null` while it runs. */
  endedAt: number | null
  /** When a paused subscription resumes; `null` for none. */
  resumesAt: number | null
  /** What each renewal charges before tax, in the currency's smallest unit; `null` where the provider does not say. */
  amount: number | null
  currency: string | null
  /** The plan change scheduled for a later date; `null` for none. */
  pendingChange: PlanChange | null
  /** The catalog's free plan, or a retired plan at nothing. */
  free?: true
  /** A plan pass, read as the plan it holds. */
  pass?: PlanPass
  /** A plan held for good, read as the plan: paid for once, with no renewal and nothing to cancel. */
  owned?: OwnedPack
}

/** One credit balance of the billing entity, on a meter the catalog names. */
export interface CreditBalance {
  /** The meter's catalog name (`meters.<key>`). */
  meter: string
  balance: number
  /** What the meter counts, when the catalog names its unit. */
  unit?: MeterUnit
  /** When the granting plan's period ends, epoch ms; absent for credits from packs alone. */
  cycleEnd?: number
  /** Whether any of the balance carries into the next cycle. */
  rollover?: boolean
}

/** A plan that still runs at the provider the app billed with before it changed `BILLING_PROVIDER`. Only that provider can change or cancel it. */
export interface FormerPlan {
  provider: BillingProviderName
  /** The plan's catalog key; `null` where `billing.generated.ts` no longer holds that provider's ids. */
  plan: string | null
  /** When it ends, epoch ms, for one set to end before the app changed its provider; `null` for one that renews there. */
  endsAt: number | null
}

/** The checkout the billing entity has open: what a second `createCheckout` returns. */
export interface OpenCheckout {
  /** The plan's catalog key, for a plan; absent for a pack. */
  plan?: string
  interval?: CatalogInterval
  /** The pack's catalog key, for a pack. */
  pack?: string
  url: string
  /** Epoch ms. */
  expiresAt: number
}

/**
 * What `getBilling` reads: the billing entity's plan, its subscriptions,
 * credits and open checkout, what the caller may do, and what the provider
 * can. `null` from `getBilling` for a caller who may not read it.
 */
export interface Billing {
  provider: BillingProviderName
  /** What the provider can do: a pause or a refund shows only where it can. */
  capabilities: BillingCapabilities
  /** The caller may buy and manage the billing: check out, change, cancel, pause or resume the plan, open the portal. */
  canManage: boolean
  /**
   * A checkout of a plan with a trial starts it: no paid plan runs here, and
   * the workspace's owner had no trial in any workspace of theirs. `false`
   * too while a checkout of another of them holds it, and when no plan on
   * sale has one.
   */
  canTrial: boolean
  /** The cancel flow has a save offer for some reason. */
  saveOffers: boolean
  /** A paid checkout joins email topics with `softOptIn`, so a checkout shows the notice and its box. */
  softOptIn: boolean
  /** The current plan's catalog key: the free plan's key on the free plan; `null` with no plan at all. */
  plan: string | null
  /** The current subscription, a plan pass or a plan held for good read as one; `null` on the free plan with no record of it. */
  subscription: Subscription | null
  /** Every live subscription: more than one only with `multipleSubscriptions`. */
  subscriptions: Subscription[]
  /** The plan pass the entity holds, `null` for none. */
  pass: PlanPass | null
  /** The packs it owns for good, a feature or a plan each, the first one first; whatever its plan is now. */
  owned: OwnedPack[]
  /** The plans and packs that would give it nothing it does not own for good, by catalog key: a checkout of one is refused (`forbidden`, reason `already_owned`). */
  covered: { plans: string[], packs: string[] }
  /** The paid plan the entity still has at a former provider, `null` for none. Neither `plan` nor `subscription` reads it. */
  former: FormerPlan | null
  credits: CreditBalance[]
  /**
   * The newest checkout the caller opened and can still pay through, as a
   * second `createCheckout` would return it. `null` for none, and always for
   * a member who does not manage the billing, another manager, or an
   * administrator visiting the account: its link is a way to pay.
   */
  checkout: OpenCheckout | null
}

/** What closing a spend did to its meter's balance. */
export interface SettleOutcome {
  /** `false` when there was nothing to settle: the spend settled before, or it was nothing. */
  settled: boolean
  /** The credits handed back to the balance. */
  released: number
  balance: number
  /** The balance without this spend. */
  balanceBefore: number
  /** The scheduled release of an abandoned stream, to cancel. */
  releaseJobId?: string
}
