import { inCatalogCurrency } from '../../convex/billing/adapter'
import { type Catalog, type CatalogDiscount, type CatalogTaxBehavior, CATALOG_INTERVALS, isFreePlan, packPricesByCurrency, passPurchaseAmounts, passPurchaseKey, planPricesByCurrency, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import { BILLING_CAPABILITIES } from '../../convex/billing/providers/capabilities'
import type { BillingProvider, ProductPriceWrite, ProductWrite, ProviderProduct } from '../../convex/billing/providers/provider'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import { refuseInvalidDiscounts, refuseUnpricedDiscounts, syncDiscounts } from './discounts'
import { billingClient, keepSoldIds, ownFirst, type ProviderIds, type SyncLogEntry } from './provider'
import { ID_SHAPE } from '../../convex/billing/providers/keys'
import { giftablePlans, refuseInvalidGifts } from './passes'
import { recordPacks, refuseInvalidPacks, refuseSharedKeys, removedPacks } from './plans'
import type { BillingSyncOptions, BillingSyncResult } from './sync'
import { syncWebhookEndpoint } from './webhook'

// `billing sync` on Stripe, Dodo and Creem: the catalog pushed through the
// provider's own `catalog` (`upsert`, `archive`), one product a price of a
// paid plan, one a pack and one a length a plan is gifted for, each found
// again by its catalog key, and the catalog's discounts. On Stripe a product
// sells in every currency the catalog prices it in; on Dodo and Creem in the
// catalog's own currency alone.

type AdapterName = Exclude<BillingProviderName, 'polar'>

/** A product the catalog sells there, as `catalog.upsert` takes it, its trial always said. */
type Wanted = ProductWrite & Required<Pick<ProductWrite, 'trialDays'>>

/** The catalog as a provider sells it: in every currency it prices, or in its own alone. */
const soldOn = (catalog: Catalog, provider: AdapterName): Catalog => BILLING_CAPABILITIES[provider].currencies ? catalog : inCatalogCurrency(catalog)

/** A product's price in each currency, the catalog's own first: the one a price that takes several is made in. */
function pricesOf(amounts: Array<[string | undefined, number | undefined]>, currency: string, taxBehavior: CatalogTaxBehavior | undefined): ProductPriceWrite[] {
  const prices = amounts.flatMap(([code, amount]) => typeof amount === 'number' ? [{ currency: code ?? currency, amount, ...(taxBehavior ? { taxBehavior } : {}) }] : [])
  return prices.sort((a, b) => Number(b.currency === currency) - Number(a.currency === currency))
}

/**
 * What the catalog sells on a provider: each
 * price of a paid plan and each pack still sold, by catalog key, in the
 * currencies the provider takes. A retired one's products are archived. None carries
 * a trial: the checkout does, for an owner whose one trial is still unused,
 * where a product's own would run for everyone who buys it.
 */
export function adapterProducts(catalog: Catalog, provider: AdapterName): Wanted[] {
  const sold = soldOn(catalog, provider)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  const plans = Object.entries(sold.plans ?? {}).filter(([, plan]) => !plan.retired && !isFreePlan(plan)).flatMap(([key, plan]) => {
    return pricedIntervals(plan).map((interval) => {
      const amounts = planPricesByCurrency(plan, currency).map(([code, prices]): [string | undefined, number | undefined] => [code, prices[interval]])
      return { key: planProductKey(key, interval), name: plan.name, interval, prices: pricesOf(amounts, currency, plan.taxBehavior), trialDays: null }
    })
  })
  const packs = Object.entries(sold.packs ?? {}).filter(([, pack]) => !pack.retired).flatMap(([key, pack]) => {
    const prices = pricesOf(packPricesByCurrency(pack, currency), currency, pack.taxBehavior)
    return prices.length > 0 ? [{ key, name: pack.name, interval: null, prices, trialDays: null }] : []
  })
  return [...plans, ...packs]
}

/**
 * The gift products of a provider that sells gifts (not Creem, whose page
 * always takes a discount code): one one-time product per length each plan
 * is offered as a gift for, at the months' price in the currencies it takes,
 * by plan and length. The pass it buys is the backend's own record, so the
 * plan needs no other product.
 */
export function adapterGiftProducts(catalog: Catalog, provider: AdapterName): Array<{ plan: string, months: number, wanted: Wanted }> {
  if (provider === 'creem') return []
  const sold = soldOn(catalog, provider)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  return giftablePlans(sold).flatMap(([plan, entry, lengths]) => lengths.flatMap((months) => {
    const prices = pricesOf(passPurchaseAmounts(entry, months, currency), currency, entry.taxBehavior)
    const name = `${entry.name} (${months} ${months === 1 ? 'month' : 'months'}, gift)`
    return prices.length > 0 ? [{ plan, months, wanted: { key: passPurchaseKey(plan, months), name, interval: null, prices, trialDays: null } }] : []
  }))
}

/** What a held product's prices no longer match: an amount or a currency, or a tax treatment the catalog names. */
function priceDrift({ prices: held }: ProviderProduct, { prices: wanted }: Wanted): string | null {
  const sameAmounts = held.length === wanted.length && held[0]?.currency === wanted[0]?.currency
    && wanted.every(want => held.some(price => price.currency === want.currency && price.amount === want.amount))
  if (!sameAmounts) return `price ${held.map(({ amount, currency }) => `${amount} ${currency}`).join(' + ') || 'none'}`
  const taxed = wanted.find(({ currency, taxBehavior }) => taxBehavior && taxBehavior !== 'location' && taxBehavior !== held.find(price => price.currency === currency)?.taxBehavior)
  return taxed ? `tax ${held.find(price => price.currency === taxed.currency)?.taxBehavior ?? 'the account\'s setting'}` : null
}

/** What a held product no longer matches of the catalog's, or `undefined`. */
function driftOf(held: ProviderProduct, wanted: Wanted, provider: AdapterName): string | undefined {
  const drift = [
    // A product adopted by id (--adopt) takes the catalog key, so the next run finds it by key.
    held.key !== wanted.key ? `key ${held.key ?? 'none'}` : null,
    held.archived ? 'archived' : null,
    held.name !== wanted.name ? `name "${held.name}"` : null,
    held.interval !== wanted.interval ? `interval ${held.interval ?? 'once'}` : null,
    priceDrift(held, provider === 'stripe' ? wanted : { ...wanted, prices: wanted.prices.map(({ taxBehavior: _set, ...price }) => price) }),
    held.taxCode === null ? 'no tax code' : null,
    (held.trialDays ?? null) !== wanted.trialDays ? `trial ${held.trialDays ?? 0} days` : null,
  ].filter(Boolean)
  return drift.length > 0 ? drift.join(', ') : undefined
}

/**
 * The provider's product of each catalog key: the one `--adopt` names (with
 * its own key, so the sync writes the catalog's), else the first listed
 * still sold that carries the key, the last sync's own listed first, else
 * the first archived one (brought back by the upsert).
 */
function heldByKey(listed: readonly ProviderProduct[], adopt: Readonly<Record<string, string>>): Map<string, ProviderProduct> {
  const held = new Map<string, ProviderProduct>()
  for (const product of listed) {
    if (!product.key) continue
    const kept = held.get(product.key)
    if (!kept || (kept.archived && !product.archived)) held.set(product.key, product)
  }
  for (const [key, id] of Object.entries(adopt)) {
    const product = listed.find(each => each.id === id)
    if (product) held.set(key, product)
  }
  return held
}

/** Refuse an adopted id the provider does not list, for a key the catalog sells: the sync would make a second product, and leave those who pay for the first behind. */
function refuseUnlistedAdopt(wanted: readonly Wanted[], adopt: Readonly<Record<string, string>>, listed: readonly ProviderProduct[], provider: AdapterName): void {
  const known = new Set(listed.map(product => product.id))
  const unlisted = wanted.flatMap(({ key }) => adopt[key] && !known.has(adopt[key]) ? [`${key}=${adopt[key]}`] : [])
  if (unlisted.length === 0) return
  throw new Error(`[nuxt-backend] billing sync: ${provider} lists no product to adopt for ${unlisted.join(', ')}, so nothing was written. It takes ${ID_SHAPE[provider].what} of the account and mode BILLING_ACCESS_TOKEN is for, on sale there. Correct the id in --adopt, or leave the key out to have a new product made.`)
}

/** Refuse a key whose product is billed in a period no catalog has, such as every 3 months: brought in line, it would charge the catalog's price in its own period. */
function refuseOtherPeriods(wanted: readonly Wanted[], held: ReadonlyMap<string, ProviderProduct>, provider: AdapterName): void {
  const other = wanted.flatMap(({ key }) => {
    const product = held.get(key)
    return product?.otherPeriod ? [`${key} is ${product.id} there, billed ${product.otherPeriod}`] : []
  })
  if (other.length === 0) return
  throw new Error(`[nuxt-backend] billing sync: ${other.join('; ')} (${provider}). A plan is billed every month or every year, and a pack once, so nothing was written. Give the plan or pack another key in billing.catalog.ts, or take its key off that product.`)
}

/**
 * Whether a changed price makes a new id at the provider: Stripe's prices
 * cannot change, so the sync makes a new one. The old one stays active: the
 * deployed app sells it until the new map is deployed, which no sync can
 * see, and Stripe opens no checkout on an archived price.
 */
const NEW_ID_ON_PRICE: ReadonlySet<AdapterName> = new Set(['stripe'])

/** One catalog product made or brought in line, logged; on a dry run, only logged. */
async function syncProduct(client: BillingProvider, wanted: Wanted, held: ProviderProduct | undefined, dryRun: boolean, provider: AdapterName): Promise<{ entry: SyncLogEntry, id: string | null }> {
  if (!held) {
    if (dryRun) return { entry: { action: 'would-create', kind: 'product', key: wanted.key }, id: null }
    const made = await client.catalog.upsert(wanted)
    return { entry: { action: 'created', kind: 'product', key: wanted.key, id: made.id }, id: made.id }
  }
  const drift = driftOf(held, wanted, provider)
  if (!drift) return { entry: { action: 'exists', kind: 'product', key: wanted.key, id: held.id }, id: held.id }
  if (dryRun) {
    const repriced = NEW_ID_ON_PRICE.has(provider) && /\bprice\b/.test(drift)
    const note = repriced ? `${drift}; a new price makes a new id: existing subscribers stay on the old price, still read as ${wanted.key}; archive it at the provider once the app is deployed` : drift
    return { entry: { action: 'would-update', kind: 'product', key: wanted.key, id: held.id, note }, id: held.id }
  }
  // Stripe answers a new price for a changed amount: the id the app sells changes with it.
  const made = await client.catalog.upsert({ ...wanted, id: held.id })
  return { entry: { action: 'updated', kind: 'product', key: wanted.key, id: made.id, note: drift }, id: made.id }
}

/**
 * `billing sync` on Stripe, Dodo or Creem: every product of the catalog
 * made or brought in line through the provider's `catalog`, those of retired
 * plans and packs archived, its discounts, and the ids by catalog key for
 * `billing.generated.ts`.
 * Nothing a customer still holds leaves the map: a retired plan's or pack's ids
 * stay under its keys, and an id that sells nothing any more (a Stripe price
 * changed, an interval dropped) stays as `superseded` ({@link keepSoldIds}).
 * The webhook endpoint is made where the provider's API can (Stripe, Dodo).
 * A dry run reads and changes nothing.
 *
 * @internal
 */
export async function syncAdapterCatalog(
  catalog: Catalog,
  options: BillingSyncOptions & { provider: AdapterName },
  client: BillingProvider = billingClient(options),
): Promise<BillingSyncResult> {
  const log: SyncLogEntry[] = []
  const ids: ProviderIds = { products: {}, meters: {} }
  refuseSharedKeys(catalog)
  refuseInvalidPacks(catalog)
  refuseInvalidGifts(catalog, new Set([...Object.keys(catalog.plans ?? {}), ...Object.keys(catalog.packs ?? {})]))
  const products = adapterProducts(catalog, options.provider)
  const gifts = adapterGiftProducts(catalog, options.provider)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  if (catalog.discounts) {
    refuseInvalidDiscounts(catalog)
    refuseUnpricedDiscounts(catalog, currency)
  }
  const discounted = catalog.discounts ? discountsOn(catalog, client.discounts, options, log) : undefined
  const { products: listed } = ownFirst(await client.catalog.list(), options.previous)
  refuseUnlistedAdopt([...products, ...gifts.map(gift => gift.wanted)], options.adopt, listed, options.provider)
  const held = heldByKey(listed, options.adopt)
  refuseOtherPeriods([...products, ...gifts.map(gift => gift.wanted)], held, options.provider)
  /** What each key's product at the provider was before this run. */
  const sellable = sellableKeys(catalog)
  const sold = Object.fromEntries([...held].filter(([key]) => sellable.has(key)).map(([key, { id }]) => [id, key]))
  for (const wanted of products) {
    const { entry, id } = await syncProduct(client, wanted, held.get(wanted.key), options.dryRun, options.provider)
    log.push(entry)
    if (id) ids.products[wanted.key] = id
  }
  // A plan's gift products: never sold on their own, so outside `products`, listed under `passes`.
  for (const { plan, months, wanted } of gifts) {
    const { entry, id } = await syncProduct(client, wanted, held.get(wanted.key), options.dryRun, options.provider)
    log.push(entry)
    if (id) ((ids.passes ??= {})[plan] ??= { months: {} }).months[String(months)] = id
  }
  await retireProducts(client, catalog, { held, ids, previous: options.previous }, options.dryRun, log)
  keepSoldIds(ids, options.previous, sold)
  log.push(...removedPacks(catalog, options.previous))
  recordPacks(ids, catalog)
  // On the products' ids, so after them.
  if (discounted) await syncDiscounts(discounted, { provider: client, ids, currency, dryRun: options.dryRun, adopt: options.adopt, previous: options.previous?.discounts, log })
  const webhook = options.webhookUrl ? await syncWebhookEndpoint(client, options.provider, { url: options.webhookUrl, dryRun: options.dryRun, blocked: options.webhookBlocked, takesSecret: options.webhookTakesSecret }, log) : undefined
  return { log, ids, ...(webhook ? { webhook } : {}) }
}

/** A date as the providers keep it: in whole seconds. */
const wholeSeconds = (date: string | Date): number => Math.floor(new Date(date).getTime() / 1000) * 1000

/** The start a provider is sent: none where it has no field for one, which refuses a discount that starts later. */
function startOn(key: string, { startsAt }: CatalogDiscount, { missing = [] }: BillingProvider['discounts'], provider: AdapterName): { startsAt?: Date } {
  if (startsAt === undefined) return {}
  if (!missing.includes('startsAt')) return { startsAt: new Date(wholeSeconds(startsAt)) }
  if (new Date(startsAt).getTime() > Date.now()) throw new Error(`[nuxt-backend] billing sync: discount '${key}' starts later (\`startsAt\`), and ${provider} starts one once it is made: leave it out of the catalog until that day.`)
  return {}
}

/** A discount as a provider that sells in one currency takes it: its fixed amount in that one, for the packs priced in it. */
function inCurrency(discount: CatalogDiscount, { packs: sold = {} }: Catalog, currency: string): CatalogDiscount {
  const { amountOff } = discount as { amountOff?: number | Record<string, number> }
  const packs = discount.products?.packs?.filter(pack => packPricesByCurrency(sold[pack]!, currency).length > 0)
  return {
    ...discount,
    products: { ...discount.products, packs },
    ...(typeof amountOff === 'object' ? { amountOff: Object.fromEntries(Object.entries(amountOff).filter(([code]) => code.toLowerCase() === currency)) } : {}),
  } as CatalogDiscount
}

/**
 * The catalog with its discounts as the provider holds them: in the
 * currencies it sells in, their dates in whole seconds, an end still to
 * come. Before anything is written, one that starts later is refused where
 * the provider takes no start, and so is a running one moved to a past end;
 * one that ended before it was ever made is left out, and said.
 */
function discountsOn(catalog: Catalog, api: BillingProvider['discounts'], { provider, previous }: { provider: AdapterName, previous?: ProviderIds }, log: SyncLogEntry[]): Catalog {
  const now = Date.now()
  const sold = soldOn(catalog, provider)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  const discounts = Object.entries(catalog.discounts ?? {}).flatMap(([key, declared]): Array<[string, CatalogDiscount]> => {
    if (declared.retired) return [[key, declared]]
    const { startsAt: _start, ...terms } = BILLING_CAPABILITIES[provider].currencies ? declared : inCurrency(declared, sold, currency)
    const discount: CatalogDiscount = { ...terms, ...startOn(key, declared, api, provider) }
    if (discount.endsAt === undefined) return [[key, discount]]
    const end = wholeSeconds(discount.endsAt)
    const made = previous?.discounts?.[key]
    if (end <= now && !made) {
      log.push({ action: 'warn', kind: 'discount', key, note: 'ended already, and never made there: left out' })
      return []
    }
    if (end <= now && made?.endsAt !== new Date(end).toISOString()) throw new Error(`[nuxt-backend] billing sync: discount '${key}' now ends in the past (\`endsAt\`), which ${provider} does not take: end it with \`retired: true\`.`)
    return [[key, { ...discount, endsAt: new Date(end) }]]
  })
  return { ...sold, discounts: Object.fromEntries(discounts) }
}

/** The product keys the catalog's packs and plans may sell under, at every interval, priced or not: a gift's is none of them. */
function sellableKeys(catalog: Catalog): Set<string> {
  return new Set([...Object.keys(catalog.packs ?? {}), ...Object.keys(catalog.plans ?? {}).flatMap(plan => CATALOG_INTERVALS.map(interval => planProductKey(plan, interval)))])
}

/** The products of a retired plan or pack stop selling: archived, never deleted, and still read by their keys. */
async function retireProducts(client: BillingProvider, catalog: Catalog, { held, ids, previous }: { held: Map<string, ProviderProduct>, ids: ProviderIds, previous: ProviderIds | undefined }, dryRun: boolean, log: SyncLogEntry[]): Promise<void> {
  const plans = Object.entries(catalog.plans ?? {}).filter(([, plan]) => plan.retired).flatMap(([key, plan]) => pricedIntervals(plan).map(interval => planProductKey(key, interval)))
  const packs = Object.entries(catalog.packs ?? {}).filter(([, pack]) => pack.retired).map(([key]) => key)
  for (const key of [...plans, ...packs]) {
    const product = held.get(key)
    const id = product?.id ?? previous?.products[key]
    if (id) ids.products[key] = id
    if (!product || product.archived) continue
    if (!dryRun) await client.catalog.archive(product.id)
    log.push({ action: dryRun ? 'would-archive' : 'archived', kind: 'product', key, id: product.id })
  }
}
