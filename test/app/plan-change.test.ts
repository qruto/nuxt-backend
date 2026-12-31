import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import type { Plan, Pricing, Subscription } from '#hub/billing-records'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { useBilling, type UseBillingReturn } from '../../src/runtime/billing/composables/use-billing'
import { stubNewTab } from '../helpers/new-tab'
import { registerComponents } from '../helpers/register-components'

await registerComponents('PricingTable', 'WorkspaceSettings', 'CancelFlow')
const { default: PricingTable } = await import('../../src/runtime/billing/components/PricingTable.vue')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')

// A plan change, previewed and confirmed, over the backend mock: what
// `useBilling().changeOf` says a switch does (a yearly price left for a monthly one waits for the paid year's
// end and a cheaper price for the paid period's, anything else applies at once and settles the period now; during a
// trial the trial carries over, or ends with a first payment), the one
// confirmation <PricingTable> and the plan section of <WorkspaceSettings>
// ask before `changePlan`, plus the section's pause of one to three months.

enableAutoUnmount(afterEach)
// A checkout opens in a new tab: a blank one of the test's own, so nothing loads.
beforeEach(() => void stubNewTab())
afterEach(() => void vi.restoreAllMocks())
afterEach(() => mockBackend().reset())

const PERIOD_END = '2099-03-15T00:00:00.000Z'
const DAY = 24 * 60 * 60 * 1000
/** A subscription in a 14-day trial that started `daysAgo` days ago. */
const trialing = (daysAgo: number): Partial<Subscription> & { currentPeriodEnd: number } => {
  const start = Date.now() - daysAgo * DAY
  const end = start + 14 * DAY
  return { status: 'trialing', startedAt: start, trialEnd: end, currentPeriodEnd: end }
}

const price = (productId: string, amount: number, interval: 'month' | 'year') => ({ productId, amount, currency: 'usd', monthly: interval === 'year' ? amount / 12 : amount })
const plan = (key: string, name: string, prices: Plan['prices']): Plan => ({ key, name, description: null, retired: false, prices, features: [], featureKeys: [] })
const PRICING: Pricing = {
  plans: [
    plan('pro', 'Pro', { month: price('prod_pro', 900, 'month'), year: price('prod_pro_year', 9000, 'year') }),
    plan('team', 'Team', { month: price('prod_team', 2900, 'month') }),
  ],
  packs: [],
  currency: 'usd',
  currencies: ['usd'],
}

/** The same plans priced in euros, 2 less each; Team in `teamIn`, the catalog's dollars when it has no euro price. */
const inEuros = (teamIn: 'eur' | 'usd' = 'eur'): Pricing => ({
  ...PRICING,
  currency: 'eur',
  currencies: ['usd', 'eur'],
  plans: PRICING.plans.map(entry => entry.key === 'team' && teamIn === 'usd'
    ? entry
    : { ...entry, prices: Object.fromEntries(Object.entries(entry.prices).map(([interval, at]) => [interval, { ...at, currency: 'eur', amount: at!.amount - 200 }])) }),
})

/** The pricing, plan `key`'s monthly price granting a trial of `days`. */
const withTrial = (key: string, days: number): Pricing => ({
  ...PRICING,
  plans: PRICING.plans.map(entry => (entry.key === key ? { ...entry, prices: { ...entry.prices, month: { ...entry.prices.month!, trial: { interval: 'day', count: days } } } } : entry)),
})

/** The billing read of a manager on `subscription`. */
const holding = (subscription: Subscription | null) => billingRead({ subscription })

/** A billing manager on `productId`, its period ending on PERIOD_END. */
function subscribedTo(productId: string, fields: Partial<Subscription> = {}, pricing: Pricing = PRICING): MockBackend {
  const [plan, interval] = productId === 'prod_pro_year' ? ['pro', 'year'] as const : [productId.replace(/^prod_/, ''), 'month'] as const
  return mockBackend({
    user: {},
    queries: {
      'backend:getBilling': holding(subscriptionRead(plan, { id: 'sub_1', interval, currentPeriodEnd: Date.parse(PERIOD_END), ...fields })),
      'backend:getFeatures': { plans: [productId], benefits: [] },
      'backend:getPricing': pricing,
    },
  })
}

beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})

async function billingState(): Promise<UseBillingReturn> {
  let billing!: UseBillingReturn
  await mountSuspended(defineComponent({
    setup() {
      billing = useBilling()
      return () => h('div')
    },
  }))
  await flushPromises()
  return billing
}

describe('useBilling().changeOf', () => {
  /** A price as a switch to it names it, its own trial with it, as `pricing` lists it. */
  const to = (key: string, interval: 'month' | 'year' = 'month', pricing: Pricing = PRICING) => ({ plan: key, interval, trial: pricing.plans.find(entry => entry.key === key)?.prices[interval]?.trial ?? null })

  it('waits for the paid year\'s end when a yearly price is left for a monthly one, settling nothing mid-period', async () => {
    subscribedTo('prod_pro_year')
    const billing = await billingState()
    expect(billing.changeOf(to('team'))).toEqual({
      plan: 'team',
      interval: 'month',
      fromInterval: 'year',
      applies: 'period_end',
      appliesAt: new Date(PERIOD_END),
      proration: 'none',
      trial: false,
      rule: 'paid_year',
    })
    expect(billing.changeOf(to('pro'))).toMatchObject({ plan: 'pro', applies: 'period_end', rule: 'paid_year' })
  })

  it('waits for the paid period\'s end when the price charges less than the subscription does, and says so', async () => {
    subscribedTo('prod_team', { amount: 2900, currency: 'usd' })
    const billing = await billingState()
    const cheaper = { plan: 'pro', interval: 'month' as const, amount: 900, currency: 'usd' }
    expect(billing.changeOf(cheaper)).toEqual({ plan: 'pro', interval: 'month', fromInterval: 'month', applies: 'period_end', appliesAt: new Date(PERIOD_END), proration: 'none', trial: false, rule: 'cheaper' })
    // More money now, an equal price, one in another currency or with no amount: at once.
    for (const more of [{ interval: 'year' as const, amount: 9000 }, { amount: 2900 }, { currency: 'eur' }, { amount: undefined }]) {
      expect(billing.changeOf({ ...cheaper, ...more })).toMatchObject({ applies: 'now', rule: null })
    }
  })

  it('takes a cheaper price at once in a trial, where nothing was paid', async () => {
    subscribedTo('prod_team', { ...trialing(3), amount: 2900, currency: 'usd' })
    expect((await billingState()).changeOf({ plan: 'pro', interval: 'month', amount: 900, currency: 'usd' })).toMatchObject({ applies: 'now', trial: true, rule: null })
  })

  it('applies any other change at once, settling the period now', async () => {
    subscribedTo('prod_pro')
    const billing = await billingState()
    expect(billing.changeOf(to('pro', 'year'))).toEqual({ plan: 'pro', interval: 'year', fromInterval: 'month', applies: 'now', appliesAt: null, proration: 'now', trial: false, rule: null })
    expect(billing.changeOf(to('team'))).toMatchObject({ applies: 'now', proration: 'now', trial: false, rule: null })
  })

  it('carries a trial over to a plan with a trial of its own, settling nothing', async () => {
    subscribedTo('prod_pro', trialing(3), withTrial('team', 14))
    const billing = await billingState()
    expect(billing.changeOf(to('team', 'month', withTrial('team', 14)))).toMatchObject({ applies: 'now', appliesAt: null, proration: 'none', trial: true, rule: null })
    // Without the price's trial, a running one reads as carried over.
    expect(billing.changeOf({ plan: 'team', interval: 'month' })).toMatchObject({ proration: 'none', trial: true })
  })

  it('ends a trial with a first payment on a plan with no trial, or one counted from the trial\'s start that is over', async () => {
    subscribedTo('prod_pro', trialing(3))
    expect((await billingState()).changeOf(to('team'))).toMatchObject({ applies: 'now', proration: 'now', trial: true })
    // A 7-day trial counted from a start 10 days ago ran out already.
    subscribedTo('prod_pro', trialing(10), withTrial('team', 7))
    expect((await billingState()).changeOf(to('team', 'month', withTrial('team', 7)))).toMatchObject({ applies: 'now', proration: 'now', trial: true })
  })

  it('waits for a trial\'s end from a yearly price to a monthly one', async () => {
    const trial = trialing(3)
    subscribedTo('prod_pro_year', trial, withTrial('team', 14))
    expect((await billingState()).changeOf(to('team', 'month', withTrial('team', 14)))).toMatchObject({ applies: 'period_end', appliesAt: new Date(trial.currentPeriodEnd), proration: 'none', trial: true, rule: 'paid_year' })
  })

  it('has nothing to preview for the price it is on, the free plan, a gifted pass, or no subscription', async () => {
    const backend = subscribedTo('prod_pro')
    const billing = await billingState()
    expect(billing.changeOf(to('pro'))).toBeNull()
    backend.state.queries['backend:getBilling'] = holding(subscriptionRead('free', { id: 'sub_free', interval: null, free: true }))
    await flushPromises()
    expect(billing.changeOf(to('team'))).toBeNull()
    backend.state.queries['backend:getBilling'] = holding(subscriptionRead('pro', { id: 'pass:sub_pass', interval: null, pass: { plan: 'pro', months: 3, startedAt: 0, endsAt: 1 } }))
    await flushPromises()
    expect(billing.changeOf(to('team'))).toBeNull()
    backend.state.queries['backend:getBilling'] = holding(null)
    await flushPromises()
    expect(billing.changeOf(to('team'))).toBeNull()
  })
})

const part = (wrapper: VueWrapper, family: string, name: string) => wrapper.find(`[data-${family}="${name}"]`)

describe('<PricingTable>\'s switch confirmation', () => {
  async function table(): Promise<VueWrapper> {
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body })
    await flushPromises()
    return wrapper
  }
  const card = (wrapper: VueWrapper, name: string) => wrapper.findAll('[data-pricing="plan"]').find(entry => entry.find('[data-pricing="plan-name"]').text().startsWith(name))!

  it('asks first: the price, that the switch happens now and settles the period, then switches on "Switch and pay now", settling it at once', async () => {
    const backend = subscribedTo('prod_pro')
    const wrapper = await table()
    const button = card(wrapper, 'Team').find('[data-pricing="plan-action"]')
    expect(button.attributes('data-intent')).toBe('upgrade')
    expect(button.attributes('aria-expanded')).toBe('false')
    await button.trigger('click')
    expect(button.attributes('aria-expanded')).toBe('true')
    const group = card(wrapper, 'Team').find('[data-pricing="change-confirm"]')
    expect(group.attributes('role')).toBe('group')
    expect(group.attributes('data-applies')).toBe('now')
    expect(button.attributes('aria-controls')).toBe(group.attributes('id'))
    expect(part(wrapper, 'pricing', 'change-title').text()).toBe('Switch to Team?')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once, and the difference for this period is settled now.')
    // Nothing changed before the confirmation, and its button names the payment.
    expect(backend.callsTo('backend:changePlan')).toEqual([])
    expect(part(wrapper, 'pricing', 'confirm-change').text()).toBe('Switch and pay now')
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    // The difference is charged now, as the confirmation says, whatever the organization's default.
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'team', interval: 'month' }])
    expect(wrapper.emitted('plan-changed')).toEqual([['team']])
    expect(part(wrapper, 'pricing', 'change-confirm').exists()).toBe(false)
  })

  it('says a switch from a yearly price to a monthly one waits for the paid year\'s end, on its date', async () => {
    subscribedTo('prod_pro_year')
    const wrapper = await table()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-confirm').attributes('data-applies')).toBe('period_end')
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe(`$29/mo from ${date}. The period you paid for runs out first: the switch happens when it ends.`)
  })

  it('names no payment on the button of a switch that charges nothing now: a cheaper plan, a paid year, a trial that carries over', async () => {
    for (const [backend, target] of [
      [() => subscribedTo('prod_team', { amount: 2900 }), 'Pro'],
      [() => subscribedTo('prod_pro_year'), 'Team'],
      [() => subscribedTo('prod_pro', trialing(3), withTrial('team', 14)), 'Team'],
    ] as const) {
      backend()
      const wrapper = await table()
      await card(wrapper, target).find('[data-pricing="plan-action"]').trigger('click')
      expect(part(wrapper, 'pricing', 'confirm-change').text()).toBe('Confirm switch')
      wrapper.unmount()
    }
  })

  it('says a switch during a trial carries the trial over, or ends it with a first payment', async () => {
    const backend = subscribedTo('prod_pro', trialing(3), withTrial('team', 14))
    const wrapper = await table()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once and your trial carries over: nothing is charged until it ends.')
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'team', interval: 'month' }])
    wrapper.unmount()
    subscribedTo('prod_pro', trialing(3))
    const ends = await table()
    await card(ends, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(ends, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once and ends your trial, so the first payment is charged now.')
    expect(part(ends, 'pricing', 'confirm-change').text()).toBe('Switch and pay now')
  })

  it('switches nothing once the trial that covered the switch ran out under the open confirmation, and says what it costs now', async () => {
    const backend = subscribedTo('prod_pro', trialing(3), withTrial('team', 4))
    const wrapper = await table()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-when').text()).toContain('nothing is charged until it ends')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY })
    try {
      await part(wrapper, 'pricing', 'confirm-change').trigger('click')
      await flushPromises()
      expect(backend.callsTo('backend:changePlan')).toEqual([])
      expect(part(wrapper, 'pricing', 'change-when').text()).toContain('the first payment is charged now')
      expect(wrapper.text()).toContain('Your trial no longer covers this switch')
      await part(wrapper, 'pricing', 'confirm-change').trigger('click')
      await flushPromises()
      expect(backend.callsTo('backend:changePlan')).toHaveLength(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('states the price in the subscription\'s currency, which the provider keeps, on a page in another', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'usd' })
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : PRICING)
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body, route: '/pricing?currency=eur' })
    await flushPromises()
    expect(card(wrapper, 'Team').find('[data-pricing="plan-price"]').text()).toContain('€27')
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once, and the difference for this period is settled now.')
  })

  it('offers no switch to a plan with no price in the subscription\'s currency, which the provider would refuse', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'eur' })
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros('usd') : PRICING)
    const wrapper = await table()
    expect(card(wrapper, 'Team').find('[data-pricing="plan-action"]').exists()).toBe(false)
    expect(backend.callsTo('backend:changePlan')).toEqual([])
  })

  it('asks a gifted plan\'s holder too, saying the switch is a checkout that ends the gift, then checks the plan out', async () => {
    const backend = mockBackend({
      user: {},
      queries: {
        'backend:getBilling': holding(subscriptionRead('pro', { id: 'pass:sub_pass', interval: null, currentPeriodEnd: Date.parse(PERIOD_END), pass: { plan: 'pro', months: 3, startedAt: Date.parse('2099-01-15T00:00:00.000Z'), endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })),
        'backend:getFeatures': { plans: ['prod_pass'], benefits: [] },
        'backend:getPricing': PRICING,
      },
    })
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/team' }))
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body, props: { redirect: false } })
    await flushPromises()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-confirm').attributes('data-applies')).toBe('checkout')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from checkout on. Your gifted plan stops once you check out, and the time left on it doesn\'t carry over.')
    // The provider switches no pass (the server refuses it, a free product): its checkout replaces it in place.
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:changePlan')).toEqual([])
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ plan: 'team', interval: 'month' })])
    expect(wrapper.emitted('checkout-opened')).toEqual([['https://checkout.example.com/team']])
    expect(part(wrapper, 'pricing', 'change-confirm').exists()).toBe(false)
  })

  it('names the billing period on the plan\'s own card, and closes on "Not now" or Escape with focus back on its button', async () => {
    const backend = subscribedTo('prod_pro')
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body, props: { interval: 'year' } })
    await flushPromises()
    const button = card(wrapper, 'Pro').find('[data-pricing="plan-action"]')
    expect(button.attributes('data-intent')).toBe('switch')
    await button.trigger('click')
    expect(part(wrapper, 'pricing', 'change-title').text()).toBe('Switch to Pro, billed yearly?')
    await part(wrapper, 'pricing', 'change-back').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'pricing', 'change-confirm').exists()).toBe(false)
    expect(document.activeElement).toBe(button.element)
    await button.trigger('click')
    await part(wrapper, 'pricing', 'change-confirm').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(part(wrapper, 'pricing', 'change-confirm').exists()).toBe(false)
    expect(backend.callsTo('backend:changePlan')).toEqual([])
  })
})

describe('the plan section\'s switch and pause', () => {
  async function section(): Promise<VueWrapper> {
    const wrapper = await mountSuspended(WorkspaceSettings, { props: { sections: ['billing'] }, attachTo: document.body })
    await flushPromises()
    return wrapper
  }

  it('lists every other price on sale, says what switching to one does, and switches on the confirmation', async () => {
    const backend = subscribedTo('prod_pro')
    // The backend's own records hold the new plan by the time the call returns.
    backend.stub('backend:changePlan', () => {
      backend.state.queries['backend:getBilling'] = holding(subscriptionRead('pro', { id: 'sub_1', interval: 'year', currentPeriodEnd: Date.parse(PERIOD_END) }))
      return null
    })
    const wrapper = await section()
    const toggle = part(wrapper, 'settings', 'change-plan')
    expect(toggle.text()).toBe('Change plan')
    await toggle.trigger('click')
    const select = part(wrapper, 'settings', 'switch-select')
    expect(select.findAll('option').map(option => option.text())).toEqual(['Choose a plan', 'Pro, billed yearly · $90/yr', 'Team, billed monthly · $29/mo'])
    await select.setValue('pro:year')
    expect(part(wrapper, 'settings', 'change-title').text()).toBe('Switch to Pro, billed yearly?')
    expect(part(wrapper, 'settings', 'change-when').text()).toContain('The switch happens at once')
    await part(wrapper, 'settings', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'pro', interval: 'year' }])
    expect(wrapper.emitted('plan-changed')).toEqual([['pro', 'year']])
    expect(part(wrapper, 'settings', 'message').text()).toBe('The plan is now Pro, billed yearly.')
    expect(part(wrapper, 'settings', 'switch-picker').exists()).toBe(false)
  })

  it('switches nothing once the trial that covered the switch ran out under the open confirmation, and says what it costs now', async () => {
    const backend = subscribedTo('prod_pro', trialing(3), withTrial('team', 4))
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    await part(wrapper, 'settings', 'switch-select').setValue('team:month')
    expect(part(wrapper, 'settings', 'change-when').text()).toContain('nothing is charged until it ends')
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY })
    try {
      await part(wrapper, 'settings', 'confirm-change').trigger('click')
      await flushPromises()
      expect(backend.callsTo('backend:changePlan')).toEqual([])
      expect(part(wrapper, 'settings', 'change-when').text()).toContain('the first payment is charged now')
      expect(part(wrapper, 'settings', 'message').text()).toContain('Your trial no longer covers this switch')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('prices the switch in the subscription\'s currency, which the provider keeps, not the one the visitor\'s country suggests', async () => {
    const detected = useState<string | null>('backend:pricing:detected-currency')
    const before = detected.value
    detected.value = 'eur'
    try {
      const backend = subscribedTo('prod_pro', { currency: 'usd' })
      backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'usd' ? PRICING : inEuros())
      const wrapper = await section()
      await part(wrapper, 'settings', 'change-plan').trigger('click')
      expect(part(wrapper, 'settings', 'switch-select').findAll('option').map(option => option.text())).toEqual(['Choose a plan', 'Pro, billed yearly · $90/yr', 'Team, billed monthly · $29/mo'])
    }
    finally {
      detected.value = before
    }
  })

  it('lists no price the subscription\'s currency has none for, which the provider would refuse to switch to', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'eur' })
    backend.state.queries['backend:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros('usd') : PRICING)
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    expect(part(wrapper, 'settings', 'switch-select').findAll('option').map(option => option.text())).toEqual(['Choose a plan', 'Pro, billed yearly · €88/yr'])
  })

  it('says a yearly plan\'s switch to monthly waits for the year\'s end, and announces it as scheduled', async () => {
    subscribedTo('prod_pro_year')
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    await part(wrapper, 'settings', 'switch-select').setValue('team:month')
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(part(wrapper, 'settings', 'change-when').text()).toContain(`from ${date}. The period you paid for runs out first`)
    await part(wrapper, 'settings', 'confirm-change').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'settings', 'message').text()).toBe(`On ${date}, the plan switches to Team, billed monthly.`)
  })

  it('says a yearly plan\'s switch to monthly during its trial waits for the trial\'s end', async () => {
    subscribedTo('prod_pro_year', trialing(3))
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    await part(wrapper, 'settings', 'switch-select').setValue('team:month')
    expect(part(wrapper, 'settings', 'change-when').text()).toBe('$29/mo once your trial ends: the switch happens then.')
  })

  it('closes the switch and the pause on Escape, focus back on the button that opened each', async () => {
    subscribedTo('prod_pro')
    const wrapper = await section()
    for (const [toggle, group] of [['change-plan', 'switch-picker'], ['pause', 'pause-confirm']] as const) {
      const button = part(wrapper, 'settings', toggle)
      await button.trigger('click')
      await part(wrapper, 'settings', group).trigger('keydown', { key: 'Escape' })
      await flushPromises()
      expect(part(wrapper, 'settings', group).exists(), group).toBe(false)
      expect(button.attributes('aria-expanded')).toBe('false')
      expect(document.activeElement, toggle).toBe(button.element)
    }
  })

  it('offers no switch while the plan is set to end, paused, or already changing', async () => {
    for (const fields of [{ cancelAtPeriodEnd: true }, { status: 'paused' }, { pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse(PERIOD_END) } }] satisfies Partial<Subscription>[]) {
      subscribedTo('prod_pro', fields)
      const wrapper = await section()
      expect(part(wrapper, 'settings', 'change-plan').exists(), JSON.stringify(fields)).toBe(false)
      wrapper.unmount()
    }
  })

  it('pauses from the period\'s end for the months picked, resuming by itself after them', async () => {
    const backend = subscribedTo('prod_pro')
    const wrapper = await section()
    const toggle = part(wrapper, 'settings', 'pause')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const group = part(wrapper, 'settings', 'pause-confirm')
    expect(group.attributes('role')).toBe('group')
    expect(group.findAll('[data-settings="pause-length"]').map(length => length.text())).toEqual(['1 month', '2 months', '3 months'])
    await group.findAll('input[type="radio"]')[1]!.setValue(true)
    await part(wrapper, 'settings', 'confirm-pause').trigger('click')
    await flushPromises()
    const resumesAt = Date.parse('2099-05-15T00:00:00.000Z')
    expect(backend.callsTo('backend:pauseSubscription')).toEqual([{ subscriptionId: 'sub_1', resumesAt }])
    expect(wrapper.emitted('plan-paused')).toEqual([[resumesAt]])
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(resumesAt)
    expect(part(wrapper, 'settings', 'message').text()).toBe(`The plan pauses when this period ends and resumes ${date}.`)
  })

  it('resumes on the month\'s last day when it is shorter than the period\'s end day, as the provider counts months', async () => {
    const backend = subscribedTo('prod_pro', { currentPeriodEnd: Date.parse('2099-01-31T00:00:00.000Z') })
    const wrapper = await section()
    await part(wrapper, 'settings', 'pause').trigger('click')
    await part(wrapper, 'settings', 'confirm-pause').trigger('click')
    await flushPromises()
    // Jan 31 and a month is Feb 28, never Mar 3.
    expect(backend.callsTo('backend:pauseSubscription')).toEqual([{ subscriptionId: 'sub_1', resumesAt: Date.parse('2099-02-28T00:00:00.000Z') }])
  })

  it('offers no pause with one scheduled already, on a plan set to end, past due, or in its trial', async () => {
    for (const fields of [{ resumesAt: Date.parse('2099-06-01T00:00:00.000Z') }, { cancelAtPeriodEnd: true }, { status: 'past_due' }, { status: 'trialing', trialEnd: Date.parse(PERIOD_END) }] satisfies Partial<Subscription>[]) {
      subscribedTo('prod_pro', fields)
      const wrapper = await section()
      expect(part(wrapper, 'settings', 'pause').exists(), JSON.stringify(fields)).toBe(false)
      wrapper.unmount()
    }
  })
})

describe('<PricingTable> and its address', () => {
  /** A billing manager on no plan yet, with a pack on sale too. */
  function buyer(): MockBackend {
    const backend = mockBackend({
      user: {},
      queries: {
        'backend:getBilling': holding(null),
        'backend:getPricing': { ...PRICING, packs: [{ key: 'credits100', productId: 'prod_pack', name: '100 credits', description: null, amount: 500, currency: 'usd', isBestValue: false }] },
      },
    })
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
    return backend
  }

  it('shows the yearly prices a ?interval=year link asks for', async () => {
    buyer()
    const wrapper = await mountSuspended(PricingTable, { route: '/pricing?interval=year' })
    await flushPromises()
    expect(wrapper.find('[data-pricing="plan"]').attributes('data-interval')).toBe('year')
  })

  it('brings the card a ?plan= link asks for into view', async () => {
    buyer()
    const scrolled: string[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.querySelector('[data-pricing="plan-name"]')?.textContent ?? '')
    }
    try {
      await mountSuspended(PricingTable, { route: '/pricing?plan=team' })
      await flushPromises()
    }
    finally {
      HTMLElement.prototype.scrollIntoView = original
    }
    expect(scrolled).toEqual(['Team'])
  })

  it('returns a plan\'s checkout and a pack\'s each where `successUrl` says', async () => {
    const backend = buyer()
    // A redirect checkout moves the page: the site's origin is read before it does.
    const origin = window.location.origin
    const wrapper = await mountSuspended(PricingTable, { props: { redirect: false, successUrl: { plan: chosen => `/welcome?plan=${chosen.key}`, pack: '/credits' } } })
    await flushPromises()
    await wrapper.find('[data-pricing="plan-action"][data-intent="subscribe"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-pricing="digital-consent-box"]').setValue(true)
    await wrapper.find('[data-pricing="pack-action"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout').map(call => [(call as { plan?: string, pack?: string }).plan ?? (call as { pack?: string }).pack, (call as { successUrl: string }).successUrl])).toEqual([
      ['pro', `${origin}/welcome?plan=pro`],
      ['credits100', `${origin}/credits`],
    ])
  })
})
