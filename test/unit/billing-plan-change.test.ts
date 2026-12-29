import { describe, expect, it } from 'vitest'
import { planChangeRule } from '#hub/plan-change'

// When a plan change waits for the period paid for: the rule the server
// switches by and the confirmation speaks from.

const paid = { trial: false, scheduledChanges: true }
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

  it('compares no unknown amount, and none in another currency', () => {
    expect(planChangeRule(usd(null), usd(900), paid)).toBeNull()
    expect(planChangeRule(usd(2900), { interval: 'month' }, paid)).toBeNull()
    expect(planChangeRule(usd(2900), { ...usd(900), currency: 'eur' }, paid)).toBeNull()
    expect(planChangeRule({ ...usd(2900), currency: 'USD' }, usd(900), paid)).toBe('cheaper')
  })

  it('takes a cheaper price at once in a trial and where no change can be scheduled, a paid year still waiting', () => {
    for (const options of [{ ...paid, trial: true }, { ...paid, scheduledChanges: false }]) {
      expect(planChangeRule(usd(2900), usd(900), options)).toBeNull()
      expect(planChangeRule(usd(9000, 'year'), usd(900), options)).toBe('paid_year')
    }
  })
})
