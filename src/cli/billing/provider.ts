// What the billing CLI's modules share: the tag every managed provider object
// carries, the environment and id-map shapes, the sync log entry, and the
// Polar adapter as the CLI builds it.

import type { CatalogInterval } from '../../convex/billing/catalog'
import { createPolarProvider, type PolarProvider } from '../../convex/billing/providers/polar/index'
import { createBillingProvider } from '../../convex/billing/providers/index'
import type { BillingProvider, BillingProviderOptions, ProviderProduct } from '../../convex/billing/providers/provider'
import type { BillingHttpError } from '../../convex/billing/providers/types'
import type { PolarTarget, ProviderTarget } from './target'
import type { Discount, CatalogPassIds } from '../../convex/billing/types/records'

export type Environment = 'sandbox' | 'production'

interface CreditMeterIds {
  meterId: string
  eventName?: string
  property?: string
}

export interface ProviderIds {
  /**
   * Product key → provider id, for everything the catalog sells: packs by
   * key, a plan's prices as `<plan>` (monthly) and `<plan>:year`. A retired
   * plan's products stay, so a subscriber's plan still reads back by key.
   */
  products: Record<string, string>
  /** Plan key → its product per priced interval, retired plans included. */
  plans?: Record<string, Partial<Record<CatalogInterval, string>>>
  /** The keys of retired plans: archived at the provider, never sold again. */
  retired?: string[]
  /** A provider id the catalog no longer sells → the product key it sold: a Stripe price a price change replaced, or a plan's interval it stopped pricing, whose subscribers stay on it. */
  superseded?: Record<string, string>
  /** The keys of `products` that are packs: what a gift may buy, retired ones apart. */
  packs?: string[]
  /** Plan key → its gift products: the one-time purchase product per length in months, outside `products`. */
  passes?: Record<string, CatalogPassIds>
  meters: Record<string, CreditMeterIds>
  /** Checkout field key → the field `--adopt` took over: the provider lists no tag of the package's on it. */
  checkoutFields?: Record<string, string>
  /** Quota key → what it counts (its `description`): what a feature read reports, granted or not. */
  quotas?: Record<string, string>
  /** The free plan's key: what every billing entity starts on, and returns to when a paid plan ends. */
  free?: string
  /** The free plan's welcome credits: granted once per person, never a benefit at the provider. */
  welcome?: { meter: string, units: number }
  /** The currency a visitor pays in when the catalog does not price their own: the catalog's, else the organization's. */
  currency?: string
  /** Discount key → the discount and its terms as the provider holds them after the sync; retired ones left out. */
  discounts?: Record<string, Discount>
}

/** Every provider id a map holds, in whichever of its fields. */
function idsIn(ids: ProviderIds | undefined): Set<string> {
  const leaves = (value: unknown): string[] => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(leaves) : []
  return new Set(leaves(ids))
}

/**
 * The provider's products, those the last sync wrote an id for first, and
 * of either, those on sale before the archived: the sync finds a product by
 * its catalog key, which another app in the same account may use too, and
 * takes the first that carries it.
 */
export function ownFirst(products: readonly ProviderProduct[], previous: ProviderIds | undefined): { products: ProviderProduct[], own: ReadonlySet<string> } {
  const own = idsIn(previous)
  const rank = ({ id, archived }: ProviderProduct) => (own.has(id) ? 0 : 2) + (archived ? 1 : 0)
  return { products: [...products].sort((a, b) => rank(a) - rank(b)), own }
}

/**
 * Keep, as `superseded` in the map being written, every id that sold a key
 * before and sells nothing in it now: those the last sync wrote or kept,
 * and any `more` the provider still holds. A subscriber may be on each of
 * them: one the map forgets reads as no plan, with no credits at renewal.
 */
export function keepSoldIds(ids: ProviderIds, previous: ProviderIds | undefined, more: Readonly<Record<string, string>> = {}): void {
  const selling = new Set(Object.values(ids.products))
  const sold = Object.entries(previous?.products ?? {}).map(([key, id]) => [id, key] as const)
  const kept = [...Object.entries(previous?.superseded ?? {}), ...sold, ...Object.entries(more)].filter(([id]) => !selling.has(id))
  if (kept.length > 0) ids.superseded = Object.fromEntries(kept)
}

/**
 * The objects of one kind an earlier run adopted (`--adopt`), by catalog
 * key: an id the last sync wrote for a key, whose object the provider still
 * lists without the package's tag. An adopted object is never tagged, so
 * its id is all that says a key sells it: without this the next run would
 * make a second one, and leave those who pay for the first behind.
 */
export function stillAdopted(previous: Readonly<Record<string, string>>, listed: ReadonlyArray<{ id: string, managed?: boolean }>): Record<string, string> {
  const untagged = new Set(listed.filter(item => !item.managed).map(item => item.id))
  return Object.fromEntries(Object.entries(previous).filter(([, id]) => untagged.has(id)))
}

export interface SyncLogEntry {
  /** `warn` asks for a look; `failed` is a step that did not take, which the run ends with as an error. */
  action: 'created' | 'exists' | 'adopted' | 'would-create' | 'updated' | 'would-update' | 'attached' | 'would-attach' | 'detached' | 'would-detach' | 'archived' | 'would-archive' | 'drift' | 'warn' | 'failed'
  kind: 'meter' | 'feature' | 'product' | 'webhook' | 'checkout-field' | 'currency' | 'discount'
  key: string
  id?: string
  note?: string
}

/** The log's note where the provider has no feature flags, so a feature was made as the generic kind (`features.upsert`). */
export const FLAG_REFUSED = 'the provider refused a feature flag: made as its generic kind instead'

/** Whether a provider object is the one `billing sync` made for a catalog key. */
export function isManaged(item: { key: string | null, managed?: boolean }, key: string): boolean {
  return item.managed === true && item.key === key
}

/** The most of a refusal's body an error quotes. */
const DETAIL_LIMIT = 600

/** How long one of the CLI's requests may take: nobody's webhook waits on it, and a product's change reaches its subscribers within it. */
const TIMEOUT_MS = 60_000

/** The `detail` a refusal's JSON body gives: the provider's reasons, per field for a 422. */
function detailOf(body: string): unknown {
  try {
    return (JSON.parse(body) as { detail?: unknown } | null)?.detail
  }
  catch {
    return undefined
  }
}

/**
 * Put what the provider said on its refusal: the CLI's own run, so the body
 * names the field it refused. Its `detail` is kept on the error too, where
 * `billing sync` reads the reasons of a request found invalid.
 */
function quoteRefusal(error: BillingHttpError, body: string): void {
  if (!body) return
  const text = body.length > DETAIL_LIMIT ? `${body.slice(0, DETAIL_LIMIT)}…` : body
  error.message = `${error.message.replace(/\.$/, '')}: ${text}`
  Object.assign(error, { detail: detailOf(body) })
}

/** What every client of the CLI's is made with: refusals quote the provider, and `fetch` is the global one, read at each request. */
const clientOptions = ({ accessToken, environment }: ProviderTarget): BillingProviderOptions => ({ apiKey: accessToken, environment, timeoutMs: TIMEOUT_MS, onRefusal: quoteRefusal, fetch: (input, init) => globalThis.fetch(input, init) })

/** The adapter of the provider a key is for, for the CLI's own calls; refused with a key of the provider's other mode. */
export function billingClient(target: ProviderTarget): BillingProvider {
  return createBillingProvider(target.provider, clientOptions(target))
}

/** {@link billingClient} on Polar, with the catalog calls only its adapter has: only for a key named Polar's. */
export function polarProvider(target: PolarTarget): PolarProvider {
  if ((target.provider as string) !== 'polar') throw new Error(`[nuxt-backend] BILLING_ACCESS_TOKEN is ${target.provider}'s key: it is never sent to Polar.`)
  return createPolarProvider(clientOptions(target))
}
