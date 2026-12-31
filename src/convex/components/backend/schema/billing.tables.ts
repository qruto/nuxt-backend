import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Billing entitlement cache — the current user's active plans, granted benefits
 * (feature-gating) and credit-meter balances, synced from Polar by the billing domain
 * (see `src/convex/billing/index.ts`) and served reactively to
 * `useFeatures()` / `useCredits()`.
 *
 * Kept inside this component so consumers add **nothing** to their own schema —
 * the same "ships out of the box" rationale as the nested Resend email. The
 * validators are shared with the component's billing functions (`billing.ts`) and
 * the app-level cache mutation, so the shape is defined once.
 *
 * Intentionally NOT part of the auth-only `tables` export above, which is the
 * Better Auth adapter's schema — billing data is the component's own.
 */
/** Where a recorded order stands: paid, refunded in part or in full, or disputed. */
export const vOrderStatus = v.union(v.literal('paid'), v.literal('refunded'), v.literal('partially_refunded'), v.literal('disputed'))

export const vEntitlementBenefit = v.object({
  id: v.string(),
  benefitId: v.string(),
  type: v.string(),
  // The benefit's name and its metadata as the plan gave them when the row was
  // written: what a gate reads once the plan is gone from the catalog. Optional
  // so rows written before each was kept validate.
  name: v.optional(v.string()),
  metadata: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.boolean()))),
  // When the provider granted it (epoch ms), and what the customer state says
  // the grant holds: a license key's masked display key, how many files a
  // download grant carries, a repository grant's `owner/name`. Optional so
  // rows synced before they were read validate.
  grantedAt: v.optional(v.number()),
  licenseKey: v.optional(v.string()),
  files: v.optional(v.number()),
  repository: v.optional(v.string()),
})

export const vEntitlementMeter = v.object({
  meterId: v.string(),
  consumedUnits: v.number(),
  creditedUnits: v.number(),
  balance: v.number(),
  /**
   * The current billing cycle the meter's units belong to, as epoch ms — the
   * granting subscription's period, since a meter has no period of its own in
   * the provider's model (`CustomerStateMeter` carries no dates; the cycle
   * lives on `CustomerStateSubscription.currentPeriodStart/End`, joined by the
   * subscription's meter list). Absent for meters granted only by one-time
   * credit packs, which have no cycle at all.
   */
  cycleStart: v.optional(v.number()),
  cycleEnd: v.optional(v.number()),
  /**
   * Whether any of the balance carries into the next cycle. `false` means
   * all of it is a plan's month that does not roll over, and expires at
   * {@link cycleEnd}: the one fact a "use them or lose them" UI needs. A
   * pack on top of such a month carries, so the meter reads `true`.
   */
  rollover: v.optional(v.boolean()),
})

/**
 * An in-flight credit reservation (reserve → run → settle): `debit` records
 * it while atomically decrementing the cached balance, `settle` drops it once
 * the provider event is ingested (releasing the unspent remainder when the
 * final amount came in under the estimate), `release` re-credits on failure.
 * `upsert` subtracts still-active reservations from freshly synced provider
 * state so a webhook refresh can't resurrect balance that is being spent.
 * One nobody closes (a run that crashed) lapses, its credits back on the
 * balance: when the balance is next touched, or at the hourly sweep.
 */
export const vPendingSpend = v.object({
  meterId: v.string(),
  amount: v.number(),
  /**
   * What of `amount` the balance could not cover when it was reserved (an
   * `allowOverage` spend past it): the overage, the only part the meter
   * mirror sends. Absent when the balance covered it all.
   */
  overage: v.optional(v.number()),
  /**
   * What of `amount` a plan's period took with it when it ended while the
   * credits were held: the work may still spend them, and what it does not
   * spend of them never goes back to the balance.
   */
  lapsed: v.optional(v.number()),
  externalId: v.string(),
  at: v.number(),
  /**
   * When a long hold lapses, epoch ms: a reservation a queued job keeps
   * while it waits (`reserveCredits({ hold })`). Without it the reservation
   * lapses ten minutes after `at`.
   */
  until: v.optional(v.number()),
  /** The API key that spends it, by id: held credits count against its monthly cap as spent ones do. */
  apiKey: v.optional(v.string()),
  /**
   * The scheduled auto-release that hands this reservation back if its flow
   * never settles (an abandoned stream), sooner than it would lapse.
   * Recorded by `attachReleaseJob`, so `finalize` can hand the id back to
   * the app and cancel the job.
   */
  releaseJobId: v.optional(v.string()),
})

/** What a spend says of itself, by key. */
export const vUsageMetadata = v.record(v.string(), v.union(v.string(), v.number(), v.boolean()))

/** A credit pack's grant as a gift keeps it from its purchase: the meter, the units, and whether they roll over. */
export const vPackCredits = v.object({ meter: v.string(), units: v.number(), rollover: v.boolean() })

/**
 * A gift purchase: one user pays for products (credit packs, plans) that a
 * recipient — identified by email — receives. Created at gift checkout, marked
 * `paid` by the billing webhook, and `claimed` once the entitlement is attached
 * to the recipient's billing entity (automatically when the recipient already
 * has an account, otherwise on their first sign-in). The `billingGifts` row.
 */
const vGiftRow = v.object({
  // Stored lowercased; matched case-insensitively against the claimant's email.
  recipientEmail: v.string(),
  purchaserUserId: v.string(),
  purchaserEmail: v.optional(v.string()),
  purchaserName: v.optional(v.string()),
  // The credit pack the recipient receives: its provider product.
  productIds: v.array(v.string()),
  // Plain text, shown only inside the app once the recipient signs in.
  message: v.optional(v.string()),
  // 'pending' (checkout created) → 'paid' (the purchase order is paid) →
  // 'claimed' (the recipient received it), or 'refunded' (the purchase was
  // refunded before the claim).
  status: v.string(),
  // The provider customer an old gift was billed to, keyed by the
  // recipient's email. Written by nothing: a gift is billed to its purchaser.
  billingCustomerId: v.optional(v.string()),
  // The purchase order, paid by the purchaser's own billing entity.
  billingOrderId: v.optional(v.string()),
  purchaserEntityId: v.optional(v.string()),
  // The pack's catalog key, and the private gift product the purchaser bought.
  pack: v.optional(v.string()),
  giftProductId: v.optional(v.string()),
  // On an adapter provider, the pack's credits as the purchaser bought them:
  // the claim grants these, whatever the catalog says by then.
  packCredits: v.optional(vPackCredits),
  // What the purchase order charged, in the currency's smallest unit.
  amount: v.optional(v.number()),
  currency: v.optional(v.string()),
  // The single-use discount an old gift was claimed with. Written by nothing: the claim grants the pack itself.
  discountId: v.optional(v.string()),
  // The claim in flight: who started it, for which entity. A plan
  // pass's claim holds the gift until `claimingUntil`, while it switches the
  // workspace at the provider.
  claimingEntityId: v.optional(v.string()),
  claimingUserId: v.optional(v.string()),
  claimingUntil: v.optional(v.number()),
  // The purchaser's cancellation, while it is set: no claim starts until its refund's outcome is known. Until then no second one runs.
  cancelingUntil: v.optional(v.number()),
  // The $0 order an old gift was claimed with. Written by nothing: a claim opens no checkout.
  claimOrderId: v.optional(v.string()),
  claimedByUserId: v.optional(v.string()),
  // The entity the credits landed on: workspace id or user id.
  claimedEntityId: v.optional(v.string()),
  createdAt: v.number(),
  paidAt: v.optional(v.number()),
  notifiedAt: v.optional(v.number()),
  claimedAt: v.optional(v.number()),
  refundedAt: v.optional(v.number()),
  // When the provider refused a cancellation's refund at once (adapter
  // providers): the next cancellation is a new attempt, under a new key.
  refundFailedAt: v.optional(v.number()),
  // A plan pass (the gift is a plan for `months` months, not a pack): the
  // plan's catalog key and the length the purchaser paid for.
  plan: v.optional(v.string()),
  months: v.optional(v.number()),
  // When the notice goes out: set when the purchase is paid (the moment
  // it is paid, or the date the purchaser chose). The gift is the
  // recipient's to see and claim once `deliveredAt` is stamped; a row
  // with neither is a gift paid before delivery dates, delivered when paid.
  deliverAt: v.optional(v.number()),
  deliveredAt: v.optional(v.number()),
  // The last notice sent (the first, a reminder or a resend), and how many, whoever got them.
  noticedAt: v.optional(v.number()),
  noticeCount: v.optional(v.number()),
  // How many times the purchaser changed the address: each address's notices carry their own idempotency keys.
  recipientChanges: v.optional(v.number()),
  // When the purchaser last changed the address: what the limit per address counts an older gift by.
  addressedAt: v.optional(v.number()),
  // When a person signed up with it as their ticket while the app was closed: it admits one.
  admittedAt: v.optional(v.number()),
  // The one reminder, a week after delivery.
  remindedAt: v.optional(v.number()),
  // A pass once claimed: when it began and ends, the ending notice and the
  // end itself. The plan is the backend's own record, held by no
  // subscription.
  passStartedAt: v.optional(v.number()),
  passEndsAt: v.optional(v.number()),
  // An old pass held by a Polar subscription: the subscription it switched,
  // from when its return to the free plan could be booked, and when it was.
  // Kept on the rows that have them; nothing writes them.
  passSubscriptionId: v.optional(v.string()),
  passReturnFrom: v.optional(v.number()),
  passReturnScheduledAt: v.optional(v.number()),
  passNoticedAt: v.optional(v.number()),
  passEndedAt: v.optional(v.number()),
  // A reverse trial: the pass a new workspace started on,
  // with no purchaser (`status` 'trial'). `recipientEmail` holds its
  // owner's address with plus tags and dots taken out, so an address
  // starts one.
  reverseTrial: v.optional(v.boolean()),
  // A referral reward: the pass a referrer on the free plan got for
  // free months, with no purchaser (`status` 'reward'). `rewardId` is the
  // referral it came from; `recipientEmail` is empty.
  rewardId: v.optional(v.string()),
})

/** A gift as the component's reads return it: its id, without the claim and cancel holds, the reward it came from or the fields only old rows have. */
export const vGift = vGiftRow.omit('claimingUntil', 'cancelingUntil', 'purchaserEmail', 'billingCustomerId', 'discountId', 'claimOrderId', 'passSubscriptionId', 'passReturnFrom', 'passReturnScheduledAt', 'rewardId').extend({ id: v.string() })

/** A save offer's terms, as the cancel flow made it. */
export const vSaveOfferTerms = v.object({
  kind: v.union(v.literal('pause'), v.literal('downgrade'), v.literal('discount')),
  months: v.optional(v.number()),
  resumesAt: v.optional(v.number()),
  plan: v.optional(v.string()),
  productId: v.optional(v.string()),
  discount: v.optional(v.string()),
})

/** A renewing checkout's consent proof, as the `billingRenewalConsents` table stores it. */
export const vRenewalConsent = v.object({
  checkoutId: v.string(),
  entityId: v.string(),
  userId: v.optional(v.string()),
  productId: v.string(),
  amount: v.number(),
  currency: v.string(),
  interval: v.string(),
  intervalCount: v.number(),
  termsVersion: v.optional(v.string()),
  /** The version of the box the buyer ticked for the plan to start at once (`PLAN_CONSENT`); absent where none showed. */
  startConsent: v.optional(v.string()),
  createdAt: v.number(),
  subscriptionId: v.optional(v.string()),
  consentedAt: v.optional(v.number()),
  /** Set once the proof outlives its three years, as its plan runs or ended less than a year before: when the sweep looks at it again. */
  keepUntil: v.optional(v.number()),
})

// The neutral billing records: one set of tables for every provider. A row
// names its provider, so a deployment that moves from one to another keeps
// both histories apart; `entityId` is the billing entity (a user's or a
// workspace's id), the key every read starts from. Times are Unix
// milliseconds, amounts the currency's minor unit.

/** A plan change the provider holds for a later date; `null` for none. */
const vPendingPlanChange = v.union(v.null(), v.object({ productId: v.string(), appliesAt: v.number() }))

/** The four merchants of record, as every neutral billing row names its own. */
export const vBillingProvider = v.union(v.literal('polar'), v.literal('stripe'), v.literal('dodo'), v.literal('creem'))

/** What an effect of the billing outbox names: the change, its kind, its entity and objects, and what it needs beyond them. */
export const billingEffectFields = {
  effectId: v.string(),
  kind: v.string(),
  provider: vBillingProvider,
  entityId: v.string(),
  subscriptionId: v.optional(v.string()),
  orderId: v.optional(v.string()),
  refundId: v.optional(v.string()),
  /** What the effect needs beyond the ids: the product before and after, an amount, a date. */
  data: v.record(v.string(), v.union(v.string(), v.number(), v.boolean(), v.null())),
}

/** Where a subscription stands (providers/records.ts `SubscriptionStatus`). `ended` is final: a row that reached it is never written live again. */
export const vSubscriptionStatus = v.union(v.literal('incomplete'), v.literal('trialing'), v.literal('active'), v.literal('past_due'), v.literal('paused'), v.literal('ended'))

/** A subscription's state as the provider holds it: what `applyDelivery` compares, field by field, to tell a change from a repeat. */
export const billingSubscriptionFields = {
  provider: vBillingProvider,
  subscriptionId: v.string(),
  entityId: v.string(),
  customerId: v.string(),
  productId: v.string(),
  status: vSubscriptionStatus,
  cancelAtPeriodEnd: v.boolean(),
  /** When it started, as the provider says. Absent until a state that names it is applied. */
  startedAt: v.optional(v.number()),
  currentPeriodStart: v.number(),
  currentPeriodEnd: v.union(v.null(), v.number()),
  trialEnd: v.union(v.null(), v.number()),
  endedAt: v.union(v.null(), v.number()),
  /** What a renewal charges before tax, where the provider says. */
  amount: v.union(v.null(), v.number()),
  currency: v.union(v.null(), v.string()),
  /** The plan change scheduled for a later date: what `billingSubscriptionChanges.pendingChange` held. */
  pendingChange: vPendingPlanChange,
  /** When a paused subscription resumes: what `billingSubscriptionChanges.resumesAt` held. */
  resumesAt: v.union(v.null(), v.number()),
  /** The subscription is of the catalog's free product now: no paid plan, while the provider's subscription runs on and can become one again. */
  free: v.boolean(),
  /** It was `active` at least once: a trial's first charge has been paid. */
  activated: v.boolean(),
  /**
   * The version of this state: the provider's own time for it (Polar
   * `modified_at`, Creem `updated_at`), or when the read that returned it
   * started (Stripe, Dodo, and a refetch of an object with no time of its
   * own). Never when a delivery was sent. A state with an older one is
   * never applied.
   */
  providerUpdatedAt: v.number(),
}

/** Why an order was charged (providers/records.ts `OrderReason`). */
export const vOrderReason = v.union(v.literal('purchase'), v.literal('subscription_create'), v.literal('subscription_cycle'), v.literal('subscription_update'))

/** What a withdrawal owes: `due` in the currency's smallest unit, tax included, `null` where only an administrator can say; `before` is what the order, or the plan's orders, had refunded by then. */
export const vWithdrawalRefund = v.object({ provider: vBillingProvider, due: v.union(v.number(), v.null()), currency: v.string(), before: v.number() })

/** Why a cancellation declared on the cancel page is the team's to handle: no running paid plan under the address, more than one, an end later than the paid period's, a cause that may end it sooner, or a provider that did not take it. */
export const vCancellationLeft = v.union(v.literal('no_plan'), v.literal('several_plans'), v.literal('later_end'), v.literal('cause'), v.literal('refused'))

/** What a person declared on the cancel page, as they wrote it. `endsOn` is a date (`2027-01-31`), absent for as soon as possible. */
export const cancellationFields = {
  kind: v.union(v.literal('ordinary'), v.literal('cause')),
  reason: v.optional(v.string()),
  name: v.string(),
  email: v.string(),
  contract: v.string(),
  endsOn: v.optional(v.string()),
  locale: v.optional(v.string()),
}

/** What became of it: the plan it was matched to, whether that ends with its period (`endsAt`), and why the rest is the team's. */
export const cancellationOutcomeFields = {
  userId: v.optional(v.string()),
  entityId: v.optional(v.string()),
  subscriptionId: v.optional(v.string()),
  productId: v.optional(v.string()),
  scheduled: v.optional(v.boolean()),
  endsAt: v.optional(v.number()),
  left: v.optional(vCancellationLeft),
}

/** A paid order as the provider reports it. */
export const billingOrderFields = {
  provider: vBillingProvider,
  orderId: v.string(),
  entityId: v.string(),
  customerId: v.string(),
  productId: v.union(v.null(), v.string()),
  subscriptionId: v.union(v.null(), v.string()),
  checkoutId: v.union(v.null(), v.string()),
  reason: vOrderReason,
  /** Charged, tax included. */
  amount: v.number(),
  taxAmount: v.union(v.null(), v.number()),
  currency: v.string(),
  /** The number on its invoice, where the provider gives one with the order. */
  invoiceNumber: v.union(v.null(), v.string()),
  /** What the order's own lines span, where the provider says: its history's, never the key of the plan's credit grant. */
  periodStart: v.union(v.null(), v.number()),
  periodEnd: v.union(v.null(), v.number()),
  paidAt: v.number(),
  /** The checkout's metadata, strings only: the gift, the referral and who opened it. */
  metadata: v.record(v.string(), v.string()),
  providerUpdatedAt: v.number(),
}

/** A refund or a dispute as the provider reports it. */
export const billingReversalFields = {
  provider: vBillingProvider,
  refundId: v.string(),
  kind: v.union(v.literal('refund'), v.literal('dispute')),
  /** `null` until the provider's refund is resolved to an order. */
  orderId: v.union(v.null(), v.string()),
  /** A dispute is `pending` while open, `succeeded` when lost and `failed` when won. */
  status: v.union(v.literal('pending'), v.literal('succeeded'), v.literal('failed')),
  amount: v.number(),
  currency: v.string(),
  reason: v.union(v.null(), v.string()),
  createdAt: v.number(),
  providerUpdatedAt: v.number(),
}

/** What the app does after a billing row changed, outside the transaction that changed it. */
export const vBillingEffectStatus = v.union(v.literal('pending'), v.literal('done'), v.literal('failed'))

export const billingTables = {
  billingEntitlements: defineTable({
    // The billing entity id — the workspace id (billTo: 'workspace', the
    // default) or the auth user id (billTo: 'user'). Opaque string either way.
    userId: v.string(),
    customerId: v.optional(v.string()),
    activeProductIds: v.array(v.string()),
    benefits: v.array(vEntitlementBenefit),
    /** The catalog keys of the packs it owns for good (`billingOwnedPacks`): absent for none. */
    owned: v.optional(v.array(v.string())),
    meters: v.array(vEntitlementMeter),
    // In-flight spend reservations; see vPendingSpend. Optional so existing
    // rows validate.
    pendingSpends: v.optional(v.array(vPendingSpend)),
    /** When the first of `pendingSpends` lapses, epoch ms: what the hourly sweep reads. Absent without one. */
    holdsLapseAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('userId', ['userId'])
    .index('customerId', ['customerId'])
    .index('holdsLapseAt', ['holdsLapseAt']),
  // Welcome credits given, one row per person for a year: a hash of the
  // owner's address under the auth secret (tags and dots taken out, never the
  // address) and the billing entity that got them. A second workspace of the
  // same owner, and an account made again with the same address, get none.
  billingWelcomes: defineTable({
    address: v.string(),
    /** The entity that got them; empty once an account's erasure took that entity, the digest kept. */
    entityId: v.string(),
    at: v.number(),
  })
    .index('address', ['address'])
    .index('entityId', ['entityId'])
    .index('at', ['at']),
  // How many discount codes the provider refused at checkout, per billing
  // entity, in a fixed one-hour window (the codes themselves are not kept):
  // a checkout must not test codes one after another. `refused` also counts
  // a code in flight, reserved before the provider is asked and given back
  // when it accepts. One row per entity, reset when its window ends.
  billingDiscountAttempts: defineTable({
    userId: v.string(),
    refused: v.number(),
    windowStart: v.number(),
  })
    .index('userId', ['userId']),
  // One trial per owner, across every workspace they own and whatever
  // happens to those workspaces later. A row per owner and entity: `used`
  // once a subscription of the entity started a trial, else a hold a
  // checkout took so a second workspace's checkout at the same time starts
  // none.
  billingTrials: defineTable({
    ownerUserId: v.string(),
    entityId: v.string(),
    used: v.boolean(),
    at: v.number(),
    /** The subscription whose trial it was. Absent on a hold. */
    subscriptionId: v.optional(v.string()),
  })
    .index('ownerUserId', ['ownerUserId']),
  // The free plan's month of a person's personal workspace, one row per
  // person: the last month granted and the workspace that got it. Another
  // personal workspace made for them in that month gets none.
  billingFreeMonths: defineTable({
    userId: v.string(),
    /** The workspace that got it; empty once that one was deleted. */
    entityId: v.string(),
    /** `YYYY-MM`, in UTC. */
    month: v.string(),
  })
    .index('userId', ['userId'])
    .index('entityId', ['entityId']),
  // Each pack an entity owns for good: a feature, or a plan, bought with one
  // payment (or claimed from a gift). By the pack's catalog key, so no change
  // of price, product or provider takes it away: a refund in full, a dispute
  // or a withdrawal does, and one that fails or is won gives it back.
  billingOwnedPacks: defineTable({
    /** The billing entity that owns it. */
    entityId: v.string(),
    /** The pack's key in the catalog. */
    pack: v.string(),
    /** The order that paid for it; absent for one given. */
    provider: v.optional(vBillingProvider),
    orderId: v.optional(v.string()),
    /** The gift it was claimed from. */
    giftId: v.optional(v.string()),
    /** Since when: its payment or its claim, epoch ms. A plan's months of credits are stepped from it. */
    at: v.number(),
    /** When a refund that failed, or a dispute that was won, gave it back. */
    restoredAt: v.optional(v.number()),
    /** When its money went back. Absent while it is owned. */
    endedAt: v.optional(v.number()),
    /** Its buyer withdrew from the purchase: it stays over, whatever the refund does. */
    withdrawn: v.optional(v.boolean()),
  })
    .index('entityId_endedAt', ['entityId', 'endedAt'])
    .index('provider_orderId', ['provider', 'orderId'])
    .index('giftId', ['giftId']),
  // Each credit grant on an adapter provider, where no provider meter keeps
  // the balance: once per `externalId` (an order, a free plan's month, a
  // welcome, a refund), so a redelivered event grants once. A plan's grant
  // that does not roll over lapses with what is left of it when the next
  // one lands: `consumedAtGrant` is the meter's consumption when it was
  // granted, so what was spent since is taken from it first.
  billingCreditGrants: defineTable({
    userId: v.string(),
    meterId: v.string(),
    externalId: v.string(),
    amount: v.number(),
    source: v.union(v.literal('plan'), v.literal('pack'), v.literal('grant')),
    rollover: v.boolean(),
    consumedAtGrant: v.number(),
    /** Set once the grant lapsed or was taken back whole: what of it left the balance. */
    closed: v.optional(v.number()),
    /** What refunds of part of its order took of it: the grant stays open, less that. Absent on one taken back whole, whose `closed` says it all. */
    takenBack: v.optional(v.number()),
    /** Of a pack its buyer withdrew from: what was left of it is in `takenBack`, and no refund or dispute of its order moves its credits any more. */
    withdrawn: v.optional(v.boolean()),
    /**
     * Of a grant that came back with what was left of an earlier one: the
     * credits the order bought, whole. A refund in part takes its share of
     * these, not of what was left.
     */
    basis: v.optional(v.number()),
    /** Closed by a refund or a dispute rather than a lapse: a refund that fails afterwards opens it again, unless a lapse it would have met since (a later plan grant, its subscription's end) cleared this. */
    revoked: v.optional(v.boolean()),
    /** Of credits given back after a spend: how many of them only undid it. The meter counts those as not spent, so they are no credits of this grant's own. */
    unspent: v.optional(v.number()),
    /** The order that paid for it, which a refund or a dispute takes it back with: its own, or a yearly plan's month. */
    orderId: v.optional(v.string()),
    /** A yearly plan's month: the subscription it was granted for, whose end lapses it, its order landed or not. */
    subscriptionId: v.optional(v.string()),
    /** Granted for a trial, before anything was paid: the plan's first payment grants its credits whole, never what was left of these. */
    trial: v.optional(v.boolean()),
    /**
     * Of a plan's grant: the paid period (or the month of it) it was made
     * for, and the credits the plan gives for a whole one. What a change of
     * plan inside that period adds is counted from them, so a grant that is
     * itself such an addition holds fewer credits than its `allowance`.
     */
    cycleStart: v.optional(v.number()),
    cycleEnd: v.optional(v.number()),
    allowance: v.optional(v.number()),
    at: v.number(),
  })
    .index('externalId', ['externalId'])
    .index('userId_meterId', ['userId', 'meterId'])
    .index('userId_orderId', ['userId', 'orderId'])
    .index('subscriptionId_at', ['subscriptionId', 'at']),
  // Each spend of credits settled on a provider that keeps no meters of its
  // own (Stripe, Dodo, Creem): the usage history and the revenue view's
  // meters read it. Polar's meters keep Polar's.
  billingUsage: defineTable({
    userId: v.string(),
    meterId: v.string(),
    /** The event name the spend was settled under: the meter's `eventName`, or the spend's own `name`. */
    name: v.string(),
    amount: v.number(),
    /**
     * What of `amount` the entity's credits could not cover: the overage,
     * which a usage price on the meter bills. Only this part is mirrored.
     * Absent on a spend credits covered in full, and on a row recorded
     * before the mirror sent overage alone (it sent `amount` then).
     */
    overage: v.optional(v.number()),
    /** The reservation's key: one settle records once. */
    externalId: v.string(),
    /** When it happened: the spend's own time, or when it settled. */
    at: v.number(),
    /** What the spend said of itself: who spent it, on which job, the app's own notes. */
    metadata: v.optional(vUsageMetadata),
    /**
     * The meter mirror, where the provider has `meters`, the entity a
     * customer there, and the spend an overage: `pending` until
     * `usage.ingest` took the overage, then `sent`, or `refused` when the
     * provider refused it for good, alone. Absent for a spend nothing
     * mirrors, as one credits covered. One way: the provider's meter never
     * writes the ledger, and `doctor` reports a spend pending or refused as
     * drift.
     */
    mirror: v.optional(v.union(v.literal('pending'), v.literal('sent'), v.literal('refused'))),
    /** The provider's customer the mirror reports the spend under. */
    customerId: v.optional(v.string()),
  })
    .index('userId_at', ['userId', 'at'])
    .index('userId_meterId_at', ['userId', 'meterId', 'at'])
    .index('meterId_at', ['meterId', 'at'])
    .index('userId_externalId', ['userId', 'externalId'])
    .index('mirror_at', ['mirror', 'at']),
  // What the provider's subscription carries and the synced subscriptions
  // table does not: the plan change scheduled for the next period and when a
  // paused subscription resumes. One row per subscription, written from its
  // `subscription.*` webhooks and from a lifecycle call's response, and kept
  // only when the provider's `modifiedAt` is at least the stored one, so a
  // late delivery never overwrites a newer state.
  billingSubscriptionChanges: defineTable({
    subscriptionId: v.string(),
    // The billing entity the subscription belongs to.
    userId: v.string(),
    // `null` when no plan change is scheduled.
    pendingChange: vPendingPlanChange,
    resumesAt: v.union(v.null(), v.number()),
    // The provider's `modifiedAt` (else `createdAt`) of the state written, epoch ms.
    modifiedAt: v.number(),
  })
    .index('subscriptionId', ['subscriptionId'])
    .index('userId', ['userId']),
  // The plan quotas' counts (components/backend/quotas.ts), one row per
  // quota key and counter. A row with a `userId` holds what a billing entity
  // claimed of the quota, kept at zero after a release, so erasing the
  // entity finds every key it counted. A row without one registers a key
  // the storage module counts a holder's files or bytes under, which a quota
  // read adds to the claims. `count` is absent on an old row, and reads 0.
  billingQuotaKeys: defineTable(v.union(
    v.object({ userId: v.string(), key: v.string(), count: v.optional(v.number()) }),
    v.object({ key: v.string(), source: v.union(v.literal('files'), v.literal('bytes')) }),
  ))
    .index('userId_key', ['userId', 'key']),
  // A billing entity an account's erasure is deleting (`account.forget`):
  // marked before its provider customer is deleted, so a subscription that
  // ends in the meantime starts no free plan for it again. Kept 30 days.
  billingDeletions: defineTable({
    entityId: v.string(),
    at: v.number(),
  })
    .index('entityId', ['entityId'])
    .index('at', ['at']),
  billingGifts: defineTable(vGiftRow)
    .index('recipientEmail', ['recipientEmail'])
    .index('recipientEmail_status', ['recipientEmail', 'status'])
    .index('recipientEmail_createdAt', ['recipientEmail', 'createdAt'])
    .index('status', ['status'])
    .index('purchaserUserId_createdAt', ['purchaserUserId', 'createdAt'])
    // The sweep's reads: deliveries due, reminders due, passes to follow.
    .index('status_deliveredAt_deliverAt', ['status', 'deliveredAt', 'deliverAt'])
    .index('status_remindedAt_deliveredAt', ['status', 'remindedAt', 'deliveredAt'])
    .index('passEndedAt_passEndsAt', ['passEndedAt', 'passEndsAt'])
    .index('passEndedAt_passNoticedAt_reverseTrial_passEndsAt', ['passEndedAt', 'passNoticedAt', 'reverseTrial', 'passEndsAt'])
    .index('claimedEntityId_passEndedAt', ['claimedEntityId', 'passEndedAt'])
    // The gifts an account claimed, whatever address they were sent to.
    .index('claimedByUserId', ['claimedByUserId'])
    // The pass a workspace holds: a claimed pack has no end date, so it is out of the range.
    .index('claimedEntityId_passEndedAt_passEndsAt', ['claimedEntityId', 'passEndedAt', 'passEndsAt'])
    // A plan pass's claim in flight, by the workspace it goes to.
    .index('claimingEntityId_claimingUntil', ['claimingEntityId', 'claimingUntil'])
    .index('rewardId', ['rewardId'])
    // An adapter provider's refund names only its order: the gift it bought.
    .index('billingOrderId', ['billingOrderId']),
  /**
   * Where the gift sweep wakes the app: the handle of the app's
   * `backend:runGiftSweep`, kept by a gift dated for later and by every
   * plan pass that starts (a gift's, a reward's, a reverse trial's). The
   * component sweeps on its own cron, and the app does the work that needs
   * its email and its billing provider.
   */
  billingGiftSweep: defineTable({
    wake: v.string(),
    updatedAt: v.number(),
  }),
  // The cancel flow's save offers: one per cancellation, and
  // one per billing entity in 12 months. The browser names an offer by its
  // id; the server finds what it made here, for that subscription, and
  // takes it once.
  billingSaveOffers: defineTable({
    entityId: v.string(),
    subscriptionId: v.string(),
    reason: v.string(),
    offer: vSaveOfferTerms,
    madeAt: v.number(),
    acceptedAt: v.optional(v.number()),
  })
    .index('entityId_madeAt', ['entityId', 'madeAt'])
    .index('madeAt', ['madeAt']),
  // Proof of a renewing subscription's consent, as California's automatic
  // renewal law asks a seller to keep it: written as the checkout is made
  // (what it showed: the plan, the price and its interval, the terms
  // version, who), confirmed when the subscription it started arrives, and
  // kept while that subscription runs: until three years after the consent
  // or one year after the contract ended, whichever is later (Cal. Bus. &
  // Prof. Code § 17602). An unconfirmed row goes after two days.
  billingRenewalConsents: defineTable(vRenewalConsent)
    .index('checkoutId', ['checkoutId'])
    .index('entityId', ['entityId'])
    .index('userId', ['userId'])
    .index('consentedAt_createdAt', ['consentedAt', 'createdAt'])
    // The sweep's read: the proofs it never looked at by their consent, then the ones due again.
    .index('keepUntil_consentedAt', ['keepUntil', 'consentedAt'])
    .index('subscriptionId_consentedAt', ['subscriptionId', 'consentedAt']),
  // What the billing lifecycle did once and when: the annual renewal
  // reminder of a subscription (`renewal:<id>`), an abandoned checkout's
  // hand-off (`checkout:<id>`). Kept two years.
  billingLifecycleMarks: defineTable({
    key: v.string(),
    at: v.number(),
  })
    .index('key', ['key'])
    .index('at', ['at']),
  // An EU withdrawal through the withdrawal button: the subscription it
  // ended or the credit pack's order it gave back, who pressed it and when
  // (the receipt's date and time). Kept three years.
  billingWithdrawals: defineTable({
    entityId: v.string(),
    /** Of a plan. */
    subscriptionId: v.optional(v.string()),
    /** Of a credit pack. */
    orderId: v.optional(v.string()),
    /** What it owes. Absent for a plan with no payment on record. */
    refund: v.optional(vWithdrawalRefund),
    userId: v.string(),
    productId: v.string(),
    at: v.number(),
  })
    .index('subscriptionId', ['subscriptionId'])
    .index('orderId', ['orderId'])
    .index('entityId', ['entityId'])
    .index('userId', ['userId'])
    .index('at', ['at']),
  // A cancellation declared on the cancel page, by anyone, signed in or not:
  // what they wrote, when it came, and what became of it. `settledAt` is
  // when the outbox dealt with it. Kept three years.
  billingCancellations: defineTable({
    ...cancellationFields,
    ...cancellationOutcomeFields,
    receivedAt: v.number(),
    settledAt: v.optional(v.number()),
  })
    .index('email', ['email'])
    .index('userId', ['userId'])
    .index('entityId_receivedAt', ['entityId', 'receivedAt'])
    .index('receivedAt', ['receivedAt']),
  // The provider's customer of each billing entity, written by the first
  // delivery that names both. Dodo and Creem know a customer by the
  // address, so one may have a row for each entity a person pays for, and a
  // row there says that it paid once, not that it is the entity's own. What
  // a delivery's claim of an entity is checked against before anything is
  // written by it (S15).
  billingCustomers: defineTable({
    provider: vBillingProvider,
    customerId: v.string(),
    entityId: v.string(),
    kind: v.union(v.literal('user'), v.literal('workspace')),
    createdAt: v.number(),
    /** When the provider said the customer was deleted (`customer.deleted`), or the erasure deleted it there. */
    deletedAt: v.optional(v.number()),
  })
    .index('entityId_provider', ['entityId', 'provider'])
    .index('provider_customerId', ['provider', 'customerId']),
  // Each subscription, on every provider: its plan, state, period, pending
  // change and resume date. `createdAt` is when it started: the provider's own
  // date, or when the app first saw it where the provider names none;
  // `wakeAt` the next time its state changes with no delivery to say so (a
  // trial's end, a pause's end), for which one write is scheduled; `extra` a
  // second plan bought from a checkout opened before the first one was paid,
  // or taken again in the provider's portal: it gives nothing, and the
  // outbox cancels and refunds it.
  billingSubscriptions: defineTable({
    ...billingSubscriptionFields,
    createdAt: v.number(),
    wakeAt: v.optional(v.number()),
    extra: v.optional(v.literal(true)),
  })
    .index('provider_subscriptionId', ['provider', 'subscriptionId'])
    .index('entityId_endedAt', ['entityId', 'endedAt'])
    .index('provider_customerId', ['provider', 'customerId'])
    // The renewal reminder's and the revenue page's read: live subscriptions by when they renew.
    .index('status_currentPeriodEnd', ['status', 'currentPeriodEnd'])
    // The revenue view's read: the subscriptions started before a window ends, newest first.
    .index('createdAt', ['createdAt'])
    // The outbox runner's read: the subscriptions due to change on their own.
    .index('provider_wakeAt', ['provider', 'wakeAt']),
  // A plan change that waits for the end of the paid period, at a provider
  // that keeps none for later (Creem): the backend keeps it, and the outbox
  // runner makes it shortly before the period ends (billing/pipeline/planned.ts).
  // One row per subscription, gone once the change is made, taken back or
  // overtaken. The subscription's own row carries it as its `pendingChange`.
  billingPlannedChanges: defineTable({
    provider: vBillingProvider,
    subscriptionId: v.string(),
    entityId: v.string(),
    /** The product the subscription had when the change was asked for. */
    fromProductId: v.string(),
    productId: v.string(),
    /** The end of the period paid for. */
    appliesAt: v.number(),
    /** When the runner looks at it next; absent while the subscription is paused, and once a delivery alone moves it on. */
    runAt: v.optional(v.number()),
  })
    .index('provider_subscriptionId', ['provider', 'subscriptionId'])
    .index('entityId', ['entityId'])
    .index('provider_runAt', ['provider', 'runAt']),
  // Each paid order, with what was taken back of it. `refundedAmount` is
  // the sum of the `billingReversals` rows counted into it, never a number a
  // delivery sets: two refunds of one order arriving at once add up.
  billingOrders: defineTable({
    ...billingOrderFields,
    status: vOrderStatus,
    refundedAmount: v.number(),
    // Whether `order.paid` and the grant went out for it: `false` for an
    // order recorded as history (a resync, a provider's "order updated").
    announced: v.boolean(),
    /** How many refunds asked through the app made none, refused or never heard of: the next asks under a new idempotency key, as Stripe answers the old one the same again. */
    refundsRefused: v.optional(v.number()),
    /** The order's invoice PDF as the app's file storage keeps it (Dodo, `invoices: 'pdf'`): read from the provider once, deleted with the account. */
    invoiceFile: v.optional(v.string()),
    /** The member who opened its checkout, as `metadata.openedBy` names them: Convex indexes no key of a record. */
    openedBy: v.optional(v.string()),
  })
    .index('provider_orderId', ['provider', 'orderId'])
    .index('entityId_paidAt', ['entityId', 'paidAt'])
    .index('subscriptionId_paidAt', ['subscriptionId', 'paidAt'])
    .index('paidAt', ['paidAt'])
    // An account's erasure: the orders it opened, whichever entity they are of.
    .index('openedBy', ['openedBy']),
  // Each refund and dispute. One that arrives before its order is kept with
  // no entity and nothing counted, and applied when the order lands. `counted` is how much of it the
  // order's `refundedAmount` and the credit ledger hold: a failed refund
  // gives it back, once. `requestedBy` is the administrator who asked through
  // the app, absent for one made at the provider: written before the provider
  // is asked, on a pending row under the request's idempotency key, which the
  // refund's first delivery takes over. The record is a `Refund` of either kind.
  billingReversals: defineTable({
    ...billingReversalFields,
    entityId: v.union(v.null(), v.string()),
    counted: v.number(),
    requestedBy: v.optional(v.string()),
  })
    .index('provider_refundId', ['provider', 'refundId'])
    .index('provider_orderId', ['provider', 'orderId'])
    .index('entityId_createdAt', ['entityId', 'createdAt'])
    // An account's erasure: the refunds it asked for.
    .index('requestedBy', ['requestedBy']),
  // The open checkout of an entity and a product: written (`opening`)
  // before the provider is asked, so a second click finds it instead of
  // opening another, and `open` with its URL once the provider answered.
  // `key` is the package's own id for it: the idempotency key sent to the
  // provider and the return id on the success URL, which `finishCheckout`
  // verifies. `fingerprint` digests the options that shape the page (the
  // discount, the trial, the currency, the success URL): a click with other
  // options opens a new checkout and expires this one.
  billingCheckouts: defineTable({
    provider: vBillingProvider,
    entityId: v.string(),
    productId: v.string(),
    key: v.string(),
    fingerprint: v.string(),
    status: v.union(v.literal('opening'), v.literal('open'), v.literal('completed'), v.literal('expired')),
    checkoutId: v.optional(v.string()),
    url: v.optional(v.string()),
    /** The member who opened it. */
    openedBy: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.number(),
    /** Its expiry as it was, once a read the provider did not answer moved `expiresAt` on an hour: what the sweep's give-up counts from. */
    lapsedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    orderId: v.optional(v.string()),
    /** The first subscription that carried its key: another with the same key took that one's place, and was not bought again. */
    subscriptionId: v.optional(v.string()),
  })
    .index('entityId_productId_status', ['entityId', 'productId', 'status'])
    // `getBilling`'s open checkout: one member's open checkouts of an entity.
    .index('entityId_status_openedBy', ['entityId', 'status', 'openedBy'])
    .index('key', ['key'])
    .index('provider_checkoutId', ['provider', 'checkoutId'])
    // The outbox runner's sweep: the open checkouts past their expiry that no provider said expired.
    .index('status_expiresAt', ['status', 'expiresAt'])
    // The revenue view's read: the checkouts opened in a window.
    .index('createdAt', ['createdAt'])
    // An account's erasure: the checkouts it opened.
    .index('openedBy', ['openedBy']),
  // A delivery's id is claimed in the mutation that applies it, in
  // `webhookDeliveries` (core.tables.ts): the one claim table of every
  // signed webhook, keyed `(service, deliveryId)`.
  // The outbox: what a change of a billing row owes the rest of the app (an
  // email, a notification, a referral's reward, the activity trail, the
  // app's `billing:event` hook), written in the transaction that made the
  // change and run after it. `effectId` names the change, not the delivery
  // (`sub:<id>:past_due:<providerUpdatedAt>`, `order:<id>:paid`), so it is
  // inserted once however many deliveries say the same thing.
  billingEffects: defineTable({
    ...billingEffectFields,
    status: vBillingEffectStatus,
    /** How often a runner took it: a run that died before it settled counts too. */
    attempts: v.number(),
    /** When a runner may take it next: when it was written, past a failed run's backoff, or when a runner's lease runs out. */
    nextAttemptAt: v.number(),
    /** Until when the runner that took it holds it; a settle under another lease is refused. */
    leaseUntil: v.optional(v.number()),
    createdAt: v.number(),
    doneAt: v.optional(v.number()),
    /** The steps of its handlers that finished, by name: a retry resumes at the first not here, so a step runs once. */
    done: v.optional(v.array(v.string())),
    /** Why its last run failed: a refusal's code and reason (`unavailable/provider_refused`), `timed_out` for a step that did not end in time, or `unexpected`; never the error's message. */
    errorCode: v.optional(v.string()),
  })
    .index('effectId', ['effectId'])
    .index('status_nextAttemptAt', ['status', 'nextAttemptAt'])
    .index('entityId_createdAt', ['entityId', 'createdAt']),
  // The outbox runner's next run, one row: a delivery and a runner that
  // finishes schedule it only through this, so one run waits at a time,
  // moved earlier when an effect is due sooner.
  billingEffectRunners: defineTable({
    scheduledId: v.id('_scheduled_functions'),
    at: v.number(),
    /** The runner, for the hourly check that starts it again when a run died. */
    handle: v.optional(v.string()),
  }),
}

/** What the person referred gets, as a program names it. */
const vReferredReward = v.union(v.object({ discount: v.string() }), v.object({ trialDays: v.number() }))
/** What the referrer gets, as a program names it. */
const vReferrerReward = v.union(v.object({ pack: v.string() }), v.object({ months: v.number(), plan: v.optional(v.string()) }))
/** A program's terms, kept on each referral as they were when it was claimed: the promise made to the person referred. */
export const vReferralTerms = v.object({
  referred: v.optional(vReferredReward),
  referrer: v.optional(vReferrerReward),
  holdMs: v.number(),
  caps: v.object({ perReferrer: v.union(v.null(), v.number()), perMonth: v.union(v.null(), v.number()) }),
})

/**
 * The referral program (see `referrals.ts`): the share codes, program-wide
 * (an account's and a waitlist entry's are one kind), each referral from
 * its claim to its reward, and the counters the caps read. The program's own
 * options live in the app (the referrals domain); each referral keeps the terms
 * it was claimed under.
 */
export const referralTables = {
  referralCodes: defineTable({
    /** The code, 8 characters of the unambiguous alphabet. */
    code: v.string(),
    /** Whose it is: an account's, or a waitlist entry's until that address signs up and the code moves to the account. */
    ownerKind: v.union(v.literal('user'), v.literal('entry')),
    ownerId: v.string(),
    /** Whether share pages carry the code; absent means yes. The owner's choice. */
    sharePages: v.optional(v.boolean()),
    createdAt: v.number(),
  })
    .index('code', ['code'])
    .index('owner', ['ownerKind', 'ownerId']),
  referrals: defineTable({
    code: v.string(),
    referrerId: v.string(),
    referredId: v.string(),
    state: v.union(v.literal('claimed'), v.literal('held'), v.literal('rewarded'), v.literal('voided')),
    terms: vReferralTerms,
    claimedAt: v.number(),
    /** The billing entity whose checkout last opened with the promised discount, and when: another's gets none meanwhile. */
    offerHeld: v.optional(v.object({ entityId: v.string(), at: v.number() })),
    /** The referred person's first paid order, the billing entity it was paid on, and when. */
    orderId: v.optional(v.string()),
    entityId: v.optional(v.string()),
    paidAt: v.optional(v.number()),
    /** When the hold ends; set with the first payment. */
    holdUntil: v.optional(v.number()),
    /** Why an administrator should look before the reward goes out; the reward waits. */
    flags: v.optional(v.array(v.string())),
    /** An administrator released the flagged reward. */
    released: v.optional(v.boolean()),
    /** A flag waits for an administrator: the admin console's flagged queue. */
    review: v.optional(v.boolean()),
    /** When the sweep takes the reward up: the end of the hold, unless a flag waits for an administrator; later after a grant that failed or has to wait. */
    dueAt: v.optional(v.number()),
    /** The caps were reached at the end of the hold: recorded and counted, no reward. */
    capped: v.optional(v.boolean()),
    /** The hold ended under a program with no referrer reward: recorded and counted, no reward and no slot. */
    unrewarded: v.optional(v.boolean()),
    /** SHA-256 of the referred person's mailbox (plus tags and dots taken out): a mailbox is referred once, an erased account's too. */
    mailbox: v.optional(v.string()),
    /** A slot under the caps is held for it, in this month's count. */
    reservedMonth: v.optional(v.string()),
    /** How far the referrer's reward got, so a grant that stopped half way resumes instead of repeating. */
    grant: v.optional(v.object({ discountId: v.optional(v.string()), endsAt: v.optional(v.number()), done: v.optional(v.boolean()) })),
    rewardedAt: v.optional(v.number()),
    voidedAt: v.optional(v.number()),
    voidedFor: v.optional(v.string()),
  })
    .index('referredId', ['referredId'])
    .index('referrerId_claimedAt', ['referrerId', 'claimedAt'])
    .index('code_claimedAt', ['code', 'claimedAt'])
    .index('state_dueAt', ['state', 'dueAt'])
    .index('review_claimedAt', ['review', 'claimedAt'])
    .index('mailbox', ['mailbox'])
    .index('orderId', ['orderId'])
    .index('claimedAt', ['claimedAt']),
  /**
   * How many rewards a referrer (`referrer:<id>`) and the program in a month
   * (`month:2026-10`) hold, and the program's totals by state
   * (`total:claimed`, `total:flagged`, …), kept on every state change.
   */
  referralCounters: defineTable({
    key: v.string(),
    count: v.number(),
  }).index('key', ['key']),
  /** Each referrer's referrals (voided ones left out) and rewards, kept on every state change: the admin console's top referrers. */
  referralTallies: defineTable({
    referrerId: v.string(),
    referrals: v.number(),
    rewarded: v.number(),
  })
    .index('referrerId', ['referrerId'])
    .index('rewarded_referrals', ['rewarded', 'referrals']),
  /** Where the referral sweep wakes the app: the handle of its `backend:runReferralSweep`. */
  referralSweep: defineTable({
    wake: v.string(),
    updatedAt: v.number(),
  }),
}
