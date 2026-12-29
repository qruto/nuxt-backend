import { type Catalog, type CatalogPlan, freePlanOf, PASS_LENGTHS, passPurchaseAmounts, passPurchaseKey, planPricesByCurrency, TRIAL_PASS_MAX_DAYS, trialPassDays } from '../../convex/billing/catalog'
import type { ProductPriceWrite, ProductWrite, ProviderProduct } from '../../convex/billing/providers/provider'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import { addCurrencyPrices } from './prices'
import { isManaged, type ProviderIds, type SyncLogEntry } from './provider'

// A plan's gift in `billing sync`: one private purchase product per length,
// a one-time product at the months' price with none of the plan's features.
// The pass it buys is the backend's own record, so it needs no product, and
// neither does a reverse trial. The keys are derived from the plan's, so a
// catalog entry may not take one.

/** The plans the catalog offers as gifts, with the lengths each is sold for. */
export function giftablePlans(catalog: Catalog): Array<[string, CatalogPlan, number[]]> {
  return Object.entries(catalog.plans ?? {}).flatMap(([key, plan]) => {
    if (plan.retired || !plan.gift) return []
    const lengths = [...new Set(plan.gift.months)].sort((a, b) => a - b)
    return lengths.length > 0 ? [[key, plan, lengths] as [string, CatalogPlan, number[]]] : []
  })
}

/** Every key a plan's gift derives, for the catalog's collision and drift checks. */
export function derivedPassKeys(catalog: Catalog): string[] {
  return giftablePlans(catalog).flatMap(([key, , lengths]) => lengths.map(months => passPurchaseKey(key, months)))
}

/** Every product key the catalog sells under: its plans' (a yearly product shares its plan's), packs' and gifts'. */
export function productKeys(catalog: Catalog): string[] {
  return [...Object.keys(catalog.plans ?? {}), ...Object.keys(catalog.packs ?? {}), ...derivedPassKeys(catalog)]
}

/** What is wrong with one plan's reverse trial, if anything: `freeKey` is the catalog's free plan. */
function trialPassProblem(key: string, plan: CatalogPlan, freeKey: string | undefined): string | undefined {
  const days = trialPassDays(plan.trial)
  if (days === undefined) return undefined
  const where = `plans.${key}.trial`
  if (!Number.isInteger(days) || days < 1 || days > TRIAL_PASS_MAX_DAYS) return `${where} runs a reverse trial of 1 to ${TRIAL_PASS_MAX_DAYS} days — write \`trial: { interval: 'day', count: 14, pass: true }\`.`
  if (key === freeKey) return `plans.${key} is the free plan, which a reverse trial returns to — drop ${where}.`
  return freeKey ? undefined : `${where} needs a free plan for the reverse trial to return to — add a plan priced \`{ month: 0 }\`.`
}

/**
 * Refuse a gift the provider could not sell or the package could not apply,
 * before the provider hears of anything: a length that is not 1, 3 or 12; a
 * free or retired plan (a pass is a paid plan's); a catalog with no free
 * plan, which a pass returns to; a plan with no monthly price for the lengths
 * that count months; and a derived key a catalog entry already has.
 */
export function refuseInvalidGifts(catalog: Catalog, keys: ReadonlySet<string>): void {
  const free = freePlanOf(catalog)
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) {
    const problem = (plan.gift ? giftProblem(key, plan, plan.gift, free?.[0]) : undefined) ?? trialPassProblem(key, plan, free?.[0])
    if (problem) throw new Error(`[nuxt-backend] billing sync: ${problem}`)
  }
  // A new workspace starts on one plan's pass: two would leave it to chance.
  const reverse = Object.entries(catalog.plans ?? {}).filter(([, plan]) => plan.trial?.pass && !plan.retired).map(([key]) => key)
  if (reverse.length > 1) throw new Error(`[nuxt-backend] billing sync: ${reverse.join(', ')} all run a reverse trial — a new workspace starts on one plan's pass, so keep \`pass: true\` on one.`)
  const taken = derivedPassKeys(catalog).filter(key => keys.has(key))
  if (taken.length > 0) {
    throw new Error(`[nuxt-backend] billing sync: ${taken.join(', ')} ${taken.length === 1 ? 'is' : 'are'} the key of a plan's gift product — rename the catalog entry.`)
  }
}

/** What is wrong with one plan's `gift`, if anything: `freeKey` is the catalog's free plan. */
function giftProblem(key: string, plan: CatalogPlan, gift: NonNullable<CatalogPlan['gift']>, freeKey: string | undefined): string | undefined {
  const where = `plans.${key}.gift`
  const lengths = gift.months
  if (!Array.isArray(lengths) || lengths.length === 0 || !lengths.every(months => (PASS_LENGTHS as readonly number[]).includes(months))) {
    return `${where} lists the lengths the plan can be gifted for, any of ${PASS_LENGTHS.join(', ')} months — write \`gift: { months: [1, 3, 12] }\`.`
  }
  if (plan.retired) return `plans.${key} is retired, and a retired plan is not sold as a gift — drop ${where}.`
  if (key === freeKey) return `plans.${key} is the free plan, which a pass returns to — it is not itself a gift. Drop ${where}.`
  if (!freeKey) return `${where} needs a free plan for a pass to return to — add a plan priced \`{ month: 0 }\`.`
  const unpriced = planPricesByCurrency(plan, undefined).some(([, prices]) => typeof prices.month !== 'number' && (lengths.some(months => months !== 12) || typeof prices.year !== 'number'))
  return unpriced ? `${where} sells months at the plan's monthly price (12 months at its yearly one), and the plan has none in some currency.` : undefined
}

/** What a gift sync needs from the sync run it belongs to: its id map and its find-or-create helpers. */
export interface PassSyncContext {
  ids: ProviderIds
  managedProducts: ProviderProduct[]
  ensureProduct: (key: string, features: Array<string | null>, create: () => ProductWrite, existing: ProviderProduct | undefined, record?: (id: string) => void) => Promise<ProviderProduct | undefined>
  /** A plan's fixed prices, one per currency, as a product's write takes them. */
  price: (amounts: Array<[string | undefined, number]>, plan: CatalogPlan) => ProductPriceWrite[]
  currency: string | undefined
  provider: Pick<PolarProvider, 'catalog'>
  dryRun: boolean
  log: SyncLogEntry[]
}

/**
 * A plan's gift: one private purchase product per length, a one-time
 * product with none of the plan's features at the months' price. Never sold
 * on its own: private and outside `products`, and the generated map lists
 * them under `passes`.
 */
export async function syncPassProducts(catalog: Catalog, context: PassSyncContext): Promise<void> {
  const { ids, managedProducts, ensureProduct, price, currency, provider, dryRun, log } = context
  for (const [key, plan, lengths] of giftablePlans(catalog)) {
    const entry = { months: {} as Record<string, string> }
    for (const months of lengths) {
      const purchaseKey = passPurchaseKey(key, months)
      const prices = price(passPurchaseAmounts(plan, months, currency), plan)
      const found = await ensureProduct(purchaseKey, [], () => ({
        key: purchaseKey,
        name: `${plan.name} (${months} ${months === 1 ? 'month' : 'months'}, gift)`,
        description: plan.description,
        interval: null,
        prices,
        private: true,
        metadata: { giftOf: key, giftMonths: months },
      }), managedProducts.find(item => isManaged(item, purchaseKey)), (id) => { entry.months[String(months)] = id })
      await addCurrencyPrices(provider, found, prices, purchaseKey, { dryRun, log })
    }
    if (Object.keys(entry.months).length > 0) (ids.passes ??= {})[key] = entry
  }
}
