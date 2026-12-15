import { type BillingCatalog, CATALOG_INTERVALS, type CatalogPlan, isSeatLikeQuota, planProductKey, planQuotasKey, QUOTA_KEY, QUOTA_METADATA_PREFIX } from '../../convex/billing/catalog'
import type { ProviderFeature, ProviderMetadata } from '../../convex/billing/providers/objects'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import type { ProviderProduct } from '../../convex/billing/providers/provider'
import { findPlanProduct } from './plans'
import { type CatalogIds, FLAG_REFUSED, isManaged, type SyncLogEntry } from './provider'

// A plan's quotas in `billing sync`: refused before anything is written when
// they are malformed or count people, carried by one feature-flag benefit
// per plan (`<plan>-quotas`, each quota as `quota_<key>` metadata), pushed
// when they change, and attached to each of the plan's products, the ones
// that exist already included. Unlike a price, a quota is a promise about
// what the app counts, not money a customer holds, so a change is pushed:
// the provider tells the deployment with `benefit.updated`, and every
// subscriber's limit moves at once. A plan that drops every quota keeps
// the benefit, its limits cleared, the way a dropped key's limit is.

type Features = Pick<PolarProvider, 'features'>

/** The provider caps a benefit's description at 42 characters. */
const DESCRIPTION_LIMIT = 42

/** The provider caps an object's metadata at 50 keys; the quotas feature carries `managedBy` and `key` beside its quotas. */
const METADATA_KEY_LIMIT = 50
const QUOTAS_PER_PLAN = METADATA_KEY_LIMIT - 2

/** Refuse a declared quota that counts people, or whose `quota_<key>` would not fit the provider's metadata. */
function refuseQuotaKey(key: string): void {
  if (isSeatLikeQuota(key)) {
    throw new Error(`[nuxt-backend] billing sync: quotas.${key} counts people, and a plan here is never priced per seat — count what people make (projects, sites, boards) instead.`)
  }
  if (!QUOTA_KEY.test(key)) {
    throw new Error(`[nuxt-backend] billing sync: quotas.${key} is not a quota key — a letter, then letters, digits, _ or -, at most 34 in all.`)
  }
}

/** Refuse a plan's quota the catalog does not declare, or a limit that is neither a whole number nor `'unlimited'`. */
function refusePlanQuota(plan: string, key: string, limit: unknown, declared: string[]): void {
  if (!declared.includes(key)) {
    throw new Error(`[nuxt-backend] billing sync: plans.${plan}.quotas.${key} is not declared — add \`quotas: { ${key}: { description: '…' } }\` to the catalog.`)
  }
  if (limit !== 'unlimited' && !(Number.isSafeInteger(limit) && (limit as number) >= 0)) {
    throw new Error(`[nuxt-backend] billing sync: plans.${plan}.quotas.${key} is ${JSON.stringify(limit)} — a whole number of at least 0, or 'unlimited'.`)
  }
}

/**
 * Refuse a catalog whose quotas the provider or the gate could not hold,
 * before the provider hears of anything: a key that counts people (no plan
 * here is priced per seat), a key `quota_<key>` would not fit, a plan's
 * quota the catalog does not declare, a limit that is neither a whole
 * number nor `'unlimited'`, or more quotas on one plan than the
 * provider's metadata holds.
 */
export function refuseInvalidQuotas(catalog: BillingCatalog): void {
  const declared = Object.keys(catalog.quotas ?? {})
  declared.forEach(refuseQuotaKey)
  for (const [plan, { quotas }] of Object.entries(catalog.plans ?? {})) {
    const entries = Object.entries(quotas ?? {})
    if (entries.length > QUOTAS_PER_PLAN) {
      throw new Error(`[nuxt-backend] billing sync: plans.${plan} sets ${entries.length} quotas, and its <plan>-quotas feature holds at most ${QUOTAS_PER_PLAN} (the provider keeps ${METADATA_KEY_LIMIT} metadata keys).`)
    }
    for (const [key, limit] of entries) refusePlanQuota(plan, key, limit, declared)
  }
}

/** Whether a plan sets any quota. */
function hasQuotas(plan: CatalogPlan): boolean {
  return Object.keys(plan.quotas ?? {}).length > 0
}

/** The keys of the quotas features the catalog's plans keep: drift once a plan drops its quotas. */
export function planQuotasKeys(catalog: BillingCatalog): string[] {
  return Object.entries(catalog.plans ?? {}).filter(([, plan]) => hasQuotas(plan)).map(([key]) => planQuotasKey(key))
}

/** The quotas features of the catalog's plans that set no quotas: emptied by the sync, still attached to their products. */
export function droppedQuotasKeys(catalog: BillingCatalog): string[] {
  return Object.entries(catalog.plans ?? {}).filter(([, plan]) => !hasQuotas(plan)).map(([key]) => planQuotasKey(key))
}

/**
 * Write the catalog's quotas to the generated map, each key with what it
 * counts: `getFeatures` reports every one, granted or not, by that name.
 */
export function recordQuotaKeys(ids: CatalogIds, catalog: BillingCatalog): void {
  const quotas = Object.entries(catalog.quotas ?? {})
  if (quotas.length > 0) ids.quotas = Object.fromEntries(quotas.map(([key, { description }]) => [key, description]))
}

/** A plan's quotas as the benefit's metadata carries them. */
function quotaEntries(plan: CatalogPlan): ProviderMetadata {
  return Object.fromEntries(Object.entries(plan.quotas ?? {}).map(([key, limit]) => [`${QUOTA_METADATA_PREFIX}${key}`, limit]))
}

/** A benefit's metadata split in two: its quota entries, and the rest. */
function splitEntries(metadata: ProviderMetadata | undefined): { quotas: ProviderMetadata, rest: ProviderMetadata } {
  const entries = Object.entries(metadata ?? {})
  return {
    quotas: Object.fromEntries(entries.filter(([name]) => name.startsWith(QUOTA_METADATA_PREFIX))),
    rest: Object.fromEntries(entries.filter(([name]) => !name.startsWith(QUOTA_METADATA_PREFIX))),
  }
}

/** What changed between the live quotas and the catalog's, in the log's words; `undefined` when nothing did. */
function describeQuotaChange(live: ProviderMetadata, wanted: ProviderMetadata): string | undefined {
  const names = [...new Set([...Object.keys(live), ...Object.keys(wanted)])].sort()
  const show = (value: ProviderMetadata[string] | undefined) => value === undefined ? 'none' : String(value)
  const changed = names
    .filter(name => live[name] !== wanted[name])
    .map(name => `${name.slice(QUOTA_METADATA_PREFIX.length)} ${show(live[name])} → ${show(wanted[name])}`)
  return changed.length > 0 ? changed.join(', ') : undefined
}

interface QuotaSyncOptions {
  dryRun: boolean
  log: SyncLogEntry[]
}

/** Push the catalog's quotas to the benefit carrying them, unless they are already its own. */
async function pushPlanQuotas(provider: Features, existing: ProviderFeature, key: string, wanted: ProviderMetadata, { dryRun, log }: QuotaSyncOptions): Promise<string> {
  const { quotas, rest } = splitEntries(existing.metadata)
  const change = describeQuotaChange(quotas, wanted)
  if (!change || dryRun) {
    log.push(change ? { action: 'would-update', kind: 'feature', key, id: existing.id, note: change } : { action: 'exists', kind: 'feature', key, id: existing.id })
    return existing.id
  }
  const metadata = { ...rest, ...wanted }
  await provider.features.upsert({ id: existing.id, key, kind: existing.kind === 'note' ? 'note' : 'flag', metadata })
  log.push({ action: 'updated', kind: 'feature', key, id: existing.id, note: `${change}: every subscriber's limit follows` })
  return existing.id
}

/**
 * Create the benefit carrying a plan's quotas: the provider's feature-flag
 * benefit, or the generic one where the organization lacks that type, as
 * for features. `null` on a dry run.
 */
async function createPlanQuotas(provider: Features, key: string, plan: CatalogPlan, wanted: ProviderMetadata, { dryRun, log }: QuotaSyncOptions): Promise<string | null> {
  if (dryRun) {
    log.push({ action: 'would-create', kind: 'feature', key })
    return null
  }
  const description = `${plan.name} limits`.slice(0, DESCRIPTION_LIMIT)
  const created = await provider.features.upsert({ key, description, metadata: wanted })
  if (created.kind === 'note') log.push({ action: 'warn', kind: 'feature', key, note: FLAG_REFUSED })
  log.push({ action: 'created', kind: 'feature', key, id: created.id })
  return created.id
}

/**
 * The benefit carrying a plan's quotas, found or created, its quotas pushed
 * when the catalog's changed. Resolves with its id, `null` on a dry run
 * that would create it, and `undefined` for a plan that sets no quota.
 * The benefit of a plan that dropped every quota stays (nothing remote is
 * deleted), its quotas cleared, so its subscribers' limits fall to none as
 * a dropped key's do; it is drift from then on.
 */
export async function ensurePlanQuotas(
  provider: Features,
  features: ProviderFeature[],
  planKey: string,
  plan: CatalogPlan,
  options: QuotaSyncOptions,
): Promise<string | null | undefined> {
  const key = planQuotasKey(planKey)
  const existing = features.find(feature => isManaged(feature, key))
  if (!hasQuotas(plan)) {
    if (existing && Object.keys(splitEntries(existing.metadata).quotas).length > 0) await pushPlanQuotas(provider, existing, key, {}, options)
    return undefined
  }
  const wanted = quotaEntries(plan)
  return existing ? pushPlanQuotas(provider, existing, key, wanted, options) : createPlanQuotas(provider, key, plan, wanted, options)
}

/**
 * The quotas feature a new product of the plan is created with: none for a
 * plan without quotas. An adopted product keeps its benefits as they are,
 * so the log says where to attach it instead.
 */
export function planQuotasFeatures(planKey: string, productKey: string, quotasId: string | null | undefined, { adopt, log }: { adopt: Record<string, string>, log: SyncLogEntry[] }): Array<string | null> {
  if (quotasId === undefined) return []
  const adopted = adopt[productKey]
  if (adopted) log.push({ action: 'warn', kind: 'product', key: productKey, id: adopted, note: `adopted: its features are left as they are, so attach ${planQuotasKey(planKey)} in the provider dashboard for its quotas to count` })
  return [quotasId]
}

/**
 * Attach a plan's quotas feature to one of its products that exists already
 * and lacks it, keeping every benefit it carries. The provider grants a
 * benefit attached to a product to the product's current subscribers as
 * well, which is how the quotas reach them without a new checkout. `quotasId` is `null` on a dry run that would
 * create the benefit, and `undefined` for a plan that sets no quota.
 */
export async function attachPlanQuotas(
  provider: Features,
  product: Pick<ProviderProduct, 'id' | 'features'>,
  productKey: string,
  quotasId: string | null | undefined,
  { dryRun, log }: QuotaSyncOptions,
): Promise<void> {
  const carried = (product.features ?? []).map(feature => feature.id)
  if (quotasId === undefined || (quotasId !== null && carried.includes(quotasId))) return
  const note = 'attached its plan\'s quotas, which the provider grants its current subscribers too: check one in DevTools (Billing → Quotas)'
  if (dryRun || quotasId === null) {
    log.push({ action: 'would-update', kind: 'product', key: productKey, id: product.id, note })
    return
  }
  await provider.features.attach(product.id, [...carried, quotasId])
  log.push({ action: 'updated', kind: 'product', key: productKey, id: product.id, note })
}

/**
 * Keep a retired plan's quotas on its products, at every interval it was
 * sold at: its subscribers keep the plan, and the limits they count on with
 * it. An adopted product is left as it is.
 */
export async function attachRetiredPlanQuotas(
  provider: Features,
  products: ProviderProduct[],
  planKey: string,
  quotasId: string | null | undefined,
  options: QuotaSyncOptions & { adopt: Record<string, string> },
): Promise<void> {
  for (const interval of CATALOG_INTERVALS) {
    const productKey = planProductKey(planKey, interval)
    const product = options.adopt[productKey] ? undefined : findPlanProduct(products, planKey, interval)
    if (product) await attachPlanQuotas(provider, product, productKey, quotasId, options)
  }
}
