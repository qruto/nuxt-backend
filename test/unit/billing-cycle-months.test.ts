import { describe, expect, test } from 'vitest'
import { monthOfPeriod } from '../../src/convex/billing/ledger-cycle'
import recorded from '../fixtures/billing/dodo/subscriptions.json'

// The months of a yearly plan's period the credit cycle grants, one at a
// time: each run grants the month `now` falls in and wakes again at its end.

/** Every month the cycle grants over a period, waking at each month's end from its start. */
function monthsOf(periodStart: number, periodEnd: number) {
  const months: Array<{ start: number, end: number }> = []
  for (let at = periodStart, month = monthOfPeriod(periodStart, periodEnd, at); month; month = monthOfPeriod(periodStart, periodEnd, at)) {
    months.push(month)
    at = month.end
  }
  return months
}

describe('a yearly period\'s months', () => {
  test('are twelve on Dodo, whose next billing date lands seconds after the anniversary', () => {
    // A yearly subscription as the Dodo sandbox answered it: `next_billing_date` 2.5 s past a year from `previous_billing_date`.
    const yearly = recorded.read.find(row => row.payment_frequency_interval === 'Year' && Date.parse(row.next_billing_date) > Date.parse(row.previous_billing_date) + 365 * 86_400_000)!
    const start = Date.parse(yearly.previous_billing_date)
    const end = Date.parse(yearly.next_billing_date)
    expect(end - Date.UTC(2027, 11, 5, 23, 11, 31, 50)).toBeGreaterThan(0)
    const months = monthsOf(start, end)
    expect(months).toHaveLength(12)
    // The tail is the twelfth month's: it ends with the period, and the instant before the end is in it.
    expect(months[11]!.end).toBe(end)
    expect(monthOfPeriod(start, end, end - 1)).toEqual(months[11])
  })

  test('are twelve whatever day the period starts, its last cut at the period\'s end', () => {
    const start = Date.UTC(2027, 0, 31, 12)
    const end = Date.UTC(2028, 0, 31, 12)
    const months = monthsOf(start, end)
    expect(months).toHaveLength(12)
    expect(months[1]).toEqual({ start: Date.UTC(2027, 1, 28, 12), end: Date.UTC(2027, 2, 31, 12) })
    // A period that ends a day or more past its last month keeps that stretch as a month of its own.
    expect(monthsOf(start, end + 86_400_000)).toHaveLength(13)
  })
})
