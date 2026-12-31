import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import { backendError } from '#hub/errors'
import type { Plan, Pricing, Subscription } from '#hub/billing-records'
import type { CatalogInterval } from '#hub/catalog'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { usePlanSwitch, type PlanSwitch, type PlanSwitchOptions } from '../../src/runtime/billing/utils/plan-switch'
import { usePricing, type UsePricingReturn } from '../../src/runtime/billing/composables/use-pricing'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

// usePlanSwitch over the backend mock, the way usePricingTable and
// useWorkspaceBilling read it: the prices a subscription can switch to, in its own
// currency, the confirmation's words from what `changeOf` says the switch
// does, and the switch itself, settled at once whatever the organization's
// default; a gifted plan's holder checks the plan out instead.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => mockBackend().reset())

const PERIOD_END = '2099-03-15T00:00:00.000Z'
const DAY = 24 * 60 * 60 * 1000

const price = (productId: string, amount: number, interval: 'month' | 'year', currency = 'usd') => ({ productId, amount, currency, monthly: interval === 'year' ? amount / 12 : amount })
const plan = (key: string, name: string, prices: Plan['prices'], fields: Partial<Plan> = {}): Plan => ({ key, name, description: null, retired: false, prices, features: [], featureKeys: [], ...fields })
const PRICING: Pricing = {
  plans: [
    plan('free', 'Free', { month: price('prod_free', 0, 'month') }, { free: true }),
    plan('pro', 'Pro', { month: price('prod_pro', 900, 'month'), year: price('prod_pro_year', 9000, 'year') }),
    plan('team', 'Team', { month: price('prod_team', 2900, 'month') }),
    plan('legacy', 'Legacy', { month: { ...price('prod_legacy', 500, 'month'), archived: true } }, { retired: true }),
  ],
  packs: [],
  currency: 'usd',
  currencies: ['usd', 'eur'],
}
/** The same plans in euros, 2 less each; Team in the catalog's dollars when it has no euro price. */
const inEuros = (teamIn: 'eur' | 'usd' = 'eur'): Pricing => ({
  ...PRICING,
  currency: 'eur',
  plans: PRICING.plans.map(entry => entry.key === 'team' && teamIn === 'usd'
    ? entry
    : { ...entry, prices: Object.fromEntries(Object.entries(entry.prices).map(([interval, at]) => [interval, { ...at, currency: 'eur', amount: Math.max(0, at!.amount - 200) }])) }),
})

/** The plan and interval PRICING sells `productId` at. */
function itemOf(productId: string): { plan: string, interval: CatalogInterval } | undefined {
  for (const entry of PRICING.plans) {
    for (const [interval, at] of Object.entries(entry.prices)) if (at?.productId === productId) return { plan: entry.key, interval: interval as CatalogInterval }
  }
  return undefined
}

/** A billing manager on `productId` (a pass's on its plan), its period ending on PERIOD_END, the pricing answered by currency. */
function subscribedTo(productId: string, fields: Partial<Subscription> = {}): MockBackend {
  const item = itemOf(productId)
  const subscription = subscriptionRead(item?.plan ?? fields.pass?.plan ?? productId, {
    id: fields.pass ? 'pass:gift_1' : 'sub_1',
    interval: fields.free || fields.pass ? null : item?.interval ?? null,
    currentPeriodEnd: Date.parse(PERIOD_END),
    ...fields,
  })
  return mockBackend({
    user: {},
    queries: {
      'backend:getBilling': billingRead({ subscription }),
      'backend:getFeatures': { plans: [productId], benefits: [] },
      'backend:getPricing': (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : PRICING),
    },
  })
}

/** usePlanSwitch in a probe, read once the mock answered. */
async function planChange(options: PlanSwitchOptions = {}, route = '/pricing'): Promise<PlanSwitch> {
  let change!: PlanSwitch
  await mountSuspended(defineComponent({
    setup() {
      change = usePlanSwitch(options)
      return () => h('div')
    },
  }), { route })
  await flushPromises()
  return change
}

/** The prices a switch can move to, each as `plan interval`. */
const prices = (change: PlanSwitch) => change.targets.value?.map(target => `${target.plan} ${target.interval}`)

describe('usePlanSwitch: what a subscription can switch to', () => {
  it('lists every price on sale but its own, in catalog order, its own plan\'s other period named with it', async () => {
    subscribedTo('prod_pro')
    const change = await planChange()
    expect(change.targets.value).toEqual([
      { plan: 'pro', interval: 'year', name: 'Pro, billed yearly', price: '$90/yr', amount: 9000, currency: 'usd' },
      { plan: 'team', interval: 'month', name: 'Team', price: '$29/mo', amount: 2900, currency: 'usd' },
    ])
    // Never the free plan, a retired plan or an archived price.
    expect(change.targetFor('free', 'month')).toBeUndefined()
    expect(change.targetFor('legacy', 'month')).toBeUndefined()
    expect(change.targetFor('pro', 'month')).toBeUndefined()
    expect(change.targetFor('team', 'month')).toMatchObject({ plan: 'team', interval: 'month', price: '$29/mo' })
    expect(change.isLoading.value).toBe(false)
  })

  it('prices each switch in the subscription\'s currency, which the provider keeps, and drops a plan with no price in it', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'EUR' })
    expect((await planChange()).targets.value?.map(target => target.price)).toEqual(['€88/yr', '€27/mo'])
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros('usd') : PRICING)
    const change = await planChange()
    expect(prices(change)).toEqual(['pro year'])
    expect(change.targetFor('team', 'month')).toBeUndefined()
  })

  it.each(['dodo', 'creem'] as const)('offers the catalog\'s prices to a subscriber %s charged in a currency of their own, which it converts', async (provider) => {
    const backend = subscribedTo('prod_pro', { currency: 'eur' })
    const asked: Array<{ currency?: string }> = []
    backend.state.queries['backend:getBilling'] = { ...billingRead({ subscription: subscriptionRead('pro', { id: 'sub_1', interval: 'month', currency: 'eur', currentPeriodEnd: Date.parse(PERIOD_END) }) }), capabilities: BILLING_CAPABILITIES[provider] }
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => {
      asked.push(args)
      return PRICING
    }
    expect((await planChange()).targets.value?.map(target => target.price)).toEqual(['$90/yr', '$29/mo'])
    expect(asked.some(args => args.currency === 'eur')).toBe(false)
  })

  it('takes the page\'s own pricing while it is in the subscription\'s currency, and reads the subscription\'s apart otherwise', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'usd' })
    const asked: Array<{ currency?: string }> = []
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => {
      asked.push(args)
      return args.currency === 'eur' ? inEuros() : PRICING
    }
    let page!: UsePricingReturn
    let change!: PlanSwitch
    const probe = (currency: string) => mountSuspended(defineComponent({
      setup() {
        page = usePricing({ currency })
        change = usePlanSwitch({ pricing: page })
        return () => h('div')
      },
    }))
    await probe('usd')
    await flushPromises()
    expect(asked.every(args => args.currency === 'usd')).toBe(true)
    expect(change.targetFor('team', 'month')?.price).toBe('$29/mo')
    // A page in euros: the switch still states dollars, read apart.
    clearNuxtData()
    asked.length = 0
    await probe('eur')
    await flushPromises()
    expect(page.currency.value).toBe('eur')
    expect(asked).toContainEqual({ currency: 'usd' })
    expect(change.targetFor('team', 'month')?.price).toBe('$29/mo')
  })

  it('offers no switch to the price a scheduled change moves to, and says when it starts instead', async () => {
    subscribedTo('prod_pro_year', { pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse(PERIOD_END) } })
    const change = await planChange()
    expect(change.targetFor('team', 'month')).toBeUndefined()
    expect(prices(change)).toEqual(['pro month'])
    expect(change.scheduledFor('team', 'month')).toEqual(new Date(PERIOD_END))
    expect(change.scheduledFor('pro', 'month')).toBeNull()
  })

  it('offers a paid year the monthly prices where the backend keeps the change, as elsewhere', async () => {
    const backend = subscribedTo('prod_pro_year')
    backend.state.queries['backend:getBilling'] = { ...billingRead({ subscription: subscriptionRead('pro', { id: 'sub_1', interval: 'year', currentPeriodEnd: Date.parse(PERIOD_END) }) }), capabilities: BILLING_CAPABILITIES.creem }
    const change = await planChange()
    expect(prices(change)).toEqual(['pro month', 'team month'])
    change.open(change.targetFor('pro', 'month')!)
    expect([change.applies.value, change.paysNow.value]).toEqual(['period_end', false])
  })

  it('has nothing to switch from on the free plan, without a plan, or while it is not enabled', async () => {
    const backend = subscribedTo('prod_free', { free: true })
    expect((await planChange()).targets.value).toEqual([])
    backend.state.queries['backend:getBilling'] = billingRead()
    const none = await planChange()
    expect(none.targets.value).toEqual([])
    expect(none.targetFor('team', 'month')).toBeUndefined()
    subscribedTo('prod_pro')
    const off = await planChange({ enabled: false })
    expect(off.targets.value).toEqual([])
    expect(off.isLoading.value).toBe(false)
  })

  it('is loading, with a null target, until the prices are read', async () => {
    const backend = subscribedTo('prod_pro')
    // A read that answers nothing yet is still loading.
    backend.state.queries['backend:getPricing'] = () => undefined
    const change = await planChange()
    expect(change.targets.value).toBeUndefined()
    expect(change.targetFor('team', 'month')).toBeNull()
    expect(change.isLoading.value).toBe(true)
  })
})

describe('usePlanSwitch: the confirmation', () => {
  it('says the switch happens at once and settles the period now, then switches settling it at once', async () => {
    const backend = subscribedTo('prod_pro')
    backend.stub('backend:changePlan', () => null)
    const change = await planChange()
    expect(change.title.value).toBe('')
    change.open(change.targetFor('team', 'month')!)
    expect(change.applies.value).toBe('now')
    expect(change.title.value).toBe('Switch to Team?')
    expect(change.when.value).toBe('$29/mo from now on. The switch happens at once, and the difference for this period is settled now.')
    expect(backend.callsTo('backend:changePlan')).toEqual([])
    await change.confirm()
    // The difference is charged now, as the words say, whatever the organization's default.
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'team', interval: 'month' }])
    expect(change.target.value).toBeNull()
  })

  it('says a yearly price left for a monthly one waits for the paid year\'s end, on its date', async () => {
    subscribedTo('prod_pro_year')
    const change = await planChange()
    change.open(change.targetFor('team', 'month')!)
    expect(change.applies.value).toBe('period_end')
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(change.when.value).toBe(`$29/mo from ${date}. The period you paid for runs out first: the switch happens when it ends.`)
  })

  it.each([
    ['in the catalog\'s currency', { amount: 2900, currency: 'usd' }],
    ['charged in a currency the provider converts', { amount: 99_000, currency: 'inr' }],
  ])('says a cheaper plan waits for the paid period\'s end, and charges nothing now, for a subscriber %s', async (_, charged) => {
    const backend = subscribedTo('prod_team', charged)
    backend.state.queries['backend:getBilling'] = { ...billingRead({ subscription: subscriptionRead('team', { id: 'sub_1', interval: 'month', currentPeriodEnd: Date.parse(PERIOD_END), ...charged }) }), capabilities: BILLING_CAPABILITIES.dodo }
    const change = await planChange()
    change.open(change.targetFor('pro', 'month')!)
    expect(change.applies.value).toBe('period_end')
    expect(change.paysNow.value).toBe(false)
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(change.when.value).toBe(`$9/mo from ${date}. The period you paid for runs out first: the switch happens when it ends.`)
    // A dearer one is made, and charged, now.
    change.open(change.targetFor('pro', 'year')!)
    expect([change.applies.value, change.paysNow.value]).toEqual(['now', true])
  })

  // Dodo's sandbox, 2026-12-29: the switch was announced, and made, at once.
  it('says a switch from a plan the catalog does not name, billed in a converted currency, waits for the paid period\'s end', async () => {
    const charged = { interval: null, amount: 3388, currency: 'eur' }
    const backend = subscribedTo('prod_gone', charged)
    backend.state.queries['backend:getBilling'] = { ...billingRead({ subscription: subscriptionRead('prod_gone', { id: 'sub_1', currentPeriodEnd: Date.parse(PERIOD_END), ...charged }) }), capabilities: BILLING_CAPABILITIES.dodo }
    const change = await planChange()
    change.open(change.targetFor('pro', 'month')!)
    expect([change.applies.value, change.preview.value?.rule, change.paysNow.value]).toEqual(['period_end', 'unknown_price', false])
  })

  it('says a cheaper plan waits for the period to end where the backend keeps the change, as elsewhere', async () => {
    const backend = subscribedTo('prod_team', { amount: 2900, currency: 'usd' })
    backend.state.queries['backend:getBilling'] = { ...billingRead({ subscription: subscriptionRead('team', { id: 'sub_1', interval: 'month', currentPeriodEnd: Date.parse(PERIOD_END), amount: 2900, currency: 'usd' }) }), capabilities: BILLING_CAPABILITIES.creem }
    const change = await planChange()
    change.open(change.targetFor('pro', 'month')!)
    expect([change.applies.value, change.paysNow.value]).toEqual(['period_end', false])
  })

  it('says what becomes of a trial: it carries over, or ends with a first payment', async () => {
    const start = Date.now() - 3 * DAY
    const trial = { status: 'trialing' as const, startedAt: start, trialEnd: start + 14 * DAY }
    const backend = subscribedTo('prod_pro', trial)
    // Team grants a trial of its own: 14 days.
    const withTrial: Pricing = { ...PRICING, plans: PRICING.plans.map(entry => (entry.key === 'team' ? { ...entry, prices: { month: { ...entry.prices.month!, trial: { interval: 'day', count: 14 } } } } : entry)) }
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : withTrial)
    const carries = await planChange()
    carries.open(carries.targetFor('team', 'month')!)
    expect(carries.when.value).toBe('$29/mo from now on. The switch happens at once and your trial carries over: nothing is charged until it ends.')
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : PRICING)
    const ends = await planChange()
    ends.open(ends.targetFor('team', 'month')!)
    expect(ends.when.value).toBe('$29/mo from now on. The switch happens at once and ends your trial, so the first payment is charged now.')
    expect(ends.paysNow.value).toBe(true)
  })

  it('makes no switch it called free once the trial ran out under the open confirmation, and says what it costs now', async () => {
    const start = Date.now() - 3 * DAY
    const backend = subscribedTo('prod_pro', { status: 'trialing', startedAt: start, trialEnd: start + 14 * DAY })
    const withTrial: Pricing = { ...PRICING, plans: PRICING.plans.map(entry => (entry.key === 'team' ? { ...entry, prices: { month: { ...entry.prices.month!, trial: { interval: 'day', count: 4 } } } } : entry)) }
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : withTrial)
    const change = await planChange()
    change.open(change.targetFor('team', 'month')!)
    expect(change.when.value).toContain('nothing is charged until it ends')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY })
    try {
      await expect(change.confirm()).rejects.toMatchObject({ data: { reason: 'trial_ended' } })
      expect(backend.callsTo('backend:changePlan')).toEqual([])
      expect(change.error.value).toMatchObject({ code: 'invalid_input', data: { reason: 'trial_ended' } })
      expect(change.when.value).toContain('the first payment is charged now')
      // Read again, it goes.
      backend.stub('backend:changePlan', () => null)
      await change.confirm()
      expect(backend.callsTo('backend:changePlan')).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('offers no switch during a trial where the provider makes none, and does once it is over', async () => {
    const start = Date.now() - 3 * DAY
    const backend = subscribedTo('prod_pro')
    const held = (fields: Partial<Subscription>) => ({ ...billingRead({ subscription: subscriptionRead('pro', { id: 'sub_1', interval: 'month', currentPeriodEnd: Date.parse(PERIOD_END), startedAt: start, ...fields }) }), capabilities: BILLING_CAPABILITIES.creem })
    backend.state.queries['backend:getBilling'] = held({ status: 'trialing', trialEnd: start + 14 * DAY })
    const waiting = await planChange()
    expect([waiting.targets.value, waiting.targetFor('team', 'month'), waiting.previewFor('team', 'month')]).toEqual([[], undefined, null])
    backend.state.queries['backend:getBilling'] = held({ status: 'active', trialEnd: null })
    expect((await planChange()).targetFor('team', 'month')).toBeDefined()
  })

  it('asks a gifted plan\'s holder too, saying the checkout ends the gift, then checks the plan out', async () => {
    const backend = subscribedTo('prod_pass', { pass: { plan: 'pro', months: 3, startedAt: Date.parse('2099-01-15T00:00:00.000Z'), endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/team' }))
    const change = await planChange()
    // Every paid plan is a checkout away, theirs included.
    expect(prices(change)).toEqual(['pro month', 'pro year', 'team month'])
    change.open(change.targetFor('team', 'month')!)
    expect(change.applies.value).toBe('checkout')
    expect(change.preview.value).toBeNull()
    expect(change.when.value).toBe('$29/mo from checkout on. Your gifted plan stops once you check out, and the time left on it doesn\'t carry over.')
    await change.confirm({ redirect: false })
    expect(backend.callsTo('backend:changePlan')).toEqual([])
    // In the currency its card shows, as the catalog prices more than one.
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ plan: 'team', interval: 'month', currency: 'usd' })])
  })

  it('checks a gifted plan out with the address\'s campaign, as the pricing table does, and says a refused code before it goes without it', async () => {
    const backend = subscribedTo('prod_pass', { pass: { plan: 'pro', months: 3, startedAt: Date.parse('2099-01-15T00:00:00.000Z'), endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })
    let refusals = 1
    backend.stub('backend:createCheckout', (args: { discountCode?: string }) => {
      if (args.discountCode && refusals-- > 0) throw backendError('invalid_input', { field: 'discountCode' })
      return { url: 'https://checkout.example.com/team' }
    })
    const change = await planChange({}, '/pricing?discount=FRIEND10&utm_source=newsletter')
    change.open(change.targetFor('team', 'month')!)
    await expect(change.confirm({ redirect: false })).rejects.toThrow()
    expect(change.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'discountCode' } })
    expect(change.target.value).toMatchObject({ plan: 'team', interval: 'month' })
    await change.confirm({ redirect: false })
    expect(backend.callsTo('backend:createCheckout')).toEqual([
      expect.objectContaining({ plan: 'team', interval: 'month', discountCode: 'FRIEND10', utm: { source: 'newsletter' } }),
      expect.objectContaining({ plan: 'team', interval: 'month', discountCode: undefined, utm: { source: 'newsletter' } }),
    ])
  })

  it('stops waiting, and says why, once the page\'s own pricing fails to load', async () => {
    subscribedTo('prod_pro')
    const refused = { code: 'internal', message: 'The pricing could not be read.' } as const
    const change = await planChange({ pricing: { plans: computed(() => undefined), currency: computed(() => undefined), error: computed(() => refused as never) } })
    expect(change.targets.value).toBeUndefined()
    expect(change.isLoading.value).toBe(false)
    expect(change.error.value).toEqual(refused)
  })

  it('keeps the confirmation open and says why when the switch is refused', async () => {
    const backend = subscribedTo('prod_pro')
    backend.fail('backend:changePlan', backendError('unavailable', { service: 'checkout', reason: 'checkout_paused' }))
    const change = await planChange()
    change.open({ plan: 'team', interval: 'month', name: 'Team', price: '$29/mo' })
    await expect(change.confirm()).rejects.toThrow()
    expect(change.error.value).toMatchObject({ code: 'unavailable', data: { reason: 'checkout_paused' } })
    expect(change.target.value).toMatchObject({ plan: 'team', interval: 'month' })
    expect(change.isPending.value).toBe(false)
    change.close()
    expect(change.target.value).toBeNull()
  })

  it('switches past the confirmation, settling the period at once', async () => {
    const backend = subscribedTo('prod_pro')
    backend.stub('backend:changePlan', () => null)
    await (await planChange()).switchTo('pro', 'year')
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'pro', interval: 'year' }])
  })

  it('takes its words from the labels it is given', async () => {
    subscribedTo('prod_pro')
    const change = await planChange({ labels: { changeTitle: 'Move to {plan}?' } })
    change.open(change.targetFor('team', 'month')!)
    expect(change.title.value).toBe('Move to Team?')
  })
})
