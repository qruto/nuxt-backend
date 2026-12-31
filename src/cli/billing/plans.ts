import { type Catalog, CATALOG_INTERVALS, type CatalogInterval, type CatalogPack, type CatalogPlan, isFreePlan, packPricesByCurrency, planPricesByCurrency, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import type { ProductTrial, ProviderProduct } from '../../convex/billing/providers/provider'
import { type ProviderIds, isManaged, type SyncLogEntry } from './provider'

// A plan's products in `billing sync`: one per priced interval, found by the
// plan's key and the interval, the trial pushed to the ones that exist, and
// a retired plan's archived — the sync's remote writes beyond creating.

/**
 * Refuse a plan priced at no interval at all, before the provider hears of
 * anything: the generated map would otherwise lose the plan.
 */
export function refuseUnpricedPlans(catalog: Catalog): void {
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) {
    if (pricedIntervals(plan).length === 0) {
      throw new Error(`[nuxt-backend] billing sync: plans.${key} has no price — give it \`prices: { month }\`, \`prices: { year }\` or both.`)
    }
  }
}

/** A lower-case ISO 4217 code, as the provider names a presentment currency. */
const CURRENCY_CODE = /^[a-z]{3}$/

/** A price the provider takes: a whole number of the currency's smallest unit, zero or more. */
function isAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Refuse a per-currency map whose codes are no currency, or which lacks the catalog's own. */
function refuseCurrencies(where: string, codes: Array<string | undefined>, currency: string | undefined): void {
  const named = codes.filter((code): code is string => code !== undefined)
  const bad = named.filter(code => !CURRENCY_CODE.test(code))
  if (bad.length > 0) throw new Error(`[nuxt-backend] billing sync: ${where} prices ${bad.join(', ')}, which ${bad.length === 1 ? 'is' : 'are'} no ISO 4217 currency code — write each as three letters, \`usd\`, \`eur\`.`)
  if (named.length > 0 && currency && !named.includes(currency)) {
    throw new Error(`[nuxt-backend] billing sync: ${where} has no price in ${currency}, the catalog's currency — the provider needs one in it on every product.`)
  }
}

/** Why a plan's prices can't be synced, if they can't: currencies, amounts, intervals that disagree, a free plan's shape. */
function planPricesProblem(key: string, plan: CatalogPlan, currency: string | undefined): string | undefined {
  const byCurrency = planPricesByCurrency(plan, currency)
  refuseCurrencies(`plans.${key}`, byCurrency.map(([code]) => code), currency)
  const amounts = byCurrency.flatMap(([, prices]) => CATALOG_INTERVALS.flatMap(interval => interval in prices ? [prices[interval]] : []))
  if (!amounts.every(isAmount)) return `plans.${key} has a price that is no whole number of cents (or is below 0)`
  const intervals = new Set(byCurrency.map(([, prices]) => CATALOG_INTERVALS.filter(interval => typeof prices[interval] === 'number').join('+')))
  if (intervals.size > 1) return `plans.${key} prices other intervals in each currency — price the same ones in all of them`
  if (amounts.includes(0) && !isFreePlan(plan)) return `plans.${key} is priced 0 somewhere and above 0 elsewhere — a free plan is free in every currency, and a paid one paid`
  if (byCurrency.length > 1 && (plan.usage?.length ?? 0) > 0) return `plans.${key} has \`usage\` prices, which are billed in one currency — price the plan in the catalog's currency alone, or drop \`usage\``
  if (!isFreePlan(plan)) return undefined
  if (pricedIntervals(plan).includes('year') || byCurrency.length > 1) return `plans.${key} is the free plan, which is priced once, by the month — write \`prices: { month: 0 }\` (it reads as free in every currency)`
  if (plan.trial) return `plans.${key} is the free plan, which has no trial to offer — drop its \`trial\``
  if ((plan.usage?.length ?? 0) > 0) return `plans.${key} is the free plan, which the provider can't bill \`usage\` on — drop it, or price the plan`
  return undefined
}

/**
 * Refuse prices the provider would reject or the package could not sell,
 * before the provider hears of anything: currency codes that are none, a
 * per-currency map without the catalog's own currency, amounts that are no
 * whole number of cents, currencies that price other intervals, a plan free
 * somewhere and paid elsewhere, `usage` on a plan in several currencies,
 * more than one free plan, and a free plan with a yearly price, a trial or
 * `usage`. A retired plan is checked like a sold one, but is never the free
 * plan.
 */
export function refuseInvalidPrices(catalog: Catalog): void {
  const currency = catalog.currency?.toLowerCase()
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) {
    const problem = planPricesProblem(key, plan, currency)
    if (problem) throw new Error(`[nuxt-backend] billing sync: ${problem}.`)
  }
  for (const [key, pack] of Object.entries(catalog.packs ?? {})) {
    const byCurrency = packPricesByCurrency(pack, currency)
    refuseCurrencies(`packs.${key}`, byCurrency.map(([code]) => code), currency)
    if (byCurrency.length === 0 || !byCurrency.every(([, amount]) => isAmount(amount))) {
      throw new Error(`[nuxt-backend] billing sync: packs.${key} has a price that is no whole number of cents (or is below 0).`)
    }
  }
  const free = Object.entries(catalog.plans ?? {}).filter(([, plan]) => !plan.retired && isFreePlan(plan)).map(([key]) => key)
  if (free.length > 1) {
    throw new Error(`[nuxt-backend] billing sync: ${free.join(', ')} are all free plans — a catalog has at most one, which every new billing entity starts on. Price the others, or retire them.`)
  }
}

/** Why a plan's welcome credits (`credits: { once: true }`) can't be granted, if they can't. */
function onceCreditsProblem(catalog: Catalog, key: string, plan: CatalogPlan): string | undefined {
  const grant = plan.credits
  if (!grant?.once) return undefined
  if (plan.retired || !isFreePlan(plan)) return `plans.${key} grants its credits \`once\`, which only the free plan does: welcome credits for every new billing entity. Drop \`once\` to grant them every cycle`
  if (typeof grant.units !== 'number' || !Number.isInteger(grant.units) || grant.units <= 0) return `plans.${key} grants its welcome credits \`once\`: \`units\` is one whole number above 0, not one per interval`
  const meter = catalog.meters?.[grant.meter]
  if (!meter) return `plans.${key} grants its welcome credits on \`${grant.meter}\`, which is no meter of the catalog — declare it in \`meters\``
  if (meter.aggregation === 'count') return `plans.${key} grants its welcome credits on \`${grant.meter}\`, which counts events: they are given as a refund, which only a sum meter takes`
  return undefined
}

/**
 * Refuse welcome credits the runtime could not grant, before the provider
 * hears of anything: `once` on a plan that is not the free plan, `units`
 * that are no whole number above 0 (or one per interval), and a count
 * meter, which takes no refund-shaped event.
 */
export function refuseOnceCredits(catalog: Catalog): void {
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) {
    const problem = onceCreditsProblem(catalog, key, plan)
    if (problem) throw new Error(`[nuxt-backend] billing sync: ${problem}.`)
  }
}

/** Why a pack can't be sold, if it can't: it gives nothing, or something the catalog does not have. */
function packProblem(catalog: Catalog, key: string, { credits, features = [], plan }: CatalogPack): string | undefined {
  if (!credits && features.length === 0 && plan === undefined) return `packs.${key} gives its buyer nothing — add \`credits\`, or \`features\` or a \`plan\` to own for good`
  const unknown = features.filter(feature => !(feature in (catalog.features ?? {})))
  if (unknown.length > 0) return `packs.${key} sells ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is no feature' : 'are no features'} of the catalog — declare ${unknown.length === 1 ? 'it' : 'them'} in \`features\``
  if (plan === undefined) return undefined
  const held = catalog.plans?.[plan]
  if (!held) return `packs.${key} sells plan '${plan}' for good, which the catalog does not declare`
  if (isFreePlan(held)) return `packs.${key} sells plan '${plan}' for good, which is free: nobody needs to pay for it`
  return undefined
}

/**
 * Refuse a pack nobody could use, before the provider hears of anything:
 * one that gives nothing, or that sells for good a feature or a plan the
 * catalog does not have, or the free plan. A retired pack is checked too:
 * the catalog still says what its buyers own.
 */
export function refuseInvalidPacks(catalog: Catalog): void {
  for (const [key, pack] of Object.entries(catalog.packs ?? {})) {
    const problem = packProblem(catalog, key, pack)
    if (problem) throw new Error(`[nuxt-backend] billing sync: ${problem}.`)
  }
}

/** Write down which products are packs, sold or retired: what a gift may buy, and what the next sync misses when one leaves the catalog. */
export function recordPacks(ids: ProviderIds, catalog: Catalog): void {
  const packs = Object.keys(catalog.packs ?? {}).filter(key => key in ids.products)
  if (packs.length > 0) ids.packs = packs
}

/**
 * The packs of the last sync the catalog no longer has, each a warning: its
 * buyers keep their credits, and lose a feature or a plan it sold for good,
 * since only the catalog says what that was.
 */
export function removedPacks(catalog: Catalog, previous: ProviderIds | undefined): SyncLogEntry[] {
  return (previous?.packs ?? []).filter(key => !(key in (catalog.packs ?? {}))).map(key => ({
    action: 'warn',
    kind: 'product',
    key,
    ...(previous?.products[key] ? { id: previous.products[key] } : {}),
    note: 'removed from the catalog: if it sold a feature or a plan for good, its buyers have lost it. Put it back with `retired: true`, which takes it off sale and leaves them what they own',
  }))
}

/** Refuse a key that names both a plan and a pack: one id is kept per key, so a checkout of the plan would sell the pack. */
export function refuseSharedKeys(catalog: Catalog): void {
  const shared = Object.keys(catalog.packs ?? {}).filter(key => key in (catalog.plans ?? {}))
  if (shared.length > 0) throw new Error(`[nuxt-backend] billing sync: ${shared.map(key => `plans.${key} and packs.${key}`).join(', ')} share a key, which names one product at the provider — rename one of the two.`)
}

/**
 * Refuse a per-currency price without the provider's default currency, once
 * the sync knows it (a catalog without `currency` uses the organization's):
 * the provider rejects a product with no price in it.
 */
export function refuseMissingDefaultCurrency(catalog: Catalog, currency: string | undefined): void {
  if (!currency || catalog.currency) return
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) refuseCurrencies(`plans.${key}`, planPricesByCurrency(plan, currency).map(([code]) => code), currency)
  for (const [key, pack] of Object.entries(catalog.packs ?? {})) refuseCurrencies(`packs.${key}`, packPricesByCurrency(pack, currency).map(([code]) => code), currency)
}

/**
 * The plans and packs that have no price in the organization's default
 * presentment currency, as `plans.<key>` and `packs.<key>`: the provider
 * refuses to make a product without one, whatever currency the catalog
 * pins. The free plan is left out, and so are retired plans and packs, which make
 * nothing: the sync prices a free product at nothing in that currency
 * itself. Empty when the organization's currency is not known.
 */
export function missingOrganizationCurrency(catalog: Catalog, currency: string | undefined, organizationCurrency: string | undefined): string[] {
  if (!organizationCurrency) return []
  const lacks = (codes: Array<string | undefined>) => !codes.includes(organizationCurrency)
  return [
    ...Object.entries(catalog.plans ?? {})
      .filter(([, plan]) => !plan.retired && !isFreePlan(plan) && lacks(planPricesByCurrency(plan, currency).map(([code]) => code)))
      .map(([key]) => `plans.${key}`),
    ...Object.entries(catalog.packs ?? {})
      .filter(([, pack]) => !pack.retired && lacks(packPricesByCurrency(pack, currency).map(([code]) => code)))
      .map(([key]) => `packs.${key}`),
  ]
}

/** What `billing sync` and `doctor` say of a catalog with no price in the organization's currency. */
export function organizationCurrencyProblem(missing: string[], organizationCurrency: string): string {
  return `the organization's default currency is ${organizationCurrency}, and ${missing.join(', ')} ${missing.length === 1 ? 'has' : 'have'} no price in it: the provider makes no product without one. Add ${organizationCurrency} to ${missing.length === 1 ? 'its' : 'their'} prices (\`prices: { usd: …, ${organizationCurrency}: … }\`), or change the organization's default currency in the provider dashboard`
}

/**
 * Refuse a catalog with a plan or pack the provider would not make, before
 * anything is created: one with no price in the organization's default
 * presentment currency (see {@link missingOrganizationCurrency}).
 */
export function refuseMissingOrganizationCurrency(catalog: Catalog, currency: string | undefined, organizationCurrency: string | undefined): void {
  const missing = missingOrganizationCurrency(catalog, currency, organizationCurrency)
  if (missing.length > 0) throw new Error(`[nuxt-backend] billing sync: ${organizationCurrencyProblem(missing, organizationCurrency!)}.`)
}

/**
 * The currencies a product priced at nothing (the free plan's, a plan's
 * pass) is priced in: the plan's own, and the organization's default
 * presentment currency, which the provider wants on every product, each
 * once. A currency that is not known stays the provider's default.
 */
export function zeroPrices(plan: Pick<CatalogPlan, 'prices'>, currency: string | undefined, organizationCurrency: string | undefined): Array<[string | undefined, number]> {
  const codes = planPricesByCurrency(plan, currency).map(([code]) => code)
  if (organizationCurrency && !codes.includes(organizationCurrency)) codes.push(organizationCurrency)
  const named = [...new Set(codes.filter((code): code is string => code !== undefined))]
  return named.length > 0 ? named.map(code => [code, 0]) : [[undefined, 0]]
}

/**
 * The managed product of a plan at one interval: tagged with the plan's
 * key and that interval, or — made before plans had intervals — tagged with
 * the key alone and billed at that interval.
 */
export function findPlanProduct(products: ProviderProduct[], key: string, interval: CatalogInterval): ProviderProduct | undefined {
  const held = products.filter(product => isManaged(product, key))
  return held.find(product => product.metadata?.interval === interval)
    ?? held.find(product => product.metadata?.interval === undefined && product.interval === interval)
}

/** What the log says of an adopted product of a retired plan or pack, and of one that was never made. */
const ADOPTED_RETIRED = 'retired: an adopted product is left as-is — archive it in the provider dashboard if it still sells'
const NEVER_SYNCED = 'retired before it was ever synced — nothing to archive, nothing created'

/** A product's live trial as the log shows it. */
function showTrial(trial: ProductTrial | null): string {
  return trial ? `${trial.count} ${trial.interval}` : 'none'
}

/**
 * Put the catalog's trial on a plan product that offers another: the trial
 * only decides what a new checkout gets, so a change is pushed rather than
 * reported. A subscriber already trialing keeps the one they started.
 */
export async function pushPlanTrial(
  provider: Pick<PolarProvider, 'catalog'>,
  product: ProviderProduct,
  productKey: string,
  wanted: ProductTrial | null,
  { dryRun, log }: { dryRun: boolean, log: SyncLogEntry[] },
): Promise<void> {
  const live = product.trial ?? null
  if (live?.interval === wanted?.interval && live?.count === wanted?.count) return
  const note = `trial ${showTrial(live)}, catalog says ${showTrial(wanted)}`
  if (dryRun) {
    log.push({ action: 'would-update', kind: 'product', key: productKey, id: product.id, note })
    return
  }
  await provider.catalog.update(product.id, { trial: wanted })
  log.push({ action: 'updated', kind: 'product', key: productKey, id: product.id, note })
}

/**
 * Retire a plan: archive each of its products — at every interval it was
 * ever sold at, priced in the catalog still or not — so no new checkout or
 * plan change reaches them, and keep their ids, so a subscriber's plan
 * still reads back by its key. An adopted product is recorded and left as
 * it is, like every adopted product. Nothing is created for a plan
 * retired before its first sync.
 */
export async function retirePlan(
  provider: Pick<PolarProvider, 'catalog'>,
  products: ProviderProduct[],
  key: string,
  priced: CatalogInterval[],
  { dryRun, log, ids, adopt }: { dryRun: boolean, log: SyncLogEntry[], ids: ProviderIds, adopt: Record<string, string> },
): Promise<void> {
  for (const interval of CATALOG_INTERVALS) {
    const productKey = planProductKey(key, interval)
    const adopted = adopt[productKey]
    if (adopted) {
      recordPlanProduct(ids, key, interval, adopted)
      log.push({ action: 'adopted', kind: 'product', key: productKey, id: adopted, note: ADOPTED_RETIRED })
      continue
    }
    const product = findPlanProduct(products, key, interval)
    if (product) {
      recordPlanProduct(ids, key, interval, product.id)
      await archiveProduct(provider, product, productKey, { dryRun, log })
    }
    else if (priced.includes(interval)) {
      log.push({ action: 'warn', kind: 'product', key: productKey, note: NEVER_SYNCED })
    }
  }
  if (Object.keys(ids.plans?.[key] ?? {}).length > 0) ids.retired = [...ids.retired ?? [], key]
}

/** Retire a pack: its product archived and its id kept, for those who bought it. Nothing is created for one retired before its first sync. */
export async function retirePack(
  provider: Pick<PolarProvider, 'catalog'>,
  product: ProviderProduct | undefined,
  key: string,
  { dryRun, log, ids, adopt }: { dryRun: boolean, log: SyncLogEntry[], ids: ProviderIds, adopt: Record<string, string> },
): Promise<void> {
  const id = adopt[key] ?? product?.id
  if (id) ids.products[key] = id
  if (adopt[key]) log.push({ action: 'adopted', kind: 'product', key, id: adopt[key], note: ADOPTED_RETIRED })
  else if (product) await archiveProduct(provider, product, key, { dryRun, log })
  else log.push({ action: 'warn', kind: 'product', key, note: NEVER_SYNCED })
}

/** Archive one product of a retired plan or pack, unless it is already. */
async function archiveProduct(
  provider: Pick<PolarProvider, 'catalog'>,
  product: ProviderProduct,
  productKey: string,
  { dryRun, log }: { dryRun: boolean, log: SyncLogEntry[] },
): Promise<void> {
  if (product.archived) {
    log.push({ action: 'exists', kind: 'product', key: productKey, id: product.id, note: 'retired (archived)' })
    return
  }
  const note = 'retired: archived, so it is sold to nobody new; those who bought it keep it'
  if (dryRun) {
    log.push({ action: 'would-archive', kind: 'product', key: productKey, id: product.id, note })
    return
  }
  await provider.catalog.archive(product.id)
  log.push({ action: 'archived', kind: 'product', key: productKey, id: product.id, note })
}

/** Record a plan's product at one interval, in both the flat map and the plan's own. */
export function recordPlanProduct(ids: ProviderIds, key: string, interval: CatalogInterval, id: string): void {
  ids.products[planProductKey(key, interval)] = id
  ids.plans = { ...ids.plans, [key]: { ...ids.plans?.[key], [interval]: id } }
}

/**
 * Managed plan products whose interval the catalog no longer prices: kept,
 * for their subscribers, and reported, never archived on their own — retiring
 * the whole plan, or the dashboard, does that. A retired plan's are
 * archived with it, so none is reported.
 */
export function unpricedPlanProducts(catalog: Catalog, products: ProviderProduct[]): SyncLogEntry[] {
  return Object.entries(catalog.plans ?? {}).flatMap(([key, plan]) => {
    if (plan.retired) return []
    const priced = new Set(pricedIntervals(plan))
    return CATALOG_INTERVALS
      .filter(interval => !priced.has(interval))
      .flatMap((interval) => {
        const product = findPlanProduct(products, key, interval)
        return product && !product.archived
          ? [{ action: 'drift' as const, kind: 'product' as const, key: planProductKey(key, interval), id: product.id, note: `the catalog no longer prices ${key} by the ${interval}, but this product is still for sale at the provider: archive it in the provider dashboard. Its subscribers keep ${key}` }]
          : []
      })
  })
}
