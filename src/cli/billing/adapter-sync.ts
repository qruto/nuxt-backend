import { inCatalogCurrency } from '../../convex/billing/adapter'
import { type BillingCatalog, isFreePlan, packPricesByCurrency, passPurchaseAmounts, passPurchaseKey, planPricesByCurrency, planProductKey, pricedIntervals } from '../../convex/billing/catalog'
import { DODO_WEBHOOK_EVENTS } from '../../convex/billing/providers/dodo/index'
import { createBillingProvider } from '../../convex/billing/providers/index'
import { STRIPE_WEBHOOK_EVENTS } from '../../convex/billing/providers/stripe/index'
import type { BillingProvider, ProviderProduct } from '../../convex/billing/providers/provider'
import type { BillingProviderName } from '../../convex/billing/providers/types'
import type { CatalogIds, SyncLogEntry } from './provider'
import { giftablePlans, refuseInvalidGifts } from './passes'
import type { BillingSyncOptions, BillingSyncResult } from './sync'

// `billing sync` on Stripe, Dodo and Creem: the catalog pushed through the
// provider's own `catalog` (`upsert`, `archive`), one product a price of a
// paid plan, one a pack and one a length a plan is gifted for, each found
// again by its catalog key. Each product sells in the catalog's own
// currency: none of the three takes a price list per product.

type AdapterName = Exclude<BillingProviderName, 'polar'>

/** A product the catalog sells there, as `catalog.upsert` takes it. */
type Wanted = Omit<ProviderProduct, 'id' | 'archived' | 'key'> & { key: string }

/**
 * What the catalog sells on a provider of one currency a product: each
 * price of a paid plan still sold and each pack, by catalog key, in the
 * catalog's currency. A retired plan's products are archived. None carries
 * a trial: the checkout does, for an owner whose one trial is still unused,
 * where a product's own would run for everyone who buys it.
 */
export function adapterProducts(catalog: BillingCatalog): Wanted[] {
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
export function adapterGiftProducts(catalog: BillingCatalog, provider: AdapterName): Array<{ plan: string, months: number, wanted: Wanted }> {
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
 * catalog's), else the first listed still sold that carries the key, else
 * the first listed archived one (brought back by the upsert).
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

/**
 * Whether a changed price makes a new id at the provider: Stripe's prices
 * cannot change, so the sync makes a new one and archives the old, whose
 * subscribers stay on it.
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
    const note = repriced ? `${drift}; a new price makes a new id: existing subscribers stay on the old price, which is archived and still read as ${wanted.key}` : drift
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
 * stay under its keys, and an id a sync replaced (a Stripe price changed)
 * stays as `superseded`, with every one the last sync wrote (`previous`).
 * The webhook endpoint is made where the provider's API can (Stripe, Dodo).
 * A dry run reads and changes nothing.
 *
 * @internal
 */
export async function syncAdapterCatalog(
  catalog: BillingCatalog,
  options: BillingSyncOptions & { provider: AdapterName, previous?: CatalogIds },
  client: BillingProvider = createBillingProvider(options.provider, { apiKey: options.accessToken, environment: options.environment, fetch: (input, init) => globalThis.fetch(input, init) }),
): Promise<BillingSyncResult> {
  const log: SyncLogEntry[] = []
  const ids: CatalogIds = { products: {}, meters: {} }
  refuseInvalidGifts(catalog, new Set([...Object.keys(catalog.plans ?? {}), ...Object.keys(catalog.packs ?? {})]))
  const kept = new KeptIds(ids, options.previous)
  const held = heldByKey(await client.catalog.list(), options.adopt)
  for (const wanted of adapterProducts(catalog)) {
    const { entry, id } = await syncProduct(client, wanted, held.get(wanted.key), options.dryRun, options.provider)
    log.push(entry)
    if (id) ids.products[wanted.key] = id
    kept.supersede(wanted.key, held.get(wanted.key)?.id)
  }
  // A plan's gift products: never sold on their own, so outside `products`, listed under `passes`.
  for (const { plan, months, wanted } of adapterGiftProducts(catalog, options.provider)) {
    const { entry, id } = await syncProduct(client, wanted, held.get(wanted.key), options.dryRun, options.provider)
    log.push(entry)
    if (id) ((ids.passes ??= {})[plan] ??= { months: {} }).months[String(months)] = id
  }
  await retirePlans(client, catalog, held, kept, options.dryRun, log)
  kept.close()
  const webhook = await syncWebhook(client, options, log)
  return { log, ids, ...(webhook ? { webhook } : {}) }
}

/**
 * The ids a subscriber may still hold, kept in the map being written: an
 * id that sold a key before this run (held at the provider, or in the map
 * the last sync wrote) and sells nothing now is `superseded`, carried
 * forward with every one the last sync kept.
 */
class KeptIds {
  private readonly ids: CatalogIds
  private readonly previous: CatalogIds | undefined
  private readonly superseded: Record<string, string>

  constructor(ids: CatalogIds, previous: CatalogIds | undefined) {
    this.ids = ids
    this.previous = previous
    this.superseded = { ...previous?.superseded }
  }

  /** The id the last sync wrote for a key, if any. */
  previousOf(key: string): string | undefined {
    return this.previous?.products[key]
  }

  /** Keep the ids that sold `key` before this run, unless one is still its own. */
  supersede(key: string, held: string | undefined): void {
    for (const id of [held, this.previousOf(key)]) {
      if (id && id !== this.ids.products[key]) this.superseded[id] = key
    }
  }

  /** A retired plan's id, kept under its key; the id the last sync wrote for it, if another, stays as superseded. */
  keep(key: string, id: string): void {
    this.ids.products[key] = id
    this.supersede(key, undefined)
  }

  /** Write the superseded ids into the map, but for one sold again (an adopt, or a price brought back). */
  close(): void {
    const selling = new Set(Object.values(this.ids.products))
    const kept = Object.entries(this.superseded).filter(([id]) => !selling.has(id))
    if (kept.length > 0) this.ids.superseded = Object.fromEntries(kept)
  }
}

/** A retired plan's products stop selling: archived, never deleted, and still read by their keys. */
async function retirePlans(client: BillingProvider, catalog: BillingCatalog, held: Map<string, ProviderProduct>, kept: KeptIds, dryRun: boolean, log: SyncLogEntry[]): Promise<void> {
  const retired = Object.entries(catalog.plans ?? {}).filter(([, plan]) => plan.retired).flatMap(([key, plan]) => pricedIntervals(plan).map(interval => planProductKey(key, interval)))
  for (const key of retired) {
    const product = held.get(key)
    const id = product?.id ?? kept.previousOf(key)
    if (id) kept.keep(key, id)
    if (!product || product.archived) continue
    if (!dryRun) await client.catalog.archive(product.id)
    log.push({ action: dryRun ? 'would-archive' : 'archived', kind: 'product', key, id: product.id })
  }
}

/** The events the billing pipeline reads, by provider: what its endpoint is subscribed to. */
const WEBHOOK_EVENTS: Partial<Record<AdapterName, readonly string[]>> = { stripe: STRIPE_WEBHOOK_EVENTS, dodo: DODO_WEBHOOK_EVENTS }

/** The webhook endpoint at `webhookUrl`, where the provider's API makes one; Creem's is made in its dashboard. */
async function syncWebhook(client: BillingProvider, options: BillingSyncOptions & { provider: AdapterName }, log: SyncLogEntry[]): Promise<BillingSyncResult['webhook']> {
  const { webhookUrl, webhookBlocked, dryRun, provider } = options
  if (!webhookUrl) return undefined
  const events = WEBHOOK_EVENTS[provider]
  if (!client.webhooks || !events) {
    log.push({ action: 'warn', kind: 'webhook', key: 'billing', note: `${provider} makes webhook endpoints in its dashboard only: add ${webhookUrl} there, and put its secret in BILLING_WEBHOOK_SECRET` })
    return undefined
  }
  if (webhookBlocked) {
    log.push({ action: 'warn', kind: 'webhook', key: 'billing', note: webhookBlocked })
    return undefined
  }
  if (dryRun) {
    log.push({ action: 'would-create', kind: 'webhook', key: 'billing', note: webhookUrl })
    return undefined
  }
  const { id, secret } = await client.webhooks.ensure(webhookUrl, events)
  log.push({ action: secret ? 'created' : 'exists', kind: 'webhook', key: 'billing', id })
  return { id, secret: secret ?? undefined, created: secret !== null }
}
