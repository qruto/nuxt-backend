import type { CatalogInterval } from './catalog.js'

/** One side of a plan change: how often it renews, and what a renewal costs in the subscription's currency, `null` where not known. */
interface PlanSide { interval: CatalogInterval | null | undefined, amount: number | null | undefined }

/**
 * Whether a plan change waits for the end of the period paid for, and why:
 * from a yearly price to a monthly one, or to a cheaper one. The period's
 * credits were granted when it was paid, so such a change made at once
 * would hand back its price while the credits stay spent. Nothing was paid
 * for a trial, so a cheaper plan starts in it at once. `null` for a change
 * made at once, one whose prices can't be compared included.
 */
export function planChangeRule(from: PlanSide, to: PlanSide, trial: boolean): 'paid_year' | 'cheaper' | null {
  if (from.interval === 'year' && to.interval === 'month') return 'paid_year'
  if (trial || from.amount == null || to.amount == null) return null
  return to.amount < from.amount ? 'cheaper' : null
}
