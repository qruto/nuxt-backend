import { describe, expect, test } from 'vitest'
import type { BillingCatalog } from '#hub/catalog'
import { adapterCatalogIds, adapterFailure, adapterOf, catalogProductOf, catalogProductRows, localPlanProductId } from '../../src/convex/billing/adapter'
import { ProviderHttpError, ProviderUnsupportedError } from '../../src/convex/billing/providers/types'
import { consentFromMetadata, consentMetadata, recordDigitalContentConsent } from '../../src/convex/billing/providers/consent'
import { getBackendError } from '#hub/errors'

// The adapters' pure parts (adapter.ts): the id map and the product rows
// they derive from the catalog definition, what a product id sells, and
// the refusals at the package boundary. The end-to-end flows run in
// test/convex-component/commerce-suite.ts, on Dodo and Creem.

const CATALOG: BillingCatalog = {
  currency: 'usd',
  meters: { credits: {}, renders: { aggregation: 'count' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20, once: true } },
    pro: { name: 'Pro', prices: { usd: { month: 1200, year: 12000 }, eur: { month: 1100 } }, credits: { meter: 'credits', units: 400 }, features: ['priority'], quotas: { projects: 'unlimited' }, trial: { interval: 'day', count: 7 } },
    team: { name: 'Team', prices: { month: 4900, year: 49000 }, credits: { meter: 'credits', units: 1000, rollover: true }, meterCycle: 'month' },
    legacy: { name: 'Legacy', prices: { month: 900 }, retired: true },
  },
  packs: { credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } } },
  features: { priority: { description: 'Priority queue' } },
  quotas: { projects: { description: 'Projects' } },
}

const IDS = { 'pro': 'price_pro', 'pro:year': 'price_pro_y', 'team:year': 'price_team_y', 'legacy': 'price_legacy', 'credits100': 'price_pack' }

describe('the id map adapter mode derives from the catalog', () => {
  const ids = adapterCatalogIds(CATALOG, IDS)

  test('names each product the app gave an id, the free plan a local one, and nothing it gave none', () => {
    expect(ids.products).toEqual({ ...IDS, free: localPlanProductId('free') })
    expect(ids.plans).toEqual({ free: { month: 'local:plan:free' }, pro: { month: 'price_pro', year: 'price_pro_y' }, team: { year: 'price_team_y' }, legacy: { month: 'price_legacy' } })
    expect(ids).toMatchObject({ free: 'free', packs: ['credits100'], retired: ['legacy'], welcome: { meter: 'credits', units: 20 }, quotas: { projects: 'Projects' }, currency: 'usd' })
  })

  test('keys each meter by its catalog key, a count meter with no property', () => {
    expect(ids.meters).toEqual({ credits: { meterId: 'credits', eventName: 'credits', property: 'amount' }, renders: { meterId: 'renders', eventName: 'renders' } })
  })

  test('leaves out the currency and the welcome credits of a catalog without them', () => {
    const plain = adapterCatalogIds({ plans: { pro: { name: 'Pro', prices: { month: 100 } } } }, { pro: 'p' })
    expect(plain).toEqual({ products: { pro: 'p' }, plans: { pro: { month: 'p' } }, meters: {} })
  })
})

describe('the product rows adapter mode writes for pricing, features and quotas', () => {
  const ids = adapterCatalogIds(CATALOG, IDS)
  const rows = catalogProductRows(CATALOG, ids)
  const row = (id: string) => rows.find(entry => entry.id === id)!

  test('prices a plan in every currency the catalog names at its interval, with its trial', () => {
    expect(row('price_pro').prices.map(price => [price.priceCurrency, price.priceAmount])).toEqual([['usd', 1200], ['eur', 1100]])
    expect(row('price_pro_y').prices.map(price => [price.priceCurrency, price.priceAmount])).toEqual([['usd', 12000]])
    expect(row('price_pro')).toMatchObject({ isRecurring: true, recurringInterval: 'month', trialInterval: 'day', trialIntervalCount: 7, isArchived: false })
    expect(row('price_legacy').isArchived).toBe(true)
  })

  test('grants a plan its features, its quotas and its credits per cycle, a year\'s on the yearly price', () => {
    const benefits = row('price_pro').benefits
    expect(benefits.map(benefit => benefit.metadata)).toEqual([{ key: 'priority' }, { key: 'pro-quotas', quota_projects: 'unlimited' }, { key: 'pro-credits' }])
    expect(benefits[2]!.properties).toEqual({ units: 400, rollover: false, meterId: 'credits' })
    expect(row('price_pro_y').benefits[2]!.properties).toEqual({ units: 4800, rollover: false, meterId: 'credits' })
    // On a monthly meter cycle a yearly price grants a month's at a time.
    expect(row('price_team_y').benefits[0]!.properties).toEqual({ units: 1000, rollover: true, meterId: 'credits' })
  })

  test('makes the free plan free and grants its welcome credits no benefit, and a pack its credits once, kept', () => {
    expect(row('local:plan:free')).toMatchObject({ isRecurring: true, prices: [{ amountType: 'free', priceAmount: 0 }], benefits: [], trialInterval: null })
    expect(row('price_pack')).toMatchObject({ isRecurring: false, recurringInterval: null, prices: [{ type: 'one_time', priceAmount: 500 }] })
    expect(row('price_pack').benefits[0]!.properties).toEqual({ units: 100, rollover: true, meterId: 'credits' })
  })

  test('reads back what a product id sells', () => {
    expect(catalogProductOf(CATALOG, ids, 'price_pro_y')).toMatchObject({ kind: 'plan', key: 'pro', interval: 'year' })
    expect(catalogProductOf(CATALOG, ids, 'price_pack')).toEqual({ kind: 'pack', key: 'credits100' })
    expect(catalogProductOf(CATALOG, ids, 'price_other')).toBeNull()
    expect(catalogProductOf(CATALOG, ids, null)).toBeNull()
  })
})

describe('an adapter at the package boundary', () => {
  test('refuses a call the provider has no API for with its hint, a refused request as worth a retry', () => {
    const unsupported = getBackendError(adapterFailure(new ProviderUnsupportedError('creem', 'refund an order', 'refund it in the dashboard.'), 'refund'))
    expect(unsupported).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'provider_unsupported' } })
    expect(getBackendError(adapterFailure(new ProviderHttpError('stripe', 'checkout', 500), 'checkout'))?.data).toMatchObject({ reason: 'provider_refused' })
    const own = new Error('own')
    expect(adapterFailure(own, 'x')).toBe(own)
    expect(adapterFailure('text', 'x').message).toBe('text')
  })

  test('needs the catalog on an adapter provider, and is off on Polar', () => {
    expect(adapterOf({}, undefined, 'sandbox', 'k')).toBeNull()
    expect(adapterOf({}, 'polar', 'sandbox', 'k')).toBeNull()
    expect(() => adapterOf({}, 'stripe', 'sandbox', 'k')).toThrow(/pass `billing: \{ catalog, products \}`/)
    // No ids for the environment billed: nothing is for sale, and the adapter still builds.
    expect(adapterOf({ catalog: CATALOG, products: { sandbox: { stripe: { products: IDS, meters: {} } } } }, 'stripe', 'production', 'k')!.ids.products?.pro).toBeUndefined()
    const adapter = adapterOf({ catalog: CATALOG, products: { production: { creem: { products: IDS, meters: {} } } } }, 'creem', 'production', 'k')!
    expect(adapter.ids.products?.pro).toBe('price_pro')
    expect(adapter.client().name).toBe('creem')
    expect(adapter.client()).toBe(adapter.client())
  })

  test('reads the ids of the provider it sells with, never another\'s: one deployment may switch BILLING_PROVIDER (review of A3b1)', () => {
    const products = { sandbox: { polar: { products: { pro: '7e57bd5d-52dc-47c6-9521-1de92771493c' }, meters: {} }, dodo: { products: { pro: 'pdt_pro' }, meters: {} } } }
    expect(adapterOf({ catalog: CATALOG, products }, 'dodo', 'sandbox', 'k')!.ids.products?.pro).toBe('pdt_pro')
    // No Creem ids yet: nothing sells on Creem, rather than Dodo's or Polar's ids going to Creem's checkout.
    expect(adapterOf({ catalog: CATALOG, products }, 'creem', 'sandbox', 'k')!.ids.products?.pro).toBeUndefined()
  })
})

describe('the EU digital-content consent', () => {
  test('refuses anything but an explicit tick, and round-trips through metadata within every provider\'s limits', async () => {
    await expect(recordDigitalContentConsent({ accepted: 'true' })).rejects.toThrow(/withdrawal/)
    await expect(recordDigitalContentConsent({ accepted: undefined })).rejects.toThrow(/withdrawal/)
    await expect(recordDigitalContentConsent({ accepted: 1 })).rejects.toThrow(/withdrawal/)
    const consent = await recordDigitalContentConsent({ accepted: true, now: Date.UTC(2027, 0, 1) })
    expect(consent.textHash).toMatch(/^[0-9a-f]{64}$/)
    const metadata = consentMetadata(consent)
    // Stripe's limits, the tightest of the four: a key of 40 characters, a value of 500.
    for (const [key, value] of Object.entries(metadata)) {
      expect(key.length).toBeLessThanOrEqual(40)
      expect(value.length).toBeLessThanOrEqual(500)
    }
    expect(consentFromMetadata(metadata)).toEqual(consent)
    expect(consentFromMetadata({})).toBeNull()
    expect(consentFromMetadata({ ...metadata, [Object.keys(metadata)[0]!]: 'not a date' })).toBeNull()
  })
})
