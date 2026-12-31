import { capLeft, changedFields, checkCap, durationOf, isoDate, NO_TERMS, readDuration, REDEEMED_BEFORE } from '../discounts.js'
import { num, pathSegment as id, type ProviderCall, str, strs } from '../http.js'
import type { DiscountTerms, DiscountWrite, HeldDiscount } from '../objects.js'
import { type BillingProvider, MANAGED_BY } from '../provider.js'
import { BillingHttpError, ProviderAnswerError } from '../types.js'
import { creemTime } from './read.js'

// The catalog's discounts at Creem (docs.creem.io/features/discounts, and
// what its test store answered, 2026-12-31).
//
// - A live discount changes its name alone: any other field is refused
//   (`409 discount_managed_by_stripe`). So a change is a new discount in the
//   place of the old one, which is deleted: that frees its code and its
//   `external_id`.
// - A discount carries no metadata: its `external_id` holds the catalog key,
//   the code of a public one, and how often the ones before it were redeemed,
//   which Creem counts from zero again.
// - Every discount has a code. Creem makes one up where none is sent, and
//   shows it to the buyer on the payment page.
// - No start date, no limit per customer, and no way onto a subscription
//   that runs already.

type Raw = Record<string, unknown>

const externalIdOf = (key: string, code: string | null, before: number): string => [MANAGED_BY, key, ...(code !== null || before > 0 ? [code?.toUpperCase() ?? ''] : []), ...(before > 0 ? [before] : [])].join(':')

/** What the `external_id` of a discount says of it: its key, its code where it is a public one, and the redemptions before it. The merchant's own has its code alone. */
function tagsOf(externalId: string | null, code: string): Pick<HeldDiscount, 'key' | 'managed' | 'code' | 'metadata'> & { before: number } {
  const [owner, key, open, before = ''] = externalId?.split(':') ?? []
  if (owner !== MANAGED_BY || !key) return { key: null, managed: false, code, metadata: {}, before: 0 }
  return { key, managed: true, code: open ? code : null, metadata: before ? { [REDEEMED_BEFORE]: before } : {}, before: Number(before) }
}

/** What a discount takes off: a percentage, or an amount of one currency. Nothing where it cannot be read. */
function readReduction(data: Raw): Pick<HeldDiscount, 'percentOff' | 'amountOff'> | null {
  const percentOff = data.type === 'percentage' ? num(data.percentage) : null
  if (percentOff !== null) return { percentOff, amountOff: null }
  const amount = num(data.amount)
  return amount === null ? null : { percentOff, amountOff: { [(str(data.currency) ?? 'usd').toLowerCase()]: amount } }
}

/** A discount as Creem holds it; `undefined` for a deleted one, `null` for one that cannot be read. */
export function readCreemDiscount(value: unknown): HeldDiscount | null | undefined {
  const data = (value ?? {}) as Raw
  if (data.status === 'deleted') return undefined
  const discountId = str(data.id)
  const code = str(data.code)
  const duration = readDuration(data.duration)
  const createdAt = creemTime(data.created_at)
  const reduction = readReduction(data)
  if (!discountId || !code || !duration || createdAt === null || !reduction) return null
  const { before, ...tags } = tagsOf(str(data.external_id), code)
  const cap = num(data.max_redemptions)
  return {
    id: discountId,
    ...tags,
    name: str(data.name) ?? code,
    ...reduction,
    duration,
    months: duration === 'repeating' ? num(data.duration_in_months) : null,
    startsAt: null,
    endsAt: creemTime(data.expiry_date),
    maxRedemptions: cap === null ? null : cap + before,
    perCustomer: null,
    productIds: strs(data.applies_to_products),
    redemptions: (num(data.redeem_count) ?? 0) + before,
    createdAt,
  }
}

/** A discount as Creem takes it, its key and code apart. */
function bodyOf(key: string, terms: DiscountTerms): Raw {
  const [[currency, amountOff] = []] = Object.entries(terms.amountOff ?? {})
  const duration = durationOf(terms)
  return {
    name: terms.name || key,
    ...(terms.percentOff === null ? { type: 'fixed', amount: amountOff, currency: currency?.toUpperCase() } : { type: 'percentage', percentage: terms.percentOff }),
    duration,
    ...(duration === 'repeating' ? { duration_in_months: terms.months } : {}),
    expiry_date: isoDate(terms.endsAt),
    max_redemptions: terms.maxRedemptions,
    applies_to_products: terms.productIds,
  }
}

/** What a write moves of a discount held at Creem: its name, and what only a new discount can have. */
function movesOf(held: HeldDiscount, { id: _id, key, metadata: _tags, ...asked }: DiscountWrite): { terms: DiscountTerms, name: unknown, anew: boolean } {
  const terms: DiscountTerms = { ...held, ...asked }
  const { name, ...changed } = changedFields({ ...bodyOf(key, terms), code: terms.code }, { ...bodyOf(key, held), code: held.code })
  return { terms, name, anew: Object.keys(changed).length > 0 }
}

/** The discounts of the Creem adapter. */
export function creemDiscounts({ call, list }: { call: ProviderCall, list: () => Promise<HeldDiscount[]> }): BillingProvider['discounts'] {
  const remove = async (discountId: string): Promise<void> => {
    await call('discount removal', { method: 'DELETE', path: `discounts/${id(discountId)}/delete` })
  }
  const write = async (body: Raw): Promise<HeldDiscount> => {
    const discount = readCreemDiscount(await call('discount write', { method: 'POST', path: 'discounts', body }))
    if (!discount) throw new ProviderAnswerError('creem', 'discount write')
    return discount
  }
  /** A new discount, `before` redemptions of its cap used already. A date or a cap it has not is not sent. */
  const create = (key: string, terms: DiscountTerms, before: number): Promise<HeldDiscount> => write({
    ...changedFields(bodyOf(key, { ...terms, maxRedemptions: capLeft(key, terms.maxRedemptions, before) }), { expiry_date: null, max_redemptions: null }),
    ...(terms.code === null ? {} : { code: terms.code }),
    external_id: externalIdOf(key, terms.code, before),
  })
  /** A discount in the place of `held`, refused before that is gone where its cap is used up. It goes first only where the new one needs its code. */
  const replace = async (held: HeldDiscount, key: string, terms: DiscountTerms): Promise<HeldDiscount> => {
    capLeft(key, terms.maxRedemptions, held.redemptions)
    const codeStays = terms.code === held.code
    if (codeStays) await remove(held.id)
    const made = await create(key, terms, held.redemptions)
    if (!codeStays) await remove(held.id)
    return made
  }
  return {
    list,
    check: checkCap(movesOf),
    upsert: async (discount) => {
      const { id: discountId, key, metadata: _tags, ...asked } = discount
      if (!discountId) return create(key, { ...NO_TERMS, ...asked }, 0)
      const held = (await list()).find(each => each.id === discountId)
      if (!held) throw new BillingHttpError('creem', 'discount write', 404)
      const { terms, name, anew } = movesOf(held, discount)
      if (anew) return replace(held, key, terms)
      return name === undefined ? held : write({ external_id: externalIdOf(key, held.code, Number(held.metadata[REDEEMED_BEFORE] ?? 0)), name })
    },
    remove,
    missing: ['startsAt', 'perCustomer'],
  }
}
