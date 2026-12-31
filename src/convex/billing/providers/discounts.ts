import type { DiscountTerms, DiscountWrite, HeldDiscount } from './objects.js'

// What the discounts of the adapters that hold them as one object each
// share (Stripe, Dodo, Creem).

/** A new discount's terms where a write leaves them out. */
export const NO_TERMS: DiscountTerms = { name: '', code: null, percentOff: null, amountOff: null, duration: 'once', months: null, startsAt: null, endsAt: null, maxRedemptions: null, perCustomer: null, productIds: [] }

/** A duration as Stripe and Creem say it, `null` for any other word. */
export const readDuration = (value: unknown): DiscountTerms['duration'] | null => value === 'once' || value === 'forever' || value === 'repeating' ? value : null

/** How long a discount lasts: a number of months is `repeating`, whatever the write left out. */
export const durationOf = ({ duration, months }: DiscountTerms): DiscountTerms['duration'] => duration === 'once' && months ? 'repeating' : duration

/** The fields of a request that change what the provider holds: `held` is the request that would write it as it is. */
export function changedFields(wanted: Record<string, unknown>, held: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(wanted).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(held[field])))
}

/** Where a discount that took another's place keeps how often that one was redeemed. */
export const REDEEMED_BEFORE = 'redeemed_before'

/** The cap a discount that takes another's place has left, refused where none is. */
export function capLeft(key: string, cap: number | null, redeemed: number): number | null {
  if (cap === null) return null
  if (cap <= redeemed) throw new TypeError(`[nuxt-backend] billing sync: discount '${key}' was redeemed ${redeemed === 1 ? 'once' : `${redeemed} times`}, and its \`maxRedemptions\` is ${cap}: raise the cap, or retire it.`)
  return cap - redeemed
}

/** What a dry run asks of an adapter whose `movesOf` says when a change takes a new discount: whether the cap has any left for it. */
export const checkCap = (movesOf: (held: HeldDiscount, discount: DiscountWrite) => { terms: DiscountTerms, anew: boolean }) => async (held: HeldDiscount | undefined, discount: DiscountWrite): Promise<void> => {
  if (!held) return
  const { terms, anew } = movesOf(held, discount)
  if (anew) capLeft(discount.key, terms.maxRedemptions, held.redemptions)
}

/** A date as an ISO string, `null` for none. */
export const isoDate = (time: number | null): string | null => time === null ? null : new Date(time).toISOString()
