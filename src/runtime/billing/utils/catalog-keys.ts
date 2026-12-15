import type { CatalogInterval } from '../../../convex/billing/catalog.js'
import type { Pricing } from '../../../convex/billing/types/records.js'

// STOPGAP until PR 7: the billing functions take and answer catalog keys,
// while `useBilling()` still takes and returns provider product ids. These
// translate both ways through the catalog read (`getPricing`), which lists
// each price's product. PR 7's `useBilling` speaks keys and drops them.

/** A catalog item: a plan at an interval, or a credit pack. */
export interface CatalogItem {
  plan?: string
  interval?: CatalogInterval
  pack?: string
}

/** The catalog item a provider product sells, `null` for one the catalog read does not list. */
export function catalogItemOf(pricing: Pricing | null | undefined, productId: string): CatalogItem | null {
  for (const plan of pricing?.plans ?? []) {
    for (const [interval, price] of Object.entries(plan.prices)) {
      if (price?.productId === productId) return { plan: plan.key, interval: interval as CatalogInterval }
    }
  }
  const pack = pricing?.packs.find(entry => entry.productId === productId)
  return pack ? { pack: pack.key } : null
}

/** The provider product of a plan's price at `interval` (its monthly one when none is named, else its only one). */
export function productOfPlan(pricing: Pricing | null | undefined, plan: string, interval: CatalogInterval | null): string | undefined {
  const prices = pricing?.plans.find(entry => entry.key === plan)?.prices
  if (!prices) return undefined
  return (interval ? prices[interval] : prices.month ?? Object.values(prices)[0])?.productId
}

/** A product of the catalog read, in the shape `useBilling().products` has kept from 0.6. */
export interface CatalogProduct {
  id: string
  name: string
  description: string | null
  recurringInterval: CatalogInterval | null
  isRecurring: boolean
  trialInterval?: string
  trialIntervalCount?: number
  [key: string]: unknown
}

/** The catalog read's products by key: a plan's monthly price as the plan's key, its yearly one as `<plan>:year`, a pack by its own. */
export function productsOf(pricing: Pricing): Record<string, CatalogProduct> {
  const products: Record<string, CatalogProduct> = {}
  for (const plan of pricing.plans) {
    for (const [interval, price] of Object.entries(plan.prices)) {
      if (!price) continue
      const key = interval === 'month' ? plan.key : `${plan.key}:${interval}`
      products[key] = {
        id: price.productId,
        name: plan.name,
        description: plan.description,
        recurringInterval: interval as CatalogInterval,
        isRecurring: true,
        ...(price.trial ? { trialInterval: price.trial.interval, trialIntervalCount: price.trial.count } : {}),
      }
    }
  }
  for (const pack of pricing.packs) products[pack.key] = { id: pack.productId, name: pack.name, description: pack.description, recurringInterval: null, isRecurring: false }
  return products
}
