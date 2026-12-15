import { type BillingCatalog, type CatalogInterval, type CatalogPlan, freePlanOf, isFreePlan, packPricesByCurrency, passPurchaseAmounts, passPurchaseKey, planCreditUnits, planPricesByCurrency, planProductKey, planQuotasKey, pricedIntervals, providerTrialOf, QUOTA_METADATA_PREFIX } from './catalog.js'
import { backendError } from '../core/errors.js'
import { BILLING_CAPABILITIES, requireCapability } from './providers/capabilities.js'
import { billingProviderName, createBillingProvider } from './providers/index.js'
import type { BillingCapabilities, BillingProvider } from './providers/provider.js'
import type { ProviderSubscription } from './providers/records.js'
import type { BillingProviderName, ProviderEnvironment } from './providers/types.js'
import { ProviderHttpError, ProviderUnsupportedError } from './providers/types.js'
import type { BillingCatalogIds, CreditMeterConfig } from './types/records.js'

// Billing on the provider `BILLING_PROVIDER` names (Polar, Stripe Managed
// Payments, Dodo or Creem): the provider sells and bills; its deliveries
// run through the billing pipeline into the component's tables
// (`billingSubscriptions`, `billingOrders`, the credit ledger), which every
// read of the plan, the history and the revenue view reads. The catalog in
// code says what each plan and pack grants: its products are served from
// the code (`catalogProductRows`), never written to a table.

/** The prefix of an id the app made rather than the provider: the free plan's product, a catalog benefit. */
export const LOCAL_ID_PREFIX = 'local:'

/** Every catalog product's timestamp: fixed, so the same catalog reads the same. */
const CATALOG_EPOCH = '2026-01-01T00:00:00.000Z'

/** The organization the catalog's products name. */
const LOCAL_ORGANIZATION = 'local'

/** Adapter mode as one `setupBilling` call resolved it. */
export interface BillingAdapter {
  name: BillingProviderName
  /** The catalog, `billing.catalog.ts`'s default export. */
  catalog: BillingCatalog
  /** The provider's column of `BILLING_CAPABILITIES`. */
  capabilities: BillingCapabilities
  /** The adapter, built on first use: a deployment without a key still reads. */
  client: () => BillingProvider
  /** The ids in force: the deployment's billing environment's. */
  ids: BillingCatalogIds
  /** The catalog's products, in the provider component's shape, by the ids in force. */
  products: Array<ReturnType<typeof productRow>>
}

/** The free plan's product id, which no provider holds: the app's own. */
export function localPlanProductId(plan: string): string {
  return `${LOCAL_ID_PREFIX}plan:${plan}`
}

/** A catalog meter as the credit guard reads it: the catalog key is its id, as no provider meter exists. */
function localMeters(definition: BillingCatalog): Record<string, CreditMeterConfig> {
  return Object.fromEntries(Object.entries(definition.meters ?? {}).map(([key, meter]) => [key, {
    meterId: key,
    eventName: meter.eventName ?? key,
    // A count meter has no property: a refund of it is refused, as on Polar.
    ...(meter.aggregation === 'count' ? {} : { property: meter.property ?? 'amount' }),
    ...(meter.unit ? { unit: meter.unit } : {}),
  }]))
}

/** Whether the catalog prices its plans and packs in more than one currency. */
export function pricesManyCurrencies(definition: BillingCatalog): boolean {
  const currency = definition.currency?.toLowerCase()
  const codes = new Set([
    ...Object.values(definition.plans ?? {}).flatMap(plan => planPricesByCurrency(plan, currency).map(([code]) => code)),
    ...Object.values(definition.packs ?? {}).flatMap(pack => packPricesByCurrency(pack, currency).map(([code]) => code)),
  ].filter(Boolean))
  return codes.size > 1
}

/**
 * The catalog in its own currency alone (`currency`, US dollars without
 * one): what a provider without `capabilities.currencies` sells, one price
 * per product. A plan or pack with no price in it is left unpriced, so it
 * is not for sale there.
 */
export function inCatalogCurrency(catalog: BillingCatalog): BillingCatalog {
  const currency = (catalog.currency ?? 'usd').toLowerCase()
  if (!pricesManyCurrencies(catalog)) return catalog
  const plans = Object.fromEntries(Object.entries(catalog.plans ?? {}).map(([key, plan]) => {
    const prices = planPricesByCurrency(plan, currency).find(([code]) => code === currency)?.[1]
    return [key, { ...plan, prices: prices ?? {} }]
  }))
  const packs = Object.fromEntries(Object.entries(catalog.packs ?? {}).map(([key, pack]) => {
    const price = packPricesByCurrency(pack, currency).find(([code]) => code === currency)?.[1]
    return [key, { ...pack, price: price ?? {} }]
  }))
  return { ...catalog, plans, packs } as BillingCatalog
}

/** The fallback currency, written as billing sync writes it: for a catalog that prices more than one. */
function currencyOf(definition: BillingCatalog): string | undefined {
  return pricesManyCurrencies(definition) ? definition.currency?.toLowerCase() : undefined
}

/**
 * The generated id map's shape for adapter mode, from the catalog and the
 * provider ids the app named: what `billing sync` writes for Polar. The
 * free plan gets a local product; a product the app named no id for is
 * left out, so it is never sold.
 *
 * @internal
 */
export function adapterCatalogIds(definition: BillingCatalog, providerIds: Readonly<Record<string, string>>, superseded: Readonly<Record<string, string>> = {}): BillingCatalogIds {
  const [free, freePlan] = freePlanOf(definition) ?? []
  const { products, plans } = planIds(definition, providerIds, free)
  const packs = Object.keys(definition.packs ?? {}).filter(key => providerIds[key])
  for (const key of packs) products[key] = providerIds[key]!
  const retired = Object.entries(definition.plans ?? {}).filter(([, plan]) => plan.retired).map(([key]) => key)
  // An id superseded of a key the catalog still names: one of a key it dropped sells nothing it can read.
  const kept = Object.entries(superseded).filter(([id, key]) => productOfKey(definition, key) && !Object.values(products).includes(id))
  return {
    products,
    plans,
    ...(retired.length > 0 ? { retired } : {}),
    ...(kept.length > 0 ? { superseded: Object.fromEntries(kept) } : {}),
    ...(packs.length > 0 ? { packs } : {}),
    meters: localMeters(definition),
    ...optionalIds(definition, free, freePlan),
  }
}

/** Each plan's product ids by interval: the free plan's local one, every other's as the app named them. */
function planIds(definition: BillingCatalog, providerIds: Readonly<Record<string, string>>, free: string | undefined) {
  const products: Record<string, string> = {}
  const plans: NonNullable<BillingCatalogIds['plans']> = {}
  for (const [key, plan] of Object.entries(definition.plans ?? {})) {
    const named = key === free
      ? [['month', localPlanProductId(key)] as const]
      : pricedIntervals(plan).flatMap(interval => providerIds[planProductKey(key, interval)] ? [[interval, providerIds[planProductKey(key, interval)]!] as const] : [])
    for (const [interval, id] of named) {
      products[key === free ? key : planProductKey(key, interval)] = id
      plans[key] = { ...plans[key], [interval]: id }
    }
  }
  return { products, plans }
}

/** The id map's entries a catalog may leave out: the quotas, the free plan and its welcome credits, the fallback currency. */
function optionalIds(definition: BillingCatalog, free: string | undefined, freePlan: CatalogPlan | undefined): Partial<BillingCatalogIds> {
  const quotas = Object.entries(definition.quotas ?? {})
  const welcome = freePlan?.credits?.once && typeof freePlan.credits.units === 'number' ? { meter: freePlan.credits.meter, units: freePlan.credits.units } : undefined
  const currency = currencyOf(definition)
  return {
    ...(quotas.length > 0 ? { quotas: Object.fromEntries(quotas.map(([key, { description }]) => [key, description])) } : {}),
    ...(free ? { free } : {}),
    // Welcome credits are no benefit: the runtime grants them once, as the plan first starts.
    ...(welcome ? { welcome } : {}),
    ...(currency ? { currency } : {}),
  }
}

/** A benefit row as the provider component's products table keeps one. */
function benefitRow(id: string, type: string, description: string, metadata: Record<string, string | number | boolean>, properties: Record<string, unknown> = {}) {
  return { id, createdAt: CATALOG_EPOCH, modifiedAt: CATALOG_EPOCH, type, description, selectable: false, deletable: false, organizationId: LOCAL_ORGANIZATION, metadata, properties }
}

/** The benefits a plan's product at `interval` carries: its features, its quotas, its credit grant. */
function planBenefits(definition: BillingCatalog, key: string, plan: CatalogPlan, interval: CatalogInterval, productKey: string) {
  const benefits = (plan.features ?? []).map(feature => benefitRow(`${LOCAL_ID_PREFIX}feature:${feature}`, 'feature_flag', definition.features?.[feature]?.description ?? feature, { key: feature }))
  const quotas = Object.entries(plan.quotas ?? {})
  if (quotas.length > 0) {
    benefits.push(benefitRow(`${LOCAL_ID_PREFIX}quotas:${key}`, 'feature_flag', `${plan.name} limits`, { key: planQuotasKey(key), ...Object.fromEntries(quotas.map(([quota, limit]) => [`${QUOTA_METADATA_PREFIX}${quota}`, limit])) }))
  }
  // Welcome credits (`once`) are the runtime's, never a grant every cycle.
  const grantInterval = interval === 'year' && plan.meterCycle === 'month' ? 'month' : interval
  const units = plan.credits && !plan.credits.once ? planCreditUnits(plan.credits, grantInterval) : undefined
  if (plan.credits && units) {
    benefits.push(benefitRow(`${LOCAL_ID_PREFIX}credits:${productKey}`, 'meter_credit', `${units} credits`, { key: `${productKey}-credits` }, { units, rollover: plan.credits.rollover ?? false, meterId: plan.credits.meter }))
  }
  return benefits
}

/** A price row of a catalog product. */
function priceRow(productId: string, currency: string, amount: number, interval: CatalogInterval | null) {
  return {
    id: `${productId}:${currency}`,
    createdAt: CATALOG_EPOCH,
    modifiedAt: CATALOG_EPOCH,
    amountType: amount === 0 ? 'free' : 'fixed',
    isArchived: false,
    productId,
    priceCurrency: currency,
    priceAmount: amount,
    type: interval ? 'recurring' : 'one_time',
    recurringInterval: interval,
  }
}

/** A product row with the fields every catalog product shares. */
function productRow(id: string, fields: { name: string, description?: string, interval: CatalogInterval | null, archived: boolean, metadata: Record<string, string>, prices: ReturnType<typeof priceRow>[], benefits: ReturnType<typeof benefitRow>[], trial?: { interval: string, count?: number } }) {
  return {
    id,
    organizationId: LOCAL_ORGANIZATION,
    name: fields.name,
    description: fields.description ?? null,
    isRecurring: fields.interval !== null,
    isArchived: fields.archived,
    createdAt: CATALOG_EPOCH,
    modifiedAt: CATALOG_EPOCH,
    recurringInterval: fields.interval,
    metadata: fields.metadata,
    trialInterval: fields.trial?.interval ?? null,
    trialIntervalCount: fields.trial ? fields.trial.count ?? 1 : null,
    prices: fields.prices,
    benefits: fields.benefits,
    medias: [],
  }
}

/**
 * The catalog's products in the shape Polar's products have, by the ids in
 * force, served from the code: what pricing, features and quotas read. Each
 * product a plan or pack has an id for; prices in every currency the
 * catalog names.
 *
 * @internal
 */
export function catalogProductRows(definition: BillingCatalog, ids: BillingCatalogIds): Array<ReturnType<typeof productRow>> {
  const plans = Object.entries(definition.plans ?? {}).flatMap(([key, plan]) => planRows(definition, ids, key, plan))
  const packs = (ids.packs ?? []).flatMap((key) => {
    const pack = definition.packs?.[key]
    const id = ids.products?.[key]
    return pack && id ? [packRow(definition, key, pack, id)] : []
  })
  return [...plans, ...packs, ...giftRows(definition, ids), ...supersededRows(definition, ids)]
}

/**
 * The rows of a plan's gift products, one per length it has an id for:
 * one-time, at the months' price, with none of the plan's benefits (the
 * pass the gift buys holds the plan), never sold on their own.
 */
function giftRows(definition: BillingCatalog, ids: BillingCatalogIds) {
  return Object.entries(ids.passes ?? {}).flatMap(([key, { months }]) => {
    const plan = definition.plans?.[key]
    if (!plan) return []
    return Object.entries(months).map(([length, id]) => {
      const count = Number(length)
      const prices = passPurchaseAmounts(plan, count, definition.currency).map(([currency, amount]) => priceRow(id, currency ?? 'usd', amount, null))
      return productRow(id, { name: `${plan.name} (${count} ${count === 1 ? 'month' : 'months'}, gift)`, description: plan.description, interval: null, archived: false, metadata: { key: passPurchaseKey(key, count), giftOf: key, giftMonths: length }, prices, benefits: [] })
    })
  })
}

/**
 * A plan's gift products as `billing sync` wrote them, for the lengths the
 * catalog still offers the plan for; none for a retired plan.
 */
function giftIds(definition: BillingCatalog, written: BillingCatalogIds['passes']): BillingCatalogIds['passes'] {
  const passes = Object.entries(written ?? {}).flatMap(([key, { months }]) => {
    const plan = definition.plans?.[key]
    const offered = new Set((plan && !plan.retired ? plan.gift?.months ?? [] : []).map(String))
    const kept = Object.entries(months ?? {}).filter(([length, id]) => offered.has(length) && id)
    return kept.length > 0 ? [[key, { months: Object.fromEntries(kept) }] as const] : []
  })
  return passes.length > 0 ? Object.fromEntries(passes) : undefined
}

/**
 * The rows of the ids the catalog no longer sells (`superseded`): each
 * archived, with the benefits of the product its key names today, so a
 * subscriber of an old Stripe price keeps the plan it pays for.
 */
function supersededRows(definition: BillingCatalog, ids: BillingCatalogIds) {
  return Object.entries(ids.superseded ?? {}).flatMap(([id, productKey]) => {
    const product = productOfKey(definition, productKey)
    if (product?.kind === 'pack') return [{ ...packRow(definition, product.key, definition.packs![product.key]!, id), isArchived: true }]
    if (product?.kind !== 'plan') return []
    return planRows(definition, { plans: { [product.key]: { [product.interval]: id } } }, product.key, product.plan).map(row => ({ ...row, isArchived: true }))
  })
}

/** What a product key (`pro`, `pro:year`, a pack's) sells in the catalog, or `null`. */
function productOfKey(definition: BillingCatalog, productKey: string): NonNullable<CatalogProduct> | null {
  const [key = '', interval, ...rest] = productKey.split(':')
  if (rest.length > 0) return null
  const plan = definition.plans?.[key]
  if (plan && (interval === undefined || interval === 'year')) return { kind: 'plan', key, plan, interval: (interval ?? 'month') as CatalogInterval }
  return interval === undefined && definition.packs?.[key] ? { kind: 'pack', key } : null
}

/** A plan's product rows, one per interval it has an id for. */
function planRows(definition: BillingCatalog, ids: BillingCatalogIds, key: string, plan: CatalogPlan) {
  const trial = isFreePlan(plan) ? undefined : providerTrialOf(plan.trial)
  return (Object.entries(ids.plans?.[key] ?? {}) as Array<[CatalogInterval, string]>).map(([interval, id]) => {
    const productKey = planProductKey(key, interval)
    const prices = planPricesByCurrency(plan, definition.currency).flatMap(([currency, amounts]) => typeof amounts[interval] === 'number' ? [priceRow(id, currency ?? 'usd', amounts[interval], interval)] : [])
    return productRow(id, { name: plan.name, description: plan.description, interval, archived: plan.retired === true, metadata: { key: productKey }, prices, benefits: planBenefits(definition, key, plan, interval, productKey), ...(trial ? { trial } : {}) })
  })
}

/** A pack's product row: one-time, its credits kept. */
function packRow(definition: BillingCatalog, key: string, pack: NonNullable<BillingCatalog['packs']>[string], id: string) {
  const prices = packPricesByCurrency(pack, definition.currency).map(([currency, amount]) => priceRow(id, currency ?? 'usd', amount, null))
  const credits = benefitRow(`${LOCAL_ID_PREFIX}credits:${key}`, 'meter_credit', `${pack.credits.units} credits`, { key: `${key}-credits` }, { units: pack.credits.units, rollover: pack.credits.rollover ?? true, meterId: pack.credits.meter })
  return productRow(id, { name: pack.name, description: pack.description, interval: null, archived: false, metadata: { key }, prices, benefits: [credits] })
}

/** What a catalog product id sells: a plan at an interval, a pack, or nothing of the catalog. */
export type CatalogProduct = { kind: 'plan', key: string, plan: CatalogPlan, interval: CatalogInterval } | { kind: 'pack', key: string } | null

/** The catalog product an id names, by the ids in force. */
export function catalogProductOf(definition: BillingCatalog, ids: BillingCatalogIds, productId: string | null | undefined): CatalogProduct {
  if (!productId) return null
  for (const [key, prices] of Object.entries(ids.plans ?? {})) {
    for (const [interval, id] of Object.entries(prices ?? {})) {
      if (id === productId && definition.plans?.[key]) return { kind: 'plan', key, plan: definition.plans[key], interval: interval as CatalogInterval }
    }
  }
  const pack = (ids.packs ?? []).find(key => ids.products?.[key] === productId)
  if (pack) return { kind: 'pack', key: pack }
  const superseded = ids.superseded?.[productId]
  return superseded ? productOfKey(definition, superseded) : null
}

/** Every provider id the catalog reads, the ones it no longer sells included, with what each sells. */
export function catalogProductsById(definition: BillingCatalog, ids: BillingCatalogIds): Array<[string, NonNullable<CatalogProduct>]> {
  const all = [...Object.values(ids.plans ?? {}).flatMap(prices => Object.values(prices ?? {})), ...(ids.packs ?? []).map(key => ids.products?.[key]), ...Object.keys(ids.superseded ?? {})]
  return [...new Set(all)].flatMap((id) => {
    const product = id ? catalogProductOf(definition, ids, id) : null
    return product ? [[id!, product] as [string, NonNullable<CatalogProduct>]] : []
  })
}

/**
 * The provider's error codes that refuse a refund for good, whatever a
 * retry does, and what to do instead: Dodo's (its error code list) and
 * Stripe's. A refund is paid from the merchant's balance at the provider.
 */
const REFUND_REFUSALS: Readonly<Record<string, string>> = {
  INSUFFICIENT_WALLET_FUNDS: 'Dodo pays a refund from your wallet balance, which is below it. Refund it once new payments have settled (Payouts → Balances), or email Dodo support with the payment id.',
  balance_insufficient: 'Stripe pays a refund from your balance, which is below it. Refund it once new payments have settled, or add funds to the balance.',
  REFUND_WINDOW_EXPIRED: 'the payment is past the provider\'s refund window (Dodo\'s is 30 days): settle it with the customer another way.',
  EXISTING_REFUND_REQUEST_PROCESSING: 'an earlier refund of it is still processing: its outcome arrives on the webhook.',
  PAYMENT_ALREADY_REFUNDED: 'it was refunded already.',
  PAYMENT_HAS_BEEN_REFUNDED: 'it was refunded already.',
  NOTHING_TO_REFUND: 'nothing of it is left to refund.',
  charge_already_refunded: 'it was refunded already.',
  // Polar: 403 for an order refunded in full already.
  RefundedAlready: 'it was refunded already.',
  // The package's own code: Stripe names this refusal in its message only (see the Stripe adapter's refundOrder).
  refund_failed_before: 'a refund of it failed before (the customer\'s bank returned it), and Stripe makes no other: refund the customer outside Stripe.',
  charge_disputed: 'the customer disputed it: the dispute settles it.',
}

/**
 * What an adapter's refusal reads as at the package boundary:
 * `unavailable`, reason
 * `provider_unsupported` for a call the provider has no API for (its hint
 * kept, which names what to do instead), `refund_refused` for a refund the
 * provider declines for good (its code and what to do in the message: a
 * retry changes nothing), else `provider_refused`.
 */
export function adapterFailure(error: unknown, operation: string): Error {
  if (error instanceof ProviderUnsupportedError) {
    return backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, error.message)
  }
  const declined = error instanceof ProviderHttpError && error.code ? REFUND_REFUSALS[error.code] : undefined
  if (declined && /refund/.test(operation)) {
    return backendError('unavailable', { service: 'billing', reason: 'refund_refused' }, `[nuxt-backend] ${(error as ProviderHttpError).provider} declined the ${operation} (${(error as ProviderHttpError).code}): ${declined}`)
  }
  // A discount the provider turns down for good (ended, used up, held already) is the caller's to hear.
  if (operation === 'discount change' && error instanceof ProviderHttpError && !error.retryable && error.statusCode >= 400) {
    return backendError('invalid_input', { field: 'discount' }, `[nuxt-backend] applyDiscount: the provider refused the discount — it has ended, is used up, or the subscription holds it already.`)
  }
  if (error instanceof ProviderHttpError || error instanceof TypeError) {
    return backendError('unavailable', { service: 'billing', reason: 'provider_refused' }, `[nuxt-backend] Billing is temporarily unavailable — the provider refused the ${operation}. Try again shortly.`)
  }
  return error instanceof Error ? error : new Error(String(error))
}

/** Run one adapter call, its failure turned into the package's refusal (see {@link adapterFailure}). */
export async function adapterCall<T>(operation: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  }
  catch (error) {
    throw adapterFailure(error, operation)
  }
}

/** The refusal of a feature the provider's billing does not offer: `unavailable`, reason `provider_unsupported`. */
export function notOffered(name: BillingProviderName, what: string): Error {
  return backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, `[nuxt-backend] Billing: ${name} billing does not offer ${what}.`)
}

/** The adapter for one billing setup. A setup without a catalog sells nothing until it has one. */
export function adapterOf(config: { catalog?: BillingCatalog, products?: Partial<Record<ProviderEnvironment, Partial<Record<BillingProviderName, BillingCatalogIds | undefined>> | undefined>> }, provider: string | undefined, environment: ProviderEnvironment, accessToken: string | undefined): BillingAdapter {
  const name = billingProviderName(provider)
  const catalog = config.catalog ?? {}
  const capabilities = BILLING_CAPABILITIES[name]
  // What the provider sells: one price per product where it takes one currency.
  const sold = capabilities.currencies ? catalog : inCatalogCurrency(catalog)
  const generated = config.products?.[environment]?.[name]
  // The catalog discounts `billing sync` wrote, on the provider that holds them.
  const passes = giftIds(sold, generated?.passes)
  const ids = { ...adapterCatalogIds(sold, generated?.products ?? {}, generated?.superseded), ...(generated?.discounts ? { discounts: generated.discounts } : {}), ...(passes ? { passes } : {}) }
  let client: BillingProvider | undefined
  return {
    name,
    // What this provider sells: on one of a currency a product, the catalog's own prices only.
    catalog: sold,
    capabilities,
    client: () => client ??= createBillingProvider(name, { apiKey: accessToken ?? '', environment, fetch: (input, init) => globalThis.fetch(input, init) }),
    ids,
    products: catalogProductRows(sold, ids),
  }
}

/** A lifecycle change, by the arm the subscription update names. */
export interface LifecycleUpdate {
  productId?: string | null
  prorationBehavior?: string | null
  cancelAtPeriodEnd?: boolean | null
  revoke?: boolean | null
  customerCancellationReason?: string | null
  customerCancellationComment?: string | null
  pendingUpdate?: null
  pauseAtPeriodEnd?: boolean | null
  resumesAt?: Date | string | null
  resume?: boolean | null
  discountId?: string | null
}

/**
 * Make one lifecycle change at the provider and answer the subscription
 * as the provider now has it, in the shape a lifecycle caller reads
 * (`endsAt`, `currentPeriodEnd` as dates). An arm the provider has no
 * call for (a discount, a pause that resumes on a date) is refused by its
 * capability. The answer carries the plan change the
 * provider holds for the period's end, else the one just scheduled, at
 * the period's end (the stored row's, where the answer has none). The
 * provider's webhook brings the same into the records.
 */
export async function applyAdapterUpdate(adapter: BillingAdapter, subscriptionId: string, update: LifecycleUpdate, operation: string, storedPeriodEnd?: unknown) {
  const read = await adapterCall(operation, () => callLifecycle(adapter, subscriptionId, update, operation))
  const now = new Date()
  const periodEnd = read.currentPeriodEnd === null ? null : new Date(read.currentPeriodEnd)
  const stored = typeof storedPeriodEnd === 'string' || storedPeriodEnd instanceof Date ? new Date(storedPeriodEnd) : null
  const appliesAt = periodEnd ?? (stored && Number.isFinite(stored.getTime()) ? stored : null)
  return {
    id: read.id,
    productId: read.productId,
    status: read.status === 'ended' ? 'canceled' : read.status,
    cancelAtPeriodEnd: read.cancelAtPeriodEnd,
    currentPeriodEnd: periodEnd,
    endsAt: read.status === 'ended' ? now : read.cancelAtPeriodEnd ? periodEnd : null,
    createdAt: now,
    modifiedAt: now,
    // The date a pause resumes: the provider's once it holds one, else the one just asked for.
    resumesAt: read.resumesAt !== null ? new Date(read.resumesAt) : update.pauseAtPeriodEnd && update.resumesAt ? new Date(update.resumesAt) : null,
    ...pendingAnswer(read, update, appliesAt, now),
  }
}

async function callLifecycle(adapter: BillingAdapter, subscriptionId: string, update: LifecycleUpdate, operation: string): Promise<ProviderSubscription> {
  const client = adapter.client()
  if ('discountId' in update) return discountCall(adapter, subscriptionId, update.discountId ?? null, operation)
  if (update.pauseAtPeriodEnd) return pauseCall(adapter, subscriptionId, update.resumesAt)
  if ('pendingUpdate' in update) return client.cancelPlanChange(subscriptionId)
  if (update.productId) return client.changePlan({ subscriptionId, productId: update.productId, proration: update.prorationBehavior === 'next_period' ? 'next_period' : 'immediately' })
  if (update.revoke || update.cancelAtPeriodEnd === true) return client.cancelSubscription(subscriptionId, cancellationOf(update))
  if (update.cancelAtPeriodEnd === false) return client.uncancelSubscription(subscriptionId)
  if (update.resume) return client.resumeSubscription(subscriptionId)
  throw notOffered(adapter.name, operation)
}

/** A cancellation as the provider takes it: now for a revoke, with the customer's own reason and comment. */
function cancellationOf({ revoke, customerCancellationReason: reason, customerCancellationComment: comment }: LifecycleUpdate): { immediately?: boolean, reason?: string, comment?: string } {
  return { ...(revoke ? { immediately: true } : {}), ...(reason ? { reason } : {}), ...(comment ? { comment } : {}) }
}

/** A pause, until `resumesAt` where the provider pauses until a date. */
function pauseCall(adapter: BillingAdapter, subscriptionId: string, resumesAt: Date | string | null | undefined): Promise<ProviderSubscription> {
  if (!resumesAt) {
    requireCapability(adapter.name, 'pause', 'pause a subscription')
    return adapter.client().pauseSubscription(subscriptionId)
  }
  requireCapability(adapter.name, 'pause', 'pause a subscription until a date', ['until-date'])
  return adapter.client().pauseSubscription(subscriptionId, { until: new Date(resumesAt).getTime() })
}

/** A discount of the catalog put on a subscription, or taken off: only where the provider takes the catalog's discounts. */
function discountCall(adapter: BillingAdapter, subscriptionId: string, discountId: string | null, operation: string): Promise<ProviderSubscription> {
  requireCapability(adapter.name, 'discounts', 'apply a discount of the catalog to a subscription', ['catalog'])
  const client = adapter.client()
  if (!client.applyDiscount) throw notOffered(adapter.name, operation)
  return client.applyDiscount(subscriptionId, discountId)
}

/**
 * The plan change a lifecycle answer carries: the one the provider holds,
 * else the one just asked for, at `appliesAt`. Said outright as `null`
 * when one was just taken back, or the provider holds none and none was
 * asked: a change kept from before is gone.
 */
function pendingAnswer(read: ProviderSubscription, update: LifecycleUpdate, appliesAt: Date | null, now: Date): { pendingUpdate: { productId: string, appliesAt: Date, modifiedAt: Date } | null } {
  if ('pendingUpdate' in update) return { pendingUpdate: null }
  const asked = update.productId && update.prorationBehavior === 'next_period' && read.productId !== update.productId && appliesAt ? { productId: update.productId, appliesAt } : null
  const held = read.pendingChange ? { productId: read.pendingChange.productId, appliesAt: new Date(read.pendingChange.appliesAt) } : asked
  return { pendingUpdate: held && { ...held, modifiedAt: now } }
}
