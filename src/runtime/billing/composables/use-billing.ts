import type { FunctionReference } from 'convex/server'
import { computed, inject, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { useAction, ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { useActions } from '../../core/utils/actions'
import { useBillingAccess } from '../utils/billing-access'
import { failedCheckout, finishingCheckout } from '../utils/checkout-return'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { useBackendNamespace } from '../../core/utils/namespace'
import { addMonths, type CatalogInterval, type MeterUnit } from '../../../convex/billing/catalog.js'
import { planChangeRule } from '../../../convex/billing/plan-change.js'
import type { Billing, EntitlementBenefit, EntitlementMeter, PricedTrial, Pricing, Quota, Subscription } from '../../../convex/billing/types/records.js'
import type { CancellationReason, ClientProrationBehavior } from '../../../convex/billing/types/base.js'
import type { Order } from '../../../convex/billing/types/options.js'
import type { Campaign } from '../../../convex/events/funnel.js'
import type { SubscriptionStatus } from '../../../convex/billing/providers/records.js'
import type { BillingCapabilities } from '../../../convex/billing/providers/provider.js'
import type { CancelFlow, CancelOutcome, SaveOffer, Withdrawal } from '../../../convex/billing/types/lifecycle.js'
import { openUrl } from '../../core/utils/open-url'
import { toDate } from '../../core/utils/format'
import { usePassed } from '../../core/utils/tick'
import { createCheckout, notConfigured } from './billing-provider'

export type { Campaign, CancelFlow, CancelOutcome, SaveOffer, Withdrawal }
export type { Billing, Subscription } from '../../../convex/billing/types/records.js'
export type { Order } from '../../../convex/billing/types/options.js'
export type { SubscriptionStatus } from '../../../convex/billing/providers/records.js'
export type { BillingCapabilities } from '../../../convex/billing/providers/provider.js'

// The helpers the billing composables and components share live in
// core/utils/format.ts and billing-provider.ts; the auto-imported one and the
// provider's are re-exported here and documented on this module's reference
// page. TypeDoc lists a page's symbols by declaring file, then position.
export { formatMoney } from '../../core/utils/format'
export { createCheckout, createProviderPager } from './billing-provider'

/**
 * What a checkout sells: one item of the catalog, by its keys. A plan at an
 * interval (`{ plan: 'pro', interval: 'year' }`; its monthly price, or its
 * only one, when `interval` is left out), or a credit pack
 * (`{ pack: 'credits500' }`).
 */
export type CheckoutItem
  = | { plan: string, interval?: CatalogInterval, pack?: never }
    | { pack: string, plan?: never, interval?: never }

/**
 * A plan's price, by its keys: what a plan change moves to. Its monthly
 * price, or its only one, when `interval` is left out.
 */
export interface PlanPrice {
  /** The plan's catalog key. */
  plan: string
  interval?: CatalogInterval
}

/**
 * One spend as the credit ledger settled it, the record of consumption
 * history: its `externalId` as `id`, its name and its `units`.
 */
export type UsageEvent = {
  id: string
  /** ISO timestamp of the event. */
  timestamp: string
  /** The spend's name (the meter's event name). */
  name: string
  units?: number
  /** What the meter counts, beside `units` when the catalog names its unit. */
  unit?: MeterUnit
  metadata?: Record<string, string | number | boolean>
} & Record<string, unknown>

/**
 * A page of billing history. The packaged functions page by cursor:
 * `nextCursor` starts the next page, and is absent on the last. A function
 * of your own may page by number instead, with its totals in `pagination`.
 */
export interface BillingPage<Item> {
  items: Item[]
  pagination?: { totalCount: number, maxPage: number }
  nextCursor?: string
}

/**
 * A plan change scheduled for the start of the next period. Seats are
 * deliberately absent: this package does not do per-seat billing.
 */
export interface PendingPlanChange {
  /** The plan the subscription switches to, by its catalog key. */
  plan: string
  /** The interval of the price it moves to; `null` for a product the catalog no longer names. */
  interval: CatalogInterval | null
  /** When the change takes effect. */
  appliesAt: Date
}

/** A billing interval a plan is priced at, as a plan change reads it. */
export type PlanChangeInterval = CatalogInterval

/**
 * What a plan change would do, before it is made ({@link UseBillingReturn.changeOf}):
 * when it takes effect, how the current period's difference is settled,
 * and the rule that decided it. The same rule the server applies
 * (`backend.billing.changePlan`), for a switch made with
 * `changePlan(price, { proration: 'invoice' })`, the one the packaged
 * confirmations make, so a confirmation of your own that switches the same
 * way says what the switch will do. A `changePlan` without `proration`
 * settles by the organization's default instead, which may defer the
 * charge to the next invoice or schedule the switch for the period's end.
 */
export interface PlanChangePreview {
  /** The plan the subscription would switch to, by its catalog key. */
  plan: string
  /** The interval it bills at, when known. */
  interval?: PlanChangeInterval
  /** The interval the subscription bills at now, when known. */
  fromInterval?: PlanChangeInterval
  /**
   * `'now'`: the subscription moves at once. `'period_end'`: the change is
   * scheduled for the end of the current period and reads back as
   * `pendingChange` until then.
   */
  applies: 'now' | 'period_end'
  /** When a scheduled change takes effect (the current period's end); `null` for one made at once, or while the period's end is not known. */
  appliesAt: Date | null
  /**
   * How the switch is settled. `'now'`: money changes hands at once — the
   * current period's difference, prorated, is charged or credited; during
   * a trial, the new plan's first period is charged, as a switch to a plan
   * with no trial (or a shorter one, already over) ends the trial.
   * `'none'`: nothing is settled now — the change waits for the period's
   * end and the new price is charged from the renewal on, or, during a
   * trial, the trial carries over to the new plan and nothing is charged
   * until it ends.
   */
  proration: 'now' | 'none'
  /**
   * `true` while the subscription is in its trial: the switch then
   * settles no difference, and `proration` says whether the trial carries
   * over (`'none'`) or ends with a charge (`'now'`). A change that waits
   * applies when the trial ends.
   */
  trial: boolean
  /**
   * Why it waits, when it does: `'cheaper'` for a price that charges less
   * than the subscription does now, `'paid_year'` for a yearly price left
   * for a monthly one. Either runs out the period paid for, whose credits
   * were granted up front. `null` for a change made at once.
   */
  rule: 'cheaper' | 'paid_year' | null
}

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

type EmptyArgs = Record<string, never>
type Query<Result> = FunctionReference<'query', 'public', EmptyArgs, Result>

/** Feature-gating state for the current user, as returned by `getFeatures`. */
export interface Features {
  /** Active product ids the user is subscribed to. */
  plans: string[]
  /** Granted benefits. */
  benefits: EntitlementBenefit[]
  /**
   * Every quota the catalog declares or a grant names, by key. Absent from
   * a backend older than plan quotas. Experimental.
   */
  quotas?: Record<string, Quota>
}

/** Prepaid credit balances for the current user, as returned by `getCredits`. */
export interface Credits {
  /** Each meter's balance, with the friendly name the catalog gives it (`meters.<key>`) when it has one. */
  meters: Array<EntitlementMeter & { name?: string }>
}

/**
 * Pre-filled customer details for a checkout session.
 * The email goes to every provider's checkout, except on Polar where people
 * pay for themselves: there it is their account's. The name goes where the
 * checkout takes one (`capabilities.prefillName`: Polar and Dodo).
 */
export interface CheckoutPrefill {
  name?: string
  email?: string
}

/**
 * Args of the `createCheckout` action: one catalog item, a plan by
 * `plan` and `interval` or a pack by `pack`. The server sells only the
 * app's catalog and returns only to the site; the trial is the product's
 * own, and a discount by id is the server's to apply.
 */
export type CheckoutArgs = {
  plan?: string
  interval?: CatalogInterval
  pack?: string
  origin: string
  successUrl: string
  subscriptionId?: string
  metadata?: Record<string, string>
  locale?: string
  /** The currency to pay in, one the catalog prices (`usePricing().currencies`). */
  currency?: string
  prefill?: CheckoutPrefill
  /** Let the customer type a discount code (default `true`). */
  allowDiscountCodes?: boolean
  /** A discount code to apply up front (a campaign link's), checked by the provider. */
  discountCode?: string
  /** A public promotion of the catalog, by its key. */
  discount?: string
  /** The visitor's IP address, a location hint for Polar alone (country and currency, which the buyer can change): read from `/api/backend/visitor-ip`. */
  customerIpAddress?: string
  /** Campaign attribution, stored as `utm_*` metadata. */
  utm?: Campaign
}

/**
 * The billing functions, which `backend/backend.ts` deploys once `defineBackend` has the `billing` key.
 * Supplied automatically from the injected `api.backend`;
 * pass `options.api` to override.
 */
export interface BillingApi {
  getBilling?: Query<Billing | null>
  getPricing?: FunctionReference<'query', 'public', { currency?: string, discount?: string }, Pricing>
  createCheckout?: FunctionReference<'action', 'public', CheckoutArgs, { url: string }>
  createPortal?: FunctionReference<'action', 'public', { returnUrl?: string }, { url: string }>
  // Every lifecycle action takes an optional `subscriptionId`: the server
  // resolves the caller's own single live subscription without it, and needs
  // it once `multipleSubscriptions` lets one account hold several.
  changePlan?: FunctionReference<'action', 'public', { subscriptionId?: string, plan: string, interval?: CatalogInterval, proration?: ClientProrationBehavior }, null>
  cancelSubscription?: FunctionReference<'action', 'public', { subscriptionId?: string, atPeriodEnd?: boolean, reason?: CancellationReason, comment?: string, offer?: false }, CancelOutcome | null>
  getCancelFlow?: FunctionReference<'query', 'public', { subscriptionId?: string }, CancelFlow | null>
  acceptSaveOffer?: FunctionReference<'action', 'public', { offerId: string }, null>
  getWithdrawal?: Query<{ periods: Withdrawal[] } | null>
  withdraw?: FunctionReference<'action', 'public', { subscriptionId?: string, orderId?: string }, { withdrawnAt: number }>
  uncancelSubscription?: FunctionReference<'action', 'public', { subscriptionId?: string }, null>
  cancelPlanChange?: FunctionReference<'action', 'public', { subscriptionId?: string }, null>
  pauseSubscription?: FunctionReference<'action', 'public', { subscriptionId?: string, resumesAt?: number }, null>
  resumeSubscription?: FunctionReference<'action', 'public', { subscriptionId?: string }, null>
  listOrders?: FunctionReference<'action', 'public', OrdersArgs, BillingPage<Order> | Order[] | null>
  getInvoiceUrl?: FunctionReference<'action', 'public', { orderId: string }, { url: string } | null>
  listUsageEvents?: FunctionReference<'action', 'public', UsageArgs, BillingPage<UsageEvent> | UsageEvent[] | null>
  getFeatures?: Query<Features | null>
  getCredits?: Query<Credits | null>
  syncEntitlements?: FunctionReference<'action', 'public', { checkoutId?: string }, null>
  createGiftCheckout?: FunctionReference<'action', 'public', GiftCheckoutArgs, { url: string }>
  listGifts?: FunctionReference<'query', 'public', { direction: 'received' | 'sent' }, ReceivedGift[] | SentGift[] | null>
  claimGift?: FunctionReference<'action', 'public', { giftId: string, successUrl?: string, workspaceId?: string }, { url: string | null }>
  resendGift?: FunctionReference<'action', 'public', { giftId: string }, null>
  changeGiftRecipient?: FunctionReference<'action', 'public', { giftId: string, recipientEmail: string }, null>
  rescheduleGift?: FunctionReference<'action', 'public', { giftId: string, deliverAt: number }, null>
  cancelGift?: FunctionReference<'action', 'public', { giftId: string }, null>
}

/** Args of the `listOrders` action: `cursor` is the `nextCursor` of the page before; `page` counts from 1, for a function that pages by number. */
export type OrdersArgs = { page?: number, limit?: number, cursor?: string }

/** Args of the `listUsageEvents` action (provider event history for one meter). */
export type UsageArgs = {
  /** A configured credit-meter name, or a raw meter id. */
  meter?: string
  page?: number
  limit?: number
  /** The `nextCursor` of the page before. */
  cursor?: string
  /** Epoch milliseconds — only events at or after this moment. */
  startTimestamp?: number
  /** Epoch milliseconds — only events at or before this moment. */
  endTimestamp?: number
}

/**
 * Args of the `createGiftCheckout` action: the purchaser's own checkout of a gift
 * for someone else: a credit pack by its catalog key, or a plan as a pass by
 * its key and a length in months.
 */
export type GiftCheckoutArgs = {
  /** The credit pack's catalog key (`credits500`). */
  pack?: string
  /** A plan's catalog key, with its `months`: a plan pass. */
  plan?: string
  months?: number
  recipientEmail: string
  message?: string
  /** When the notice goes out and the recipient may claim it, epoch milliseconds, up to a year ahead. */
  deliverAt?: number
  origin: string
  successUrl: string
  metadata?: Record<string, string>
  /** The currency to pay in, one the pack's gift is priced in. */
  currency?: string
}

/**
 * A gift addressed to the current user (`listGifts({ direction: 'received' })`): paid and
 * claimed ones only, with the sender's name but never their email or a
 * billing id.
 */
export interface ReceivedGift {
  id: string
  /** The sender's name, at most 40 characters with no links. */
  purchaserName?: string
  /** The credit pack's catalog key. */
  pack?: string
  /** For a plan pass, the plan's catalog key and how many months it lasts. */
  plan?: string
  months?: number
  productIds: string[]
  /** The sender's plain-text message, shown only inside the app. */
  message?: string
  /** `'paid'` (claimable) → `'claimed'`. */
  status: string
  createdAt: number
  paidAt?: number
  /** When the gift was delivered: from then it is listed and claimable. */
  deliveredAt?: number
  claimedAt?: number
}

/** A plan pass a workspace holds: gifted until `endsAt`, with no card and no renewal. */
export interface GiftedPass {
  /** The plan's catalog key. */
  plan: string
  /** How many months it was given for. */
  months?: number
  startedAt: Date
  endsAt: Date
  /** A reverse trial's pass: the workspace started on it, nobody gave it. */
  trial?: true
}

/** Where a gift the signed-in person sent stands. */
export type SentGiftStatus = 'scheduled' | 'delivered' | 'claimed' | 'refunded'

/**
 * A gift the current user sent (`listGifts({ direction: 'sent' })`): what it is, who it
 * goes to, and where it stands. Never a billing id.
 */
export interface SentGift {
  id: string
  /** The gift's catalog key: the pack's, or the plan's for a pass. */
  item: string
  /** For a plan pass, the plan and its length in months. */
  plan?: string
  months?: number
  recipientEmail: string
  message?: string
  status: SentGiftStatus
  createdAt: number
  /** The date the notice goes out (the payment's own moment when no date was chosen). */
  deliverAt?: number
  paidAt?: number
  deliveredAt?: number
  claimedAt?: number
}

/**
 * Per-call checkout overrides for {@link UseBillingReturn.checkout}. The
 * trial is the plan's own (the catalog's `trial`): a different one, or a
 * promotion without a code, is the server's choice — see
 * `backend.billing.checkout`.
 */
export interface CheckoutOptions {
  /** Your own keys: the server refuses the ones the package reads back. */
  metadata?: Record<string, string>
  locale?: string
  /**
   * The currency to pay in, lower-case ISO 4217: one the catalog prices the
   * product in (`usePricing().currencies`); the server refuses any other
   * as `invalid_input` (`currency`). Omit for the catalog's own.
   */
  currency?: string
  /** Where checkout returns the customer afterwards, on the site's own origin. Defaults to the current URL. */
  successUrl?: string
  /** Open in the same tab instead of a new one (redirect checkout). */
  redirect?: boolean
  /** Pre-filled customer details — defaults the customer can still change. */
  prefill?: CheckoutPrefill
  /** Let the customer type a discount code (default `true`). */
  allowDiscountCodes?: boolean
  /**
   * A discount code to apply up front — a campaign link's, say. The
   * provider checks it like one the customer typed; one it refuses rejects
   * the checkout as `invalid_input` (`discountCode`).
   */
  discountCode?: string
  /**
   * A public promotion of the catalog to apply, by its key (`'launch'`): a
   * discount with a code, for a product it applies to. Any other key, or
   * one the provider no longer redeems (ended, used up), rejects the
   * checkout as `invalid_input` (`discount`): check out again without it
   * to sell at the regular price. Not beside `discountCode`.
   */
  discount?: string
  /** Campaign attribution (a campaign link's UTM parameters), stored as `utm_*` metadata. */
  utm?: Campaign
  /**
   * The EU soft opt-in's box, where your checkout shows one
   * (`useBilling().softOptIn`): `true` when the person ticked "Don't email
   * me", `false` when they left it. Omit it where no box shows: the paid
   * order then joins no topic.
   */
  emailOptOut?: boolean
  /**
   * For a credit pack whose use starts at once, sold to people in the EU:
   * `true` once the buyer ticked a box labelled with `DIGITAL_CONSENT.text`
   * (`nuxt-backend/billing`), or your translation of it: they keep 14 days
   * to withdraw for the credits they don't use. `'content'` for a pack that
   * is digital content, under `DIGITAL_CONTENT_CONSENT.text`: they lose the
   * right. The server records
   * the proof and emails the buyer a confirmation. `false` rejects the
   * checkout as `invalid_input` (`digitalConsent`), so keep the buy button
   * off until the box is ticked. Omit it where no box shows.
   */
  digitalConsent?: boolean | 'content'
}

export interface UseBillingOptions {
  /** Override the injected `api.backend` (or individual references). */
  api?: BillingApi
}

/**
 * Which subscription a lifecycle call acts on. Omit for the account's single
 * live subscription; required once the backend runs with
 * `multipleSubscriptions` and one account can hold several at a time (the ids
 * are on {@link UseBillingReturn.subscriptions}).
 */
export interface SubscriptionTargetOptions {
  subscriptionId?: string
}

/** Per-call options for {@link UseBillingReturn.changePlan}. */
export interface ChangePlanOptions extends SubscriptionTargetOptions {
  /**
   * How to settle the mid-period difference. Defaults to the provider setting.
   * Client-selectable behaviours only — see `Proration` in `nuxt-backend/billing` has the server's own too.
   */
  proration?: ClientProrationBehavior
}

/** Per-call options for {@link UseBillingReturn.cancel}. */
export interface CancelOptions extends SubscriptionTargetOptions {
  /**
   * Keep access until the period the customer paid for ends (default `true`).
   * `false` revokes immediately — no refund is implied either way.
   */
  atPeriodEnd?: boolean
  /** Churn reason, recorded on the subscription for the provider's analytics. */
  reason?: CancellationReason
  /** The customer's own words. Visible to them in the provider's portal. */
  comment?: string
  /**
   * `false` cancels now, past the save offer the reason may have
   * (`billing.lifecycle.saveOffers`): "Cancel my plan" on the
   * offer's screen.
   */
  offer?: false
}

/** Per-call options for {@link UseBillingReturn.pause}. */
export interface PauseOptions extends SubscriptionTargetOptions {
  /**
   * When the subscription should resume by itself (epoch ms or `Date`). Must be
   * after the current period end; omit to keep it paused until `resume()`.
   */
  resumesAt?: number | Date
}

export interface UseBillingReturn {
  /**
   * The current subscription, as the server holds it (`getBilling`):
   * its plan and interval by catalog key, its status, and its times as
   * epoch ms. `undefined` while loading. A gifted plan pass is one marked
   * `pass`. `null` without one: on the free plan, which is no subscription
   * (`plan` names it), with no plan at all, or signed out.
   */
  subscription: ComputedRef<Subscription | null | undefined>
  /** Every subscription for the billing entity (incl. ended ones and expired trials), or `undefined` while loading. */
  subscriptions: ComputedRef<Subscription[] | undefined>
  /**
   * The catalog key of the current plan (`'pro'`), the free plan's when
   * free (`'free'`). `null` without one: the catalog has no free plan,
   * billing is off, or signed out. `undefined` while loading.
   */
  plan: ComputedRef<string | null | undefined>
  /** `true` once a paid subscription is known: one that is not the free plan. */
  isSubscribed: ComputedRef<boolean>
  /** `true` once it's known the user is on the free plan, or on no subscription at all. */
  isFree: ComputedRef<boolean>
  /**
   * The plan pass the workspace holds, gifted for a time: the plan's catalog
   * key, how many months it was given for, and when it started and ends.
   * `null` when there is none. A pass reads as a plan held, not as the free
   * plan: `isSubscribed` is `true` and `isFree` `false` while it runs.
   */
  pass: ComputedRef<GiftedPass | null>
  /** `true` until the subscription state has loaded (always `false` when signed out, and once a read failed). */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while an action (checkout, portal, a lifecycle change, …) runs. */
  isPending: ComputedRef<boolean>
  /**
   * What the provider supports (`pausesUntil`, `prefillName`, …), as the
   * server reports it; `null` until known.
   */
  capabilities: ComputedRef<BillingCapabilities | null>
  /**
   * Whether the caller may buy and manage the billing — check out, change,
   * cancel, pause or resume the plan, open the portal — as the server
   * decides it (`getBilling`), with the same fresh
   * reads: a workspace's owner and admins may, its other members read the
   * plan and spend the credits, an administrator impersonating someone may
   * not, and with `billTo: 'user'` every account manages its own. `true`
   * while that is not known (signed out, loading), so a pricing page still
   * shows its plans to a visitor; the server refuses whoever it must either
   * way (`forbidden`, reason `not_billing_manager`).
   */
  canManage: ComputedRef<boolean>
  /**
   * Whether a checkout of a plan with a trial starts it, as the server
   * decides it (`getBilling`): one trial per owner, over every workspace of
   * theirs, whatever became of it, and none while a paid plan runs. A page
   * of yours shows a price's `trial` while this is `true`, as
   * `<PricingTable>` does; without it the checkout asks for the full price.
   * `true` for a signed-out visitor, `false` until known.
   */
  canTrial: ComputedRef<boolean>
  /**
   * Whether the cancel flow has a save offer for some reason
   * (`billing.lifecycle.saveOffers`): the billing section of
   * `/settings` then opens `<CancelFlow>` for "Cancel plan". `false` until
   * known.
   */
  saveOffers: ComputedRef<boolean>
  /**
   * Whether a paid checkout joins the topics with `softOptIn` (the EU soft
   * opt-in, `email.topics`): `<PricingTable>` and
   * `<BillingCheckoutLink>` then show the notice and its "Don't email me"
   * box, and a checkout of yours should too (`checkout(item, { emailOptOut })`).
   * `false` until known.
   */
  softOptIn: ComputedRef<boolean>
  /**
   * Whether the provider pauses a plan until a date (`pause({ resumesAt })`),
   * so the billing section of `/settings` offers its pause: Polar does.
   * Stripe Managed Payments pauses nothing, and Dodo and Creem pause only
   * until `resume()`, so it is `false` there. `true` until known.
   */
  canPause: ComputedRef<boolean>
  /**
   * Why the last action failed, else why the billing state could not be
   * read, else `null`. An action clears its own failure when the next one
   * starts.
   */
  error: ComputedRef<BackendError | null>
  /**
   * The subscription's status (`active`, `trialing`, `past_due`, `paused`,
   * `ended`, …): the free plan's (`active`) when it is a subscription,
   * `null` without any subscription, `undefined` while loading.
   */
  status: ComputedRef<SubscriptionStatus | null | undefined>
  /** `true` when the subscription is set to end when the paid period does. */
  cancelAtPeriodEnd: ComputedRef<boolean>
  /**
   * When a paused subscription resumes by itself, `null` when nothing is
   * scheduled. Kept from the subscription's webhooks and from the response
   * of `pause`, so it reads back as soon as the pause call returns: since
   * `pause` takes effect at the end of the period, it is set while
   * `isPaused` is still `false`.
   */
  resumesAt: ComputedRef<Date | null>
  /** End of the trial period, `null` when the plan has no trial. */
  trialEnd: ComputedRef<Date | null>
  /** `true` while the subscription is in its trial period; it turns `false` when `trialEnd` comes. */
  isTrialing: ComputedRef<boolean>
  /** `true` while the subscription is paused (its `status` is `paused`). */
  isPaused: ComputedRef<boolean>
  /**
   * `true` while a payment failed and the provider retries it (the
   * `status` is `past_due`): the plan still runs, and the customer updates
   * the payment method in the portal (`portal()`).
   */
  isPastDue: ComputedRef<boolean>
  /**
   * `true` while the page refreshes the entitlements after the customer came
   * back from checkout: the checkout-return plugin found the checkout's id
   * on the address, took it off and is syncing once. The new plan reads
   * back as soon as it is `false` again.
   */
  isFinishingCheckout: ComputedRef<boolean>
  /**
   * `true` after the customer came back from a checkout whose payment
   * failed, until the next one starts: `<PricingTable>` and the billing
   * section of `/settings` then say so. Only Dodo sends them back; the other
   * providers keep them at the checkout to try again. It comes from the
   * address, so it is words for the page, never proof.
   */
  hasFailedCheckout: ComputedRef<boolean>
  /**
   * The plan change scheduled for the start of the next period, `null` when
   * none. Kept from the subscription's webhooks and from the response of a
   * plan change, so it reads back as soon as `changePlan` returns.
   */
  pendingChange: ComputedRef<PendingPlanChange | null>
  /**
   * What switching the subscription to `price` would do — when it takes
   * effect, how the period's difference is settled, and why — before
   * `changePlan(price, { proration: 'invoice' })` makes it: what a
   * confirmation step says. Name the `interval`: this reads no catalog, so
   * it cannot tell a plan's only price. Pass the price's `trial`, `amount`
   * and `currency` as `usePricing()` lists them, so a trial carried over is
   * told from one that ends, and a cheaper price from a dearer one; without
   * them a running trial reads as carried over, and a cheaper price as one
   * taken at once. A price that charges less in the subscription's
   * currency, and a yearly price left for a monthly one, wait for the end
   * of the period paid for; any other change applies at once, settling the
   * period's difference then, or during a trial carrying the trial over
   * when the new plan has one. `null` without a
   * paid subscription to change (none, the free plan, a gifted pass, still
   * loading), and for the price it is already on. Reactive: call it inside
   * a `computed` or the template.
   */
  changeOf: (price: Required<PlanPrice> & { trial?: PricedTrial | null, amount?: number, currency?: string }) => PlanChangePreview | null
  /**
   * Open a checkout for one item of the catalog — a plan at an interval
   * (`{ plan: 'pro', interval: 'year' }`) or a credit pack
   * (`{ pack: 'credits500' }`) — and return its URL.
   */
  checkout: (item: CheckoutItem, options?: CheckoutOptions) => Promise<string>
  /** Open the billing customer portal (returns the URL). */
  portal: (options?: { returnUrl?: string, redirect?: boolean }) => Promise<string>
  /**
   * Switch the active subscription to another plan or interval
   * (`{ plan: 'team', interval: 'year' }`). To a price that charges less,
   * and from a yearly price to a monthly one, the switch waits for the end
   * of the period paid for, whatever `proration` says: it reads back as
   * `pendingChange`. Without
   * `proration` the organization's default settles it; `changeOf`
   * describes the switch made with `proration: 'invoice'`, as the packaged
   * confirmations make it.
   */
  changePlan: (price: PlanPrice, options?: ChangePlanOptions) => Promise<void>
  /**
   * Cancel the active subscription — at period end by default, with the
   * customer's optional reason and comment, which go with the cancellation
   * itself. Where the reason has a save offer
   * (`billing.lifecycle.saveOffers`) and nothing bars one, it
   * answers `{ offer }` instead, and cancels nothing: the next call, or one
   * with `offer: false`, cancels. Otherwise `{ canceled: true, endsAt }`
   * (epoch ms, when the plan ends). Rejects as `invalid_input` (reason
   * `cancel_scheduled`) when it is already set to cancel: the provider takes
   * one cancellation per period.
   */
  cancel: (options?: CancelOptions) => Promise<CancelOutcome>
  /**
   * Accept the save offer `cancel` answered with: the server applies what it
   * made (a pause, a downgrade at the period's end, a discount), once.
   * Rejects as `invalid_input` (`offer`) for an offer it did not make, one
   * already taken, or one no longer open.
   */
  acceptOffer: (offer: SaveOffer | string) => Promise<void>
  /**
   * Undo a pending cancellation, putting the subscription back on renewal.
   * Rejects as `invalid_input` (reason `no_cancel_scheduled`) when none is set.
   */
  uncancel: (options?: SubscriptionTargetOptions) => Promise<void>
  /**
   * Undo the plan change scheduled for the next period (`pendingChange`),
   * so the subscription renews on the plan it has. Rejects as
   * `invalid_input` (reason `no_change_scheduled`) when none is scheduled.
   */
  cancelPlanChange: (options?: SubscriptionTargetOptions) => Promise<void>
  /** Pause the subscription at the end of the current period. */
  pause: (options?: PauseOptions) => Promise<void>
  /** Resume a paused subscription immediately (starts a new billing period). */
  resume: (options?: SubscriptionTargetOptions) => Promise<void>
}

/** Fetches one page from a provider-history action. */
export type PageFetcher<Item> = (args: { page: number, limit?: number, cursor?: string }) => Promise<BillingPage<Item> | Item[] | null>

/** Reactive paging over a provider history endpoint (see {@link createProviderPager}). */
export interface ProviderPager<Item> {
  /** The current page's records — `undefined` until the first load resolves. */
  items: Ref<Item[] | undefined>
  /** The page being shown, from 1. */
  page: Ref<number>
  /** Total records across all pages, once it is known: at the last page, or from the start where the function pages by number. */
  total: ComputedRef<number | undefined>
  /** Number of pages, once it is known: at the last page, or from the start where the function pages by number. */
  pageCount: ComputedRef<number | undefined>
  /** Whether a further page exists. */
  hasMore: ComputedRef<boolean>
  /** Whether an earlier page exists. */
  hasPrevious: ComputedRef<boolean>
  /** Whether a load is in flight. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** Why the last load failed (see `failureOf`), `null` otherwise. Loads never reject. */
  error: ComputedRef<BackendError | null>
  /** Reload the current page. */
  refresh: () => Promise<void>
  /** Load the next page (no-op at the end). */
  next: () => Promise<void>
  /** Load the previous page (no-op on page 1). */
  previous: () => Promise<void>
  /** Jump to a page: by cursor, as far as the one after the last page read. */
  goTo: (page: number) => Promise<void>
}

/** Options for {@link createProviderPager}. */
export interface ProviderPagerOptions {
  /** Records per page. Reactive — changing it reloads from page 1. */
  limit?: MaybeRefOrGetter<number | undefined>
  /** Load the first page on mount. Default `true`. */
  immediate?: boolean
  /** While this is `false` the pager stays empty and never calls out. */
  enabled?: () => boolean
  /** Extra reactive inputs that should reload from page 1 when they change. */
  watchSources?: () => unknown
  /**
   * Who reads (the account and its active workspace): when it changes, the
   * history on screen is another billing entity's, so it clears at once,
   * not only once the new reader's first page arrives.
   */
  reader?: () => unknown
}

/** Per-call options for `useGifts().send`. */
export interface GiftOptions {
  /** A plain-text note of at most 500 characters, no links, shown to the recipient inside the app. */
  message?: string
  metadata?: Record<string, string>
  /** Where the purchaser returns after paying. Defaults to the current URL. */
  successUrl?: string
  /** Open in the same tab instead of a new one (redirect checkout). */
  redirect?: boolean
  /**
   * The currency to pay in, lower-case ISO 4217: one the catalog prices the
   * pack in (`usePricing().currencies`); one it does not is refused as
   * `invalid_input` (`currency`). Omit for the catalog's own.
   */
  currency?: string
}

/**
 * Reactive billing state plus the full subscription lifecycle — checkout,
 * portal, plan change and undoing a scheduled one, cancel (with its save
 * offer) and uncancel, pause/resume — linked to your auth user. Works with no arguments via the auto-provided `api.backend`
 * namespace; pass `{ api }` to override.
 *
 * Follows the composable conventions: the reads never throw (a failed read
 * shows in `error`), and every action resolves or rejects with the error the
 * call threw, mirrors it into `error` and counts toward `isPending`. Lifecycle
 * reads (`status`, `cancelAtPeriodEnd`, `trialEnd`, `resumesAt`,
 * `pendingChange`, …) come off the subscription record, and an action whose
 * function the backend has not deployed rejects only when it is called.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { isSubscribed, checkout, isPending, error } = useBilling()
 * </script>
 * <template>
 *   <p v-if="isSubscribed">Pro</p>
 *   <p v-if="error">{{ error.message }}</p>
 *   <button :aria-disabled="isPending || undefined" @click="isPending || checkout({ plan: 'pro' }, { utm: { source: 'newsletter' } })">
 *     Upgrade
 *   </button>
 * </template>
 * ```
 */
export function useBilling(options: UseBillingOptions = {}): UseBillingReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useBilling', options.api)

  // The billing entity's read resolves the caller server-side and answers
  // `null` for claimless callers (signed out, or the auth-handshake /
  // reconnect window). It is also gated on auth state, read via `inject`
  // (not `useConvexAuth`, which throws) so `useBilling` still works without
  // the auth integration. When signed out, the user is simply on the free plan.
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth != null && !auth.isAuthenticated.value)
  const billingRead = useLiveQuery(billing.getBilling, () => (signedOut.value ? 'skip' as const : {}))

  // The server's render, and the browser until its first answer: a session may be there, so nobody is on the free plan yet.
  const settling = () => auth?.isLoading.value === true

  // `undefined` while loading (or after a failed read), `null` for none.
  const read = computed<Billing | null | undefined>(() => (signedOut.value ? (settling() ? undefined : null) : billingRead.data.value))
  const held = computed<Subscription | null | undefined>(() => (read.value === undefined ? undefined : read.value?.subscription ?? null))
  const subscriptions = computed<Subscription[] | undefined>(() => {
    const value = read.value
    if (value === undefined) return undefined
    return value === null ? [] : value.subscriptions ?? (value.subscription ? [value.subscription] : [])
  })
  const status = computed<SubscriptionStatus | null | undefined>(() => (held.value == null ? held.value : held.value.status))
  const trialEnd = computed(() => toDate(held.value?.trialEnd))
  // The trial ends when its time comes, not only when the next read lands.
  const trialOver = usePassed(() => held.value?.trialEnd)

  // Who may buy and manage, as the server decides it on every billing call.
  const { canManage, saveOffers, softOptIn, capabilities, pause: canPause } = useBillingAccess(billing.getBilling)

  const changeOf: UseBillingReturn['changeOf'] = (price) => {
    const subscription = held.value
    if (!subscription || subscription.free === true || subscription.pass) return null
    const { interval } = price
    if (subscription.plan === price.plan && (subscription.interval ?? 'month') === interval) return null
    const fromInterval = subscription.interval ?? undefined
    const now = Date.now()
    const trial = subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > now
    const rule = planChangeRule(subscription, price, { trial, scheduledChanges: capabilities.value?.scheduledChanges !== false })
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

  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const failure = actions.error
  const checkout = createCheckout(billing)
  const runPortal = billing.createPortal ? useAction(billing.createPortal) : null
  const runChangePlan = billing.changePlan ? useAction(billing.changePlan) : null
  const runCancelSubscription = billing.cancelSubscription ? useAction(billing.cancelSubscription) : null
  const runUncancel = billing.uncancelSubscription ? useAction(billing.uncancelSubscription) : null
  const runCancelChange = billing.cancelPlanChange ? useAction(billing.cancelPlanChange) : null
  const runPause = billing.pauseSubscription ? useAction(billing.pauseSubscription) : null
  const runResume = billing.resumeSubscription ? useAction(billing.resumeSubscription) : null
  const runAcceptOffer = billing.acceptSaveOffer ? useAction(billing.acceptSaveOffer) : null

  return {
    subscription: held,
    subscriptions,
    // The server's answer: the free plan is no subscription, and has a key.
    // A test may stub the read with a subscription alone, whose plan it is.
    plan: computed(() => (billing.getBilling && read.value === undefined ? undefined : read.value?.plan ?? held.value?.plan ?? null)),
    // A subscription at nothing is still free.
    isSubscribed: computed(() => held.value != null && held.value.free !== true),
    isFree: computed(() => held.value === null || held.value?.free === true),
    pass: computed(() => {
      const pass = held.value?.pass
      return pass ? { plan: pass.plan, ...(pass.months === undefined ? {} : { months: pass.months }), startedAt: new Date(pass.startedAt), endsAt: new Date(pass.endsAt), ...(pass.trial ? { trial: true as const } : {}) } : null
    }),
    isLoading: computed(() => (signedOut.value ? settling() : billingRead.isLoading.value)),
    isReady: billingRead.isReady,
    isPending,
    capabilities,
    canManage,
    // A visitor is offered the trial from the first render on.
    canTrial: computed(() => signedOut.value || read.value === null || read.value?.canTrial === true),
    saveOffers,
    softOptIn,
    canPause,
    // The last action's failure, else the read's. A skipped read (signed out) never fails.
    error: computed(() => failure.value ?? billingRead.error.value),
    status,
    cancelAtPeriodEnd: computed(() => held.value?.cancelAtPeriodEnd === true),
    resumesAt: computed(() => toDate(held.value?.resumesAt) ?? null),
    trialEnd: computed(() => trialEnd.value ?? null),
    // The cache can lag a status transition, so an unexpired `trialEnd` counts
    // as trialing too — the affordance a trial banner needs either way.
    isTrialing: computed(() => status.value === 'trialing'
      || (status.value === 'active' && trialEnd.value != null && !trialOver.value)),
    isPaused: computed(() => status.value === 'paused'),
    isPastDue: computed(() => status.value === 'past_due'),
    isFinishingCheckout: computed(() => finishingCheckout.value),
    hasFailedCheckout: computed(() => failedCheckout.value),
    pendingChange: computed(() => {
      const change = held.value?.pendingChange
      return change ? { plan: change.plan, interval: change.interval, appliesAt: new Date(change.appliesAt) } : null
    }),
    changeOf,
    checkout: (item, opts) => run(() => checkout(item, opts)),
    portal: (opts = {}) => run(async () => {
      if (!runPortal) notConfigured('portal')
      const { url } = await runPortal({ returnUrl: opts.returnUrl })
      openUrl(url, { redirect: opts.redirect })
      return url
    }),
    changePlan: (price, opts = {}) => run(async () => {
      if (!runChangePlan) notConfigured('changePlan')
      await runChangePlan({ subscriptionId: opts.subscriptionId, plan: price.plan, ...(price.interval ? { interval: price.interval } : {}), proration: opts.proration })
    }),
    cancel: opts => run(async () => {
      if (!runCancelSubscription) notConfigured('cancel')
      const outcome = await runCancelSubscription({
        subscriptionId: opts?.subscriptionId,
        atPeriodEnd: opts?.atPeriodEnd ?? true,
        reason: opts?.reason,
        comment: opts?.comment,
        ...(opts?.offer === false ? { offer: false as const } : {}),
      })
      // A backend from before save offers answers nothing: it cancelled.
      return outcome ?? { canceled: true as const, endsAt: null }
    }),
    acceptOffer: offer => run(async () => {
      if (!runAcceptOffer) notConfigured('acceptOffer')
      await runAcceptOffer({ offerId: typeof offer === 'string' ? offer : offer.id })
    }),
    uncancel: (opts = {}) => run(async () => {
      if (!runUncancel) notConfigured('uncancel')
      await runUncancel({ subscriptionId: opts.subscriptionId })
    }),
    cancelPlanChange: (opts = {}) => run(async () => {
      if (!runCancelChange) notConfigured('cancelPlanChange')
      await runCancelChange({ subscriptionId: opts.subscriptionId })
    }),
    pause: (opts = {}) => run(async () => {
      if (!runPause) notConfigured('pause')
      const resumesAt = opts.resumesAt instanceof Date ? opts.resumesAt.getTime() : opts.resumesAt
      await runPause({ subscriptionId: opts.subscriptionId, resumesAt })
    }),
    resume: (opts = {}) => run(async () => {
      if (!runResume) notConfigured('resume')
      await runResume({ subscriptionId: opts.subscriptionId })
    }),
  }
}
