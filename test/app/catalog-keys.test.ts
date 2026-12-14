import { describe, expect, it } from 'vitest'
import { catalogItemOf, productOfPlan, productsOf } from '../../src/runtime/billing/utils/catalog-keys'
import { packRead, planRead, priceRead, pricingRead } from '../helpers/billing-reads'

// The client still speaks provider product ids while the billing functions
// take catalog keys: these translate one into the other through the catalog
// read (`getPricing`), which names each price's product.

const PRICING = pricingRead(
  [
    planRead('starter', { month: 'prod_starter' }),
    planRead('pro', { month: 'prod_pro', year: 'prod_pro_year' }),
    planRead('annual', { year: 'prod_annual' }),
  ],
  [packRead('credits100', 'prod_credits100')],
)

describe('catalogItemOf', () => {
  it('names a plan at the interval its product is priced in', () => {
    expect(catalogItemOf(PRICING, 'prod_pro')).toEqual({ plan: 'pro', interval: 'month' })
    expect(catalogItemOf(PRICING, 'prod_pro_year')).toEqual({ plan: 'pro', interval: 'year' })
    expect(catalogItemOf(PRICING, 'prod_annual')).toEqual({ plan: 'annual', interval: 'year' })
  })

  it('names a credit pack by its key', () => {
    expect(catalogItemOf(PRICING, 'prod_credits100')).toEqual({ pack: 'credits100' })
  })

  it('knows no product the catalog does not list, nor any before the catalog is read', () => {
    expect(catalogItemOf(PRICING, 'prod_elsewhere')).toBeNull()
    expect(catalogItemOf(undefined, 'prod_pro')).toBeNull()
    expect(catalogItemOf(null, 'prod_pro')).toBeNull()
  })
})

describe('productOfPlan', () => {
  it('finds the product of a plan\'s price at an interval', () => {
    expect(productOfPlan(PRICING, 'pro', 'month')).toBe('prod_pro')
    expect(productOfPlan(PRICING, 'pro', 'year')).toBe('prod_pro_year')
  })

  it('takes the monthly price when no interval is named, else the plan\'s only one', () => {
    expect(productOfPlan(PRICING, 'pro', null)).toBe('prod_pro')
    expect(productOfPlan(PRICING, 'annual', null)).toBe('prod_annual')
  })

  it('finds nothing for a price, a plan or a catalog that is not there', () => {
    expect(productOfPlan(PRICING, 'starter', 'year')).toBeUndefined()
    expect(productOfPlan(PRICING, 'team', 'month')).toBeUndefined()
    expect(productOfPlan(undefined, 'pro', 'month')).toBeUndefined()
  })
})

describe('productsOf', () => {
  it('keys a monthly price by its plan, any other by `<plan>:<interval>`, and a pack by its own key', () => {
    const products = productsOf(PRICING)
    expect(Object.keys(products).sort()).toEqual(['annual:year', 'credits100', 'pro', 'pro:year', 'starter'])
    expect(products.pro).toMatchObject({ id: 'prod_pro', recurringInterval: 'month', isRecurring: true })
    expect(products['pro:year']).toMatchObject({ id: 'prod_pro_year', recurringInterval: 'year', isRecurring: true })
    expect(products.credits100).toMatchObject({ id: 'prod_credits100', recurringInterval: null, isRecurring: false })
  })

  it('carries a price\'s trial as the product\'s', () => {
    const trialing = pricingRead([planRead('pro', { month: priceRead('prod_pro', { trial: { interval: 'day', count: 14 } }) })])
    const plain = productsOf(PRICING).pro!
    expect(productsOf(trialing).pro).toMatchObject({ trialInterval: 'day', trialIntervalCount: 14 })
    expect(plain).not.toHaveProperty('trialInterval')
  })
})
