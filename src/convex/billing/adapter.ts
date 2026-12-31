import { type Catalog, type CatalogInterval, type CatalogPack, type CatalogPlan, coversPlan, freePlanOf, isFreePlan, isOwnedPack, packPricesByCurrency, passPurchaseAmounts, passPurchaseKey, planCreditUnits, planPricesByCurrency, planProductKey, planQuotasKey, pricedIntervals, providerTrialOf, QUOTA_METADATA_PREFIX } from './catalog.js'
import { backendError, getBackendError } from '../core/errors.js'
import { LOCAL_ID_PREFIX, ownedProductId } from './grants.js'
import { BILLING_CAPABILITIES, requireCapability } from './providers/capabilities.js'
import { billingProviderName, createBillingProvider } from './providers/index.js'
import type { BillingCapabilities, BillingProvider } from './providers/provider.js'
import type { ProviderSubscription } from './providers/records.js'
import type { BillingProviderName, ProviderEnvironment } from './providers/types.js'
import { BillingHttpError, BillingUnsupportedError, ProviderAnswerError } from './providers/types.js'
import type { UpdatedSubscription } from './types/base.js'
import type { CatalogIds, CreditMeterConfig } from './types/records.js'

// Billing on the provider `BILLING_PROVIDER` names (Polar, Stripe Managed
// Payments, Dodo or Creem): the provider sells and bills; its deliveries
// run through the billing pipeline into the component's tables
// (`billingSubscriptions`, `billingOrders`, the credit ledger), which every
// read of the plan, the history and the revenue view reads. The catalog in
// code says what each plan and pack grants: its products are served from
// the code (`catalogProductRows`), never written to a table.

/**
 * A product of the catalog, as the code serves it: what pricing, the
 * checks on a purchase and the entitlements read, in the catalog's words.
 */
export interface ProductView {
  /** The provider's product id, or the app's own for the free plan. */
  id: string
  /** Its catalog key: `pro`, `pro:year`, a pack's, or a plan's gift of some months. */
  key: string
  name: string
  description: string | null
  /** How often it renews; `null` for a pack or a gift, paid once. */
  interval: CatalogInterval | null
  /** Sold to nobody new: a retired plan's or pack's, or a product the catalog replaced. */
  archived: boolean
  trial: { interval: 'day' | 'week' | 'month' | 'year', count: number } | null
  /** One per currency it is priced in: a lower-case code, and the amount in its smallest unit. */
  prices: Array<{ currency: string, amount: number }>
  /** The features the plan unlocks, or the pack sells for good, each with the name people read. */
  features: Array<{ key: string, name: string }>
  /** The key of the plan a pack sells for good; absent for any other product. */
  plan?: string
  /** The plans its buyer need not pay for any more, by key: that one, and those that give nothing more. */
  covers?: string[]
  /** What the plan allows of each quota. */
  quotas: Record<string, number | 'unlimited'>
  /** The credits it grants: each cycle of a plan, once for a pack. The free plan's welcome credits are none. */
  credits: { meter: string, units: number, rollover: boolean, interval?: CatalogInterval } | null
}

/** Adapter mode as one billing instance resolved it. */
export interface BillingAdapter {
  name: BillingProviderName
  /** The catalog, `billing.catalog.ts`'s default export. */
  catalog: Catalog
  /** The provider's column of `BILLING_CAPABILITIES`. */
  capabilities: BillingCapabilities
  /** The adapter, built on first use: a deployment without a key still reads. */
  client: () => BillingProvider
  /** The ids in force: the deployment's billing environment's. */
  ids: CatalogIds
  /** The catalog key of the plan a product is at any provider `billing.generated.ts` holds the ids of, in the same environment; `null` for one it does not. */
  planAt: (provider: BillingProviderName, productId: string) => string | null
  /** The provider's own id of each catalog meter it holds (Polar), with its key: what a spend may name the meter by. */
  meterKeys: ReadonlyMap<string, string>
  /** The catalog's products, by the ids in force. */
  products: ProductView[]
}

/** The free plan's product id, which no provider holds: the app's own. */
export function localPlanProductId(plan: string): string {
  return `${LOCAL_ID_PREFIX}plan:${plan}`
}

/** A catalog meter as the credit guard reads it: the catalog key is its id, as no provider meter exists. */
function localMeters(definition: Catalog): Record<string, CreditMeterConfig> {
  return Object.fromEntries(Object.entries(definition.meters ?? {}).map(([key, meter]) => [key, {
    meterId: key,
    eventName: meter.eventName ?? key,
    // A count meter has no property: a refund of it is refused, as on Polar.
    ...(meter.aggregation === 'count' ? {} : { property: meter.property ?? 'amount' }),
    ...(meter.unit ? { unit: meter.unit } : {}),
  }]))
}

/** Whether the catalog prices its plans and packs in more than one currency. */
export function pricesManyCurrencies(definition: Catalog): boolean {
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
export function inCatalogCurrency(catalog: Catalog): Catalog {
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
  return { ...catalog, plans, packs } as Catalog
}

/** The fallback currency, written as billing sync writes it: for a catalog that prices more than one. */
function currencyOf(definition: Catalog): string | undefined {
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
export function adapterCatalogIds(definition: Catalog, providerIds: Readonly<Record<string, string>>, superseded: Readonly<Record<string, string>> = {}): CatalogIds {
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
function planIds(definition: Catalog, providerIds: Readonly<Record<string, string>>, free: string | undefined) {
  const products: Record<string, string> = {}
  const plans: NonNullable<CatalogIds['plans']> = {}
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
function optionalIds(definition: Catalog, free: string | undefined, freePlan: CatalogPlan | undefined): Partial<CatalogIds> {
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

/** A benefit of a catalog product as the entitlement cache keeps it, and as a feature gate matches it. */
export interface ProductBenefit {
  id: string
  type: 'feature_flag' | 'meter_credit'
  name: string
  metadata: Record<string, string | number> & { key: string }
}

/** A catalog benefit as a grant: the benefit is its own grant, so both ids are one. */
export type SoldBenefit = ProductBenefit & { benefitId: string }

/** What a catalog product grants, as the entitlement cache keeps it: its features, the plan's quotas, its credits. */
export function benefitsOf({ key, name, features, quotas, credits }: Pick<ProductView, 'key' | 'name' | 'features' | 'quotas' | 'credits'>): ProductBenefit[] {
  const plan = key.split(':')[0]!
  const limits = Object.entries(quotas).map(([quota, limit]) => [`${QUOTA_METADATA_PREFIX}${quota}`, limit])
  return [
    ...features.map(feature => ({ id: `${LOCAL_ID_PREFIX}feature:${feature.key}`, type: 'feature_flag' as const, name: feature.name, metadata: { key: feature.key } })),
    ...(limits.length > 0 ? [{ id: `${LOCAL_ID_PREFIX}quotas:${plan}`, type: 'feature_flag' as const, name: `${name} limits`, metadata: { key: planQuotasKey(plan), ...Object.fromEntries(limits) } }] : []),
    ...(credits ? [{ id: `${LOCAL_ID_PREFIX}credits:${key}`, type: 'meter_credit' as const, name: `${credits.units} credits`, metadata: { key: `${key}-credits` } }] : []),
  ]
}

/** What each of the catalog's products grants now, by product id, and each pack owned for good, by {@link ownedProductId}: each benefit as the entitlement cache keeps it. */
export function soldGrants(products: ProductView[], catalog: Catalog): ReadonlyMap<string, SoldBenefit[]> {
  const grants = (benefits: ProductBenefit[]): SoldBenefit[] => benefits.map(({ id, ...benefit }) => ({ id, benefitId: id, ...benefit }))
  return new Map([
    ...products.map(product => [product.id, grants(benefitsOf(product))] as const),
    ...Object.entries(catalog.packs ?? {}).filter(([, pack]) => isOwnedPack(pack)).map(([key, pack]) => [ownedProductId(key), grants(ownedBenefits(catalog, key, pack))] as const),
  ])
}

/** What a pack owned for good gives, whatever the entity's plan: its features, and those and the limits of the plan it holds. Its own credits came once, and the plan's come each month. */
function ownedBenefits(catalog: Catalog, key: string, pack: CatalogPack): ProductBenefit[] {
  const plan = pack.plan === undefined ? undefined : catalog.plans?.[pack.plan]
  return [
    ...benefitsOf({ key, name: pack.name, features: featuresNamed(catalog, pack.features), quotas: {}, credits: null }),
    ...(plan ? benefitsOf({ key: pack.plan!, name: plan.name, features: featuresNamed(catalog, plan.features), quotas: plan.quotas ?? {}, credits: null }) : []),
  ]
}

/** Feature keys, each with the name people read. */
const featuresNamed = (catalog: Catalog, keys: readonly string[] = []): ProductView['features'] =>
  keys.map(key => ({ key, name: catalog.features?.[key]?.description ?? key }))

/** The credits a plan's product at `interval` grants each cycle: none for welcome credits (`once`), which the runtime grants. */
function planCredits({ credits, meterCycle }: CatalogPlan, interval: CatalogInterval): ProductView['credits'] {
  const cycle = interval === 'year' && meterCycle === 'month' ? 'month' : interval
  const units = credits && !credits.once ? planCreditUnits(credits, cycle) : undefined
  return credits && units ? { meter: credits.meter, units, rollover: credits.rollover ?? false, interval: cycle } : null
}

/** One price of a product; US dollars where the catalog names no currency. */
function priceIn(currency: string | undefined, amount: number): ProductView['prices'][number] {
  return { currency: (currency ?? 'usd').toLowerCase(), amount }
}

/** What a product bought once has, beside its key, name, price and what it gives. */
const PAID_ONCE = { interval: null, archived: false, trial: null, features: [], quotas: {} } satisfies Partial<ProductView>

/**
 * The catalog's products by the ids in force, served from the code: what
 * pricing, features and quotas read. Each product a plan or pack has an id
 * for; prices in every currency the catalog names.
 *
 * @internal
 */
export function catalogProductRows(definition: Catalog, ids: CatalogIds): ProductView[] {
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
function giftRows(definition: Catalog, ids: CatalogIds): ProductView[] {
  return Object.entries(ids.passes ?? {}).flatMap(([key, { months }]) => {
    const plan = definition.plans?.[key]
    if (!plan) return []
    return Object.entries(months).map(([length, id]) => {
      const count = Number(length)
      const prices = passPurchaseAmounts(plan, count, definition.currency).map(([currency, amount]) => priceIn(currency, amount))
      return { ...PAID_ONCE, id, key: passPurchaseKey(key, count), name: `${plan.name} (${count} ${count === 1 ? 'month' : 'months'}, gift)`, description: plan.description ?? null, prices, credits: null }
    })
  })
}

/**
 * A plan's gift products as `billing sync` wrote them, for the lengths the
 * catalog still offers the plan for; none for a retired plan.
 */
function giftIds(definition: Catalog, written: CatalogIds['passes']): CatalogIds['passes'] {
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
 * archived, granting what the product its key names today grants, so a
 * subscriber of an old Stripe price keeps the plan it pays for.
 */
function supersededRows(definition: Catalog, ids: CatalogIds): ProductView[] {
  return Object.entries(ids.superseded ?? {}).flatMap(([id, productKey]) => {
    const product = productOfKey(definition, productKey)
    if (product?.kind === 'pack') return [{ ...packRow(definition, product.key, definition.packs![product.key]!, id), archived: true }]
    if (product?.kind !== 'plan') return []
    return planRows(definition, { plans: { [product.key]: { [product.interval]: id } } }, product.key, product.plan).map(row => ({ ...row, archived: true }))
  })
}

/** What a product key (`pro`, `pro:year`, a pack's) sells in the catalog, or `null`. */
function productOfKey(definition: Catalog, productKey: string): NonNullable<CatalogProduct> | null {
  const [key = '', interval, ...rest] = productKey.split(':')
  if (rest.length > 0) return null
  const plan = definition.plans?.[key]
  if (plan && (interval === undefined || interval === 'year')) return { kind: 'plan', key, plan, interval: (interval ?? 'month') as CatalogInterval }
  return interval === undefined && definition.packs?.[key] ? { kind: 'pack', key } : null
}

/** A plan's product rows, one per interval it has an id for. */
function planRows(definition: Catalog, ids: CatalogIds, key: string, plan: CatalogPlan): ProductView[] {
  const trial = isFreePlan(plan) ? undefined : providerTrialOf(plan.trial)
  return (Object.entries(ids.plans?.[key] ?? {}) as Array<[CatalogInterval, string]>).map(([interval, id]) => ({
    id,
    key: planProductKey(key, interval),
    name: plan.name,
    description: plan.description ?? null,
    interval,
    archived: plan.retired === true,
    trial: trial ? { interval: trial.interval, count: trial.count ?? 1 } : null,
    prices: planPricesByCurrency(plan, definition.currency).flatMap(([currency, amounts]) => typeof amounts[interval] === 'number' ? [priceIn(currency, amounts[interval])] : []),
    features: featuresNamed(definition, plan.features),
    quotas: plan.quotas ?? {},
    credits: planCredits(plan, interval),
  }))
}

/** A pack's product row: one-time, with its credits, which are kept, and the features it sells for good, those of the plan it holds included. */
function packRow(definition: Catalog, key: string, pack: CatalogPack, id: string): ProductView {
  const { credits, plan } = pack
  return {
    ...PAID_ONCE,
    archived: pack.retired === true,
    id,
    key,
    name: pack.name,
    description: pack.description ?? null,
    prices: packPricesByCurrency(pack, definition.currency).map(([currency, amount]) => priceIn(currency, amount)),
    features: featuresNamed(definition, [...new Set([...(plan === undefined ? [] : definition.plans?.[plan]?.features ?? []), ...(pack.features ?? [])])]),
    ...(plan === undefined ? {} : { plan, covers: Object.entries(definition.plans ?? {}).filter(([other, held]) => !isFreePlan(held) && coversPlan(definition, plan, other)).map(([other]) => other) }),
    credits: credits ? { meter: credits.meter, units: credits.units, rollover: credits.rollover ?? true } : null,
  }
}

/** What a catalog product id sells: a plan at an interval, a pack, or nothing of the catalog. */
export type CatalogProduct = { kind: 'plan', key: string, plan: CatalogPlan, interval: CatalogInterval } | { kind: 'pack', key: string } | null

/** The catalog product an id names, by the ids in force. */
export function catalogProductOf(definition: Catalog, ids: CatalogIds, productId: string | null | undefined): CatalogProduct {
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
export function catalogProductsById(definition: Catalog, ids: CatalogIds): Array<[string, NonNullable<CatalogProduct>]> {
  const all = [...Object.values(ids.plans ?? {}).flatMap(prices => Object.values(prices ?? {})), ...(ids.packs ?? []).map(key => ids.products?.[key]), ...Object.keys(ids.superseded ?? {})]
  return [...new Set(all)].flatMap((id) => {
    const product = id ? catalogProductOf(definition, ids, id) : null
    return product ? [[id!, product] as [string, NonNullable<CatalogProduct>]] : []
  })
}

/**
 * The provider's error codes that refuse a refund for good, whatever a
 * retry does, and what to do instead: Dodo's (its error code list), Stripe's
 * and Creem's. A refund is paid from the merchant's balance at the provider.
 */
const REFUND_REFUSALS: Readonly<Record<string, string>> = {
  INSUFFICIENT_WALLET_FUNDS: 'Dodo pays a refund from your wallet balance, which is below it. Refund it once new payments have settled (Payouts → Balances), or email Dodo support with the payment id.',
  balance_insufficient: 'Stripe pays a refund from your balance, which is below it. Refund it once new payments have settled, or add funds to the balance.',
  // Creem's, read from its message: it names no code (see the Creem adapter's creemRefusalCode).
  insufficient_balance: 'Creem pays a refund from your store\'s balance, which is below it. Refund it once new payments have settled, or ask Creem\'s support.',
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

/** The refusals that a balance too low for the refund explains: more money there lets the same refund through. */
const BALANCE_REFUSALS: ReadonlySet<string> = new Set(['INSUFFICIENT_WALLET_FUNDS', 'balance_insufficient', 'insufficient_balance'])

/**
 * A refund the provider turned down: what {@link REFUND_REFUSALS} says of its
 * code, else its answer as it is. An administrator's refund that the balance
 * is too low for has its own reason, which their screen can explain; a gift's
 * is asked for by its buyer, whom the merchant's balance is no business of.
 * `undefined` for a failure that says nothing
 * of the refund: no answer, a rate limit, an outage, the same request still
 * under way (409), or a key the provider rejects.
 */
function refundDeclined(error: BillingHttpError, operation: string): Error | undefined {
  const known = error.code ? REFUND_REFUSALS[error.code] : undefined
  const final = !(error instanceof ProviderAnswerError) && !error.retryable && ![401, 403, 409].includes(error.statusCode)
  if (!known && !final) return undefined
  const why = known ? `(${error.code}): ${known}` : `(HTTP ${error.statusCode}${error.code ? `, ${error.code}` : ''}), so nothing was paid back: look at the payment in its dashboard, which says what stands in the way.`
  const reason = operation === 'refund' && error.code && BALANCE_REFUSALS.has(error.code) ? 'refund_balance_low' : 'refund_refused'
  return backendError('unavailable', { service: 'billing', reason }, `[nuxt-backend] ${error.provider} declined the ${operation} ${why}`)
}

/** Whether a refund's failure is a refusal the provider stands by, rather than no answer or an outage. */
export function refundWasDeclined(failure: Error): boolean {
  const reason = (getBackendError(failure)?.data as { reason?: string } | undefined)?.reason
  return reason === 'refund_refused' || reason === 'refund_balance_low'
}

/** The refusal of a plan change on a subscription whose discount the provider lets no change past (Creem). */
export const discountHolds = (): Error => backendError('invalid_input', { field: 'subscriptionId', reason: 'discount_active' }, '[nuxt-backend] changePlan: the provider changes no plan while a discount is on the subscription.')

/** A plan change the provider turned down: a discount is on the subscription (Creem), or the card was declined (Polar, Dodo), so the plan stays as it was. */
function planChangeDeclined(error: BillingHttpError): Error | undefined {
  if (error.code === 'subscription_has_active_discount') return discountHolds()
  return error.statusCode === 402 ? backendError('not_ready', { reason: 'payment_declined' }, `[nuxt-backend] changePlan: ${error.provider} could not charge for the change${error.code ? ` (${error.code})` : ''}, so the plan stays as it was.`) : undefined
}

/** A discount the provider turns down for good (ended, used up, held already), which is the caller's to hear. */
function discountDeclined(error: BillingHttpError): Error | undefined {
  if (error.retryable || error.statusCode < 400) return undefined
  return backendError('invalid_input', { field: 'discount' }, '[nuxt-backend] applyDiscount: the provider refused the discount — it has ended, is used up, or the subscription holds it already.')
}

/** What a provider's answer says of the operation it was asked for, where it is more than "not now". */
const DECLINED: Readonly<Record<string, (error: BillingHttpError, operation: string) => Error | undefined>> = {
  'refund': refundDeclined,
  'gift refund': refundDeclined,
  'plan change': planChangeDeclined,
  'discount change': discountDeclined,
}

/**
 * What an adapter's refusal reads as at the package boundary:
 * `unavailable`, reason
 * `provider_unsupported` for a call the provider has no API for (its hint
 * kept, which names what to do instead), `refund_balance_low` for a refund the
 * balance at the provider doesn't cover, `refund_refused` for one the
 * provider declines for good (its code and what to do in the message: a
 * retry changes nothing), else `provider_refused`. A plan change whose
 * payment was declined is `not_ready`, reason `payment_declined`.
 */
export function adapterFailure(error: unknown, operation: string): Error {
  if (error instanceof BillingUnsupportedError) {
    return backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, error.message)
  }
  if (!(error instanceof BillingHttpError || error instanceof TypeError)) return error instanceof Error ? error : new Error(String(error))
  return (error instanceof BillingHttpError ? DECLINED[operation]?.(error, operation) : undefined)
    ?? backendError('unavailable', { service: 'billing', reason: 'provider_refused' }, `[nuxt-backend] Billing is temporarily unavailable — the provider refused the ${operation}. Try again shortly.`)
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
function notOffered(name: BillingProviderName, what: string): Error {
  return backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, `[nuxt-backend] Billing: ${name} billing does not offer ${what}.`)
}

/** The adapter for one billing setup. A setup without a catalog sells nothing until it has one. */
export function adapterOf(config: { catalog?: Catalog, products?: Partial<Record<ProviderEnvironment, Partial<Record<BillingProviderName, CatalogIds | undefined>> | undefined>> }, provider: string | undefined, environment: ProviderEnvironment, accessToken: string | undefined): BillingAdapter {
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
    planAt: (other, productId) => {
      const held = config.products?.[environment]?.[other]
      const key = Object.entries(held?.products ?? {}).find(([, id]) => id === productId)?.[0] ?? held?.superseded?.[productId]
      // A yearly price is keyed `pro:year`.
      return key?.split(':')[0] ?? null
    },
    meterKeys: new Map(Object.entries(generated?.meters ?? {}).flatMap(([key, meter]) => ids.meters?.[key] && meter.meterId !== key ? [[meter.meterId, key] as const] : [])),
    products: catalogProductRows(sold, ids),
  }
}

/**
 * A lifecycle change of a subscription. Each `kind` but `discount`, which
 * is no change of the plan, is what `billing.plan_changed` records.
 */
export type LifecycleChange
  /** `trial`: what an immediate one does to a trial that runs. */
  = | { kind: 'plan', productId?: string, atPeriodEnd: boolean, trial?: 'keep' | 'end' }
    /** Now, or at the period's end; the reason and comment are the customer's own. */
    | { kind: 'cancel', atPeriodEnd: boolean, reason?: string, comment?: string }
    | { kind: 'uncancel' }
    /** The plan change scheduled for the period's end, taken back. */
    | { kind: 'cancel_pending' }
    /** From the period's end until `resumesAt` (epoch ms), or at once until resumed (`null`), as the provider pauses. */
    | { kind: 'pause', resumesAt: number | null }
    /** Now; `scheduled` takes back a pause that has not started. */
    | { kind: 'resume', scheduled: boolean }
    /** A discount of the catalog put on, by the provider's id, or taken off. */
    | { kind: 'discount', discountId: string | null }

/**
 * Make one lifecycle change at the provider and answer the subscription
 * as the provider now has it. A change the provider has no call for (a
 * discount, a pause that resumes on a date) is refused by its capability.
 * The answer carries the plan change the provider holds for the period's
 * end, else the one just scheduled, at the period's end (the stored row's,
 * where the answer has none). The provider's webhook brings the same into
 * the records.
 */
export async function applyLifecycleChange(adapter: BillingAdapter, subscriptionId: string, change: LifecycleChange, operation: string, storedPeriodEnd: number | null = null): Promise<UpdatedSubscription> {
  const read = await adapterCall(operation, () => callLifecycle(adapter, subscriptionId, change, operation))
  return updatedAs(read, {
    pendingChange: pendingAnswer(read, change, read.currentPeriodEnd ?? storedPeriodEnd),
    // The date a pause resumes: the provider's once it holds one, else the one just asked for.
    resumesAt: read.resumesAt ?? (change.kind === 'pause' ? change.resumesAt : null),
  })
}

/** What a lifecycle operation answers: the subscription as the provider reads it now, with the change and the date it carries. */
export function updatedAs(read: Pick<ProviderSubscription, 'id' | 'productId' | 'status' | 'cancelAtPeriodEnd' | 'currentPeriodEnd'>, changes: Pick<UpdatedSubscription, 'pendingChange' | 'resumesAt'>): UpdatedSubscription {
  const now = Date.now()
  return {
    id: read.id,
    productId: read.productId,
    status: read.status,
    cancelAtPeriodEnd: read.cancelAtPeriodEnd,
    currentPeriodEnd: read.currentPeriodEnd,
    endsAt: read.status === 'ended' ? now : read.cancelAtPeriodEnd ? read.currentPeriodEnd : null,
    ...changes,
    updatedAt: now,
  }
}

async function callLifecycle(adapter: BillingAdapter, subscriptionId: string, change: LifecycleChange, operation: string): Promise<ProviderSubscription> {
  const client = adapter.client()
  switch (change.kind) {
    case 'plan':
      if (!change.productId) throw notOffered(adapter.name, operation)
      return client.changePlan({ subscriptionId, productId: change.productId, proration: change.atPeriodEnd ? 'next_period' : 'immediately', trial: change.trial })
    case 'cancel':
      return client.cancelSubscription(subscriptionId, { ...(change.atPeriodEnd ? {} : { immediately: true }), ...(change.reason ? { reason: change.reason } : {}), ...(change.comment ? { comment: change.comment } : {}) })
    case 'uncancel':
      return client.uncancelSubscription(subscriptionId)
    case 'cancel_pending':
      return client.cancelPlanChange(subscriptionId)
    case 'pause':
      return pauseCall(adapter, subscriptionId, change.resumesAt)
    case 'resume':
      return client.resumeSubscription(subscriptionId, change.scheduled ? { scheduled: true } : undefined)
    case 'discount':
      return discountCall(adapter, subscriptionId, change.discountId, operation)
  }
}

/** A pause, until `resumesAt` where the provider pauses until a date. */
function pauseCall(adapter: BillingAdapter, subscriptionId: string, resumesAt: number | null): Promise<ProviderSubscription> {
  if (resumesAt === null) {
    requireCapability(adapter.name, 'pause', 'pause a subscription')
    return adapter.client().pauseSubscription(subscriptionId)
  }
  requireCapability(adapter.name, 'pause', 'pause a subscription until a date', ['until-date'])
  return adapter.client().pauseSubscription(subscriptionId, { until: resumesAt })
}

/** A discount of the catalog put on a subscription, or taken off: only where the provider puts one on a subscription that runs. */
function discountCall(adapter: BillingAdapter, subscriptionId: string, discountId: string | null, operation: string): Promise<ProviderSubscription> {
  requireCapability(adapter.name, 'discounts', 'apply a discount of the catalog to a subscription', ['subscription'])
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
function pendingAnswer(read: ProviderSubscription, change: LifecycleChange, appliesAt: number | null): UpdatedSubscription['pendingChange'] {
  if (change.kind === 'cancel_pending') return null
  if (read.pendingChange) return { productId: read.pendingChange.productId, appliesAt: read.pendingChange.appliesAt }
  const asked = change.kind === 'plan' && change.atPeriodEnd ? change.productId : undefined
  return asked && asked !== read.productId && appliesAt !== null ? { productId: asked, appliesAt } : null
}
