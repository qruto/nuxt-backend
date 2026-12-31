import { v } from 'convex/values'
import { cancellationFields, vBillingProvider, vEntitlementBenefit, vEntitlementMeter, vOrderReason, vOrderStatus, vSubscriptionStatus } from '../components/backend/schema.js'
import { REVENUE_INTERVALS, REVENUE_METRICS } from './types/revenue.js'

// What billing's functions answer, one validator a shape: the package's
// builder checks every return against its function's, so nothing reaches a
// client that is not named here. Each is held to its TypeScript type by
// test/types/billing-validators.test-d.ts.

const literals = <T extends string>(values: readonly T[]) => v.union(...values.map(value => v.literal(value)))

/** Each key of `keys` to the same validator. */
function recordOf<K extends string, V extends Parameters<typeof v.optional>[0]>(keys: readonly K[], value: V) {
  return v.object(Object.fromEntries(keys.map(key => [key, value])) as Record<K, V>)
}

const CANCELLATION_REASONS = ['customer_service', 'low_quality', 'missing_features', 'switched_service', 'too_complex', 'too_expensive', 'unused', 'other'] as const

/** A catalog interval. */
export const vInterval = v.union(v.literal('month'), v.literal('year'))

/** Why someone cancels (types/base.ts `CancellationReason`). */
export const vCancellationReason = literals(CANCELLATION_REASONS)

/** What a meter counts, in each plural form (catalog.ts `MeterUnit`). */
export const vMeterUnit = v.object({
  one: v.string(),
  other: v.string(),
  zero: v.optional(v.string()),
  two: v.optional(v.string()),
  few: v.optional(v.string()),
  many: v.optional(v.string()),
})

/** What the provider can do (providers/provider.ts `BillingCapabilities`). */
export const vBillingCapabilities = v.object({
  pause: v.union(v.literal('none'), v.literal('until-resumed'), v.literal('until-date')),
  refunds: v.union(v.literal('none'), v.literal('full'), v.literal('partial')),
  invoices: v.union(v.literal('none'), v.literal('link'), v.literal('pdf')),
  redirect: v.union(v.literal('plain'), v.literal('signed')),
  scheduledChanges: v.boolean(),
  trialChanges: v.boolean(),
  trials: v.boolean(),
  discounts: v.union(v.literal('checkout'), v.literal('subscription')),
  meters: v.boolean(),
  features: v.boolean(),
  catalog: v.boolean(),
  currencies: v.boolean(),
  gifts: v.boolean(),
  prefillName: v.boolean(),
  erasure: v.boolean(),
  replay: v.boolean(),
  checkedAt: v.string(),
})

// --- getBilling ---------------------------------------------------------------

export const vPlanChange = v.object({ plan: v.string(), interval: v.union(vInterval, v.null()), appliesAt: v.number() })

export const vPlanPass = v.object({
  plan: v.string(),
  months: v.optional(v.number()),
  startedAt: v.number(),
  endsAt: v.number(),
  trial: v.optional(v.literal(true)),
})

export const vOwnedPack = v.object({ pack: v.string(), name: v.string(), since: v.number(), plan: v.optional(v.string()) })

export const vSubscription = v.object({
  id: v.string(),
  plan: v.string(),
  interval: v.union(vInterval, v.null()),
  status: vSubscriptionStatus,
  cancelAtPeriodEnd: v.boolean(),
  startedAt: v.number(),
  currentPeriodStart: v.number(),
  currentPeriodEnd: v.union(v.number(), v.null()),
  trialEnd: v.union(v.number(), v.null()),
  endedAt: v.union(v.number(), v.null()),
  resumesAt: v.union(v.number(), v.null()),
  amount: v.union(v.number(), v.null()),
  currency: v.union(v.string(), v.null()),
  pendingChange: v.union(vPlanChange, v.null()),
  free: v.optional(v.literal(true)),
  pass: v.optional(vPlanPass),
  owned: v.optional(vOwnedPack),
})

export const vCreditBalance = v.object({
  meter: v.string(),
  balance: v.number(),
  unit: v.optional(vMeterUnit),
  cycleEnd: v.optional(v.number()),
  rollover: v.optional(v.boolean()),
})

export const vOpenCheckout = v.object({
  plan: v.optional(v.string()),
  interval: v.optional(vInterval),
  pack: v.optional(v.string()),
  url: v.string(),
  expiresAt: v.number(),
})

export const vFormerPlan = v.object({
  provider: vBillingProvider,
  plan: v.union(v.string(), v.null()),
  endsAt: v.union(v.number(), v.null()),
})

export const vBilling = v.object({
  provider: vBillingProvider,
  capabilities: vBillingCapabilities,
  canManage: v.boolean(),
  canTrial: v.boolean(),
  saveOffers: v.boolean(),
  softOptIn: v.boolean(),
  plan: v.union(v.string(), v.null()),
  subscription: v.union(vSubscription, v.null()),
  subscriptions: v.array(vSubscription),
  pass: v.union(vPlanPass, v.null()),
  owned: v.array(vOwnedPack),
  covered: v.object({ plans: v.array(v.string()), packs: v.array(v.string()) }),
  former: v.union(vFormerPlan, v.null()),
  credits: v.array(vCreditBalance),
  checkout: v.union(vOpenCheckout, v.null()),
})

// --- getFeatures, getCredits --------------------------------------------------

export const vBenefitKind = literals(['license_key', 'download', 'community', 'repository', 'shared_channel', 'custom', 'credits', 'feature', 'other'] as const)

export const vQuotaUsage = v.object({
  limit: v.union(v.number(), v.literal('unlimited')),
  used: v.number(),
  description: v.optional(v.string()),
})

/** The plans, the benefits with their live names, and the quotas held. */
export const vFeatures = v.object({
  plans: v.array(v.string()),
  benefits: v.array(vEntitlementBenefit.extend({ kind: vBenefitKind })),
  quotas: v.record(v.string(), vQuotaUsage),
})

/** The credit meters, the catalog's first, each with its name and unit where the catalog names it. */
export const vCredits = v.object({
  meters: v.array(vEntitlementMeter.extend({ name: v.optional(v.string()), unit: v.optional(vMeterUnit) })),
})

// --- getPricing ---------------------------------------------------------------

const vPricedCredits = v.object({
  meter: v.optional(v.string()),
  unit: v.optional(vMeterUnit),
  units: v.number(),
  rollover: v.boolean(),
  interval: v.optional(literals(['month', 'year'] as const)),
})

const vPricedOffer = v.object({ amount: v.number(), off: v.number() })

const vPricedPlanPrice = v.object({
  productId: v.string(),
  amount: v.number(),
  currency: v.string(),
  monthly: v.number(),
  savings: v.optional(v.number()),
  credits: v.optional(vPricedCredits),
  trial: v.optional(v.object({ interval: v.string(), count: v.number() })),
  archived: v.optional(v.literal(true)),
  promotion: v.optional(vPricedOffer),
})

const vPricedPlan = v.object({
  key: v.string(),
  name: v.string(),
  description: v.union(v.string(), v.null()),
  retired: v.boolean(),
  free: v.optional(v.literal(true)),
  welcome: v.optional(vPricedCredits.omit('rollover')),
  prices: v.object({ month: v.optional(vPricedPlanPrice), year: v.optional(vPricedPlanPrice) }),
  features: v.array(v.string()),
  featureKeys: v.array(v.string()),
  quotas: v.optional(v.record(v.string(), v.union(v.number(), v.literal('unlimited')))),
  gift: v.optional(v.object({
    lengths: v.array(v.object({ months: v.number(), amount: v.number(), currency: v.string(), monthly: v.number(), savings: v.optional(v.number()) })),
  })),
})

const vPricedPack = v.object({
  key: v.string(),
  productId: v.string(),
  name: v.string(),
  description: v.union(v.string(), v.null()),
  amount: v.number(),
  currency: v.string(),
  credits: v.optional(vPricedCredits),
  features: v.array(v.string()),
  featureKeys: v.array(v.string()),
  plan: v.optional(v.string()),
  covers: v.optional(v.array(v.string())),
  perCredit: v.optional(v.number()),
  lessPerCredit: v.optional(v.number()),
  isBestValue: v.boolean(),
  promotion: v.optional(vPricedOffer),
})

export const vPricing = v.object({
  plans: v.array(vPricedPlan),
  packs: v.array(vPricedPack),
  currency: v.optional(v.string()),
  currencies: v.optional(v.array(v.string())),
  promotion: v.optional(v.object({
    key: v.string(),
    name: v.string(),
    percentOff: v.optional(v.number()),
    duration: v.union(v.literal('once'), v.literal('forever'), v.literal('repeating')),
    months: v.optional(v.number()),
    startsAt: v.optional(v.string()),
    endsAt: v.optional(v.string()),
  })),
  quotas: v.optional(v.array(v.object({ key: v.string(), description: v.string() }))),
  launched: v.optional(v.boolean()),
  capabilities: v.optional(vBillingCapabilities),
})

// --- Gifts --------------------------------------------------------------------

/** A gift the caller received: who sent it by first name, never a billing id. */
export const vReceivedGift = v.object({
  id: v.string(),
  purchaserName: v.optional(v.string()),
  pack: v.optional(v.string()),
  lifetime: v.optional(v.literal(true)),
  plan: v.optional(v.string()),
  months: v.optional(v.number()),
  productIds: v.array(v.string()),
  message: v.optional(v.string()),
  status: v.string(),
  createdAt: v.number(),
  paidAt: v.optional(v.number()),
  deliveredAt: v.optional(v.number()),
  claimedAt: v.optional(v.number()),
})

/** A gift the caller sent: never a billing id, nor the recipient's account. */
export const vSentGift = v.object({
  id: v.string(),
  item: v.string(),
  plan: v.optional(v.string()),
  months: v.optional(v.number()),
  recipientEmail: v.string(),
  message: v.optional(v.string()),
  status: v.union(v.literal('scheduled'), v.literal('delivered'), v.literal('claimed'), v.literal('refunded')),
  createdAt: v.number(),
  deliverAt: v.optional(v.number()),
  paidAt: v.optional(v.number()),
  deliveredAt: v.optional(v.number()),
  claimedAt: v.optional(v.number()),
})

// --- Orders, usage, refunds ---------------------------------------------------

const vPage = <Item extends Parameters<typeof v.array>[0]>(item: Item) => v.object({
  items: v.array(item),
  pagination: v.object({ totalCount: v.number(), maxPage: v.number() }),
  nextCursor: v.optional(v.string()),
})

export const vOrder = v.object({
  id: v.string(),
  reason: vOrderReason,
  status: vOrderStatus,
  amount: v.number(),
  taxAmount: v.union(v.number(), v.null()),
  refundedAmount: v.number(),
  currency: v.string(),
  paidAt: v.number(),
  periodStart: v.union(v.number(), v.null()),
  periodEnd: v.union(v.number(), v.null()),
  productId: v.union(v.string(), v.null()),
  name: v.union(v.string(), v.null()),
  subscriptionId: v.union(v.string(), v.null()),
  invoiceNumber: v.union(v.string(), v.null()),
  hasInvoice: v.boolean(),
})

export const vOrdersPage = vPage(vOrder)

export const vUsageEvent = v.object({
  id: v.string(),
  timestamp: v.string(),
  name: v.string(),
  units: v.optional(v.number()),
  unit: v.optional(vMeterUnit),
  metadata: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.boolean()))),
})

export const vUsagePage = vPage(vUsageEvent)

export const vRefund = v.object({
  id: v.string(),
  kind: v.union(v.literal('refund'), v.literal('dispute')),
  orderId: v.union(v.string(), v.null()),
  status: v.union(v.literal('pending'), v.literal('succeeded'), v.literal('failed')),
  amount: v.number(),
  currency: v.string(),
  reason: v.union(v.string(), v.null()),
  createdAt: v.number(),
  updatedAt: v.union(v.number(), v.null()),
})

// --- The admin console --------------------------------------------------------

/** A purchase with its withdrawal period (`Withdrawal`). */
export const vWithdrawal = v.union(
  v.object({ kind: v.literal('plan'), subscriptionId: v.string(), plan: v.union(v.string(), v.null()), name: v.union(v.string(), v.null()), startedAt: v.number(), endsAt: v.number() }),
  v.object({
    kind: v.literal('pack'),
    orderId: v.string(),
    pack: v.union(v.string(), v.null()),
    name: v.union(v.string(), v.null()),
    lifetime: v.optional(v.literal(true)),
    credits: v.object({ total: v.number(), unused: v.number() }),
    refund: v.union(v.number(), v.null()),
    currency: v.string(),
    startedAt: v.number(),
    endsAt: v.number(),
  }),
)

/** What the cancel page sends (`CancellationRequest`). */
export const vCancellationRequest = v.object({
  ...cancellationFields,
  human: v.optional(v.union(v.string(), v.null())),
})

export const vAdminBilling = v.object({
  saveOffers: v.array(v.object({
    id: v.string(),
    entityId: v.string(),
    subscriptionId: v.string(),
    reason: v.string(),
    kind: v.union(v.literal('pause'), v.literal('downgrade'), v.literal('discount')),
    months: v.union(v.number(), v.null()),
    plan: v.union(v.string(), v.null()),
    discount: v.union(v.string(), v.null()),
    madeAt: v.number(),
    acceptedAt: v.union(v.number(), v.null()),
  })),
  withdrawals: v.array(v.object({
    entityId: v.string(),
    subscriptionId: v.union(v.string(), v.null()),
    orderId: v.union(v.string(), v.null()),
    userId: v.string(),
    plan: v.string(),
    at: v.number(),
    refund: v.union(v.null(), v.object({ amount: v.union(v.number(), v.null()), currency: v.string(), status: v.union(v.literal('open'), v.literal('pending'), v.literal('sent'), v.literal('none')) })),
  })),
  cancellations: v.array(v.object({
    id: v.string(),
    kind: v.union(v.literal('ordinary'), v.literal('cause')),
    reason: v.union(v.string(), v.null()),
    name: v.string(),
    email: v.string(),
    contract: v.string(),
    endsOn: v.union(v.string(), v.null()),
    receivedAt: v.number(),
    entityId: v.union(v.string(), v.null()),
    subscriptionId: v.union(v.string(), v.null()),
    plan: v.union(v.string(), v.null()),
    scheduled: v.boolean(),
    endsAt: v.union(v.number(), v.null()),
    left: v.union(v.null(), v.literal('no_plan'), v.literal('several_plans'), v.literal('later_end'), v.literal('cause'), v.literal('refused')),
  })),
  consents: v.array(v.object({
    entityId: v.string(),
    subscriptionId: v.union(v.string(), v.null()),
    userId: v.union(v.string(), v.null()),
    plan: v.string(),
    amount: v.number(),
    currency: v.string(),
    interval: v.string(),
    intervalCount: v.number(),
    termsVersion: v.union(v.string(), v.null()),
    startConsent: v.union(v.string(), v.null()),
    consentedAt: v.number(),
  })),
})

const vRevenueValues = recordOf(Object.keys(REVENUE_METRICS) as Array<keyof typeof REVENUE_METRICS>, v.union(v.number(), v.null()))

export const vAdminRevenue = v.object({
  since: v.number(),
  until: v.number(),
  interval: literals(REVENUE_INTERVALS),
  currency: v.string(),
  totals: vRevenueValues,
  periods: v.array(vRevenueValues.extend({ at: v.number() })),
  cancellations: v.object({
    reasons: recordOf(CANCELLATION_REASONS, v.number()),
    saveOffers: v.object({ made: v.number(), accepted: v.number(), truncated: v.boolean() }),
  }),
  meters: v.array(v.object({ meter: v.string(), total: v.number(), periods: v.array(v.object({ at: v.number(), quantity: v.number() })) })),
  capped: v.optional(v.boolean()),
})

// --- Referrals ----------------------------------------------------------------

const vReferralState = literals(['claimed', 'held', 'rewarded', 'voided'] as const)

export const vReferralProgram = v.object({
  referred: v.union(
    v.null(),
    v.object({ kind: v.literal('discount'), name: v.string(), percentOff: v.optional(v.number()), months: v.optional(v.number()) }),
    v.object({ kind: v.literal('trial'), days: v.number() }),
  ),
  referrer: v.union(
    v.null(),
    v.object({ kind: v.literal('pack'), name: v.string() }),
    v.object({ kind: v.literal('months'), months: v.number() }),
  ),
  holdDays: v.number(),
  caps: v.object({ perReferrer: v.union(v.number(), v.null()), perMonth: v.union(v.number(), v.null()) }),
})

export const vReferralCodeView = v.object({ code: v.string(), sharePages: v.boolean(), program: vReferralProgram })

export const vReferrals = v.object({
  claimed: v.number(),
  held: v.number(),
  rewarded: v.number(),
  referrals: v.array(v.object({ id: v.string(), state: vReferralState, claimedAt: v.number(), rewardedAt: v.union(v.number(), v.null()) })),
})

export const vReferralPreview = v.object({ inviter: v.union(v.string(), v.null()), program: vReferralProgram })

export const vClaimOutcome = v.union(
  v.object({ claimed: v.literal(true) }),
  v.object({ claimed: v.literal(false), reason: literals(['invalid', 'own_code', 'already_claimed', 'too_late', 'self_referral'] as const) }),
)

const vReferralConsoleRow = v.object({
  id: v.string(),
  referrerId: v.string(),
  state: vReferralState,
  claimedAt: v.number(),
  paidAt: v.union(v.number(), v.null()),
  holdUntil: v.union(v.number(), v.null()),
  rewardedAt: v.union(v.number(), v.null()),
  flags: v.array(v.string()),
  released: v.boolean(),
  capped: v.boolean(),
  voidedFor: v.union(v.string(), v.null()),
})

export const vReferralConsole = v.object({
  totals: v.object({ claimed: v.number(), held: v.number(), rewarded: v.number(), voided: v.number(), capped: v.number(), flagged: v.number() }),
  top: v.array(v.object({ referrerId: v.string(), name: v.union(v.string(), v.null()), referrals: v.number(), rewarded: v.number() })),
  flagged: v.array(vReferralConsoleRow),
  history: v.array(vReferralConsoleRow),
  program: vReferralProgram,
})
