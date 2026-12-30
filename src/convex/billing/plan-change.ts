import { addMonths, type CatalogInterval } from './catalog.js'

// When a plan change waits for the end of the period already paid for: the
// one rule the server switches by and the app's confirmation speaks from.

/**
 * Why a plan change waits: `'paid_year'` for a yearly price left for a
 * monthly one, `'cheaper'` for a price that charges less than the
 * subscription does now, `'unknown_price'` where what it charges now can't
 * be told.
 */
export type PlanChangeRule = 'paid_year' | 'cheaper' | 'unknown_price'

/** What a price charges, and how often. */
export interface ChargedPrice {
  interval?: CatalogInterval | null
  /** In the currency's smallest unit; unknown without one. */
  amount?: number | null
  currency?: string | null
}

/**
 * The rule that makes a change from one price to another wait, `null` for
 * one made at once. The period's credits were granted when it was paid:
 * a cheaper price taken at once would hand back part of the money while
 * those credits stay spent. The same could happen where the price paid is
 * unknown (a plan the catalog doesn't name, billed in a currency it doesn't
 * price), so that waits too. In a trial nothing was paid, so a cheaper
 * price does not wait there. Without a price to move to, or in two
 * currencies, nothing is compared.
 */
export function planChangeRule(from: ChargedPrice, to: ChargedPrice, options: { trial: boolean }): PlanChangeRule | null {
  if (from.interval === 'year' && to.interval === 'month') return 'paid_year'
  if (options.trial) return null
  if (to.amount == null) return null
  if (from.amount == null) return 'unknown_price'
  if (!from.currency || from.currency.toLowerCase() !== to.currency?.toLowerCase()) return null
  return to.amount < from.amount ? 'cheaper' : null
}

/**
 * Whether the trial a price grants, counted from a subscription's start,
 * still runs at `now`: a switch to it during a trial then carries the
 * trial over, else it ends it. One whose start is not known runs.
 */
export function trialRunsAt(trial: { interval: string, count: number } | null | undefined, start: number | null, now: number): boolean {
  if (!trial) return false
  if (start === null) return true
  const count = Math.max(trial.count, 1)
  const day = 24 * 60 * 60 * 1000
  switch (trial.interval) {
    case 'day': return start + count * day > now
    case 'week': return start + count * 7 * day > now
    case 'month': return addMonths(start, count) > now
    case 'year': return addMonths(start, count * 12) > now
    default: return false
  }
}
