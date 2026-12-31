import { describe, expect, test } from 'vitest'
import type { Catalog } from '#hub/catalog'
import { adapterCatalogIds, adapterFailure, adapterOf, applyLifecycleChange, benefitsOf, catalogProductOf, catalogProductRows, localPlanProductId } from '../../src/convex/billing/adapter'
import type { BillingProvider } from '../../src/convex/billing/providers/provider'
import type { ProviderSubscription } from '../../src/convex/billing/providers/records'
import { BillingHttpError, BillingUnsupportedError } from '../../src/convex/billing/providers/types'
import { consentMetadata, consentOfOrder, DIGITAL_CONSENT, DIGITAL_CONTENT_CONSENT, PLAN_CONSENT } from '../../src/convex/billing/consent'
import { getBackendError } from '#hub/errors'

// The adapters' pure parts (adapter.ts): the id map and the product rows
// they derive from the catalog definition, what a product id sells, and
// the refusals at the package boundary. The end-to-end flows run in
// test/convex-component/commerce-suite.ts, on Dodo and Creem.

const CATALOG: Catalog = {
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
    expect(row('price_pro').prices).toEqual([{ currency: 'usd', amount: 1200 }, { currency: 'eur', amount: 1100 }])
    expect(row('price_pro_y').prices).toEqual([{ currency: 'usd', amount: 12000 }])
    expect(row('price_pro')).toMatchObject({ key: 'pro', interval: 'month', trial: { interval: 'day', count: 7 }, archived: false })
    expect(row('price_legacy').archived).toBe(true)
  })

  test('grants a plan its features, its quotas and its credits per cycle, a year\'s on the yearly price', () => {
    expect(row('price_pro')).toMatchObject({ features: [{ key: 'priority', name: 'Priority queue' }], quotas: { projects: 'unlimited' } })
    expect(benefitsOf(row('price_pro')).map(benefit => benefit.metadata)).toEqual([{ key: 'priority' }, { key: 'pro-quotas', quota_projects: 'unlimited' }, { key: 'pro-credits' }])
    expect(row('price_pro').credits).toEqual({ meter: 'credits', units: 400, rollover: false, interval: 'month' })
    expect(row('price_pro_y').credits).toEqual({ meter: 'credits', units: 4800, rollover: false, interval: 'year' })
    // On a monthly meter cycle a yearly price grants a month's at a time.
    expect(row('price_team_y').credits).toEqual({ meter: 'credits', units: 1000, rollover: true, interval: 'month' })
  })

  test('makes the free plan free and counts its welcome credits as none of its own, and a pack its credits once, kept', () => {
    expect(row('local:plan:free')).toMatchObject({ interval: 'month', prices: [{ currency: 'usd', amount: 0 }], features: [], quotas: {}, credits: null, trial: null })
    expect(row('price_pack')).toMatchObject({ interval: null, prices: [{ currency: 'usd', amount: 500 }] })
    expect(row('price_pack').credits).toEqual({ meter: 'credits', units: 100, rollover: true })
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
    const unsupported = getBackendError(adapterFailure(new BillingUnsupportedError('creem', 'refund an order', 'refund it in the dashboard.'), 'refund'))
    expect(unsupported).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'provider_unsupported' } })
    expect(getBackendError(adapterFailure(new BillingHttpError('stripe', 'checkout', 500), 'checkout'))?.data).toMatchObject({ reason: 'provider_refused' })
    const own = new Error('own')
    expect(adapterFailure(own, 'x')).toBe(own)
    expect(adapterFailure('text', 'x').message).toBe('text')
  })

  test('says a refund the provider turned down was declined, with why, and leaves the other failures to a retry', () => {
    const declined = (status: number, code?: string, operation = 'refund') => adapterFailure(new BillingHttpError('creem', operation, status, code), operation)
    const reasonOf = (error: Error) => (getBackendError(error)?.data as { reason?: string }).reason
    expect(declined(400, 'insufficient_balance').message).toContain('creem declined the refund (insufficient_balance): Creem pays a refund from your store\'s balance')
    // A balance too low is the administrator's to read about, and never the buyer's who cancels a gift.
    for (const code of ['insufficient_balance', 'INSUFFICIENT_WALLET_FUNDS', 'balance_insufficient']) expect(reasonOf(declined(400, code))).toBe('refund_balance_low')
    expect(reasonOf(declined(400, 'insufficient_balance', 'gift refund'))).toBe('refund_refused')
    // A code the package has no word for still says which it was.
    expect(declined(400, 'transaction_too_old').message).toContain('creem declined the refund (HTTP 400, transaction_too_old), so nothing was paid back')
    expect(reasonOf(declined(400, 'transaction_too_old'))).toBe('refund_refused')
    // An outage, a rate limit, a rejected key, the same request under way and a list of refunds say nothing of the refund.
    for (const failure of [declined(0), declined(429), declined(503), declined(401), declined(409, 'idempotency_key_in_use'), declined(400, undefined, 'refund list')]) expect(reasonOf(failure)).toBe('provider_refused')
  })

  test('builds on every provider, Polar the default, and sells nothing without a catalog', () => {
    expect(adapterOf({}, undefined, 'sandbox', 'k').name).toBe('polar')
    for (const name of ['polar', 'stripe', 'dodo', 'creem']) expect(adapterOf({}, name, 'sandbox', 'k')).toMatchObject({ name, products: [], ids: { products: {} } })
    // No ids for the environment billed: nothing is for sale, and the adapter still builds.
    expect(adapterOf({ catalog: CATALOG, products: { sandbox: { stripe: { products: IDS, meters: {} } } } }, 'stripe', 'production', 'k').ids.products?.pro).toBeUndefined()
    const adapter = adapterOf({ catalog: CATALOG, products: { production: { creem: { products: IDS, meters: {} } } } }, 'creem', 'production', 'k')
    expect(adapter.ids.products?.pro).toBe('price_pro')
    expect(adapter.client().name).toBe('creem')
    expect(adapter.client()).toBe(adapter.client())
  })

  test('reads the ids of the provider it sells with, never another\'s: one deployment may switch BILLING_PROVIDER (review of A3b1)', () => {
    const products = { sandbox: { polar: { products: { pro: '7e57bd5d-52dc-47c6-9521-1de92771493c' }, meters: {} }, dodo: { products: { pro: 'pdt_pro' }, meters: {} } } }
    expect(adapterOf({ catalog: CATALOG, products }, 'dodo', 'sandbox', 'k').ids.products?.pro).toBe('pdt_pro')
    // No Creem ids yet: nothing sells on Creem, rather than Dodo's or Polar's ids going to Creem's checkout.
    expect(adapterOf({ catalog: CATALOG, products }, 'creem', 'sandbox', 'k').ids.products?.pro).toBeUndefined()
  })
})

describe('the EU consent of a purchase', () => {
  test('its proof round-trips through metadata within every provider\'s limits', () => {
    const metadata = consentMetadata(Date.UTC(2027, 0, 1))
    // Stripe's limits, the tightest of the four: a key of 40 characters, a value of 500.
    for (const [key, value] of Object.entries(metadata)) {
      expect(key.length).toBeLessThanOrEqual(40)
      expect(value.length).toBeLessThanOrEqual(500)
    }
    expect(consentOfOrder(metadata)).toEqual({ at: Date.UTC(2027, 0, 1), version: DIGITAL_CONSENT.version, endsWithdrawal: false })
    expect(consentOfOrder(consentMetadata(0, 'content'))).toEqual({ at: 0, version: DIGITAL_CONTENT_CONSENT.version, endsWithdrawal: true })
    expect(consentOfOrder(consentMetadata(0, 'plan'))).toEqual({ at: 0, version: PLAN_CONSENT.version, endsWithdrawal: false })
    expect(consentOfOrder({})).toBeNull()
    expect(consentOfOrder({ ...metadata, [Object.keys(metadata)[0]!]: 'not a date' })).toBeNull()
  })
})

describe('a lifecycle change through the adapter', () => {
  const answer = { id: 'sub_1', customerId: 'cus_1', entityId: 'u1', productId: 'price_pro', status: 'active', cancelAtPeriodEnd: true, currentPeriodStart: Date.UTC(2026, 11, 1), currentPeriodEnd: Date.UTC(2027, 0, 1), trialEnd: null, endedAt: null, amount: 1200, currency: 'usd', pendingChange: null, resumesAt: null } as unknown as ProviderSubscription
  /** An adapter on `name` whose provider records each lifecycle call. */
  function recording(name: 'polar' | 'stripe' | 'dodo' | 'creem') {
    const calls: Array<[string, unknown[]]> = []
    const record = (method: string) => async (...args: unknown[]) => {
      calls.push([method, args])
      return answer
    }
    const client = { name, cancelSubscription: record('cancel'), uncancelSubscription: record('uncancel'), pauseSubscription: record('pause'), resumeSubscription: record('resume'), changePlan: record('change'), cancelPlanChange: record('cancelChange'), applyDiscount: name === 'polar' ? record('discount') : undefined } as unknown as BillingProvider
    const adapter = { ...adapterOf({ catalog: CATALOG }, name, 'sandbox', 'k'), client: () => client }
    return { adapter, calls }
  }

  test('answers the subscription in epoch ms, `ended` once it is over, with the change or the resume date just asked for', async () => {
    const { adapter } = recording('polar')
    const canceled = await applyLifecycleChange(adapter, 'sub_1', { kind: 'cancel', atPeriodEnd: true }, 'cancellation')
    expect(canceled).toEqual({ id: 'sub_1', productId: 'price_pro', status: 'active', cancelAtPeriodEnd: true, currentPeriodEnd: Date.UTC(2027, 0, 1), endsAt: Date.UTC(2027, 0, 1), pendingChange: null, resumesAt: null, updatedAt: expect.any(Number) })
    expect(await applyLifecycleChange(adapter, 'sub_1', { kind: 'plan', productId: 'price_team', atPeriodEnd: true }, 'plan change')).toMatchObject({ pendingChange: { productId: 'price_team', appliesAt: Date.UTC(2027, 0, 1) } })
    expect(await applyLifecycleChange(adapter, 'sub_1', { kind: 'pause', resumesAt: Date.UTC(2027, 1, 1) }, 'pause')).toMatchObject({ resumesAt: Date.UTC(2027, 1, 1) })
    const over = { ...adapter, client: () => ({ cancelSubscription: async () => ({ ...answer, status: 'ended' }) }) as unknown as BillingProvider }
    const before = Date.now()
    const ended = await applyLifecycleChange(over, 'sub_1', { kind: 'cancel', atPeriodEnd: false }, 'cancellation')
    expect(ended.status).toBe('ended')
    expect(ended.endsAt).toBeGreaterThanOrEqual(before)
  })

  test('sends the customer\'s cancellation reason and comment to the provider, on a cancel at the period\'s end and a revoke', async () => {
    for (const name of ['polar', 'stripe', 'dodo'] as const) {
      const { adapter, calls } = recording(name)
      await applyLifecycleChange(adapter, 'sub_1', { kind: 'cancel', atPeriodEnd: true, reason: 'too_expensive', comment: 'Back next year' }, 'cancellation')
      await applyLifecycleChange(adapter, 'sub_1', { kind: 'cancel', atPeriodEnd: false, reason: 'unused' }, 'cancellation')
      expect(calls, name).toEqual([
        ['cancel', ['sub_1', { reason: 'too_expensive', comment: 'Back next year' }]],
        ['cancel', ['sub_1', { immediately: true, reason: 'unused' }]],
      ])
    }
  })

  test('pauses until the date asked where the provider pauses until one, and refuses a dated pause elsewhere', async () => {
    const polar = recording('polar')
    await applyLifecycleChange(polar.adapter, 'sub_1', { kind: 'pause', resumesAt: Date.UTC(2027, 1, 1) }, 'pause')
    expect(polar.calls).toEqual([['pause', ['sub_1', { until: Date.UTC(2027, 1, 1) }]]])
    const creem = recording('creem')
    await expect(applyLifecycleChange(creem.adapter, 'sub_1', { kind: 'pause', resumesAt: Date.UTC(2027, 1, 1) }, 'pause')).rejects.toThrow(/pause a subscription until a date/)
    expect(creem.calls).toEqual([])
  })

  test('puts a catalog discount on, or takes it off, only where the provider holds the catalog\'s discounts', async () => {
    const polar = recording('polar')
    await applyLifecycleChange(polar.adapter, 'sub_1', { kind: 'discount', discountId: 'disc_1' }, 'discount change')
    await applyLifecycleChange(polar.adapter, 'sub_1', { kind: 'discount', discountId: null }, 'discount change')
    expect(polar.calls).toEqual([['discount', ['sub_1', 'disc_1']], ['discount', ['sub_1', null]]])
    const stripe = recording('stripe')
    await expect(applyLifecycleChange(stripe.adapter, 'sub_1', { kind: 'discount', discountId: 'disc_1' }, 'discount change')).rejects.toMatchObject({ data: { reason: 'provider_unsupported' } })
  })

  test('reads a provider\'s final refusal of a discount as the caller\'s input', () => {
    const refused = getBackendError(adapterFailure(new BillingHttpError('polar', 'discount change', 422), 'discount change'))
    expect(refused).toMatchObject({ code: 'invalid_input', data: { field: 'discount' } })
  })
})
