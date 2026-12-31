import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import type { CatalogInterval } from '#hub/catalog'
import type { Billing, Pack, Plan, Price, Pricing, Subscription } from '#hub/billing-records'

// What the billing reads answer, for client tests that stub them: `getBilling`
// (the entity's plan, subscription and what it may do) and `getPricing` (the
// catalog, which names each price's product). Each builder fills the fields a
// test does not care about.

/** A `getBilling` answer: Polar's capabilities, managing, no subscription and its trial left; `fields` over it. Its `plan` follows the subscription unless given. */
export function billingRead(fields: Partial<Billing> = {}): Billing {
  const subscription = fields.subscription ?? null
  return {
    provider: 'polar',
    capabilities: BILLING_CAPABILITIES.polar,
    canManage: true,
    canTrial: subscription === null,
    saveOffers: false,
    softOptIn: false,
    plan: subscription?.plan ?? null,
    subscriptions: subscription ? [subscription] : [],
    pass: subscription?.pass ?? null,
    owned: [],
    covered: { plans: [], packs: [] },
    former: null,
    credits: [],
    checkout: null,
    ...fields,
    subscription,
  }
}

/** A subscription as `getBilling` answers it: active on `plan` monthly, started a day ago, renewing in a month; `fields` over it. */
export function subscriptionRead(plan: string, fields: Partial<Subscription> = {}): Subscription {
  const now = Date.now()
  return {
    id: `sub_${plan}`,
    plan,
    interval: 'month',
    status: 'active',
    cancelAtPeriodEnd: false,
    startedAt: now - 86_400_000,
    currentPeriodStart: now - 86_400_000,
    currentPeriodEnd: now + 30 * 86_400_000,
    trialEnd: null,
    endedAt: null,
    resumesAt: null,
    amount: 900,
    currency: 'usd',
    pendingChange: null,
    ...fields,
  }
}

/** A price of a plan, sold as `productId`. */
function priceRead(productId: string, fields: Partial<Price> = {}): Price {
  return { productId, amount: 900, currency: 'usd', monthly: 900, ...fields }
}

/** A plan of the catalog with its prices by interval: a product id each, or a full price. */
export function planRead(key: string, prices: Partial<Record<CatalogInterval, string | Price>>, fields: Partial<Plan> = {}): Plan {
  return {
    key,
    name: key.charAt(0).toUpperCase() + key.slice(1),
    description: null,
    retired: false,
    prices: Object.fromEntries(Object.entries(prices).map(([interval, price]) => [interval, typeof price === 'string' ? priceRead(price) : price])),
    features: [],
    featureKeys: [],
    ...fields,
  }
}

/** A pack of the catalog, sold as `productId`. */
export function packRead(key: string, productId: string, fields: Partial<Pack> = {}): Pack {
  return { key, productId, name: key, description: null, amount: 500, currency: 'usd', features: [], featureKeys: [], isBestValue: false, ...fields }
}

/** A `getPricing` answer with these plans and packs. */
export function pricingRead(plans: Plan[] = [], packs: Pack[] = [], fields: Partial<Pricing> = {}): Pricing {
  return { plans, packs, ...fields }
}
