import { describe, expect, it } from 'vitest'
import { getBackendError } from '#hub/errors'
import { planOfProduct, productOfItem, subscriptionOf, type CatalogItem, type HeldSubscription } from '../../src/convex/billing/catalog-keys'
import type { BillingCatalogIds } from '#hub/billing-records'

/**
 * The catalog's keys and a provider's product ids, both ways: what the
 * public billing functions take and answer is a key, what the provider is
 * asked is an id. A free plan, a plan sold monthly and yearly, one sold
 * yearly only, a pack, and a yearly price the catalog no longer sells.
 */
const ids: BillingCatalogIds = {
  products: { 'free': 'local:plan:free', 'pro': 'prod_pro', 'pro:year': 'prod_pro_year', 'annual:year': 'prod_annual_year', 'credits100': 'prod_credits' },
  plans: {
    free: { month: 'local:plan:free' },
    pro: { month: 'prod_pro', year: 'prod_pro_year' },
    annual: { year: 'prod_annual_year' },
  },
  packs: ['credits100'],
  superseded: { prod_pro_year_2025: 'pro:year', prod_pro_2024: 'pro', prod_old_pack: 'credits100' },
  free: 'free',
}

/** The refusal `productOfItem` throws for `item`: its code and the field it names. */
function refusal(item: CatalogItem, catalog: BillingCatalogIds | undefined = ids) {
  try {
    productOfItem(catalog, item)
  }
  catch (error) {
    const refused = getBackendError(error)
    return { code: refused?.code, field: (refused?.data as { field?: string } | undefined)?.field }
  }
  throw new Error(`sold ${JSON.stringify(item)}`)
}

describe('planOfProduct', () => {
  it('names the plan and interval a product prices', () => {
    expect(planOfProduct(ids, 'prod_pro')).toEqual({ plan: 'pro', interval: 'month' })
    expect(planOfProduct(ids, 'prod_pro_year')).toEqual({ plan: 'pro', interval: 'year' })
    expect(planOfProduct(ids, 'prod_annual_year')).toEqual({ plan: 'annual', interval: 'year' })
    expect(planOfProduct(ids, 'local:plan:free')).toEqual({ plan: 'free', interval: 'month' })
  })

  it('keeps the key a superseded price sold, a month when the key names none', () => {
    expect(planOfProduct(ids, 'prod_pro_year_2025')).toEqual({ plan: 'pro', interval: 'year' })
    expect(planOfProduct(ids, 'prod_pro_2024')).toEqual({ plan: 'pro', interval: 'month' })
  })

  it('names no plan for a pack, a superseded pack, a product it never sold, or no catalog', () => {
    expect(planOfProduct(ids, 'prod_credits')).toBeNull()
    expect(planOfProduct(ids, 'prod_old_pack')).toBeNull()
    expect(planOfProduct(ids, 'prod_elsewhere')).toBeNull()
    expect(planOfProduct(undefined, 'prod_pro')).toBeNull()
  })
})

describe('productOfItem', () => {
  it('sells a plan at the interval named', () => {
    expect(productOfItem(ids, { plan: 'pro', interval: 'year' })).toBe('prod_pro_year')
    expect(productOfItem(ids, { plan: 'pro', interval: 'month' })).toBe('prod_pro')
  })

  it('sells a plan monthly when no interval is named, else at its only price', () => {
    expect(productOfItem(ids, { plan: 'pro' })).toBe('prod_pro')
    expect(productOfItem(ids, { plan: 'annual' })).toBe('prod_annual_year')
  })

  it('sells a pack by its key', () => {
    expect(productOfItem(ids, { pack: 'credits100' })).toBe('prod_credits')
  })

  it('refuses a plan the catalog does not sell, the free plan, or none at all, on `plan`', () => {
    expect(refusal({ plan: 'elsewhere' })).toEqual({ code: 'invalid_input', field: 'plan' })
    expect(refusal({ plan: 'free' })).toEqual({ code: 'invalid_input', field: 'plan' })
    expect(refusal({})).toEqual({ code: 'invalid_input', field: 'plan' })
    // A pack's key is no plan.
    expect(refusal({ plan: 'credits100' })).toEqual({ code: 'invalid_input', field: 'plan' })
  })

  it('refuses an interval the plan has no price at, on `interval`', () => {
    expect(refusal({ plan: 'annual', interval: 'month' })).toEqual({ code: 'invalid_input', field: 'interval' })
    // A plan with no price at all sells at none.
    expect(refusal({ plan: 'draft' }, { products: ids.products, plans: { draft: {} } })).toEqual({ code: 'invalid_input', field: 'interval' })
  })

  it('refuses a pack the catalog does not sell, a plan\'s key as a pack, or a pack with a plan, on `pack`', () => {
    expect(refusal({ pack: 'credits999' })).toEqual({ code: 'invalid_input', field: 'pack' })
    expect(refusal({ pack: 'pro' })).toEqual({ code: 'invalid_input', field: 'pack' })
    expect(refusal({ pack: 'credits100', plan: 'pro' })).toEqual({ code: 'invalid_input', field: 'pack' })
    expect(refusal({ pack: 'credits100' }, { products: ids.products })).toEqual({ code: 'invalid_input', field: 'pack' })
  })

  it('answers `not_ready` when there is no catalog at all: the app sells nothing yet', () => {
    expect(refusal({ plan: 'pro' }, {})).toEqual({ code: 'not_ready', field: undefined })
    expect(refusal({ pack: 'credits100' }, { plans: ids.plans, packs: ids.packs })).toEqual({ code: 'not_ready', field: undefined })
  })
})

describe('subscriptionOf', () => {
  const row: HeldSubscription = {
    id: 'sub_1',
    productId: 'prod_pro_year',
    status: 'active',
    cancelAtPeriodEnd: true,
    createdAt: Date.parse('2026-01-01T00:00:00.000Z'),
    currentPeriodStart: Date.parse('2026-02-01T00:00:00.000Z'),
    currentPeriodEnd: Date.parse('2027-02-01T00:00:00.000Z'),
    trialEnd: Date.parse('2026-01-15T00:00:00.000Z'),
    endedAt: null,
    amount: 29000,
    currency: 'usd',
    pendingChange: { productId: 'prod_pro', appliesAt: Date.parse('2027-02-01T00:00:00.000Z') },
    resumesAt: Date.parse('2026-06-01T00:00:00.000Z'),
  }

  it('reads a held subscription in catalog keys, its times as the records keep them', () => {
    expect(subscriptionOf(ids, row)).toStrictEqual({
      id: 'sub_1',
      plan: 'pro',
      interval: 'year',
      status: 'active',
      cancelAtPeriodEnd: true,
      startedAt: Date.parse('2026-01-01T00:00:00.000Z'),
      currentPeriodStart: Date.parse('2026-02-01T00:00:00.000Z'),
      currentPeriodEnd: Date.parse('2027-02-01T00:00:00.000Z'),
      trialEnd: Date.parse('2026-01-15T00:00:00.000Z'),
      endedAt: null,
      resumesAt: Date.parse('2026-06-01T00:00:00.000Z'),
      amount: 29000,
      currency: 'usd',
      pendingChange: { plan: 'pro', interval: 'month', appliesAt: Date.parse('2027-02-01T00:00:00.000Z') },
    })
  })

  it('keeps the records\' status, ended included', () => {
    expect(subscriptionOf(ids, { ...row, status: 'ended', endedAt: Date.parse('2026-03-01T00:00:00.000Z') })).toMatchObject({ status: 'ended', endedAt: Date.parse('2026-03-01T00:00:00.000Z') })
    for (const status of ['trialing', 'past_due', 'paused', 'incomplete'] as const) {
      expect(subscriptionOf(ids, { ...row, status }).status).toBe(status)
    }
  })

  it('reads nothing scheduled as null', () => {
    const unscheduled = { ...row, pendingChange: null, resumesAt: null }
    expect(subscriptionOf(ids, unscheduled)).toMatchObject({ pendingChange: null, resumesAt: null })
    expect(subscriptionOf(ids, { ...unscheduled, currentPeriodEnd: null, trialEnd: null })).toMatchObject({ pendingChange: null, currentPeriodEnd: null, trialEnd: null })
  })

  it('marks the free plan, with no interval to bill at', () => {
    const free = subscriptionOf(ids, { ...row, productId: 'local:plan:free', pendingChange: null, free: true })
    expect(free).toMatchObject({ plan: 'free', interval: null, free: true })
  })

  it('reads a plan pass as its plan, the pass joined on, billed at no interval and started when gifted', () => {
    const pass = { plan: 'pro', months: 3, startedAt: Date.parse('2026-05-01T00:00:00.000Z'), endsAt: Date.parse('2026-08-01T00:00:00.000Z') }
    // The pass rides on the plan's monthly product, created long before the gift.
    const held = subscriptionOf(ids, { ...row, id: 'pass:gift_1', productId: 'prod_pro', pendingChange: null, pass })
    expect(held).toMatchObject({ id: 'pass:gift_1', plan: 'pro', interval: null, startedAt: pass.startedAt, pass })
    expect(held).not.toHaveProperty('free')
  })

  it('reads a product the catalog does not name as its id, or as the pass\'s plan', () => {
    expect(subscriptionOf(ids, { ...row, productId: 'prod_elsewhere', pendingChange: { productId: 'prod_gone', appliesAt: Date.parse('2027-02-01T00:00:00.000Z') } }))
      .toMatchObject({ plan: 'prod_elsewhere', interval: null, pendingChange: { plan: 'prod_gone', interval: null } })
    expect(subscriptionOf(ids, { ...row, productId: 'prod_elsewhere', pendingChange: null, pass: { plan: 'pro', startedAt: 1, endsAt: 2, trial: true } }))
      .toMatchObject({ plan: 'pro', interval: null })
  })

  it('keeps the key of a price the catalog no longer sells', () => {
    expect(subscriptionOf(ids, { ...row, productId: 'prod_pro_year_2025', pendingChange: null })).toMatchObject({ plan: 'pro', interval: 'year' })
  })
})
