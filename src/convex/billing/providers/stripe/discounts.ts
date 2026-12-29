import { idOf, millis, num, pathSegment as id, str, stringMetadata } from '../http.js'
import type { Listing } from '../listing.js'
import type { DiscountTerms, DiscountWrite, HeldDiscount, ProviderMetadata } from '../objects.js'
import { type BillingProvider, MANAGED_BY } from '../provider.js'
import { ProviderAnswerError, BillingHttpError } from '../types.js'
import { stripeObject } from './read.js'

// The catalog's discounts at Stripe. A discount is a coupon, its public
// code a promotion code of that coupon.
//
// - A coupon keeps its terms for good: only its name and its metadata
//   change. Any other change makes a new coupon under the same key and
//   marks the old one `replaced`, its codes off: whoever holds it keeps it
//   (https://docs.stripe.com/api/coupons/update, read 2026-12-28).
// - A coupon is for Stripe's products, and what the package calls a
//   product is a price: the two are matched through the price list.
// - Stripe has no limit per customer. The coupon's metadata keeps the
//   catalog's, and `usedUp` counts the customer's own invoices against it
//   before a checkout opens. A code typed on Stripe's page is past it.

type Raw = Record<string, unknown>

/** The adapter's requests, as the discounts need them. */
export interface StripeCalls {
  get: (operation: string, path: string, query?: Raw) => Promise<Raw | undefined>
  post: (operation: string, path: string, body: Raw) => Promise<Raw | undefined>
  remove: (operation: string, path: string) => Promise<unknown>
  all: <T>(listing: Listing<T, Raw>) => Promise<T[]>
}

/** What the coupon's metadata keeps of what Stripe has no field for. */
const LIMIT = 'per_customer'
const REDEEMED_BEFORE = 'redeemed_before'
const REPLACED = 'replaced'

/** The terms a coupon never changes. */
const FIXED = ['percentOff', 'amountOff', 'duration', 'months', 'endsAt', 'maxRedemptions', 'productIds'] as const

/** A new discount's terms where a write leaves them out. */
const UNSET: DiscountTerms = { name: '', code: null, percentOff: null, amountOff: null, duration: 'once', months: null, startsAt: null, endsAt: null, maxRedemptions: null, productIds: [] }

/** A price the catalog sells and the Stripe product it is on. */
interface KeyedPrice { price: string, product: string }

/** A promotion code still on: its text, its coupon, and whether the sync made it. */
interface ActiveCode { id: string, code: string, coupon: string, managed: boolean }

const DISCOUNT_DURATIONS: ReadonlySet<unknown> = new Set(['once', 'forever', 'repeating'])

/** A coupon's amount off per currency, `null` for a percentage. */
function amountsOf(coupon: Raw): Record<string, number> | null {
  const amount = num(coupon.amount_off)
  const currency = str(coupon.currency)?.toLowerCase()
  if (amount === null || !currency) return null
  const others = Object.entries(stripeObject(coupon.currency_options) ?? {}).flatMap(([code, option]) => {
    const off = num(stripeObject(option)?.amount_off)
    return off === null ? [] : [[code.toLowerCase(), off] as const]
  })
  return { ...Object.fromEntries(others), [currency]: amount }
}

/** A coupon with its code and the catalog's prices it is for, `null` for one that cannot be read whole. */
export function stripeDiscountOf(value: unknown, codes: readonly ActiveCode[], prices: readonly KeyedPrice[]): HeldDiscount | null {
  const coupon = stripeObject(value)
  const couponId = str(coupon?.id)
  const createdAt = millis(coupon?.created, 'seconds')
  if (!coupon || !couponId || createdAt === null || !DISCOUNT_DURATIONS.has(coupon.duration)) return null
  const tags = stringMetadata(coupon.metadata)
  const before = Number(tags[REDEEMED_BEFORE] ?? 0)
  const cap = num(coupon.max_redemptions)
  const applies = stripeObject(coupon.applies_to)?.products
  const products = new Set(Array.isArray(applies) ? applies : [])
  const own = codes.filter(code => code.coupon === couponId)
  return {
    id: couponId,
    key: tags.key ?? null,
    managed: tags.managedBy === MANAGED_BY,
    name: str(coupon.name) ?? couponId,
    code: (own.find(code => code.managed) ?? own[0])?.code ?? null,
    percentOff: num(coupon.percent_off),
    amountOff: amountsOf(coupon),
    duration: coupon.duration as DiscountTerms['duration'],
    months: num(coupon.duration_in_months),
    startsAt: null,
    endsAt: millis(coupon.redeem_by, 'seconds'),
    maxRedemptions: cap === null ? null : cap + before,
    productIds: prices.filter(({ product }) => products.has(product)).map(({ price }) => price),
    redemptions: (num(coupon.times_redeemed) ?? 0) + before,
    createdAt,
    // Stripe keeps text alone: the sync's own mark is a boolean.
    metadata: { ...tags, ...(tags.retired === 'true' ? { retired: true } : {}) },
  }
}

const sorted = (value: unknown): string => JSON.stringify(Array.isArray(value) ? [...value].sort() : typeof value === 'object' && value !== null ? Object.entries(value).sort() : value)

/** The Stripe products a discount's prices are on, refused where one also sells a price the discount is not for. */
function productsFor(key: string, productIds: readonly string[], prices: readonly KeyedPrice[]): string[] {
  const products = [...new Set(productIds.map((price) => {
    const product = prices.find(each => each.price === price)?.product
    if (!product) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' is for price ${price}, which Stripe does not list.`)
    return product
  }))]
  const beyond = prices.find(({ price, product }) => products.includes(product) && !productIds.includes(price))
  if (beyond) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' cannot leave price ${beyond.price} out: Stripe discounts a whole product, and ${beyond.product} sells both. Put that price on a product of its own in Stripe.`)
  return products
}

/** A discount's amount as a coupon takes it: a percentage, or the first currency's amount with the others as its options. */
function amountBody({ percentOff, amountOff }: DiscountTerms): Raw {
  if (percentOff !== null) return { percent_off: percentOff }
  const [first, ...others] = Object.entries(amountOff ?? {})
  return {
    currency: first?.[0],
    amount_off: first?.[1],
    ...(others.length > 0 ? { currency_options: Object.fromEntries(others.map(([code, off]) => [code, { amount_off: off }])) } : {}),
  }
}

/** How long a coupon lasts: a number of months is `repeating`, whatever the write left out. */
const durationOf = ({ duration, months }: DiscountTerms): DiscountTerms['duration'] => duration === 'once' && months ? 'repeating' : duration

/** The cap a coupon that takes another's place has left. */
function capLeft(key: string, cap: number | null, redeemed: number): number | undefined {
  if (cap === null) return undefined
  if (cap <= redeemed) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' was redeemed ${redeemed} times, as often as its \`maxRedemptions\` allows: retire it, or raise the cap.`)
  return cap - redeemed
}

/** The discounts of the Stripe adapter, and the check of a customer's own redemptions its checkout makes. */
export function stripeDiscounts({ get, post, remove, all }: StripeCalls): { discounts: Required<NonNullable<BillingProvider['discounts']>>, refuseUsedUp: (coupon: Raw | undefined, customerId: string | undefined) => Promise<void> } {
  const activeCodes = (coupon?: string) => all<ActiveCode>({
    operation: 'promotion code list',
    path: 'promotion_codes',
    query: { active: true, coupon },
    read: (value) => {
      const promotion = stripeObject(value)
      const codeId = str(promotion?.id)
      const code = str(promotion?.code)
      const of = idOf(stripeObject(promotion?.promotion)?.coupon)
      return codeId && code && of ? { id: codeId, code, coupon: of, managed: stringMetadata(promotion?.metadata).managedBy === MANAGED_BY } : null
    },
  })

  /** The prices the catalog sells: those with a lookup key, which `billing sync` moves to the current one. */
  const keyedPrices = async (): Promise<KeyedPrice[]> => (await all({
    operation: 'price list',
    path: 'prices',
    query: { active: true },
    read: (value) => {
      const price = stripeObject(value)
      const priceId = str(price?.id)
      const product = idOf(price?.product)
      return priceId && product ? { price: priceId, product, keyed: str(price?.lookup_key) !== null } : null
    },
  })).filter(price => price.keyed)

  const list = async (): Promise<HeldDiscount[]> => {
    const [codes, prices] = await Promise.all([activeCodes(), keyedPrices()])
    return await all({
      operation: 'coupon list',
      path: 'coupons',
      query: { expand: ['data.applies_to', 'data.currency_options'] },
      read: value => stripeDiscountOf(value, codes, prices),
      keep: value => stringMetadata(stripeObject(value)?.metadata)[REPLACED] === undefined,
    })
  }

  /** Turn a coupon's codes off, all but `keep`; whether that one is on. */
  const endCodes = async (couponId: string, keep: string | null, everyOne: boolean): Promise<boolean> => {
    let kept = false
    for (const code of await activeCodes(couponId)) {
      if (code.code === keep) kept = true
      else if (everyOne || code.managed) await post('promotion code update', `promotion_codes/${id(code.id)}`, { active: false })
    }
    return kept
  }

  const setCode = async (couponId: string, key: string, code: string | null, everyOne = false): Promise<void> => {
    if (await endCodes(couponId, code, everyOne) || code === null) return
    await post('promotion code creation', 'promotion_codes', { promotion: { type: 'coupon', coupon: couponId }, code, metadata: { key, managedBy: MANAGED_BY } })
  }

  const create = async (key: string, terms: DiscountTerms, metadata: ProviderMetadata, replaces: HeldDiscount | undefined): Promise<string> => {
    const redeemed = replaces?.redemptions ?? 0
    const coupon = await post('coupon creation', 'coupons', {
      name: terms.name || key,
      ...amountBody(terms),
      duration: durationOf(terms),
      duration_in_months: terms.months ?? undefined,
      redeem_by: terms.endsAt === null ? undefined : Math.floor(terms.endsAt / 1000),
      max_redemptions: capLeft(key, terms.maxRedemptions, redeemed),
      applies_to: { products: productsFor(key, terms.productIds, await keyedPrices()) },
      // The limit per customer holds from the first checkout, not only once the sync has set it again.
      metadata: { ...(replaces?.metadata[LIMIT] ? { [LIMIT]: replaces.metadata[LIMIT] } : {}), ...metadata, key, managedBy: MANAGED_BY, ...(redeemed > 0 ? { [REDEEMED_BEFORE]: redeemed } : {}) },
    })
    const couponId = str(coupon?.id)
    if (!couponId) throw new ProviderAnswerError('stripe', 'coupon creation')
    if (replaces) {
      await endCodes(replaces.id, null, true)
      await post('coupon update', `coupons/${id(replaces.id)}`, { metadata: { [REPLACED]: couponId } })
    }
    return couponId
  }

  /** A held discount in line with a write: the same coupon where Stripe lets it change, else a new one in its place. */
  const change = async (held: HeldDiscount, { id: _id, key, metadata, ...asked }: DiscountWrite): Promise<string> => {
    const merged: DiscountTerms = { ...held, ...asked }
    const terms = { ...merged, duration: durationOf(merged) }
    const retires = metadata?.retired === true
    if (!retires && FIXED.some(term => sorted(held[term]) !== sorted(terms[term]))) {
      const made = await create(key, terms, metadata ?? held.metadata, held)
      await setCode(made, key, terms.code)
      return made
    }
    await post('coupon update', `coupons/${id(held.id)}`, { name: terms.name, metadata: { ...metadata, key, managedBy: MANAGED_BY } })
    if (retires || asked.code !== undefined) await setCode(held.id, key, retires ? null : terms.code, retires)
    return held.id
  }

  const find = async (operation: string, couponId: string): Promise<HeldDiscount> => {
    const found = (await list()).find(discount => discount.id === couponId)
    if (!found) throw new BillingHttpError('stripe', operation, 404)
    return found
  }

  /** How often a customer redeemed a discount: each time it was put on something they paid, an earlier coupon of its key included. */
  const redeemedBy = async (customerId: string, matches: (coupon: Raw) => boolean): Promise<number> => {
    const invoices = await all({
      operation: 'invoice list',
      path: 'invoices',
      query: { customer: customerId, status: 'paid', expand: ['data.discounts.source.coupon'] },
      read: stripeObject,
    })
    const redeemed = invoices.flatMap(invoice => (Array.isArray(invoice.discounts) ? invoice.discounts : []).flatMap((value: unknown) => {
      const discount = stripeObject(value)
      const coupon = stripeObject(stripeObject(discount?.source)?.coupon)
      // A subscription's discount keeps its id over the invoices it lasts for.
      return coupon && matches(coupon) ? str(discount?.id) ?? [] : []
    }))
    return new Set(redeemed).size
  }

  return {
    discounts: {
      list,
      upsert: async (discount) => {
        const { id: couponId, key, metadata = {}, ...terms } = discount
        if (terms.startsAt) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' has a \`startsAt\`, and Stripe starts a discount once it is made. Leave it out, and sync on the day.`)
        if (couponId) return find('discount write', await change(await find('discount read', couponId), discount))
        const made = await create(key, { ...UNSET, ...terms }, metadata, undefined)
        await setCode(made, key, terms.code ?? null)
        return find('discount write', made)
      },
      archive: async (couponId) => {
        await remove('coupon removal', `coupons/${id(couponId)}`)
      },
      customerLimit: async couponId => limitOf(await get('coupon read', `coupons/${id(couponId)}`)),
      setCustomerLimit: async (couponId, limit) => limitOf(await post('coupon update', `coupons/${id(couponId)}`, { metadata: { [LIMIT]: limit ?? '' } })),
    },
    refuseUsedUp: async (coupon, customerId) => {
      const limit = limitOf(coupon)
      if (limit === null || !customerId) return
      const key = stringMetadata(coupon?.metadata).key
      const redeemed = await redeemedBy(customerId, each => each.id === coupon?.id || (key !== undefined && stringMetadata(each.metadata).key === key))
      if (redeemed >= limit) throw new BillingHttpError('stripe', 'checkout', 400, 'discount_used_up')
    },
  }
}

/** How often one customer may redeem a coupon, as its metadata says. */
function limitOf(coupon: Raw | undefined): number | null {
  const limit = Number(stringMetadata(coupon?.metadata)[LIMIT] || Number.NaN)
  return Number.isInteger(limit) && limit > 0 ? limit : null
}
