import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, type Ref } from 'vue'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData, useNuxtApp, useState } from '#app'
import { backendError } from '#hub/errors'
import type { Pack, Plan, Pricing } from '#hub/billing-records'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { unawaited } from '../helpers/unawaited'
import { billingRead } from '../helpers/billing-reads'
import { usePricing, type UsePricingOptions, type UsePricingReturn } from '../../src/runtime/billing/composables/use-pricing'
import { usePageClock } from '../../src/runtime/billing/utils/pricing-bindings'
import { diagnostics } from '../../src/runtime/core/utils/diagnostics'

// usePricing over the backend mock: the plans and packs as a pricing page
// shows them, the intervals a switch offers, the pack that covers a
// shortfall, what the provider can do, and the plans and packs on sale as
// schema.org data. It sells nothing: usePricingTable does.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => {
  mockBackend().reset()
  diagnostics.enabled = false
  vi.restoreAllMocks()
})

const price = (productId: string, amount: number, fields: Record<string, unknown> = {}) => ({ productId, amount, currency: 'usd', monthly: amount, ...fields })
function plan(key: string, prices: Plan['prices'], fields: Partial<Plan> = {}): Plan {
  return { key, name: key.toUpperCase(), description: null, retired: false, prices, features: [], featureKeys: [], ...fields }
}
function pack(key: string, units: number | null, amount: number, meter = 'credits'): Pack {
  return { key, productId: `prod_${key}`, name: key, description: null, amount, currency: 'usd', features: [], featureKeys: [], isBestValue: false, ...(units === null ? {} : { credits: { meter, units, rollover: true } }) }
}

const PRICING: Pricing = {
  plans: [
    plan('pro', { month: price('prod_pro', 900), year: price('prod_pro_year', 9000) }),
    plan('legacy', { month: price('prod_legacy', 500) }, { retired: true }),
    plan('team', { year: price('prod_team_year', 29000), month: price('prod_team', 2900, { archived: true }) }),
  ],
  packs: [pack('large', 500, 4000), pack('small', 50, 500), pack('medium', 200, 1500), pack('gift', null, 1000), pack('images', 20, 300, 'images')],
  currency: 'usd',
  currencies: ['usd'],
}

/** The pricing read, answered with `pricing`, for whoever `user` says (a visitor without one). */
function backendWith(user?: Record<string, unknown>, pricing: Pricing = PRICING, queries: Record<string, unknown> = {}): MockBackend {
  return mockBackend({ ...(user ? { user } : {}), queries: { 'backend:getPricing': pricing, ...queries } })
}

/** A component reading the pricing at `route`, and what usePricing returned. */
async function read(options: UsePricingOptions = {}, route = '/pricing'): Promise<UsePricingReturn> {
  let pricing!: UsePricingReturn
  await mountSuspended(defineComponent({
    setup() {
      pricing = usePricing(options)
      return () => h('div')
    },
  }), { route })
  await flushPromises()
  return unawaited(pricing)
}

describe('usePricing', () => {
  it('is not ready for another currency until its prices land, the last ones shown meanwhile', async () => {
    const currencies = ['usd', 'eur', 'gbp']
    const backend = backendWith()
    /** Answer the pricing in these currencies alone; the read for any other keeps loading. */
    const answer = (...landed: string[]) => {
      backend.state.queries['backend:getPricing'] = ({ currency = 'usd' }: { currency?: string }) => (landed.includes(currency) ? { ...PRICING, currency, currencies } : undefined)
    }
    /** What a page draws from the pricing. */
    const shown = () => [pricing.currency.value, pricing.currencies.value, pricing.intervals.value, pricing.plans.value?.length, pricing.packs.value?.length, pricing.launched.value]
    answer('usd')
    const pricing = await read()
    expect([pricing.isLoading.value, pricing.isReady.value]).toEqual([false, true])
    expect(shown()).toEqual(['usd', currencies, ['month', 'year'], 3, 5, true])

    // A second switch before the first one's prices land holds them too.
    for (const next of ['EUR', 'GBP']) {
      pricing.setCurrency(next)
      await flushPromises()
      expect([pricing.isLoading.value, pricing.isReady.value]).toEqual([true, false])
      expect(shown()).toEqual(['usd', currencies, ['month', 'year'], 3, 5, true])
    }

    answer('usd', 'gbp')
    await flushPromises()
    expect([pricing.isLoading.value, pricing.isReady.value]).toEqual([false, true])
    expect(shown()).toEqual(['gbp', currencies, ['month', 'year'], 3, 5, true])
  })

  it('shows no prices once those of another currency could not be read, or while it is paused', async () => {
    const backend = backendWith()
    const enabled = ref(true)
    const pricing = await read({ enabled })
    enabled.value = false
    await flushPromises()
    expect([pricing.plans.value, pricing.isLoading.value]).toEqual([undefined, false])
    enabled.value = true
    await flushPromises()
    expect(pricing.plans.value).toHaveLength(3)

    backend.fail('backend:getPricing', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    pricing.setCurrency('eur')
    await flushPromises()
    expect([pricing.plans.value, pricing.isLoading.value, pricing.error.value?.code]).toEqual([undefined, false, 'unavailable'])
  })

  it('says whether billing sells on the deployment yet, and nothing until the pricing loads', async () => {
    backendWith(undefined, { ...PRICING, launched: false })
    expect((await read()).launched.value).toBe(false)
    clearNuxtData()
    backendWith(undefined, { ...PRICING, launched: true })
    expect((await read()).launched.value).toBe(true)
  })

  it('says what the provider can do, to a visitor too', async () => {
    const capabilities = billingRead().capabilities
    backendWith(undefined, { ...PRICING, capabilities })
    expect((await read()).capabilities.value).toEqual(capabilities)
    clearNuxtData()
    mockBackend()
    expect((await read()).capabilities.value).toBeUndefined()
  })

  it('reads the catalog alone: the caller\'s billing is never asked for', async () => {
    const backend = backendWith({})
    const asked = vi.fn(() => billingRead())
    backend.stub('backend:getBilling', asked)
    await read()
    expect(asked).not.toHaveBeenCalled()
  })

  it('shows the welcome credits of the free plan, and none without them', async () => {
    const welcome = { meter: 'credits', unit: { one: 'credit', other: 'credits' }, units: 8 }
    backendWith(undefined, { ...PRICING, plans: [plan('free', { month: price('prod_free', 0) }, { free: true, welcome }), ...PRICING.plans] })
    expect((await read()).welcome.value).toEqual(welcome)
    clearNuxtData()
    backendWith()
    expect((await read()).welcome.value).toBeUndefined()
  })

  it('lists the plans, retired ones included, the packs, and the intervals a plan on sale still sells at', async () => {
    backendWith()
    const pricing = await read()
    expect(pricing.plans.value?.map(entry => [entry.key, entry.retired])).toEqual([['pro', false], ['legacy', true], ['team', false]])
    expect(pricing.packs.value?.map(entry => entry.key)).toEqual(['large', 'small', 'medium', 'gift', 'images'])
    expect(pricing.intervals.value).toEqual(['month', 'year'])
    expect(pricing.isLoading.value).toBe(false)
    expect(pricing.error.value).toBeNull()
  })

  it('shows the plans by the month until another interval is picked, and by the year where nothing sells monthly', async () => {
    backendWith()
    const pricing = await read()
    expect(pricing.interval.value).toBe('month')
    pricing.setInterval('year')
    expect(pricing.interval.value).toBe('year')
    pricing.setInterval('month')
    expect(pricing.interval.value).toBe('month')

    clearNuxtData()
    backendWith(undefined, { ...PRICING, plans: [plan('team', { year: price('prod_team_year', 29000) }), plan('old', { month: price('prod_old', 100) }, { retired: true })] })
    const yearly = await read()
    expect(yearly.intervals.value).toEqual(['year'])
    expect(yearly.interval.value).toBe('year')
  })

  it('offers the smallest pack that covers a shortfall, else the largest, on the meter named', async () => {
    backendWith()
    const { packFor } = await read()
    expect(packFor(30)?.key).toBe('small')
    expect(packFor(150)?.key).toBe('medium')
    expect(packFor(5000)?.key).toBe('large')
    expect(packFor(10, 'images')?.key).toBe('images')
    expect(packFor(10, 'video')).toBeUndefined()
  })

  it('reads nothing while it is not enabled, and once it is', async () => {
    const backend = backendWith()
    const enabled = ref(false)
    const pricing = await read({ enabled })
    expect(pricing.isLoading.value).toBe(false)
    expect(pricing.plans.value).toBeUndefined()
    expect(backend.callsTo('backend:getPricing')).toEqual([])

    enabled.value = true
    await flushPromises()
    await vi.waitFor(() => expect(pricing.plans.value).toHaveLength(3))
  })

  it('is loading, with no error, until the pricing is read', async () => {
    const backend = mockBackend()
    const pricing = await read()
    expect([pricing.plans.value, pricing.isLoading.value, pricing.error.value]).toEqual([undefined, true, null])
    expect([pricing.packs.value, pricing.currency.value, pricing.promotion.value, pricing.capabilities.value, pricing.launched.value]).toEqual(Array.from({ length: 5 }))
    expect([pricing.currencies.value, pricing.packFor(30)]).toEqual([[], undefined])

    backend.state.queries['backend:getPricing'] = PRICING
    await flushPromises()
    expect(pricing.plans.value).toHaveLength(3)
    expect([pricing.isLoading.value, pricing.error.value]).toEqual([false, null])
  })

  it('says why the pricing could not be read, and reads it again on refresh', async () => {
    const backend = backendWith()
    backend.fail('backend:getPricing', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    const pricing = await read()
    expect(pricing.error.value).toMatchObject({ code: 'unavailable' })
    expect(pricing.isLoading.value).toBe(false)

    backend.stub('backend:getPricing', () => PRICING)
    await pricing.refresh()
    await flushPromises()
    expect(pricing.error.value).toBeNull()
    expect(pricing.plans.value).toHaveLength(3)
  })

  it('asks for the promotion the page names, trimmed, beside the currency', async () => {
    const backend = backendWith()
    const asked: unknown[] = []
    backend.stub('backend:getPricing', (args: Record<string, unknown>) => {
      asked.push(args)
      return PRICING
    })
    await read({ discount: '  launch  ', currency: 'usd' })
    expect(asked.at(-1)).toEqual({ currency: 'usd', discount: 'launch' })
  })
})

describe('usePricing without getPricing', () => {
  it('has nothing to show and nothing loading, and says what is missing in development', async () => {
    diagnostics.enabled = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    backendWith({})
    const pricing = await read({ api: {} })
    expect([pricing.plans.value, pricing.packs.value, pricing.intervals.value, pricing.currencies.value]).toEqual([[], [], [], []])
    expect([pricing.currency.value, pricing.promotion.value, pricing.isLoading.value, pricing.error.value]).toEqual([undefined, undefined, false, null])
    expect(pricing.packFor(10)).toBeUndefined()
    expect(pricing.interval.value).toBe('month')
    pricing.setCurrency('eur')
    await pricing.refresh()
    expect(pricing.currency.value).toBeUndefined()
    expect(warn.mock.calls.map(call => String(call[0]))).toContainEqual(expect.stringContaining('usePricing() needs `getPricing`'))
  })

  it('says nothing is missing where the page switched it off', async () => {
    diagnostics.enabled = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    backendWith({})
    const pricing = await read({ api: {}, enabled: false })
    expect(pricing.plans.value).toEqual([])
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('usePricing: the address and the offer window', () => {
  it('shows the interval the address asks for, when a plan sells at it, until another is picked', async () => {
    backendWith()
    const yearly = await read({}, '/pricing?interval=year')
    expect(yearly.interval.value).toBe('year')
    yearly.setInterval('month')
    expect(yearly.interval.value).toBe('month')
    clearNuxtData()
    backendWith(undefined, { ...PRICING, plans: [plan('pro', { month: price('prod_pro', 900) })] })
    // Nothing sells by the year: the address cannot ask for it.
    expect((await read({}, '/pricing?interval=year')).interval.value).toBe('month')
    clearNuxtData()
    backendWith()
    expect((await read({}, '/pricing?interval=weekly')).interval.value).toBe('month')
  })

  it('reads the plan the address asks for, when the pricing has it', async () => {
    backendWith()
    expect((await read({}, '/pricing?plan=pro')).requested.value).toBe('pro')
    clearNuxtData()
    backendWith()
    expect((await read({}, '/pricing?plan=unknown')).requested.value).toBeUndefined()
  })

  const promotion = { key: 'launch', name: 'Launch', percentOff: 20, duration: 'once' as const }

  it('runs a promotion between its start and its end', async () => {
    backendWith(undefined, { ...PRICING, promotion: { ...promotion, endsAt: '2020-01-01T00:00:00.000Z' } })
    const ended = await read({ discount: 'launch' })
    expect(ended.promotion.value?.key).toBe('launch')
    expect(ended.activePromotion.value).toBeUndefined()
    clearNuxtData()
    backendWith(undefined, { ...PRICING, promotion: { ...promotion, startsAt: '2020-01-01T00:00:00.000Z', endsAt: '2099-01-01T00:00:00.000Z' } })
    expect((await read({ discount: 'launch' })).activePromotion.value?.key).toBe('launch')
  })

  it('reads the server\'s clock while the page hydrates, then the browser\'s once it is on screen', async () => {
    // The clock the server rendered at, as the payload carries it.
    useState('backend:now').value = 1000
    const nuxtApp = useNuxtApp()
    const seen: number[] = []
    let clock!: Ref<number>
    nuxtApp.isHydrating = true
    try {
      await mountSuspended(defineComponent({
        setup() {
          clock = usePageClock()
          seen.push(clock.value)
          return () => h('div')
        },
      }))
    }
    finally {
      nuxtApp.isHydrating = false
    }
    expect(seen).toEqual([1000])
    expect(clock.value).toBeGreaterThan(Date.parse('2026-01-01T00:00:00.000Z'))
  })

  it('reads the time a page is entered at: a return without a reload shows a promotion that started since, and hides one that ended', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const pricing = { ...PRICING, promotion: { ...promotion, startsAt: '2099-02-01T00:00:00.000Z', endsAt: '2099-03-01T00:00:00.000Z' } }
      const visitAt = async (at: string) => {
        vi.setSystemTime(Date.parse(at))
        clearNuxtData()
        backendWith(undefined, pricing)
        return (await read({ discount: 'launch' })).activePromotion.value?.key
      }
      expect(await visitAt('2099-01-15T00:00:00.000Z')).toBeUndefined()
      expect(await visitAt('2099-02-15T00:00:00.000Z')).toBe('launch')
      expect(await visitAt('2099-03-15T00:00:00.000Z')).toBeUndefined()
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('usePricing().structuredData', () => {
  it('describes the plans and packs on sale as schema.org products once the pricing loads', async () => {
    const backend = mockBackend()
    const pricing = await read()
    expect(pricing.structuredData.value).toBeUndefined()
    backend.state.queries['backend:getPricing'] = {
      ...PRICING,
      plans: [plan('starter', { month: price('prod_starter', 500) }), plan('pro', { month: price('prod_pro', 900), year: price('prod_pro_year', 9000) }), plan('legacy', { month: price('prod_legacy', 500) }, { retired: true })],
      packs: [{ ...pack('Small', 50, 500), currency: 'eur' }],
    }
    await flushPromises()
    const graph = pricing.structuredData.value?.['@graph'] as Array<{ name: string, offers: Array<{ price: string, priceCurrency: string }> }>
    expect(pricing.structuredData.value?.['@context']).toBe('https://schema.org')
    expect(graph.map(product => [product.name, product.offers.map(offer => `${offer.price} ${offer.priceCurrency}`)])).toEqual([
      ['STARTER', ['5.00 USD']],
      ['PRO', ['9.00 USD', '90.00 USD']],
      ['Small', ['5.00 EUR']],
    ])
  })
})
