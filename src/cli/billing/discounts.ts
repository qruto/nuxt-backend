import { type Catalog, type CatalogDiscount, DISCOUNT_CODE, discountMonths, discountProductKeys, freePlanOf, packPricesByCurrency, planPricesByCurrency, pricedIntervals } from '../../convex/billing/catalog'
import type { Discount } from '../../convex/billing/types/records'
import type { DiscountTerms, HeldDiscount } from '../../convex/billing/providers/objects'
import type { BillingProvider } from '../../convex/billing/providers/provider'
import { BillingHttpError } from '../../convex/billing/providers/types'
import { type ProviderIds, stillAdopted, type SyncLogEntry } from './provider'

// The catalog's promotions against the provider's discounts, for `billing
// sync`. Each discount is found by its managed tag, reading the whole list
// (the provider's list has no metadata filter), and kept in line in place:
// its name, code, dates, redemption cap and product scope always; its
// amount and months only while nobody has redeemed it. A change the
// provider refuses on a redeemed discount (the amount, the months) or on
// any (the type, the duration) is drift: retire the key and declare the new
// terms under another. Nothing is ended unless the catalog retires it.

/** What one catalog discount asks of the provider: its terms, and how often one customer may redeem it. */
interface WantedDiscount extends DiscountTerms {
  perCustomer: number | null
}

const refuse = (key: string, message: string): never => {
  throw new Error(`[nuxt-backend] billing sync: discount '${key}' ${message}`)
}

/** A catalog date in Unix milliseconds; `null` when unset. */
function timeOf(key: string, field: string, value: string | Date | undefined): number | null {
  if (value === undefined) return null
  const time = new Date(value).getTime()
  if (Number.isNaN(time)) refuse(key, `has a \`${field}\` that is no date: ${String(value)}.`)
  return time
}

const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

/** Refuse a pack named by a discount's scope that the catalog has not, or no longer sells. */
function requirePack(key: string, pack: string, catalog: Catalog): void {
  const declared = catalog.packs?.[pack]
  if (!declared) refuse(key, `names pack '${pack}', which the catalog does not declare.`)
  if (declared!.retired) refuse(key, `names pack '${pack}', which is retired: it sells to nobody new.`)
}

/** A plan or pack named by a discount's scope, refused when the catalog has no such one or does not sell it. */
function requireScope(key: string, discount: CatalogDiscount, catalog: Catalog): void {
  const { plans = [], packs = [], interval } = discount.products ?? {}
  if (plans.length + packs.length === 0) refuse(key, 'applies to nothing: list the `plans` or `packs` it is for in `products` — a discount never applies to every product.')
  const free = freePlanOf(catalog)?.[0]
  for (const plan of plans) {
    const declared = catalog.plans?.[plan]
    if (!declared) refuse(key, `names plan '${plan}', which the catalog does not declare.`)
    if (declared!.retired) refuse(key, `names plan '${plan}', which is retired: it sells to nobody new.`)
    if (plan === free) refuse(key, `names the free plan '${plan}': nobody pays for it, and nobody checks it out.`)
    if (interval && !pricedIntervals(declared!).includes(interval)) refuse(key, `is for plan '${plan}' at '${interval}', which the plan has no price at.`)
  }
  for (const pack of packs) requirePack(key, pack, catalog)
}

/** Refuse an amount off that is neither a percentage nor a fixed amount, or both. */
function requireAmount(key: string, discount: CatalogDiscount): void {
  const { percentOff, amountOff } = discount as { percentOff?: unknown, amountOff?: unknown }
  if ((percentOff === undefined) === (amountOff === undefined)) refuse(key, 'needs one of `percentOff` and `amountOff`.')
  const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-9
  if (percentOff !== undefined && !(typeof percentOff === 'number' && percentOff > 0 && percentOff <= 100 && twoDecimals(percentOff))) {
    refuse(key, 'needs a `percentOff` above 0 and at most 100, with at most two decimals.')
  }
  if (amountOff === undefined) return
  const amounts = typeof amountOff === 'number' ? [amountOff] : Object.values(amountOff ?? {})
  if (amounts.length === 0 || !amounts.every(amount => isWhole(amount))) refuse(key, 'needs an `amountOff` in whole cents above 0, in every currency it names.')
}

/** Refuse a duration the provider does not take, or one that would discount a whole year. */
function requireDuration(key: string, discount: CatalogDiscount, catalog: Catalog): void {
  const { duration } = discount
  const months = discountMonths(duration)
  if (duration !== 'once' && duration !== 'forever' && !isWhole(months)) refuse(key, 'needs a `duration` of \'once\', \'forever\' or { months } (a whole number of months).')
  if (months !== undefined && months > 999) refuse(key, 'lasts more than 999 months.')
  const yearly = discountProductKeys(discount, catalog).some(product => product.endsWith(':year'))
  if (months !== undefined && yearly && months % 12 !== 0) {
    refuse(key, `lasts ${months} months and applies to a yearly price, whose first payment covers a whole year: set \`products.interval: 'month'\`, or a number of months that is whole years.`)
  }
}

/**
 * Refuse a catalog whose discounts the provider would refuse, or that
 * would give away more than it says, before anything is asked of it. A
 * retired discount is only ended, whatever its terms say now.
 *
 * @internal
 */
export function refuseInvalidDiscounts(catalog: Catalog): void {
  const codes = new Map<string, string>()
  for (const [key, discount] of Object.entries(catalog.discounts ?? {})) {
    if (discount.retired) continue
    if (typeof discount.name !== 'string' || discount.name.trim() === '') refuse(key, 'needs a `name`: the customer sees it at checkout.')
    requireAmount(key, discount)
    requireDuration(key, discount, catalog)
    requireScope(key, discount, catalog)
    requireCode(key, discount, codes)
    requireLimits(key, discount)
  }
}

/**
 * Refuse a code that is no code, one another discount of the catalog has
 * (`codes` holds them, lower-case, by the key that took each), and a 100%
 * forever discount anyone with its code could take.
 */
function requireCode(key: string, discount: CatalogDiscount, codes: Map<string, string>): void {
  if (discount.code === undefined) return
  if (!DISCOUNT_CODE.test(discount.code)) refuse(key, 'has a `code` that is not 3 to 64 letters and digits.')
  const taken = codes.get(discount.code.toLowerCase())
  if (taken) refuse(key, `has the code of discount '${taken}': a code names one discount.`)
  codes.set(discount.code.toLowerCase(), key)
  if ((discount as { percentOff?: number }).percentOff === 100 && discount.duration === 'forever') {
    refuse(key, 'is 100% off forever with a code: anyone who finds the code gets the plan for nothing, for good. Remove the code and apply it from the server.')
  }
}

/** Refuse caps that are no whole number above zero, and dates that are no dates or end before they start. */
function requireLimits(key: string, discount: CatalogDiscount): void {
  for (const field of ['maxRedemptions', 'perCustomer'] as const) {
    if (discount[field] !== undefined && !isWhole(discount[field])) refuse(key, `needs \`${field}\` as a whole number above 0.`)
  }
  const startsAt = timeOf(key, 'startsAt', discount.startsAt)
  const endsAt = timeOf(key, 'endsAt', discount.endsAt)
  if (startsAt !== null && endsAt !== null && endsAt <= startsAt) refuse(key, 'ends before it starts.')
}

/** The currencies a product is priced in: a plan's or a pack's, lower-case; `currency` for one priced in the catalog's. */
function productCurrencies(catalog: Catalog, discount: CatalogDiscount, currency: string | undefined): Set<string | undefined> {
  const { plans = [], packs = [] } = discount.products ?? {}
  return new Set([
    ...plans.flatMap(plan => planPricesByCurrency(catalog.plans![plan]!, currency).map(([code]) => code)),
    ...packs.flatMap(pack => packPricesByCurrency(catalog.packs![pack]!, currency).map(([code]) => code)),
  ])
}

/** A fixed discount's amount per currency, refused unless it names every currency its products are priced in. */
function fixedAmounts(key: string, catalog: Catalog, discount: CatalogDiscount, currency: string | undefined): Record<string, number> {
  const amountOff = (discount as { amountOff: number | Record<string, number> }).amountOff
  const priced = productCurrencies(catalog, discount, currency)
  if (typeof amountOff === 'number') {
    if (!currency) refuse(key, 'has an `amountOff` without a currency, and the organization\'s default currency could not be read: set `currency` in the catalog, or name it (`amountOff: { usd: 500 }`).')
    const others = [...priced].filter(code => code !== currency)
    if (others.length > 0) refuse(key, `has one \`amountOff\` while its products are priced in ${others.join(', ')} too: name an amount for each currency.`)
    return { [currency!]: amountOff }
  }
  const amounts = Object.fromEntries(Object.entries(amountOff).map(([code, amount]) => [code.toLowerCase(), amount]))
  const codes = [...priced].map(code => code ?? currency)
  if (codes.includes(undefined)) refuse(key, 'is a fixed amount off products priced in the organization\'s default currency, which could not be read: set `currency` in the catalog.')
  const missing = codes.filter(code => !(code! in amounts))
  if (missing.length > 0) refuse(key, `has no \`amountOff\` in ${missing.join(', ')}, which its products are priced in: the provider would not take it off there.`)
  return amounts
}

/**
 * Refuse a fixed discount that does not name an amount in every currency
 * its products are priced in, once the catalog's currency is known and
 * before anything is created.
 *
 * @internal
 */
export function refuseUnpricedDiscounts(catalog: Catalog, currency: string | undefined): void {
  for (const [key, discount] of Object.entries(catalog.discounts ?? {})) {
    if (!discount.retired && (discount as { amountOff?: unknown }).amountOff !== undefined) fixedAmounts(key, catalog, discount, currency)
  }
}

/** What one catalog discount asks of the provider. */
function wantedOf(key: string, discount: CatalogDiscount, catalog: Catalog, currency: string | undefined, ids: ProviderIds): WantedDiscount {
  const months = discountMonths(discount.duration)
  const percentOff = (discount as { percentOff?: number }).percentOff
  return {
    name: discount.name,
    code: discount.code ?? null,
    percentOff: percentOff === undefined ? null : Math.round(percentOff * 100) / 100,
    amountOff: percentOff === undefined ? fixedAmounts(key, catalog, discount, currency) : null,
    duration: months === undefined ? discount.duration as 'once' | 'forever' : 'repeating',
    months: months ?? null,
    startsAt: timeOf(key, 'startsAt', discount.startsAt),
    endsAt: timeOf(key, 'endsAt', discount.endsAt),
    maxRedemptions: discount.maxRedemptions ?? null,
    perCustomer: discount.perCustomer ?? null,
    productIds: discountProductKeys(discount, catalog).flatMap(product => ids.products[product] ?? []),
  }
}

const sameAmounts = (a: Record<string, number> | null, b: Record<string, number> | null) =>
  JSON.stringify(Object.entries(a ?? {}).sort()) === JSON.stringify(Object.entries(b ?? {}).sort())

const sortedIds = (ids: string[]) => [...ids].sort().join()

/** The terms that may always change, each with the catalog's name for it in the log. */
const MUTABLE_TERMS = { name: 'name', code: 'code', startsAt: 'startsAt', endsAt: 'endsAt', maxRedemptions: 'maxRedemptions', productIds: 'products' } as const

/**
 * The terms the catalog moved that may always change: name, code, dates,
 * cap and products. One that has ended keeps no code where the provider
 * turns it off then (Stripe, which makes none for it again): no change.
 */
function mutableChanges(live: HeldDiscount, wanted: WantedDiscount): Array<keyof typeof MUTABLE_TERMS> {
  const ended = live.code === null && wanted.endsAt !== null && wanted.endsAt <= Date.now()
  const terms = (Object.keys(MUTABLE_TERMS) as Array<keyof typeof MUTABLE_TERMS>).filter(term => term !== 'code' || !ended)
  return terms.filter(term => term === 'productIds'
    ? sortedIds(live.productIds) !== sortedIds(wanted.productIds)
    : live[term] !== wanted[term])
}

/**
 * The terms the catalog moved that may change only while nobody has
 * redeemed the discount: its amount and its months, each with what the
 * drift says of it.
 */
function termChanges(live: HeldDiscount, wanted: WantedDiscount): Array<{ term: 'percentOff' | 'amountOff' | 'months', says: string }> {
  const changes: ReturnType<typeof termChanges> = []
  if (wanted.percentOff !== null && live.percentOff !== wanted.percentOff) {
    changes.push({ term: 'percentOff', says: `${live.percentOff}% off, catalog says ${wanted.percentOff}%` })
  }
  if (wanted.amountOff !== null && !sameAmounts(live.amountOff, wanted.amountOff)) {
    changes.push({ term: 'amountOff', says: `takes off ${JSON.stringify(live.amountOff ?? {})}, catalog says ${JSON.stringify(wanted.amountOff)}` })
  }
  if (wanted.months !== null && live.months !== wanted.months) {
    changes.push({ term: 'months', says: `lasts ${live.months ?? '?'} months, catalog says ${wanted.months}` })
  }
  return changes
}

const kindOf = ({ percentOff }: DiscountTerms) => percentOff === null ? 'fixed' : 'percentage'

/**
 * How a live discount differs from the catalog's: the patch that brings
 * it in line, and what can't be patched (drift). The provider never
 * changes a type or a duration, and keeps the amount and the months once
 * the discount is redeemed.
 */
function compare(live: HeldDiscount, wanted: WantedDiscount): { patch: Partial<DiscountTerms>, fields: string[], drift: string[] } {
  const fixed = [
    kindOf(live) === kindOf(wanted) ? null : `a ${kindOf(live)} discount, catalog says ${kindOf(wanted)}`,
    live.duration === wanted.duration ? null : `lasts ${live.duration}, catalog says ${wanted.duration}`,
  ].filter((entry): entry is string => entry !== null)
  const terms = fixed.length > 0 ? [] : termChanges(live, wanted)
  const redeemed = live.redemptions > 0
  const mutable = mutableChanges(live, wanted)
  const patched = [...mutable, ...(redeemed ? [] : terms.map(change => change.term))]
  return {
    patch: Object.fromEntries(patched.map(term => [term, wanted[term]])),
    fields: [...mutable.map(term => MUTABLE_TERMS[term]), ...(redeemed ? [] : terms.map(change => change.term))],
    drift: [...fixed, ...(redeemed ? terms.map(change => change.says) : [])],
  }
}

/**
 * The terms a discount carries in the generated map, as the provider
 * holds them: what checkout applies by key and `getPricing` shows.
 *
 * @internal
 */
export function discountTerms(live: HeldDiscount): Discount {
  return {
    id: live.id,
    name: live.name,
    ...(live.code ? { code: live.code } : {}),
    ...(live.percentOff === null ? { amountOff: live.amountOff ?? {} } : { percentOff: live.percentOff }),
    duration: live.duration,
    ...(live.duration === 'repeating' && live.months !== null ? { months: live.months } : {}),
    ...(live.startsAt === null ? {} : { startsAt: new Date(live.startsAt).toISOString() }),
    ...(live.endsAt === null ? {} : { endsAt: new Date(live.endsAt).toISOString() }),
    productIds: live.productIds,
  }
}

/** Whether a managed discount was retired: ended, its code freed, tagged so the key finds it no more. */
const isRetired = (discount: HeldDiscount) => discount.metadata.retired === true

/** What a public promotion lacks to keep it from running without limit. */
function openEnded(discount: CatalogDiscount): string[] {
  return [
    discount.maxRedemptions === undefined ? 'maxRedemptions' : null,
    discount.endsAt === undefined ? 'endsAt' : null,
    discount.perCustomer === undefined ? 'perCustomer' : null,
  ].filter((field): field is string => field !== null)
}

export interface DiscountSyncContext {
  provider: { discounts: NonNullable<BillingProvider['discounts']> }
  /** The products' ids, written by the sync before the discounts. */
  ids: ProviderIds
  currency: string | undefined
  dryRun: boolean
  adopt: Record<string, string>
  /** The discounts the last sync wrote: one an earlier run adopted stays adopted. */
  previous?: Record<string, Discount>
  log: SyncLogEntry[]
}

/**
 * Push the catalog's discounts: retire, then find or create, patch, set the
 * per-customer limit; record their terms in `ids.discounts`; report managed
 * discounts whose key left the catalog. Only called for a catalog that
 * declares discounts, or did at the last sync, so a token without the
 * discounts scope keeps working for one that never did.
 *
 * @internal
 */
export async function syncDiscounts(catalog: Catalog, context: DiscountSyncContext): Promise<void> {
  const { provider, ids, previous = {} } = context
  const now = Date.now()
  const listed = await provider.discounts.list()
  const adopt = { ...stillAdopted(Object.fromEntries(Object.entries(previous).map(([key, { id }]) => [key, id])), listed), ...context.adopt }
  const managed = listed.filter(discount => discount.managed)
  const live = (key: string) => managed.filter(discount => discount.key === key && !isRetired(discount))
  const recorded: Record<string, Discount> = {}
  // Retired first: a retired discount frees the code a new key may take over.
  const entries = Object.entries(catalog.discounts ?? {}).sort(([, a], [, b]) => Number(Boolean(b.retired)) - Number(Boolean(a.retired)))
  for (const [key, discount] of entries) {
    if (discount.retired) await retireDiscount(key, [...live(key), ...listed.filter(item => item.id === adopt[key] && !item.managed)], context, now)
    else if (adopt[key]) adoptDiscount(key, listed, recorded, { ...context, adopt })
    else await syncDiscount(key, discount, live(key), catalog, recorded, context, now)
  }
  if (Object.keys(recorded).length > 0) ids.discounts = recorded
  reportLeftKeys(catalog, managed, context.log)
}

/** Record an adopted discount's terms under its key, as it is; say so when the provider has no such id. */
function adoptDiscount(key: string, listed: HeldDiscount[], recorded: Record<string, Discount>, { adopt, log }: DiscountSyncContext): void {
  const adopted = listed.find(item => item.id === adopt[key])
  if (adopted) recorded[key] = discountTerms(adopted)
  log.push(adopted
    ? { action: 'adopted', kind: 'discount', key, id: adopt[key], note: 'left as it is' }
    : { action: 'warn', kind: 'discount', key, id: adopt[key], note: 'no discount at the provider has this id: nothing was recorded for the key' })
}

/**
 * One catalog discount: the newest the provider has for its key kept in
 * line, or a new one, its per-customer limit set, and its terms recorded.
 */
async function syncDiscount(key: string, discount: CatalogDiscount, found: HeldDiscount[], catalog: Catalog, recorded: Record<string, Discount>, context: DiscountSyncContext, now: number): Promise<void> {
  const { ids, currency, log } = context
  const wanted = wantedOf(key, discount, catalog, currency, ids)
  if (found.length > 1) log.push({ action: 'warn', kind: 'discount', key, note: `${found.length} discounts at the provider carry this key: the newest is kept in line, the others are left as they are` })
  const existing = found.sort((a, b) => b.createdAt - a.createdAt)[0]
  // A product with no id yet (a dry run's would-create) can't be named, and
  // the provider reads a discount for no products as one for every product.
  const unsynced = discountProductKeys(discount, catalog).filter(product => !ids.products[product])
  if (unsynced.length > 0) {
    if (!context.dryRun) refuse(key, `applies to ${unsynced.join(', ')}, which the sync has no product id for: it never pushes a discount for fewer products, or for every one.`)
    log.push({ action: existing ? 'would-update' : 'would-create', kind: 'discount', key, ...(existing ? { id: existing.id } : {}), note: `once ${unsynced.join(', ')} exist` })
    return
  }
  const open = discount.code ? openEnded(discount) : []
  if (open.length > 0) log.push({ action: 'warn', kind: 'discount', key, note: `a public code with no ${open.join(', ')}: coupon sites list codes, and anyone who finds it may redeem it without that limit` })
  const synced = existing ? await updateDiscount(key, existing, wanted, context, now) : await createDiscount(key, wanted, context)
  if (!synced) return
  recorded[key] = discountTerms(synced)
  await alignPerCustomer(key, synced.id, wanted, !existing, context)
}

/** Report each managed discount whose key left the catalog: it stays redeemable, and nothing ends it but a retirement. */
function reportLeftKeys(catalog: Catalog, managed: HeldDiscount[], log: SyncLogEntry[]): void {
  const known = new Set(Object.keys(catalog.discounts ?? {}))
  for (const discount of managed) {
    const { key } = discount
    if (key && !known.has(key) && !isRetired(discount)) {
      log.push({ action: 'drift', kind: 'discount', key, id: discount.id, note: 'managed remotely but no longer in the catalog: it stays redeemable until it is retired (`retired: true`) or ended at the provider' })
    }
  }
}

/** Create a discount the provider has none of for its key; on a dry run, only say so. */
async function createDiscount(key: string, { perCustomer: _limit, ...terms }: WantedDiscount, { provider, dryRun, log }: DiscountSyncContext): Promise<HeldDiscount | undefined> {
  if (dryRun) {
    log.push({ action: 'would-create', kind: 'discount', key })
    return undefined
  }
  const created = await provider.discounts.upsert({ key, ...terms })
  log.push({ action: 'created', kind: 'discount', key, id: created.id })
  return created
}

/**
 * Bring an existing discount in line: patch what may change, report what
 * may not. A later end on a public discount that has started is a new
 * promotion, not the same one running longer: said, and patched.
 */
async function updateDiscount(key: string, existing: HeldDiscount, wanted: WantedDiscount, { provider, dryRun, log }: DiscountSyncContext, now: number): Promise<HeldDiscount> {
  const { patch, fields, drift } = compare(existing, wanted)
  const started = (existing.startsAt ?? existing.createdAt) <= now
  const liveEnd = existing.endsAt
  const wantedEnd = wanted.endsAt
  if (wanted.code && started && liveEnd !== null && (wantedEnd === null || wantedEnd > liveEnd)) {
    log.push({ action: 'warn', kind: 'discount', key, note: `its end moves from ${new Date(liveEnd).toISOString()} to ${wantedEnd === null ? 'never' : new Date(wantedEnd).toISOString()} after it started: a deadline that moves is not a real one — announce the later end as a new promotion` })
  }
  if (drift.length > 0) {
    log.push({ action: 'drift', kind: 'discount', key, id: existing.id, note: `${drift.join('; ')} — the provider keeps these once a discount is redeemed (its type and duration always): retire the key and declare the new terms under another` })
  }
  if (fields.length === 0) {
    if (drift.length === 0) log.push({ action: 'exists', kind: 'discount', key, id: existing.id })
    return existing
  }
  if (dryRun) {
    log.push({ action: 'would-update', kind: 'discount', key, id: existing.id, note: fields.join(', ') })
    return existing
  }
  // Stripe answers a new coupon for most changes: the id the app applies changes with it.
  const updated = await provider.discounts.upsert({ id: existing.id, key, ...patch })
  log.push({ action: 'updated', kind: 'discount', key, id: updated.id, note: fields.join(', ') })
  return updated
}

/**
 * Retire a discount: end it now (unless it ended already), free its code,
 * and tag it retired, so its key finds it no more. Whoever redeemed it
 * keeps it for its duration.
 */
async function retireDiscount(key: string, found: HeldDiscount[], { provider, dryRun, log }: DiscountSyncContext, now: number): Promise<void> {
  if (found.length === 0) {
    log.push({ action: 'exists', kind: 'discount', key, note: 'retired' })
    return
  }
  for (const discount of found) {
    if (dryRun) {
      log.push({ action: 'would-archive', kind: 'discount', key, id: discount.id, note: 'would end now and free its code' })
      continue
    }
    await provider.discounts.upsert({
      id: discount.id,
      key,
      ...(discount.endsAt === null || discount.endsAt > now ? { endsAt: now } : {}),
      code: null,
      metadata: { ...discount.metadata, retired: true },
    })
    log.push({ action: 'archived', kind: 'discount', key, id: discount.id, note: 'ended, its code freed; whoever redeemed it keeps it for its duration' })
  }
}

/**
 * Set the per-customer limit, a read and a write of its own, when it differs (on a
 * dry run, only say so). A failure is said, not thrown, and ends the run
 * with an error where a public code is known to be out without its limit:
 * on a discount this run made, or once a write did not take.
 */
async function alignPerCustomer(key: string, id: string, { perCustomer: wanted, code }: WantedDiscount, created: boolean, { provider, dryRun, log }: DiscountSyncContext): Promise<void> {
  const { customerLimit, setCustomerLimit } = provider.discounts
  if (!customerLimit || !setCustomerLimit) return
  let unlimited = created
  const failed = (why: string) => log.push({ action: unlimited && code !== null && wanted !== null ? 'failed' : 'warn', kind: 'discount', key, id, note: `${why}: set it in the provider's dashboard` })
  try {
    const current = await customerLimit(id)
    if (current === wanted) return
    unlimited = true
    if (dryRun) {
      log.push({ action: 'would-update', kind: 'discount', key, id, note: `per-customer limit ${current ?? 'none'} → ${wanted ?? 'none'}` })
      return
    }
    const held = await setCustomerLimit(id, wanted)
    if (held !== wanted) {
      failed(`the provider holds the per-customer limit at ${held ?? 'none'}, not ${wanted ?? 'none'}`)
      return
    }
    log.push({ action: 'updated', kind: 'discount', key, id, note: wanted === null ? 'per-customer limit lifted' : `at most ${wanted} per customer` })
  }
  catch (error) {
    failed(`the per-customer limit could not be read or set (${error instanceof BillingHttpError && error.statusCode > 0 ? `the provider answered ${error.statusCode}` : 'the provider did not answer'})`)
  }
}

/**
 * The catalog's forever discounts that apply to some plans and not others:
 * a forever discount follows its subscription onto any plan, so a portal
 * that changes plans carries it beyond its scope.
 *
 * @internal
 */
export function scopedForeverDiscounts(catalog: Catalog): string[] {
  const sold = Object.entries(catalog.plans ?? {}).filter(([key, plan]) => !plan.retired && key !== freePlanOf(catalog)?.[0]).map(([key]) => key)
  return Object.entries(catalog.discounts ?? {})
    .filter(([, discount]) => !discount.retired && discount.duration === 'forever')
    .filter(([, discount]) => {
      const plans = discount.products?.plans ?? []
      return plans.length > 0 && (sold.some(plan => !plans.includes(plan)) || discount.products?.interval !== undefined)
    })
    .map(([key]) => key)
}
