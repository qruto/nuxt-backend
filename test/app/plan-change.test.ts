import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import type { PricedPlan, Pricing } from '#hub/billing-records'
import { createBackendMock, resetBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import { useBilling, type UseBillingReturn } from '../../src/runtime/billing/composables/use-billing'
import { stubNewTab } from '../helpers/new-tab'
import { registerComponents } from '../helpers/register-components'

await registerComponents('PricingTable', 'WorkspaceSettings', 'CancelFlow')
const { default: PricingTable } = await import('../../src/runtime/billing/components/PricingTable.vue')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')

// A plan change, previewed and confirmed, over the backend mock: what
// `useBilling().changeOf` says a switch made with `proration: 'invoice'`
// does (a yearly price left for a monthly one waits for the paid year's
// end, anything else applies at once and settles the period now; during a
// trial the trial carries over, or ends with a first payment), the one
// confirmation <PricingTable> and the plan section of <WorkspaceSettings>
// ask before `changePlan`, which then passes that proration whatever the
// organization's default, plus the section's pause of one to three months.

enableAutoUnmount(afterEach)
// A checkout opens in a new tab: a blank one of the test's own, so nothing loads.
beforeEach(() => void stubNewTab())
afterEach(() => void vi.restoreAllMocks())
afterEach(() => resetBackendMock())

const PRODUCTS = {
  'pro': { id: 'prod_pro', name: 'Pro', recurringInterval: 'month' },
  'pro:year': { id: 'prod_pro_year', name: 'Pro', recurringInterval: 'year' },
  'team': { id: 'prod_team', name: 'Team', recurringInterval: 'month' },
}
const PERIOD_END = '2099-03-15T00:00:00.000Z'
const DAY = 24 * 60 * 60 * 1000
/** The products, `key`'s granting a trial of `days`. */
const withTrial = (key: keyof typeof PRODUCTS, days: number) => ({ ...PRODUCTS, [key]: { ...PRODUCTS[key], trialInterval: 'day', trialIntervalCount: days } })
/** A subscription in a 14-day trial that started `daysAgo` days ago. */
const trialing = (daysAgo: number) => {
  const start = Date.now() - daysAgo * DAY
  const end = new Date(start + 14 * DAY).toISOString()
  return { status: 'trialing', trialStart: new Date(start).toISOString(), trialEnd: end, currentPeriodEnd: end }
}

const price = (productId: string, amount: number, interval: 'month' | 'year') => ({ productId, amount, currency: 'usd', monthly: interval === 'year' ? amount / 12 : amount })
const plan = (key: string, name: string, prices: PricedPlan['prices']): PricedPlan => ({ key, name, description: null, retired: false, prices, features: [], featureKeys: [] })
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

/** A billing manager on `productId`, its period ending on PERIOD_END. */
function subscribedTo(productId: string, fields: Record<string, unknown> = {}, products: Record<string, unknown> = PRODUCTS): BackendMock {
  const key = Object.entries(PRODUCTS).find(([, product]) => product.id === productId)![0]
  return createBackendMock({
    user: {},
    queries: {
      'billing:getConfiguredProducts': products,
      'billing:getBillingAccess': { canManage: true },
      'billing:getCurrentSubscription': { id: 'sub_1', status: 'active', productId, productKey: key, recurringInterval: PRODUCTS[key as keyof typeof PRODUCTS].recurringInterval, currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: false, pendingChange: null, resumesAt: null, ...fields },
      'billing:getFeatures': { plans: [productId], benefits: [] },
      'billing:getPricing': PRICING,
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
  it('waits for the paid year\'s end when a yearly price is left for a monthly one, settling nothing mid-period', async () => {
    subscribedTo('prod_pro_year')
    const billing = await billingState()
    expect(billing.changeOf('prod_team')).toEqual({
      productId: 'prod_team',
      plan: 'team',
      interval: 'month',
      fromInterval: 'year',
      applies: 'period_end',
      appliesAt: new Date(PERIOD_END),
      proration: 'none',
      trial: false,
      rule: 'paid_year',
    })
    expect(billing.changeOf('prod_pro')).toMatchObject({ plan: 'pro', applies: 'period_end', rule: 'paid_year' })
  })

  it('applies any other change at once, settling the period now', async () => {
    subscribedTo('prod_pro')
    const billing = await billingState()
    expect(billing.changeOf('prod_pro_year')).toEqual({ productId: 'prod_pro_year', plan: 'pro', interval: 'year', fromInterval: 'month', applies: 'now', appliesAt: null, proration: 'now', trial: false, rule: null })
    expect(billing.changeOf('prod_team')).toMatchObject({ applies: 'now', proration: 'now', trial: false, rule: null })
  })

  it('carries a trial over to a plan with a trial of its own, settling nothing', async () => {
    subscribedTo('prod_pro', trialing(3), withTrial('team', 14))
    const billing = await billingState()
    expect(billing.changeOf('prod_team')).toMatchObject({ applies: 'now', appliesAt: null, proration: 'none', trial: true, rule: null })
  })

  it('ends a trial with a first payment on a plan with no trial, or one counted from the trial\'s start that is over', async () => {
    subscribedTo('prod_pro', trialing(3))
    expect((await billingState()).changeOf('prod_team')).toMatchObject({ applies: 'now', proration: 'now', trial: true })
    // A 7-day trial counted from a start 10 days ago ran out already.
    subscribedTo('prod_pro', trialing(10), withTrial('team', 7))
    expect((await billingState()).changeOf('prod_team')).toMatchObject({ applies: 'now', proration: 'now', trial: true })
  })

  it('waits for a trial\'s end from a yearly price to a monthly one', async () => {
    const trial = trialing(3)
    subscribedTo('prod_pro_year', trial, withTrial('team', 14))
    expect((await billingState()).changeOf('prod_team')).toMatchObject({ applies: 'period_end', appliesAt: new Date(trial.currentPeriodEnd), proration: 'none', trial: true, rule: 'paid_year' })
  })

  it('has nothing to preview for the product it is on, the free plan, a gifted pass, or no subscription', async () => {
    const backend = subscribedTo('prod_pro')
    const billing = await billingState()
    expect(billing.changeOf('prod_pro')).toBeNull()
    backend.state.queries['billing:getCurrentSubscription'] = { id: 'sub_free', status: 'active', productId: 'prod_free', free: true }
    await flushPromises()
    expect(billing.changeOf('prod_team')).toBeNull()
    backend.state.queries['billing:getCurrentSubscription'] = { id: 'sub_pass', status: 'active', productId: 'prod_pass', pass: { plan: 'pro', months: 3, startedAt: 0, endsAt: 1 } }
    await flushPromises()
    expect(billing.changeOf('prod_team')).toBeNull()
    backend.state.queries['billing:getCurrentSubscription'] = null
    await flushPromises()
    expect(billing.changeOf('prod_team')).toBeNull()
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

  it('asks first: the price, that the switch happens now and settles the period, then switches on "Confirm switch", settling it at once', async () => {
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
    // Nothing changed before the confirmation.
    expect(backend.callsTo('billing:updateSubscription')).toEqual([])
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    // The difference is charged now, as the confirmation says, whatever the organization's default.
    expect(backend.callsTo('billing:updateSubscription')).toEqual([{ subscriptionId: undefined, productId: 'prod_team', proration: 'invoice' }])
    expect(wrapper.emitted('plan-changed')).toEqual([['team']])
    expect(part(wrapper, 'pricing', 'change-confirm').exists()).toBe(false)
  })

  it('says a switch from a yearly price to a monthly one waits for the paid year\'s end, on its date', async () => {
    subscribedTo('prod_pro_year')
    const wrapper = await table()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-confirm').attributes('data-applies')).toBe('period_end')
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe(`$29/mo from ${date}. The year you paid for runs out first: the switch happens when it ends.`)
  })

  it('says a switch during a trial carries the trial over, or ends it with a first payment', async () => {
    const backend = subscribedTo('prod_pro', trialing(3), withTrial('team', 14))
    const wrapper = await table()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once and your trial carries over: nothing is charged until it ends.')
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('billing:updateSubscription')).toEqual([{ subscriptionId: undefined, productId: 'prod_team', proration: 'invoice' }])
    wrapper.unmount()
    subscribedTo('prod_pro', trialing(3))
    const ends = await table()
    await card(ends, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(ends, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once and ends your trial, so the first payment is charged now.')
  })

  it('states the price in the subscription\'s currency, which the provider keeps, on a page in another', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'usd' })
    backend.state.queries['billing:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros() : PRICING)
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body, route: '/pricing?currency=eur' })
    await flushPromises()
    expect(card(wrapper, 'Team').find('[data-pricing="plan-price"]').text()).toContain('€27')
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from now on. The switch happens at once, and the difference for this period is settled now.')
  })

  it('offers no switch to a plan with no price in the subscription\'s currency, which the provider would refuse', async () => {
    const backend = subscribedTo('prod_pro', { currency: 'eur' })
    backend.state.queries['billing:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros('usd') : PRICING)
    const wrapper = await table()
    expect(card(wrapper, 'Team').find('[data-pricing="plan-action"]').exists()).toBe(false)
    expect(backend.callsTo('billing:updateSubscription')).toEqual([])
  })

  it('asks a gifted plan\'s holder too, saying the switch is a checkout that ends the gift, then checks the plan out', async () => {
    const backend = createBackendMock({
      user: {},
      queries: {
        'billing:getConfiguredProducts': PRODUCTS,
        'billing:getBillingAccess': { canManage: true },
        'billing:getCurrentSubscription': { id: 'sub_pass', status: 'active', productId: 'prod_pass', currentPeriodEnd: PERIOD_END, cancelAtPeriodEnd: false, pendingChange: null, resumesAt: null, pass: { plan: 'pro', months: 3, startedAt: Date.parse('2099-01-15T00:00:00.000Z'), endsAt: Date.parse('2099-04-15T00:00:00.000Z') } },
        'billing:getFeatures': { plans: ['prod_pass'], benefits: [] },
        'billing:getPricing': PRICING,
      },
    })
    backend.stub('billing:generateCheckoutLink', () => ({ url: 'https://checkout.example.com/team' }))
    const wrapper = await mountSuspended(PricingTable, { attachTo: document.body, props: { redirect: false } })
    await flushPromises()
    await card(wrapper, 'Team').find('[data-pricing="plan-action"]').trigger('click')
    expect(part(wrapper, 'pricing', 'change-confirm').attributes('data-applies')).toBe('checkout')
    expect(part(wrapper, 'pricing', 'change-when').text()).toBe('$29/mo from checkout on. Your gifted plan stops once you check out, and the time left on it does not carry over.')
    // The provider switches no pass (the server refuses it, a free product): its checkout replaces it in place.
    await part(wrapper, 'pricing', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('billing:updateSubscription')).toEqual([])
    expect(backend.callsTo('billing:generateCheckoutLink')).toEqual([expect.objectContaining({ productIds: ['prod_team'] })])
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
    expect(backend.callsTo('billing:updateSubscription')).toEqual([])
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
    const wrapper = await section()
    const toggle = part(wrapper, 'settings', 'change-plan')
    expect(toggle.text()).toBe('Change plan')
    await toggle.trigger('click')
    const select = part(wrapper, 'settings', 'switch-select')
    expect(select.findAll('option').map(option => option.text())).toEqual(['Choose a plan', 'Pro, billed yearly · $90/yr', 'Team, billed monthly · $29/mo'])
    await select.setValue('prod_pro_year')
    expect(part(wrapper, 'settings', 'change-title').text()).toBe('Switch to Pro, billed yearly?')
    expect(part(wrapper, 'settings', 'change-when').text()).toContain('The switch happens at once')
    await part(wrapper, 'settings', 'confirm-change').trigger('click')
    await flushPromises()
    expect(backend.callsTo('billing:updateSubscription')).toEqual([{ subscriptionId: undefined, productId: 'prod_pro_year', proration: 'invoice' }])
    expect(wrapper.emitted('plan-changed')).toEqual([['prod_pro_year']])
    expect(part(wrapper, 'settings', 'message').text()).toBe('The plan is now Pro, billed yearly.')
    expect(part(wrapper, 'settings', 'switch-picker').exists()).toBe(false)
  })

  it('prices the switch in the subscription\'s currency, which the provider keeps, not the one the visitor\'s country suggests', async () => {
    const detected = useState<string | null>('backend:pricing:detected-currency')
    const before = detected.value
    detected.value = 'eur'
    try {
      const backend = subscribedTo('prod_pro', { currency: 'usd' })
      backend.state.queries['billing:getPricing'] = (args: { currency?: string }) => (args.currency === 'usd' ? PRICING : inEuros())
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
    backend.state.queries['billing:getPricing'] = (args: { currency?: string }) => (args.currency === 'eur' ? inEuros('usd') : PRICING)
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    expect(part(wrapper, 'settings', 'switch-select').findAll('option').map(option => option.text())).toEqual(['Choose a plan', 'Pro, billed yearly · €88/yr'])
  })

  it('says a yearly plan\'s switch to monthly waits for the year\'s end, and announces it as scheduled', async () => {
    subscribedTo('prod_pro_year')
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    await part(wrapper, 'settings', 'switch-select').setValue('prod_team')
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(PERIOD_END))
    expect(part(wrapper, 'settings', 'change-when').text()).toContain(`from ${date}. The year you paid for runs out first`)
    await part(wrapper, 'settings', 'confirm-change').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'settings', 'message').text()).toBe(`On ${date}, the plan switches to Team, billed monthly.`)
  })

  it('says a yearly plan\'s switch to monthly during its trial waits for the trial\'s end', async () => {
    subscribedTo('prod_pro_year', trialing(3))
    const wrapper = await section()
    await part(wrapper, 'settings', 'change-plan').trigger('click')
    await part(wrapper, 'settings', 'switch-select').setValue('prod_team')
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
    for (const fields of [{ cancelAtPeriodEnd: true }, { status: 'paused' }, { pendingChange: { productId: 'prod_team', appliesAt: PERIOD_END } }]) {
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
    expect(backend.callsTo('billing:pauseSubscription')).toEqual([{ subscriptionId: undefined, resumesAt }])
    expect(wrapper.emitted('plan-paused')).toEqual([[resumesAt]])
    const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(resumesAt)
    expect(part(wrapper, 'settings', 'message').text()).toBe(`The plan pauses when this period ends and resumes ${date}.`)
  })

  it('resumes on the month\'s last day when it is shorter than the period\'s end day, as the provider counts months', async () => {
    const backend = subscribedTo('prod_pro', { currentPeriodEnd: '2099-01-31T00:00:00.000Z' })
    const wrapper = await section()
    await part(wrapper, 'settings', 'pause').trigger('click')
    await part(wrapper, 'settings', 'confirm-pause').trigger('click')
    await flushPromises()
    // Jan 31 and a month is Feb 28, never Mar 3.
    expect(backend.callsTo('billing:pauseSubscription')).toEqual([{ subscriptionId: undefined, resumesAt: Date.parse('2099-02-28T00:00:00.000Z') }])
  })

  it('offers no pause with one scheduled already, on a plan set to end, past due, or in its trial', async () => {
    for (const fields of [{ resumesAt: '2099-06-01T00:00:00.000Z' }, { cancelAtPeriodEnd: true }, { status: 'past_due' }, { status: 'trialing', trialEnd: PERIOD_END }]) {
      subscribedTo('prod_pro', fields)
      const wrapper = await section()
      expect(part(wrapper, 'settings', 'pause').exists(), JSON.stringify(fields)).toBe(false)
      wrapper.unmount()
    }
  })
})

describe('<PricingTable> and its address', () => {
  /** A billing manager on no plan yet, with a pack on sale too. */
  function buyer(): BackendMock {
    const backend = createBackendMock({
      user: {},
      queries: {
        'billing:getConfiguredProducts': PRODUCTS,
        'billing:getBillingAccess': { canManage: true },
        'billing:getCurrentSubscription': null,
        'billing:getPricing': { ...PRICING, packs: [{ key: 'credits100', productId: 'prod_pack', name: '100 credits', description: null, amount: 500, currency: 'usd', isBestValue: false }] },
      },
    })
    backend.stub('billing:generateCheckoutLink', () => ({ url: 'https://checkout.example.com/1' }))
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
    await wrapper.find('[data-pricing="pack-action"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('billing:generateCheckoutLink').map(call => [(call as { productIds: string[] }).productIds[0], (call as { successUrl: string }).successUrl])).toEqual([
      ['prod_pro', `${origin}/welcome?plan=pro`],
      ['prod_pack', `${origin}/credits`],
    ])
  })
})
