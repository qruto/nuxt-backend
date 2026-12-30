import { describe, expect, it } from 'vitest'
import { featureKeyOf, grantsFeature } from '#hub/catalog'
import { buildPricing, type PricingSources } from '../../src/convex/billing/pricing'

// `getPricing`'s reading of the catalog's products, as a pure function:
// plans grouped from their interval products, and packs compared credit for
// credit.

type Row = Parameters<typeof buildPricing>[0][number]

/** A product of the catalog, a pack unless it has an interval. */
function row(id: string, { amount = 1000, currency = 'usd', credits, ...fields }: Partial<Omit<Row, 'credits'>> & { amount?: number, currency?: string, credits?: { units: number, rollover?: boolean, meter?: string, interval?: 'month' | 'year' } } = {}): Row {
  return {
    id,
    key: id,
    name: id,
    description: null,
    interval: null,
    archived: false,
    trial: null,
    prices: [{ currency, amount }],
    features: [],
    quotas: {},
    credits: credits ? { meter: 'm_credits', rollover: true, ...credits } : null,
    ...fields,
  }
}

const sources = (products: Record<string, string>, extra: Partial<PricingSources> = {}): PricingSources =>
  ({ products, retired: new Set(), hidden: new Set(), meterNames: new Map([['m_credits', 'credits']]), ...extra })

describe('buildPricing', () => {
  it('groups a plan\'s interval products, and works out what the year saves', () => {
    const pricing = buildPricing([
      row('p_month', { name: 'Pro', interval: 'month', amount: 2900, trial: { interval: 'day', count: 14 } }),
      row('p_year', { name: 'Pro', interval: 'year', amount: 29000 }),
    ], sources({ 'pro': 'p_month', 'pro:year': 'p_year' }))
    expect(pricing.plans).toEqual([{
      key: 'pro',
      name: 'Pro',
      description: null,
      retired: false,
      features: [],
      featureKeys: [],
      quotas: {},
      prices: {
        month: { productId: 'p_month', amount: 2900, currency: 'usd', monthly: 2900, trial: { interval: 'day', count: 14 } },
        year: { productId: 'p_year', amount: 29000, currency: 'usd', monthly: 29000 / 12, savings: 16 },
      },
    }])
  })

  it('reads a map from before plans had intervals by each product\'s own billing interval', () => {
    const pricing = buildPricing([
      row('p_pro', { interval: 'month', amount: 900 }),
      row('p_annual', { interval: 'year', amount: 9000 }),
    ], sources({ pro: 'p_pro', annual: 'p_annual' }))
    expect(pricing.plans.map(plan => [plan.key, Object.keys(plan.prices)])).toEqual([['pro', ['month']], ['annual', ['year']]])
    // No monthly price beside it: nothing saved to say.
    expect(pricing.plans[1]!.prices.year).not.toHaveProperty('savings')
  })

  it('marks a plan retired when none of its products sells, and keeps it listed', () => {
    const pricing = buildPricing([
      row('l_month', { interval: 'month', archived: true }),
      row('o_month', { interval: 'month' }),
    ], sources({ legacy: 'l_month', old: 'o_month' }, { retired: new Set(['o_month']) }))
    expect(pricing.plans.map(plan => [plan.key, plan.retired])).toEqual([['legacy', true], ['old', true]])
    // Every price of a retired plan is its subscribers' alone.
    expect(pricing.plans.map(plan => plan.prices.month!.archived)).toEqual([true, true])
  })

  it('marks a live plan\'s archived price, so nothing offers it, and saves nothing against it', () => {
    const pricing = buildPricing([
      row('p_month', { name: 'Pro (old)', interval: 'month', amount: 2900, archived: true }),
      row('p_year', { name: 'Pro', interval: 'year', amount: 29000 }),
    ], sources({ 'pro': 'p_month', 'pro:year': 'p_year' }))
    const [pro] = pricing.plans
    expect(pro).toMatchObject({ key: 'pro', name: 'Pro', retired: false })
    expect(pro!.prices.month).toMatchObject({ productId: 'p_month', archived: true })
    expect(pro!.prices.year).not.toHaveProperty('archived')
    expect(pro!.prices.year).not.toHaveProperty('savings')
  })

  it('names a plan\'s features, and the credits of each price', () => {
    const pricing = buildPricing([
      row('p', { interval: 'month', credits: { units: 500, rollover: false, interval: 'month' }, features: [{ key: 'priority', name: 'Priority support' }] }),
      row('pack', { credits: { units: 100 } }),
    ], sources({ pro: 'p', pack: 'pack' }))
    expect(pricing.plans[0]!.features).toEqual(['Priority support'])
    expect(pricing.plans[0]!.prices.month!.credits).toEqual({ meter: 'credits', units: 500, rollover: false, interval: 'month' })
    expect(pricing.packs[0]!.credits).toEqual({ meter: 'credits', units: 100, rollover: true })
  })

  it('lists the key every price on sale grants a gate by, credits included, as featureKeys', () => {
    const features = (...keys: string[]) => keys.map(key => ({ key, name: key }))
    const pricing = buildPricing([
      row('p_month', { key: 'pro', interval: 'month', features: features('reports', 'plain'), credits: { units: 5 } }),
      row('p_year', { key: 'pro:year', interval: 'year', features: features('reports', 'audit') }),
      // An archived price grants nothing anyone can buy any more.
      row('o_month', { key: 'other', interval: 'month', archived: true, features: features('old') }),
      row('o_year', { key: 'other:year', interval: 'year', features: features('reports') }),
      // A retired plan keeps the keys of all its prices.
      row('l_month', { key: 'legacy', interval: 'month', archived: true, features: features('legacy') }),
    ], sources({ 'pro': 'p_month', 'pro:year': 'p_year', 'other': 'o_month', 'other:year': 'o_year', 'legacy': 'l_month' }))
    expect(pricing.plans.map(plan => [plan.key, plan.featureKeys])).toEqual([
      ['pro', ['reports', 'plain', 'pro-credits', 'audit']],
      ['other', ['reports']],
      ['legacy', ['legacy']],
    ])
  })

  it('lists each plan\'s quotas from the prices on sale, the most any price allows, and never among its features', () => {
    const pricing = buildPricing([
      row('p_month', { key: 'pro', interval: 'month', quotas: { projects: 10 }, features: [{ key: 'reports', name: 'Reports' }] }),
      // The larger limit wins, never the sum.
      row('p_year', { key: 'pro:year', interval: 'year', quotas: { projects: 25, exports: 'unlimited' } }),
      // An archived price allows nothing anyone can buy any more; a retired plan keeps all of its.
      row('o_month', { key: 'other', interval: 'month', archived: true, quotas: { projects: 99 } }),
      row('o_year', { key: 'other:year', interval: 'year', quotas: { projects: 1 } }),
      row('l_month', { key: 'legacy', interval: 'month', archived: true, quotas: { projects: 5 } }),
      row('d_month', { key: 'dropped', interval: 'month' }),
    ], sources({ 'pro': 'p_month', 'pro:year': 'p_year', 'other': 'o_month', 'other:year': 'o_year', 'legacy': 'l_month', 'dropped': 'd_month' }))
    expect(pricing.plans.map(plan => [plan.key, plan.quotas, plan.features])).toEqual([
      ['pro', { projects: 25, exports: 'unlimited' }, ['Reports']],
      ['other', { projects: 1 }, []],
      ['legacy', { projects: 5 }, []],
      ['dropped', {}, []],
    ])
  })

  it('prices the whole table in a currency every product is priced in, never some in one and some in another', () => {
    const priced = (id: string, amounts: Record<string, number>, extra: Partial<Pick<Row, 'interval'>> = {}) => row(id, {
      ...extra,
      prices: Object.entries(amounts).map(([currency, amount]) => ({ currency, amount })),
    })
    // The plan was created in the organization's default currency only; the pack sells in both.
    const rows = [priced('p_studio', { eur: 1200 }, { interval: 'month' }), priced('p_pack', { usd: 1100, eur: 1000 })]
    const pricing = buildPricing(rows, sources({ studio: 'p_studio', credits100: 'p_pack' }, { currencies: ['usd'] }))
    expect(pricing.currencies).toEqual(['eur'])
    expect(pricing.currency).toBe('eur')
    expect(pricing.packs.map(pack => pack.currency)).toEqual(['eur'])
    expect(pricing.plans.flatMap(plan => Object.values(plan.prices).map(price => price!.currency))).toEqual(['eur'])
  })

  it('compares packs credit for credit on one meter and currency, and marks the one cheapest', () => {
    const pricing = buildPricing([
      row('small', { amount: 1000, credits: { units: 100 } }),
      row('big', { amount: 4000, credits: { units: 500 } }),
      row('euro', { amount: 900, currency: 'eur', credits: { units: 100 } }),
    ], sources({ small: 'small', big: 'big', euro: 'euro' }))
    const [small, big, euro] = pricing.packs
    expect(small).toMatchObject({ perCredit: 10, isBestValue: false })
    expect(small).not.toHaveProperty('lessPerCredit')
    expect(big).toMatchObject({ perCredit: 8, lessPerCredit: 20, isBestValue: true })
    // Alone in its currency: compared with nothing.
    expect(euro).toMatchObject({ perCredit: 9, isBestValue: false })
    expect(euro).not.toHaveProperty('lessPerCredit')
  })

  it('carries the unit the catalog names for a meter, beside the meter, and none for a meter without one', () => {
    const pages = { one: 'page', other: 'pages' }
    const pricing = buildPricing([
      row('pages100', { amount: 1000, credits: { units: 100 } }),
      row('other', { amount: 1000, credits: { units: 100, meter: 'm_other' } }),
    ], sources({ pages100: 'pages100', other: 'other' }, { meterNames: new Map([['m_credits', 'pages'], ['m_other', 'other']]), meterUnits: new Map([['pages', pages]]) }))
    expect(pricing.packs[0]!.credits).toEqual({ meter: 'pages', unit: pages, units: 100, rollover: true })
    expect(pricing.packs[1]!.credits).toEqual({ meter: 'other', units: 100, rollover: true })
  })

  it('leaves out of the comparison a pack whose credits lapse, a free one, and one that grants none', () => {
    const pricing = buildPricing([
      row('lapsing', { amount: 500, credits: { units: 100, rollover: false } }),
      row('free', { amount: 0, credits: { units: 100 } }),
      row('none', { amount: 500 }),
      row('a', { amount: 1000, credits: { units: 100 } }),
      row('b', { amount: 2000, credits: { units: 200 } }),
    ], sources({ lapsing: 'lapsing', free: 'free', none: 'none', a: 'a', b: 'b' }))
    for (const pack of pricing.packs.slice(0, 3)) expect(pack).not.toHaveProperty('perCredit')
    // A tie for the cheapest is no best value.
    expect(pricing.packs.slice(3).map(pack => [pack.perCredit, pack.isBestValue])).toEqual([[10, false], [10, false]])
  })

  it('leaves out a hidden product, an archived pack, one the catalog has no row for and one with no price, or two in one currency', () => {
    const pricing = buildPricing([
      row('pack', { credits: { units: 100 } }),
      row('hidden'),
      row('archived', { archived: true }),
      row('unpriced', { prices: [] }),
      row('twice', { prices: [{ currency: 'usd', amount: 100 }, { currency: 'usd', amount: 200 }] }),
    ], sources({ pack: 'pack', hidden: 'hidden', archived: 'archived', unpriced: 'unpriced', twice: 'twice', ghost: 'not_there' }, { hidden: new Set(['hidden']) }))
    expect(pricing.packs.map(pack => pack.key)).toEqual(['pack'])
    expect(pricing.plans).toEqual([])
  })
})

describe('the feature match', () => {
  const managed = { benefitId: 'b_1', metadata: { managedBy: 'nuxt-backend', key: 'reports' } }

  it('knows a benefit by its key, else its benefit id', () => {
    expect(featureKeyOf(managed)).toBe('reports')
    expect(featureKeyOf({ benefitId: 'b_2' })).toBe('b_2')
    expect(featureKeyOf({ benefitId: 'b_3', metadata: { key: '' } })).toBe('b_3')
    expect(featureKeyOf({ benefitId: 'b_4', metadata: { key: 7 } })).toBe('b_4')
  })

  it('matches that one name and nothing else: not the id of a keyed benefit, nor another metadata value', () => {
    expect(grantsFeature(managed, 'reports')).toBe(true)
    expect(grantsFeature(managed, 'b_1')).toBe(false)
    expect(grantsFeature(managed, 'nuxt-backend')).toBe(false)
    expect(grantsFeature({ benefitId: 'b_2' }, 'b_2')).toBe(true)
    expect(grantsFeature({ benefitId: '' }, '')).toBe(false)
  })
})
