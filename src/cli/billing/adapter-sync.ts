import { inCatalogCurrency } from '../../convex/billing/adapter'
import { type Catalog, CATALOG_INTERVALS, isFreePlan, packPricesByCurrency, passPurchaseAmounts, passPurchaseKey, planPricesByCurrency, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import { createBillingProvider } from '../../convex/billing/providers/index'
import type { BillingProvider, ProductWrite, ProviderProduct } from '../../convex/billing/providers/provider'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import { keepSoldIds, ownFirst, type ProviderIds, quoteRefusal, type SyncLogEntry } from './provider'
import { ID_SHAPE } from './adapter-doctor'
import { giftablePlans, refuseInvalidGifts } from './passes'
import { refuseSharedKeys } from './plans'
import type { BillingSyncOptions, BillingSyncResult } from './sync'
import { syncWebhookEndpoint } from './webhook'

// `billing sync` on Stripe, Dodo and Creem: the catalog pushed through the
// provider's own `catalog` (`upsert`, `archive`), one product a price of a
// paid plan, one a pack and one a length a plan is gifted for, each found
// again by its catalog key. Each product sells in the catalog's own
// currency: none of the three takes a price list per product.

type AdapterName = Exclude<BillingProviderName, 'polar'>

/** A product the catalog sells there, as `catalog.upsert` takes it, its trial always said. */
type Wanted = ProductWrite & Required<Pick<ProductWrite, 'trialDays'>>

/**
 * What the catalog sells on a provider of one currency a product: each
 * price of a paid plan still sold and each pack, by catalog key, in the
 * catalog's currency. A retired plan's products are archived. None carries
 * a trial: the checkout does, for an owner whose one trial is still unused,
 * where a product's own would run for everyone who buys it.
 */
export function adapterProducts(catalog: Catalog): Wanted[] {
  const sold = inCatalogCurrency(catalog)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  const plans = Object.entries(sold.plans ?? {}).filter(([, plan]) => !plan.retired && !isFreePlan(plan)).flatMap(([key, plan]) => {
    const prices = planPricesByCurrency(plan, currency).find(([code]) => (code ?? currency) === currency)?.[1] ?? {}
    return pricedIntervals(plan).flatMap(interval => typeof prices[interval] === 'number'
      ? [{ key: planProductKey(key, interval), name: plan.name, interval, prices: [{ currency, amount: prices[interval] }], trialDays: null }]
      : [])
  })
  const packs = Object.entries(sold.packs ?? {}).flatMap(([key, pack]) => {
    const amount = packPricesByCurrency(pack, currency).find(([code]) => (code ?? currency) === currency)?.[1]
    return typeof amount === 'number' ? [{ key, name: pack.name, interval: null, prices: [{ currency, amount }], trialDays: null }] : []
  })
  return [...plans, ...packs]
}

/**
 * The gift products of a provider that sells gifts (not Creem, whose page
 * always takes a discount code): one one-time product per length each plan
 * is offered as a gift for, at the months' price in the catalog's currency,
 * by plan and length. The pass it buys is the backend's own record, so the
 * plan needs no other product.
 */
export function adapterGiftProducts(catalog: Catalog, provider: AdapterName): Array<{ plan: string, months: number, wanted: Wanted }> {
  if (provider === 'creem') return []
  const sold = inCatalogCurrency(catalog)
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  return giftablePlans(sold).flatMap(([plan, entry, lengths]) => lengths.flatMap((months) => {
    const amount = passPurchaseAmounts(entry, months, currency).find(([code]) => (code ?? currency) === currency)?.[1]
    const name = `${entry.name} (${months} ${months === 1 ? 'month' : 'months'}, gift)`
    return typeof amount === 'number' ? [{ plan, months, wanted: { key: passPurchaseKey(plan, months), name, interval: null, prices: [{ currency, amount }], trialDays: null } }] : []
  }))
}

/** What a held product no longer matches of the catalog's, or `undefined`. */
function driftOf(held: ProviderProduct, wanted: Wanted): string | undefined {
  const [price] = held.prices
  const [want] = wanted.prices
  const drift = [
    // A product adopted by id (0.6's billing.products.ts, or --adopt) takes the catalog key, so the next run finds it by key.
    held.key !== wanted.key ? `key ${held.key ?? 'none'}` : null,
    held.archived ? 'archived' : null,
    held.name !== wanted.name ? `name "${held.name}"` : null,
    held.interval !== wanted.interval ? `interval ${held.interval ?? 'once'}` : null,
    price?.amount !== want?.amount || price?.currency !== want?.currency ? `price ${price ? `${price.amount} ${price.currency}` : 'none'}` : null,
    (held.trialDays ?? null) !== wanted.trialDays ? `trial ${held.trialDays ?? 0} days` : null,
  ].filter(Boolean)
  return drift.length > 0 ? drift.join(', ') : undefined
}

/**
 * The provider's product of each catalog key: the one `--adopt` or 0.6's
 * `billing.products.ts` names (with its own key, so the sync writes the
 * catalog's), else the first listed still sold that carries the key, the
 * last sync's own listed first, else the first archived one (brought back
 * by the upsert).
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
  throw new Error(`[nuxt-backend] billing sync: ${provider} lists no product to adopt for ${unlisted.join(', ')}, so nothing was written. It takes ${ID_SHAPE[provider].what} of the account and mode BILLING_ACCESS_TOKEN is for, on sale there. Correct the id in --adopt or billing.products.ts, or leave the key out to have a new product made.`)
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
  const drift = driftOf(held, wanted)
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
 * made or brought in line through the provider's `catalog`, the retired
 * plans' archived, and the ids by catalog key for `billing.generated.ts`.
 * Nothing a subscriber still holds leaves the map: a retired plan's ids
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
  client: BillingProvider = createBillingProvider(options.provider, { apiKey: options.accessToken, environment: options.environment, onRefusal: quoteRefusal, fetch: (input, init) => globalThis.fetch(input, init) }),
): Promise<BillingSyncResult> {
  const log: SyncLogEntry[] = []
  const ids: ProviderIds = { products: {}, meters: {} }
  refuseSharedKeys(catalog)
  refuseInvalidGifts(catalog, new Set([...Object.keys(catalog.plans ?? {}), ...Object.keys(catalog.packs ?? {})]))
  const products = adapterProducts(catalog)
  const gifts = adapterGiftProducts(catalog, options.provider)
  const { products: listed } = ownFirst(await client.catalog.list(), options.previous)
  refuseUnlistedAdopt([...products, ...gifts.map(gift => gift.wanted)], options.adopt, listed, options.provider)
  const held = heldByKey(listed, options.adopt)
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
  await retirePlans(client, catalog, { held, ids, previous: options.previous }, options.dryRun, log)
  keepSoldIds(ids, options.previous, sold)
  const webhook = options.webhookUrl ? await syncWebhookEndpoint(client, options.provider, { url: options.webhookUrl, dryRun: options.dryRun, blocked: options.webhookBlocked }, log) : undefined
  return { log, ids, ...(webhook ? { webhook } : {}) }
}

/** The product keys the catalog's packs and plans may sell under, at every interval, priced or not: a gift's is none of them. */
function sellableKeys(catalog: Catalog): Set<string> {
  return new Set([...Object.keys(catalog.packs ?? {}), ...Object.keys(catalog.plans ?? {}).flatMap(plan => CATALOG_INTERVALS.map(interval => planProductKey(plan, interval)))])
}

/** A retired plan's products stop selling: archived, never deleted, and still read by their keys. */
async function retirePlans(client: BillingProvider, catalog: Catalog, { held, ids, previous }: { held: Map<string, ProviderProduct>, ids: ProviderIds, previous: ProviderIds | undefined }, dryRun: boolean, log: SyncLogEntry[]): Promise<void> {
  const retired = Object.entries(catalog.plans ?? {}).filter(([, plan]) => plan.retired).flatMap(([key, plan]) => pricedIntervals(plan).map(interval => planProductKey(key, interval)))
  for (const key of retired) {
    const product = held.get(key)
    const id = product?.id ?? previous?.products[key]
    if (id) ids.products[key] = id
    if (!product || product.archived) continue
    if (!dryRun) await client.catalog.archive(product.id)
    log.push({ action: dryRun ? 'would-archive' : 'archived', kind: 'product', key, id: product.id })
  }
}
