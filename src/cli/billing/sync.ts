import type { Catalog, CatalogInterval, CatalogPlan } from '../../convex/billing/catalog'
import { isFreePlan, providerTrialOf, packPricesByCurrency, passPurchaseKey, planPricesByCurrency, planProductKey, planQuotasKey, pricedIntervals } from '../../convex/billing/catalog'
import { refuseInvalidDiscounts, refuseUnpricedDiscounts, syncDiscounts } from './discounts'
import { addCurrencyPrices } from './prices'
import { derivedPassKeys, productKeys, refuseInvalidGifts, syncPassProducts } from './passes'
import { checkoutFieldWrite, describeMeterDrift, describeProductDrift, existsOrDrift, resolvePriceCurrency } from './objects'
import { findPlanProduct, pushPlanTrial, recordPlanProduct, refuseInvalidPrices, refuseMissingDefaultCurrency, refuseMissingOrganizationCurrency, refuseOnceCredits, refuseSharedKeys, refuseUnpricedPlans, retirePlan, unpricedPlanProducts, zeroPrices } from './plans'
import type { ProviderFeature } from '../../convex/billing/providers/objects'
import type { PolarProvider } from '../../convex/billing/providers/polar/index'
import type { ProductPriceWrite, ProductWrite, ProviderProduct, UsagePriceWrite } from '../../convex/billing/providers/provider'
import { type ProviderIds, FLAG_REFUSED, isManaged, keepSoldIds, ownFirst, polarProvider, stillAdopted, type SyncLogEntry } from './provider'
import type { PolarTarget, ProviderTarget } from './target'
import { syncWebhookEndpoint, type ProvisionedWebhook } from './webhook'
import { attachPlanQuotas, attachRetiredPlanQuotas, droppedQuotasKeys, ensurePlanQuotas, planQuotasFeatures, planQuotasKeys, recordQuotaKeys, refuseInvalidQuotas } from './quotas'

// The provider reconciliation behind `nuxt-backend billing sync` — its
// contract (find-or-create, drift reported, nothing deleted; the trial
// pushed, a retired plan archived, a gift twin kept in line, the package's
// credit grants detached, the catalog's discounts patched in place) is on
// the command, in ../billing.ts.

/** Whether a feature a product grants is a credit grant the package made: `billing sync` attached them before the credit ledger granted credits. */
function isPackageCredits(feature: ProviderFeature): boolean {
  return feature.kind === 'credits' && feature.managed
}

/** The drift note of a pass product or a pack's gift twin the package made before 0.7. */
const RETIRED_GIFT_PRODUCT = 'a plan pass and a gift are the backend\'s own records now, so this product sells nothing: archive it in the provider dashboard (never archived automatically)'

/**
 * Whether a managed product is one 0.7 no longer makes: a plan's pass
 * product (`<plan>-pass`, marked `passOf`), or a pack's gift twin
 * (`<pack>-gift`, marked `giftOf` with no `giftMonths`). A plan's gift
 * product for a length is still made.
 */
function isRetiredGiftProduct(metadata: Record<string, unknown>): boolean {
  return metadata.passOf !== undefined || (metadata.giftOf !== undefined && metadata.giftMonths === undefined)
}

/** Every key the catalog declares itself, of every kind. */
function catalogKeys(catalog: Catalog): string[] {
  return [catalog.meters, catalog.plans, catalog.packs, catalog.features, catalog.customFields].flatMap(entries => Object.keys(entries ?? {}))
}

/**
 * Record the currency a visitor pays in when the catalog does not price
 * theirs (the catalog's, else the organization's): only for a catalog that
 * prices more than one.
 */
function recordFallbackCurrency(ids: ProviderIds, catalog: Catalog, currency: string | undefined): void {
  if (!currency) return
  const codes = new Set([
    currency,
    ...Object.values(catalog.plans ?? {}).flatMap(plan => planPricesByCurrency(plan, currency).map(([code]) => code)),
    ...Object.values(catalog.packs ?? {}).flatMap(pack => packPricesByCurrency(pack, currency).map(([code]) => code)),
  ].filter((code): code is string => code !== undefined))
  if (codes.size > 1) ids.currency = currency
}

/** Record the plan every billing entity starts on, once its monthly product exists: never a retired one. */
function recordFreePlan(ids: ProviderIds, key: string, plan: CatalogPlan): void {
  if (plan.retired || !isFreePlan(plan) || !ids.plans?.[key]?.month) return
  ids.free = key
  // Welcome credits are no benefit: the runtime grants them once, as the plan first starts.
  if (plan.credits?.once && typeof plan.credits.units === 'number') ids.welcome = { meter: plan.credits.meter, units: plan.credits.units }
}

/** One fixed price per currency; a currency the provider defaults names none. */
function fixedPricesOf(amounts: Array<[string | undefined, number]>, { taxBehavior }: Pick<CatalogPlan, 'taxBehavior'>): ProductPriceWrite[] {
  return amounts.map(([currency, amount]) => ({ amount, ...(currency ? { currency } : {}), ...(taxBehavior ? { taxBehavior } : {}) }))
}

/**
 * Refuse a catalog whose own key is one the sync derives: a plan's quotas
 * feature (`<plan>-quotas`, for every plan, since one that sets no quota
 * may set some later). The derived object would be found as that entry, or
 * that entry as it.
 */
function refuseDerivedKeyCollisions(catalog: Catalog): void {
  const keys = new Set(catalogKeys(catalog))
  const quotas = Object.keys(catalog.plans ?? {}).map(planQuotasKey).filter(key => keys.has(key))
  if (quotas.length > 0) {
    throw new Error(`[nuxt-backend] billing sync: ${quotas.join(', ')} ${quotas.length === 1 ? 'is' : 'are'} the key of a plan's quotas feature — rename the catalog entry.`)
  }
}

export interface BillingSyncOptions extends ProviderTarget {
  rootDir: string
  dryRun: boolean
  /** Adopt existing provider objects: catalog key → provider id. */
  adopt: Record<string, string>
  /** The ids the last sync wrote for this provider and environment: which products are this app's. */
  previous?: ProviderIds
  /** Webhook endpoint URL to provision (skipped when absent). */
  webhookUrl?: string
  /**
   * Why a missing endpoint must not be created this run, logged in its
   * place: `billing sync` sets it when the new endpoint's secret would
   * replace one the deployment already holds.
   */
  webhookBlocked?: string
}

export type { ProvisionedWebhook } from './webhook'

export interface BillingSyncResult {
  log: SyncLogEntry[]
  ids: ProviderIds
  /** The endpoint at `webhookUrl`; absent without one, on a dry run, or when it was not created. */
  webhook?: ProvisionedWebhook
}

/** Each gift product the last sync wrote, by its catalog key (`pro-gift-3`). */
function passIdsByKey(previous: ProviderIds | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(previous?.passes ?? {}).flatMap(([plan, { months }]) => Object.entries(months).map(([length, id]) => [passPurchaseKey(plan, Number(length)), id])))
}

/** Each meter the last sync wrote, by its catalog key. */
function meterIdsByKey(previous: ProviderIds | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(previous?.meters ?? {}).map(([key, { meterId }]) => [key, meterId]))
}

/**
 * The managed products this app sells: those whose id the last sync wrote
 * or `adopt` names, and the one found for each key of the catalog. Any
 * other is another app's on the same organization, or was once this one's.
 */
function soldProducts(catalog: Catalog, products: ProviderProduct[], own: ReadonlySet<string>, adopt: Readonly<Record<string, string>>): ProviderProduct[] {
  const adopted = new Set(Object.values(adopt))
  const found = new Set(productKeys(catalog).flatMap(key => key in (catalog.plans ?? {})
    ? (['month', 'year'] as const).map(interval => findPlanProduct(products, key, interval))
    : [products.find(product => isManaged(product, key))]))
  return products.filter(product => own.has(product.id) || adopted.has(product.id) || found.has(product))
}

/**
 * Detach from a product this app sells the credit grants the package
 * attached there before the credit ledger granted credits: the ledger
 * grants them now, and the provider would grant them a second time. Only
 * one the package marked goes (`managedBy` in its metadata), never one of
 * the merchant's own, and never from another app's product: an app still on
 * 0.6 grants its credits with them. Each detach is listed, as
 * `would-detach` on a dry run, which changes nothing.
 */
async function detachCredits(provider: PolarProvider, product: ProviderProduct, { dryRun, log }: { dryRun: boolean, log: SyncLogEntry[] }): Promise<void> {
  const granted = product.features ?? []
  const credits = granted.filter(isPackageCredits)
  if (credits.length === 0) return
  if (!dryRun) {
    const kept = granted.filter(feature => !isPackageCredits(feature))
    await provider.features.attach(product.id, kept.map(feature => feature.id))
    product.features = kept
  }
  for (const feature of credits) {
    log.push({ action: dryRun ? 'would-detach' : 'detached', kind: 'feature', key: feature.key ?? feature.id, id: feature.id, note: `from product ${product.key ?? product.id}: the credit ledger grants these credits` })
  }
}

/** What `billing sync` says of a managed object whose key left the catalog. */
function orphanNote(kind: 'meter' | 'product' | 'feature' | 'checkout-field', item: { managed: boolean, kind?: ProviderFeature['kind'], metadata?: ProviderProduct['metadata'] }, quotasDropped: boolean): string {
  if (quotasDropped) return 'its plan sets no quotas now: emptied above, and still attached to the plan\'s products until you detach it in the provider dashboard'
  if (kind === 'product' && isRetiredGiftProduct(item.metadata ?? {})) return RETIRED_GIFT_PRODUCT
  if (item.kind === 'credits') return 'a credit grant of the package\'s, on none of the products this app sells: the credit ledger grants their credits now (never deleted automatically; delete it in the provider dashboard once no product there carries it)'
  return 'managed remotely but no longer in the catalog (never deleted automatically)'
}

type OrphanKind = Parameters<typeof orphanNote>[0]

/** One drift line for each managed object at the provider whose key the catalog no longer has. */
function orphans(held: Record<OrphanKind, ReadonlyArray<{ id: string, key?: string | null, managed?: boolean }>>, knownKeys: ReadonlySet<string>, droppedQuotas: ReadonlySet<string>): SyncLogEntry[] {
  return (Object.keys(held) as OrphanKind[]).flatMap(kind => held[kind].flatMap(({ managed = false, ...item }): SyncLogEntry[] =>
    managed && item.key && !knownKeys.has(item.key)
      ? [{ action: 'drift', kind, key: item.key, id: item.id, note: orphanNote(kind, { managed, ...item }, droppedQuotas.has(item.key)) }]
      : []))
}

/**
 * The whole provider reconciliation behind `nuxt-backend billing sync`
 * on Polar, through its adapter. Exported for tests (the adapter is
 * injectable).
 *
 * @internal
 */
export async function syncBillingCatalog(
  catalog: Catalog,
  options: BillingSyncOptions & PolarTarget,
  provider: PolarProvider = polarProvider(options),
): Promise<BillingSyncResult> {
  const log: SyncLogEntry[] = []
  const ids: ProviderIds = { products: {}, meters: {} }
  const { dryRun, previous } = options
  refuseDerivedKeyCollisions(catalog)
  refuseSharedKeys(catalog)
  refuseUnpricedPlans(catalog)
  refuseInvalidPrices(catalog)
  refuseOnceCredits(catalog)
  refuseInvalidGifts(catalog, new Set(catalogKeys(catalog)))
  refuseInvalidQuotas(catalog)
  refuseInvalidDiscounts(catalog)

  // --- What the provider holds (one list per kind) ---
  const heldMeters = await provider.meters.list()
  const heldFeatures = await provider.features.list()
  const heldProducts = await provider.catalog.list()
  const { products: managedProducts, own } = ownFirst(heldProducts.filter(product => product.managed), previous)
  /** Catalog key → the provider object it sells as it is: what `--adopt` names, and each product an earlier run adopted. */
  const adopt = { ...stillAdopted({ ...previous?.products, ...passIdsByKey(previous) }, heldProducts), ...options.adopt }
  const adoptedMeters = { ...stillAdopted(meterIdsByKey(previous), heldMeters), ...options.adopt }
  // Only read when the catalog declares any, so a token without the
  // `custom_fields` scope keeps working for catalogs that don't use them.
  const heldCheckoutFields = catalog.customFields ? await provider.checkoutFields.list() : []
  const adoptedFields = { ...stillAdopted(previous?.checkoutFields ?? {}, heldCheckoutFields), ...options.adopt }

  const { currency, organizationCurrency } = await resolvePriceCurrency(catalog, provider, log)
  refuseMissingDefaultCurrency(catalog, currency)
  refuseMissingOrganizationCurrency(catalog, currency, organizationCurrency)
  refuseUnpricedDiscounts(catalog, currency)
  recordFallbackCurrency(ids, catalog, currency)

  // --- Meters ---
  for (const [key, meter] of Object.entries(catalog.meters ?? {})) {
    const aggregation = meter.aggregation ?? 'sum'
    const property = aggregation === 'sum' ? meter.property ?? 'amount' : undefined
    const eventName = meter.eventName ?? key
    const record = (meterId: string) => {
      ids.meters[key] = { meterId, eventName, ...(property ? { property } : {}), ...(meter.unit ? { unit: meter.unit } : {}) }
    }
    if (adoptedMeters[key]) {
      record(adoptedMeters[key])
      log.push({ action: 'adopted', kind: 'meter', key, id: adoptedMeters[key] })
      continue
    }
    const existing = heldMeters.find(item => isManaged(item, key))
    if (existing) {
      record(existing.id)
      // A meter is created once and kept — its aggregation and filter decide
      // whether the events this app ingests count at all, and the provider
      // will not rewrite them under a meter that already has usage. Silence
      // here is expensive: a `count` catalog against a `sum` meter grants
      // credits that no spend ever draws down at the provider.
      log.push(existsOrDrift(
        'meter',
        key,
        existing.id,
        describeMeterDrift(existing, { property, eventName }),
        'spends will not count as the catalog expects; rename the catalog key to publish a new meter',
      ))
      continue
    }
    if (dryRun) {
      log.push({ action: 'would-create', kind: 'meter', key })
      continue
    }
    const created = await provider.meters.create({ key, eventName, ...(property ? { property } : {}) })
    record(created.id)
    log.push({ action: 'created', kind: 'meter', key, id: created.id })
  }

  // --- Checkout fields (attached to products further down) ---
  const checkoutFieldIdByKey = new Map<string, string>()
  for (const [key, field] of Object.entries(catalog.customFields ?? {})) {
    if (adoptedFields[key]) {
      checkoutFieldIdByKey.set(key, adoptedFields[key])
      ;(ids.checkoutFields ??= {})[key] = adoptedFields[key]
      log.push({ action: 'adopted', kind: 'checkout-field', key, id: adoptedFields[key] })
      continue
    }
    const existing = heldCheckoutFields.find(item => isManaged(item, key))
    if (existing) {
      checkoutFieldIdByKey.set(key, existing.id)
      log.push({ action: 'exists', kind: 'checkout-field', key, id: existing.id })
      continue
    }
    if (dryRun) {
      log.push({ action: 'would-create', kind: 'checkout-field', key })
      continue
    }
    const created = await provider.checkoutFields.create(checkoutFieldWrite(key, field))
    checkoutFieldIdByKey.set(key, created.id)
    log.push({ action: 'created', kind: 'checkout-field', key, id: created.id })
  }

  /** Product-side attachment list for a plan/pack's `customFields` keys. */
  const checkoutFieldsOf = (productKey: string, keys: string[] | undefined): Pick<ProductWrite, 'checkoutFields'> => {
    const checkoutFields = (keys ?? []).flatMap((fieldKey) => {
      const id = checkoutFieldIdByKey.get(fieldKey)
      if (!id) {
        if (!dryRun) log.push({ action: 'warn', kind: 'product', key: productKey, note: `custom field '${fieldKey}' is not in the catalog` })
        return []
      }
      return [{ id, required: catalog.customFields?.[fieldKey]?.required ?? false }]
    })
    return checkoutFields.length > 0 ? { checkoutFields } : {}
  }

  // --- Features (the credit ledger grants credits, so no product carries a credit grant) ---
  // Each feature of the catalog this run found or made, by its key.
  const featureByKey = new Map<string, ProviderFeature>()
  for (const [key, { description }] of Object.entries(catalog.features ?? {})) {
    const existing = heldFeatures.find(item => isManaged(item, key))
    if (existing) {
      featureByKey.set(key, existing)
      log.push({ action: 'exists', kind: 'feature', key, id: existing.id })
      continue
    }
    if (dryRun) {
      log.push({ action: 'would-create', kind: 'feature', key })
      continue
    }
    // `key` rides in the metadata: what `useFeatures().has(key)` matches on, of either kind.
    const created = await provider.features.upsert({ key, description })
    if (created.kind === 'note') log.push({ action: 'warn', kind: 'feature', key, note: FLAG_REFUSED })
    featureByKey.set(key, created)
    log.push({ action: 'created', kind: 'feature', key, id: created.id })
  }

  for (const product of soldProducts(catalog, managedProducts, own, adopt)) await detachCredits(provider, product, { dryRun, log })

  // --- Products (plans + packs) ---
  /**
   * Attach to a subscription product that exists (a plan's, a pass) the
   * catalog's features it lacks: one added since it was made, or one that
   * another app's catalog on the same organization left off. Attaching adds
   * a feature and rewrites none, so it is pushed, and the provider lists it
   * to the product's current subscribers too. A plan's quotas feature
   * attaches on its own (`attachPlanQuotas`), and an adopted product is
   * never reached here.
   */
  const attachMissingFeatures = async (key: string, product: ProviderProduct, wanted: Array<string | null>): Promise<void> => {
    const granted = product.features ?? []
    const carried = new Set(granted.map(feature => feature.id))
    // A feature not made yet (a dry run) has no id to attach: its would-create line says it.
    const missing = [...featureByKey].filter(([, feature]) => wanted.includes(feature.id) && !carried.has(feature.id))
    if (missing.length > 0 && !dryRun) {
      // Beside the ones it grants, and kept on it: the steps after this one replace its features from what it carries.
      const features = [...granted, ...missing.map(([, feature]) => feature)]
      await provider.features.attach(product.id, features.map(feature => feature.id))
      product.features = features
    }
    for (const [featureKey, { id }] of missing) log.push({ action: dryRun ? 'would-attach' : 'attached', kind: 'feature', key: featureKey, id, note: `to product ${key}` })
  }

  /** Put a product the catalog sells back on sale, where it is archived: a plan no longer `retired`, or one archived in the dashboard. A checkout would fail on it. */
  const sellAgain = async (key: string, product: ProviderProduct): Promise<void> => {
    if (!product.archived) return
    if (!dryRun) await provider.catalog.update(product.id, { archived: false })
    log.push({ action: dryRun ? 'would-update' : 'updated', kind: 'product', key, id: product.id, note: 'archived at the provider, and the catalog sells it: put back on sale' })
  }

  /**
   * Find or create one product. `existing` is the managed product the
   * caller found for it; `record` keeps its id (in `products` by default).
   * Resolves with the product found, or `undefined` when it was adopted,
   * created or would be.
   */
  const ensureProduct = async (
    key: string,
    features: Array<string | null>,
    create: () => ProductWrite,
    existing: ProviderProduct | undefined,
    record: (id: string) => void = (id) => { ids.products[key] = id },
  ): Promise<ProviderProduct | undefined> => {
    if (adopt[key]) {
      // Adopted products keep the features they grant untouched — managed
      // twins beside them would grant twice.
      record(adopt[key])
      log.push({ action: 'adopted', kind: 'product', key, id: adopt[key], note: 'features left as-is' })
      return undefined
    }
    if (existing) {
      record(existing.id)
      // A product is created once and then kept: the provider's prices are
      // immutable (an order references one), so a catalog edit to `name` or
      // `price` cannot be pushed to a product customers may already hold.
      // Say so rather than logging a bare "exists" — otherwise the catalog
      // silently stops describing what customers actually see.
      log.push(existsOrDrift(
        'product',
        key,
        existing.id,
        describeProductDrift(existing, create()),
        'a created product is never rewritten; rename the catalog key to publish a new one',
      ))
      await sellAgain(key, existing)
      await attachMissingFeatures(key, existing, features)
      return existing
    }
    if (dryRun) {
      log.push({ action: 'would-create', kind: 'product', key })
      return undefined
    }
    const created = await provider.catalog.upsert(create())
    record(created.id)
    log.push({ action: 'created', kind: 'product', key, id: created.id })
    const attach = features.filter((id): id is string => id !== null)
    if (attach.length > 0) await provider.features.attach(created.id, attach)
    return undefined
  }

  /** One price per `usage` entry of a plan, which is priced in one currency when it has any. */
  const usagePricesOf = (productKey: string, plan: CatalogPlan): Pick<ProductWrite, 'usagePrices'> => {
    const usagePrices = (plan.usage ?? []).flatMap((price): UsagePriceWrite[] => {
      if (!(price.meter in (catalog.meters ?? {}))) {
        log.push({ action: 'warn', kind: 'product', key: productKey, note: `usage price meter '${price.meter}' is not in the catalog` })
        return []
      }
      // Unresolved id on a dry run — the meter would be created first.
      const meter = ids.meters[price.meter]
      if (!meter) return []
      return [{
        meterId: meter.meterId,
        unitAmount: price.unitAmount,
        ...(price.cap === undefined ? {} : { cap: price.cap }),
        ...(currency ? { currency } : {}),
        ...(plan.taxBehavior ? { taxBehavior: plan.taxBehavior } : {}),
      }]
    })
    return usagePrices.length > 0 ? { usagePrices } : {}
  }

  /**
   * One plan's product at one interval: the plan's features and quotas,
   * and the catalog's trial pushed to one that exists. Its credits are no
   * benefit: the credit ledger grants them every cycle.
   */
  const ensurePlanProduct = async (key: string, plan: CatalogPlan, interval: CatalogInterval, quotasId: string | null | undefined) => {
    const productKey = planProductKey(key, interval)
    const existing = findPlanProduct(managedProducts, key, interval)
    const features: Array<string | null> = []
    for (const featureKey of plan.features ?? []) {
      const feature = featureByKey.get(featureKey)
      if (feature) features.push(feature.id)
      else if (!dryRun) log.push({ action: 'warn', kind: 'product', key: productKey, note: `feature '${featureKey}' is not in the catalog` })
    }
    features.push(...planQuotasFeatures(key, productKey, quotasId, { adopt, log }))
    const checkoutFields = checkoutFieldsOf(productKey, plan.customFields)
    // The free plan's product is priced at nothing in the organization's currency too, which the provider wants on every product.
    const amounts = isFreePlan(plan)
      ? zeroPrices(plan, currency, organizationCurrency)
      : planPricesByCurrency(plan, currency).map(([code, byInterval]) => [code, byInterval[interval]!] as [string | undefined, number])
    const prices = fixedPricesOf(amounts, plan)
    const usagePrices = usagePricesOf(productKey, plan)
    // A trial is interval + count; the provider defaults the count to 1. A
    // reverse trial is a pass the package starts, so the product has none.
    const offered = providerTrialOf(plan.trial)
    const trial = offered ? { interval: offered.interval, count: offered.count ?? 1 } : null
    const found = await ensureProduct(productKey, features, () => ({
      key,
      name: plan.name,
      description: plan.description,
      interval,
      prices,
      ...usagePrices,
      trial,
      // A yearly price on a monthly meter cycle: the provider's meter (what a usage price bills) resets every month.
      ...(interval === 'year' && plan.meterCycle === 'month' ? { meterCycle: 'month' as const } : {}),
      ...checkoutFields,
      metadata: { interval },
    }), existing, id => recordPlanProduct(ids, key, interval, id))
    if (!found) return
    // The product gains each currency the catalog prices and it has no price in.
    await addCurrencyPrices(provider, found, prices, productKey, { dryRun, log })
    await pushPlanTrial(provider, found, productKey, trial, { dryRun, log })
    await attachPlanQuotas(provider, found, productKey, quotasId, { dryRun, log })
  }

  const quotasByPlan = new Map<string, string | null | undefined>()
  for (const [key, plan] of Object.entries(catalog.plans ?? {})) {
    // The quotas feature first, so each product carries it from the start.
    const quotasId = await ensurePlanQuotas(provider, heldFeatures, key, plan, { dryRun, log })
    quotasByPlan.set(key, quotasId)
    if (plan.retired) {
      await retirePlan(provider, managedProducts, key, pricedIntervals(plan), { dryRun, log, ids, adopt })
      await attachRetiredPlanQuotas(provider, managedProducts, key, quotasId, { dryRun, log, adopt })
    }
    else for (const interval of pricedIntervals(plan)) await ensurePlanProduct(key, plan, interval, quotasId)
    recordFreePlan(ids, key, plan)
  }
  recordQuotaKeys(ids, catalog)

  for (const [key, pack] of Object.entries(catalog.packs ?? {})) {
    // Purchased credits keep by default (rollover). Without it, what a
    // customer bought lapses at their next billing cycle: say so.
    if (pack.credits.rollover === false) {
      log.push({ action: 'warn', kind: 'product', key, note: 'rollover is off: unspent credits from this pack lapse at the customer\'s next billing cycle, and pricing compares no per-credit price for it' })
    }
    const checkoutFields = checkoutFieldsOf(key, pack.customFields)
    const amounts = packPricesByCurrency(pack, currency)
    const prices = fixedPricesOf(amounts, pack)
    // A pack grants no feature: the credit ledger grants its credits on the paid order.
    const found = await ensureProduct(key, [], () => ({
      key,
      name: pack.name,
      description: pack.description,
      interval: null,
      prices,
      ...checkoutFields,
    }), managedProducts.find(item => isManaged(item, key)))
    await addCurrencyPrices(provider, found, prices, key, { dryRun, log })
  }

  await syncPassProducts(catalog, {
    ids,
    managedProducts,
    ensureProduct,
    price: fixedPricesOf,
    currency,
    provider,
    dryRun,
    log,
  })

  // Which products are packs: the runtime lets a gift buy only these.
  const packKeys = Object.keys(catalog.packs ?? {}).filter(key => key in ids.products)
  if (packKeys.length > 0) ids.packs = packKeys

  // --- Discounts (the catalog's promotions), on the products' ids ---
  // Only read for a catalog that declares any, or did at the last sync (what
  // it left behind stays redeemable, and is reported), so a token without
  // the discounts scope keeps working for one that never did.
  if (catalog.discounts || Object.keys(previous?.discounts ?? {}).length > 0) {
    await syncDiscounts(catalog, {
      provider,
      ids,
      currency,
      dryRun,
      adopt: options.adopt,
      previous: previous?.discounts,
      log,
    })
  }

  // --- Drift: managed remote objects whose key left the catalog ---
  const knownKeys = new Set([
    ...catalogKeys(catalog),
    // A plan that drops its quotas leaves its quotas feature attached: drift.
    ...planQuotasKeys(catalog),
    ...derivedPassKeys(catalog),
  ])
  const unpriced = unpricedPlanProducts(catalog, managedProducts)
  log.push(...unpriced)
  keepSoldIds(ids, previous, Object.fromEntries(unpriced.map(({ id, key }) => [id!, key])))
  const held = { 'meter': heldMeters, 'product': managedProducts, 'feature': heldFeatures, 'checkout-field': heldCheckoutFields }
  log.push(...orphans(held, knownKeys, new Set(droppedQuotasKeys(catalog))))

  // --- Webhook endpoint ---
  const webhook = options.webhookUrl ? await syncWebhookEndpoint(provider, 'polar', { url: options.webhookUrl, dryRun, blocked: options.webhookBlocked }, log) : undefined

  return { log, ids, ...(webhook ? { webhook } : {}) }
}
