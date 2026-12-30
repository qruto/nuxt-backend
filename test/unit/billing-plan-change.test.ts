import { describe, expect, it } from 'vitest'
import { planChangeRule, trialRunsAt } from '#hub/plan-change'

// When a plan change waits for the period paid for: the rule the server
// switches by and the confirmation speaks from.

const paid = { trial: false }
const usd = (amount: number | null, interval: 'month' | 'year' = 'month') => ({ amount, currency: 'usd', interval })

describe('planChangeRule', () => {
  it('waits for a cheaper price, and for a monthly one after a yearly one', () => {
    expect(planChangeRule(usd(2900), usd(900), paid)).toBe('cheaper')
    expect(planChangeRule(usd(29000, 'year'), usd(9000, 'year'), paid)).toBe('cheaper')
    expect(planChangeRule(usd(9000, 'year'), usd(2900), paid)).toBe('paid_year')
  })

  it('goes at once for a dearer or an equal price, or a yearly one that charges more now', () => {
    expect(planChangeRule(usd(900), usd(2900), paid)).toBeNull()
    expect(planChangeRule(usd(900), usd(900), paid)).toBeNull()
    expect(planChangeRule(usd(2900), usd(9000, 'year'), paid)).toBeNull()
  })

  // Dodo's sandbox, 2026-12-29: a plan out of the catalog, billed in euros, went to a cheaper one at once.
  it('waits where what the subscription charges now is unknown, but in a trial', () => {
    expect(planChangeRule(usd(null), usd(900), paid)).toBe('unknown_price')
    expect(planChangeRule({}, usd(9000, 'year'), paid)).toBe('unknown_price')
    expect(planChangeRule(usd(null), usd(900), { trial: true })).toBeNull()
  })

  it('compares with no price to move to, and with none in another currency, never', () => {
    expect(planChangeRule(usd(2900), { interval: 'month' }, paid)).toBeNull()
    expect(planChangeRule(usd(2900), { ...usd(900), currency: 'eur' }, paid)).toBeNull()
    expect(planChangeRule({ ...usd(2900), currency: 'USD' }, usd(900), paid)).toBe('cheaper')
  })

  it('takes a cheaper price at once in a trial, a paid year still waiting', () => {
    expect(planChangeRule(usd(2900), usd(900), { trial: true })).toBeNull()
    expect(planChangeRule(usd(9000, 'year'), usd(900), { trial: true })).toBe('paid_year')
  })
})

describe('trialRunsAt', () => {
  const start = Date.UTC(2026, 0, 31)
  const at = (month: number, day: number, year = 2026) => Date.UTC(year, month - 1, day)

  it.each([
    { trial: { interval: 'day', count: 3 }, end: at(2, 3) },
    { trial: { interval: 'week', count: 2 }, end: at(2, 14) },
    // A calendar month, as the provider counts it: the last day of a shorter one.
    { trial: { interval: 'month', count: 1 }, end: at(2, 28) },
    { trial: { interval: 'year', count: 1 }, end: at(1, 31, 2027) },
    // A count of none still gives one.
    { trial: { interval: 'day', count: 0 }, end: at(2, 1) },
  ])('counts $trial.count $trial.interval from the start, and is over at its end', ({ trial, end }) => {
    expect(trialRunsAt(trial, start, end - 1)).toBe(true)
    expect(trialRunsAt(trial, start, end)).toBe(false)
  })

  it('runs with no known start, and never for a price without a trial or in a unit no trial has', () => {
    expect(trialRunsAt({ interval: 'day', count: 1 }, null, start)).toBe(true)
    expect(trialRunsAt(null, null, start)).toBe(false)
    expect(trialRunsAt(undefined, start, start)).toBe(false)
    expect(trialRunsAt({ interval: 'fortnight', count: 1 }, start, start)).toBe(false)
  })
})
