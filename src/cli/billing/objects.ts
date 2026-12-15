import type { BillingCatalog, CatalogCustomField } from '../../convex/billing/catalog'
import type { CheckoutFieldWrite, ProviderMeter } from '../../convex/billing/providers/objects'
import type { BillingProvider, ProductPriceWrite, ProductWrite, ProviderProduct } from '../../convex/billing/providers/provider'
import type { SyncLogEntry } from './provider'

// A catalog entry against its provider object, for `billing sync`: the
// currency and checkout field it is created with, and what an existing
// managed object no longer matches (drift).

/**
 * What an existing managed meter no longer matches in the catalog: its
 * aggregation (`count` vs `sum` of a property) or the event name its
 * filter selects. Returns `undefined` when they agree.
 */
export function describeMeterDrift(existing: ProviderMeter, wanted: { property?: string, eventName: string }): string | undefined {
  const parts: string[] = []
  const aggregation = wanted.property ? 'sum' : 'count'
  if (existing.aggregation !== null && (existing.aggregation !== aggregation || (wanted.property !== undefined && existing.property !== wanted.property))) {
    const describe = (func: string, property: string | null | undefined) => (func === 'sum' ? `sum of '${property ?? '?'}'` : func)
    parts.push(`aggregates by ${describe(existing.aggregation, existing.property)}, catalog says ${describe(aggregation, wanted.property)}`)
  }
  if (existing.eventName !== null && existing.eventName !== wanted.eventName) {
    parts.push(`counts events named "${existing.eventName}", catalog says "${wanted.eventName}"`)
  }
  return parts.length > 0 ? parts.join('; ') : undefined
}

/**
 * The live price a catalog price compares with: the one in its currency,
 * or the product's only one when the catalog's names none (the provider's
 * default).
 */
function livePrice(live: ProviderProduct['prices'], wanted: ProductPriceWrite): ProviderProduct['prices'][number] | undefined {
  if (wanted.currency) return live.find(price => price.currency === wanted.currency)
  return live.length === 1 ? live[0] : undefined
}

/** A product's meter cycle against the catalog's: the provider sets it once, as it makes the product. */
function meterCycleDrift(existing: ProviderProduct, wanted: ProductWrite): string[] {
  const meant = wanted.meterCycle ?? null
  return existing.meterCycle !== undefined && existing.meterCycle !== meant ? [`meter cycle ${existing.meterCycle ?? 'none'}, catalog says ${meant ?? 'none'}`] : []
}

/**
 * What an existing managed product no longer matches in the catalog: its
 * display name, or the amount of a fixed price in a currency both name (one
 * per currency is the shape this CLI creates). A currency the product has
 * no price in yet is no drift: the sync adds it. Returns `undefined` when
 * they agree.
 */
export function describeProductDrift(existing: ProviderProduct, wanted: ProductWrite): string | undefined {
  const parts = meterCycleDrift(existing, wanted)
  if (existing.name !== wanted.name) parts.push(`named "${existing.name}", catalog says "${wanted.name}"`)
  for (const price of wanted.prices) {
    const current = livePrice(existing.prices, price)
    if (!current || current.amount === price.amount) continue
    // The currency is named once there are several to tell apart.
    const currency = wanted.prices.length > 1 && price.currency ? ` ${price.currency}` : ''
    parts.push(`priced ${current.amount}${currency}, catalog says ${price.amount}${currency}`)
  }
  return parts.length > 0 ? parts.join('; ') : undefined
}

/**
 * The fixed prices a catalog product wants that its live product has none
 * in the currency of: what the sync adds to a product that exists. Prices
 * that name no currency (the provider's default) are never missing, and
 * nothing is added to a product with no fixed price.
 */
export function missingCurrencyPrices(existing: Pick<ProviderProduct, 'prices'>, wanted: ProductPriceWrite[]): ProductPriceWrite[] {
  const live = new Set(existing.prices.map(price => price.currency))
  return live.size === 0 ? [] : wanted.filter(price => price.currency !== undefined && !live.has(price.currency))
}

/**
 * The log entry for an object that already exists at the provider: plain
 * `exists`, or `drift` carrying what no longer matches the catalog and what
 * to do about it. Created objects are never rewritten — the provider forbids
 * it once they carry usage or orders — so drift is reported, not repaired.
 */
export function existsOrDrift(
  kind: SyncLogEntry['kind'],
  key: string,
  id: string,
  drifted: string | undefined,
  remedy: string,
): SyncLogEntry {
  if (!drifted) return { action: 'exists', kind, key, id }
  return { action: 'drift', kind, key, id, note: `${drifted} — ${remedy}` }
}

/** The organization's default presentment currency, lower-cased, or `undefined` when it cannot be read (a token without the organizations scope). */
async function readOrganizationCurrency(provider: Pick<BillingProvider, 'account'>): Promise<string | undefined> {
  try {
    return (await provider.account?.read())?.currency ?? undefined
  }
  catch {
    return undefined
  }
}

/**
 * The currency every fixed and metered price is created in, and the
 * organization's default presentment currency, which the provider wants on
 * every product it makes. The first is the catalog's `currency` when
 * pinned, else the organization's. Both are left to the provider default
 * only when the organization cannot be read (a token without the
 * organizations scope): the log calls that out for a catalog that pins none.
 */
export async function resolvePriceCurrency(catalog: BillingCatalog, provider: Pick<BillingProvider, 'account'>, log: SyncLogEntry[]): Promise<{ currency: string | undefined, organizationCurrency: string | undefined }> {
  const pinned = catalog.currency ? catalog.currency.toLowerCase() : undefined
  if (!catalog.plans && !catalog.packs) return { currency: pinned, organizationCurrency: undefined }
  const organizationCurrency = await readOrganizationCurrency(provider)
  if (pinned) return { currency: pinned, organizationCurrency }
  if (!organizationCurrency) {
    log.push({ action: 'warn', kind: 'currency', key: 'provider default', note: 'organization unreadable — set `currency` in the catalog to pin one' })
    return { currency: undefined, organizationCurrency }
  }
  log.push({ action: 'exists', kind: 'currency', key: organizationCurrency, note: 'organization default — set `currency` in the catalog to pin one' })
  return { currency: organizationCurrency, organizationCurrency }
}

/** A checkout field of the catalog, as the provider makes it: its key names it where the catalog gives no name of its own. */
export function checkoutFieldWrite(key: string, field: CatalogCustomField): CheckoutFieldWrite {
  return { key, type: field.type, slug: field.slug ?? key, name: field.name ?? key, ...(field.options ? { options: field.options } : {}) }
}
