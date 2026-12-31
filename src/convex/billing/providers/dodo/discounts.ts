import { changedFields, durationOf, isoDate, NO_TERMS } from '../discounts.js'
import { millis, num, pathSegment as id, type ProviderCall, str, stringMetadata, strs } from '../http.js'
import type { DiscountTerms, HeldDiscount } from '../objects.js'
import { type BillingProvider, MANAGED_BY, type ProviderProduct } from '../provider.js'
import { ProviderAnswerError } from '../types.js'

// The catalog's discounts at Dodo Payments: one object each, its code, its
// limits and its dates included, all of which may change
// (docs.dodopayments.com/api-reference/discounts, and what its test mode
// answered, 2026-12-31).
//
// - Every discount has a code. One that only the server applies has a random
//   one, marked in its metadata; the payment page shows it to the buyer.
// - A subscription keeps a discount that ended or changed its code since.
// - It lasts a number of billing cycles: months on a monthly price, years on
//   a yearly one. The metadata keeps the months.
// - It cannot be put on a subscription that runs already.

type Raw = Record<string, unknown>

/** What the metadata keeps of what Dodo has no field for. */
const HIDDEN = 'hidden_code'
const MONTHS = 'months'

/** The code of a discount nobody is to type. */
const randomCode = (): string => crypto.randomUUID().replaceAll('-', '').toUpperCase()

/** The months a number of cycles stands for: what the metadata keeps, where it still fits the cycles. */
function monthsOf(cycles: number, kept: number): number | null {
  if (kept === cycles || kept === cycles * 12) return kept
  return cycles > 1 ? cycles : null
}

/** What a discount takes off: a percentage in basis points, else the amount its currency's option holds. Nothing where it cannot be read. */
function takesOff(data: Raw): Pick<DiscountTerms, 'percentOff' | 'amountOff'> | null {
  const amount = num(data.amount)
  if (data.type === 'percentage') return amount === null ? null : { percentOff: amount / 100, amountOff: null }
  const options = (Array.isArray(data.currency_options) ? data.currency_options : []) as Array<Raw | null>
  const option = options.find(option => option?.is_default === true) ?? options[0]
  const off = num(option?.max_amount_possible) ?? amount
  return off === null ? null : { percentOff: null, amountOff: { [(str(option?.currency) ?? 'usd').toLowerCase()]: off } }
}

/** A discount as Dodo holds it, `null` for one that cannot be read. */
export function readDodoDiscount(value: unknown): HeldDiscount | null {
  const data = (value ?? {}) as Raw
  const discountId = str(data.discount_id)
  const code = str(data.code)
  const reduction = takesOff(data)
  const createdAt = millis(data.created_at)
  if (!discountId || !code || !reduction || createdAt === null) return null
  const metadata = stringMetadata(data.metadata)
  const cycles = num(data.subscription_cycles)
  const months = cycles === null ? null : monthsOf(cycles, Number(metadata[MONTHS]))
  return {
    id: discountId,
    key: metadata.key ?? null,
    managed: metadata.managedBy === MANAGED_BY,
    name: str(data.name) ?? code,
    code: metadata[HIDDEN] ? null : code,
    ...reduction,
    duration: cycles === null ? 'forever' : months === null ? 'once' : 'repeating',
    months,
    startsAt: millis(data.starts_at),
    endsAt: millis(data.expires_at),
    maxRedemptions: num(data.usage_limit),
    perCustomer: num(data.per_customer_usage_limit),
    productIds: strs(data.restricted_to),
    redemptions: num(data.times_used) ?? 0,
    createdAt,
    metadata,
  }
}

/** How many billing cycles a discount lasts, `null` for as long as the subscription does. */
function cyclesOf(key: string, terms: DiscountTerms, products: readonly ProviderProduct[]): number | null {
  const duration = durationOf(terms)
  if (duration !== 'repeating') return duration === 'once' ? 1 : null
  const intervals = new Set(products.filter(product => terms.productIds.includes(product.id)).map(product => product.interval))
  if (!intervals.has('year')) return terms.months
  if (intervals.has('month')) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' lasts ${terms.months} months on monthly and yearly prices, and Dodo counts a discount in payments: declare one for each, with \`products.interval\`.`)
  return terms.months! / 12
}

/** A discount as Dodo takes it: its code apart, which a hidden one makes up. */
function bodyOf(key: string, terms: DiscountTerms, products: readonly ProviderProduct[]): Raw {
  const [[currency, amountOff] = []] = Object.entries(terms.amountOff ?? {})
  return {
    name: terms.name || key,
    ...(terms.percentOff === null
      // The amount goes in twice: Dodo refuses an option without its own.
      ? { type: 'flat', amount: amountOff, currency_options: [{ currency: currency?.toUpperCase(), is_default: true, max_amount_possible: amountOff }] }
      : { type: 'percentage', amount: Math.round(terms.percentOff * 100) }),
    subscription_cycles: cyclesOf(key, terms, products),
    starts_at: isoDate(terms.startsAt),
    expires_at: isoDate(terms.endsAt),
    usage_limit: terms.maxRedemptions,
    per_customer_usage_limit: terms.perCustomer,
    restricted_to: terms.productIds,
    metadata: { key, managedBy: MANAGED_BY, ...(durationOf(terms) === 'repeating' ? { [MONTHS]: String(terms.months) } : {}), ...(terms.code === null ? { [HIDDEN]: 'true' } : {}) },
  }
}

/** The discounts of the Dodo adapter. */
export function dodoDiscounts({ call, list, products }: { call: ProviderCall, list: () => Promise<HeldDiscount[]>, products: () => Promise<ProviderProduct[]> }): BillingProvider['discounts'] {
  const read = (operation: string, answer: unknown): HeldDiscount => {
    const discount = readDodoDiscount(answer)
    if (!discount) throw new ProviderAnswerError('dodo', operation)
    return discount
  }
  const remove = async (discountId: string): Promise<void> => {
    await call('discount removal', { method: 'DELETE', path: `discounts/${id(discountId)}` })
  }
  /** The products say how long a payment lasts, for a discount of so many months alone. */
  const soldFor = async ({ months, productIds }: Partial<DiscountTerms>): Promise<ProviderProduct[]> => months || productIds ? await products() : []
  return {
    list,
    check: async (held, { id: _id, key, metadata: _tags, ...asked }) => {
      bodyOf(key, { ...NO_TERMS, ...held, ...asked }, await soldFor(asked))
    },
    upsert: async ({ id: discountId, key, metadata: _tags, ...asked }) => {
      const sold = await soldFor(asked)
      if (!discountId) {
        const terms = { ...NO_TERMS, ...asked }
        return read('discount creation', await call('discount creation', { method: 'POST', path: 'discounts', body: { ...bodyOf(key, terms, sold), code: terms.code ?? randomCode(), preserve_on_plan_change: true } }))
      }
      const path = `discounts/${id(discountId)}`
      const held = read('discount read', await call('discount read', { method: 'GET', path }))
      const terms = { ...held, ...asked }
      const body = changedFields(bodyOf(key, terms, sold), bodyOf(key, held, sold))
      return read('discount update', await call('discount update', { method: 'PATCH', path, body: { ...body, ...(terms.code === held.code ? {} : { code: terms.code ?? randomCode() }) } }))
    },
    remove,
    // Whoever redeemed it keeps it, so it stays, ended and under a code nobody knows. One nobody redeemed goes.
    retire: async ({ id: discountId, key, redemptions, endsAt }) => {
      if (redemptions === 0) return remove(discountId)
      const now = Date.now()
      await call('discount retirement', {
        method: 'PATCH',
        path: `discounts/${id(discountId)}`,
        body: { ...(endsAt === null || endsAt > now ? { expires_at: isoDate(now) } : {}), code: randomCode(), metadata: { ...(key ? { key } : {}), managedBy: MANAGED_BY, [HIDDEN]: 'true', retired: 'true' } },
      })
    },
  }
}
