import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData, useRouter, useState } from '#app'
import { backendError } from '#hub/errors'
import type { Pack, Plan, Pricing, Subscription } from '#hub/billing-records'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { usePricingTable, type UsePricingTableOptions, type UsePricingTableReturn } from '../../src/runtime/billing/composables/use-pricing-table'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

// usePricingTable over the backend mock, for a pricing page of an app's own:
// the cards joined with the live prices, the current one by its plan and
// interval; what each button does (a visitor signs in and comes back to the
// plan picked, a subscriber switches, anyone else checks out with the
// address's campaign and the page's promotion, one discount at a time, never
// blocked by a dead one); one action at a time, a failure held, not thrown.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => mockBackend().reset())

const price = (productId: string, amount: number, fields: Record<string, unknown> = {}) => ({ productId, amount, currency: 'usd', monthly: amount, ...fields })
const plan = (key: string, prices: Plan['prices'], fields: Partial<Plan> = {}): Plan => ({ key, name: key.toUpperCase(), description: null, retired: false, prices, features: [], featureKeys: [], ...fields })
const PACK: Pack = { key: 'small', productId: 'prod_small', name: 'Small', description: null, amount: 500, currency: 'eur', features: [], featureKeys: [], isBestValue: false, credits: { meter: 'credits', units: 50, rollover: true } }
const PRICING: Pricing = {
  plans: [
    plan('starter', { month: price('prod_starter', 500) }),
    plan('pro', { month: price('prod_pro', 900), year: price('prod_pro_year', 9000, { monthly: 750 }) }),
    plan('team', { year: price('prod_team_year', 29000, { monthly: 2416 }), month: price('prod_team', 2900, { archived: true }) }),
  ],
  packs: [PACK],
  currency: 'usd',
  currencies: ['usd'],
}
/** The pricing with the `launch` promotion, which Pro's monthly price and the pack carry. */
const PROMOTED: Pricing = {
  ...PRICING,
  promotion: { key: 'launch', name: 'Launch offer', percentOff: 20, duration: 'once', endsAt: '2099-12-31T00:00:00.000Z' },
  plans: [PRICING.plans[0]!, plan('pro', { month: price('prod_pro', 900, { promotion: { amount: 720, off: 180 } }), year: price('prod_pro_year', 9000) })],
  packs: [{ ...PACK, promotion: { amount: 400, off: 100 } }],
}
/** A gifted plan's pass on `plan`, ending in 2099. */
const passOn = (key: string): Subscription => subscriptionRead(key, { id: 'pass:sub_pass', interval: null, pass: { plan: key, months: 3, startedAt: 0, endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })

/** A billing manager on no plan yet, or on `subscription`, the pricing answered with `pricing`. */
function buyer(pricing: Pricing = PRICING, subscription: Subscription | null = null): MockBackend {
  const backend = mockBackend({ user: {}, queries: { 'backend:getPricing': pricing, 'backend:getBilling': billingRead({ subscription }) } })
  backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
  backend.stub('backend:changePlan', () => null)
  return backend
}

async function read(options: UsePricingTableOptions = {}, route = '/pricing', provide: Record<symbol, unknown> = {}): Promise<UsePricingTableReturn> {
  let table!: UsePricingTableReturn
  await mountSuspended(defineComponent({
    setup() {
      table = usePricingTable(options)
      return () => h('div')
    },
  }), { route, global: { provide } })
  await flushPromises()
  // The digital-content box, ticked: digital-consent.test.ts has what it asks.
  table.digitalConsent.value = true
  return table
}

/** Press a plan's button, as `v-bind="bind.planAction(plan)"` wires it. */
async function press(table: UsePricingTableReturn, key: string): Promise<void> {
  const bag = table.bind.planAction({ key, name: key }) as { onClick?: () => unknown }
  await bag.onClick?.()
  await flushPromises()
}

/** The checkouts started, as the deployment received them: the catalog item, and what each carried. */
const checkouts = (backend: MockBackend) => backend.callsTo('backend:createCheckout').map((call) => {
  const { plan, interval, pack, discount, discountCode, utm, currency } = call as Record<string, unknown>
  return { ...(pack ? { pack } : { plan, interval }), ...(discount ? { discount } : {}), ...(discountCode ? { discountCode } : {}), ...(utm ? { utm } : {}), ...(currency ? { currency } : {}) }
})

describe('usePricingTable: a checkout', () => {
  it('checks a plan out at the interval shown, with the campaign link\'s code and attribution, back where successUrl says', async () => {
    const backend = buyer()
    const table = await read({ successUrl: { plan: chosen => `/welcome?plan=${chosen.key}` } }, '/pricing?discount=PARTNER5&utm_source=newsletter')
    table.setInterval('year')
    await table.subscribe('pro')
    expect(checkouts(backend)).toEqual([{ plan: 'pro', interval: 'year', discountCode: 'PARTNER5', utm: { source: 'newsletter' } }])
    expect(backend.callsTo('backend:createCheckout')[0]).toMatchObject({ successUrl: `${window.location.origin}/welcome?plan=pro` })
  })

  it('puts the page\'s promotion in the code\'s place on a price it is offered on, and keeps the code elsewhere', async () => {
    const backend = buyer(PROMOTED)
    const table = await read({ discount: 'launch' }, '/pricing?discount=PARTNER5')
    await table.subscribe('pro')
    await table.subscribe('starter')
    await table.buyPack('small')
    expect(checkouts(backend)).toEqual([
      { plan: 'pro', interval: 'month', discount: 'launch' },
      { plan: 'starter', interval: 'month', discountCode: 'PARTNER5' },
      { pack: 'small', discount: 'launch' },
    ])
  })

  it('sends a promotion the campaign link\'s own code shows as that code', async () => {
    const backend = buyer(PROMOTED)
    const table = await read({ discount: 'LAUNCH20' }, '/pricing?discount=LAUNCH20')
    await table.subscribe('pro')
    expect(checkouts(backend)).toEqual([{ plan: 'pro', interval: 'month', discountCode: 'LAUNCH20' }])
  })

  it('says a discount the server refuses and takes it off the cards, sells at the regular price on the next press, the attribution kept, and holds any other refusal in error', async () => {
    const backend = buyer(PROMOTED)
    let refusals = 1
    backend.stub('backend:createCheckout', (args: { discount?: string }) => {
      if (args.discount && refusals-- > 0) throw backendError('invalid_input', { field: 'discount', reason: 'discount_refused' })
      return { url: 'https://checkout.example.com/2' }
    })
    const table = await read({ discount: 'launch' }, '/pricing?utm_source=newsletter')
    await table.subscribe('pro')
    expect(table.error.value).toMatchObject({ code: 'invalid_input', data: { reason: 'discount_refused' } })
    await table.subscribe('pro')
    expect(table.error.value).toBeNull()
    expect(checkouts(backend)).toEqual([
      { plan: 'pro', interval: 'month', discount: 'launch', utm: { source: 'newsletter' } },
      { plan: 'pro', interval: 'month', utm: { source: 'newsletter' } },
    ])
    backend.fail('backend:createCheckout', backendError('invalid_input', { field: 'plan' }))
    await table.subscribe('starter')
    expect(table.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
  })

  it('pays in the price\'s currency only where the catalog prices more than one', async () => {
    const single = buyer()
    await (await read()).buyPack('small')
    expect(checkouts(single)).toEqual([{ pack: 'small' }])
    clearNuxtData()
    const many = buyer({ ...PRICING, currencies: ['usd', 'eur'] })
    await (await read()).buyPack('small')
    expect(checkouts(many)).toEqual([{ pack: 'small', currency: 'eur' }])
  })

  it('offers a gifted plan\'s holder, who checks out, no plan promotion: theirs is a held plan', async () => {
    const backend = buyer(PROMOTED, passOn('starter'))
    const table = await read({ discount: 'launch' })
    await table.subscribe('pro')
    // `bind.planAction`'s button checks a gifted plan's holder out by the same rule.
    await press(table, 'pro')
    expect(checkouts(backend)).toEqual([{ plan: 'pro', interval: 'month' }, { plan: 'pro', interval: 'month' }])
  })

  it('returns a checkout where successUrl says, per kind: a path on the site made absolute, a full URL as it is, else the page it started on', async () => {
    const backend = buyer()
    const table = await read({ successUrl: { plan: chosen => `/welcome?plan=${chosen.key}`, pack: 'https://app.example.com/credits' } })
    await table.subscribe('pro')
    await table.buyPack('small')
    clearNuxtData()
    await (await read()).subscribe('pro')
    const urls = backend.callsTo('backend:createCheckout').map(call => (call as { successUrl?: string }).successUrl)
    expect(urls.slice(0, 2)).toEqual([`${window.location.origin}/welcome?plan=pro`, 'https://app.example.com/credits'])
    expect(urls[2]).not.toContain('/welcome')
  })

  it('hands a checkout\'s URL over with redirect off, and says when a pack\'s started', async () => {
    buyer()
    const onCheckoutOpened = vi.fn()
    const onToppedUp = vi.fn()
    const table = await read({ redirect: false, onCheckoutOpened, onToppedUp })
    await table.buyPack('small')
    expect(onCheckoutOpened).toHaveBeenCalledExactlyOnceWith('https://checkout.example.com/1')
    expect(onToppedUp).toHaveBeenCalledExactlyOnceWith('small')
  })

  it('does nothing for a key nothing on sale has', async () => {
    const backend = buyer()
    const table = await read()
    await table.subscribe('enterprise')
    await table.buyPack('huge')
    await press(table, 'enterprise')
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
    expect([table.pending.value, table.error.value]).toEqual([null, null])
  })
})

describe('usePricingTable: what a plan\'s button does', () => {
  it('offers a plan\'s trial to a visitor and to whoever has theirs left, and says "Subscribe" to who had it', async () => {
    const trial: Pricing = { ...PRICING, plans: [PRICING.plans[0]!, plan('pro', { month: price('prod_pro', 900, { trial: { interval: 'day', count: 7 } }) })] }
    const offered = async () => {
      const table = await read()
      const pro = table.plans.value.find(item => item.key === 'pro')!
      const action = table.planAction(pro)
      return [table.offersTrial(pro), action.kind === 'button' ? [action.idle, action.trial] : action.kind, table.billing.canTrial.value]
    }
    const backend = buyer(trial)
    expect(await offered()).toEqual([true, ['7-day free trial', true], true])
    // Theirs ran, in this workspace or another: the checkout would ask for the full price.
    backend.state.queries['backend:getBilling'] = billingRead({ canTrial: false })
    expect(await offered()).toEqual([false, ['Subscribe', false], false])
    mockBackend({ user: null, queries: { 'backend:getPricing': trial } })
    expect(await offered()).toEqual([true, 'sign-in', true])
  })

  it('offers no trial to a session whose billing is not read yet, as on the server, so the page hydrates to the same card', async () => {
    const trial: Pricing = { ...PRICING, plans: [plan('pro', { month: price('prod_pro', 900, { trial: { interval: 'day', count: 14 } }) })] }
    const card = (table: UsePricingTableReturn) => [table.offersTrial(table.plans.value[0]!), table.planAction(table.plans.value[0]!)]
    const backend = buyer(trial)
    // The server's render: the session came with the cookie, and the client holds no token.
    const server = await read({}, '/pricing', { [ConvexAuthStateKey as symbol]: { isLoading: computed(() => true), isAuthenticated: computed(() => false), isRefreshing: computed(() => false) } })
    // The browser's first: a token, and no answer.
    backend.state.queries['backend:getBilling'] = undefined
    const browser = await read()
    expect(card(server)).toMatchObject([false, { idle: 'Subscribe', trial: false }])
    expect(card(browser)).toMatchObject([false, { idle: 'Subscribe', trial: false }])
  })

  it('sends a visitor to sign in, and back to the plan and interval they picked, the campaign kept', async () => {
    const backend = mockBackend({ queries: { 'backend:getPricing': PRICING } })
    const table = await read({}, '/pricing?discount=PARTNER5&plan=starter')
    table.setInterval('year')
    const back = `/login?redirect=${encodeURIComponent('/pricing?discount=PARTNER5&plan=pro&interval=year')}`
    // The card's link, and the bag's button, go to the same place.
    expect(table.planAction(table.plans.value.find(entry => entry.key === 'pro')!)).toMatchObject({ kind: 'sign-in', href: back })
    await press(table, 'pro')
    await vi.waitFor(() => expect(useRouter().currentRoute.value.fullPath).toBe(back))
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
  })

  it('shows the plan and the interval a visitor picked, once they are back', async () => {
    buyer()
    const table = await read({}, '/pricing?plan=pro&interval=year')
    expect(table.interval.value).toBe('year')
    expect(table.plans.value.filter(entry => entry.isRequested).map(entry => [entry.key, entry.interval])).toEqual([['pro', 'year']])
  })

  it('sells nobody new an archived price: a plan whose monthly price is archived checks out at its year, whatever the switch shows', async () => {
    const backend = buyer()
    const table = await read()
    expect(table.interval.value).toBe('month')
    await press(table, 'team')
    expect(checkouts(backend)).toEqual([{ plan: 'team', interval: 'year' }])
  })

  it('changes a subscriber\'s plan instead of checking out, at a price that still sells, settling it at once', async () => {
    const backend = buyer(PRICING, subscriptionRead('pro'))
    const onPlanChanged = vi.fn()
    const table = await read({ onPlanChanged })
    await press(table, 'team')
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_pro', plan: 'team', interval: 'year' }])
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
    expect(onPlanChanged).toHaveBeenCalledExactlyOnceWith('team')
  })

  it('switches to the price the confirmation named, whatever interval the table shows by then', async () => {
    const backend = buyer(PRICING, subscriptionRead('starter', { interval: 'month' }))
    const table = await read()
    table.change.open({ plan: 'pro', interval: 'month', price: '$9' } as never)
    table.setInterval('year')
    await table.change.options.confirm(table.change.target.value!)
    expect(backend.callsTo('backend:changePlan')).toEqual([expect.objectContaining({ plan: 'pro', interval: 'month' })])
  })

  it('checks a gifted plan\'s holder out, since the provider switches no pass, its own plan\'s card an offer too', async () => {
    const backend = buyer(PRICING, passOn('pro'))
    const table = await read()
    expect(table.plans.value.some(entry => entry.isCurrent)).toBe(false)
    expect(table.currentPlan.value).toBeNull()
    await press(table, 'pro')
    expect(backend.callsTo('backend:changePlan')).toEqual([])
    expect(checkouts(backend)).toEqual([{ plan: 'pro', interval: 'month' }])
  })

  it('shows no plan action to a member who manages no billing', async () => {
    const backend = buyer()
    backend.state.queries['backend:getBilling'] = billingRead({ canManage: false })
    const table = await read()
    expect(table.bind.planAction({ key: 'pro', name: 'Pro' })).toEqual({ hidden: true })
    expect(table.planAction(table.plans.value[0]!)).toEqual({ kind: 'none' })
  })

  it('flips the interval from the switch\'s own bag, telling its caller, and follows an interval the caller holds', async () => {
    buyer()
    const onIntervalChanged = vi.fn()
    const table = await read({ onIntervalChanged })
    expect(table.bind.periodSwitch).toMatchObject({ 'role': 'switch', 'aria-checked': 'false' })
    ;(table.bind.periodSwitch.onClick as () => void)()
    expect(table.interval.value).toBe('year')
    expect(table.bind.periodSwitch).toMatchObject({ 'aria-checked': 'true' })
    expect(onIntervalChanged).toHaveBeenCalledExactlyOnceWith('year')
    expect((await read({ interval: 'year' })).interval.value).toBe('year')
  })
})

describe('usePricingTable: a plan\'s button with nothing to press', () => {
  /** The plan's button is `aria-disabled`, not busy, and a press sells, switches and cancels nothing. */
  async function expectIdle(backend: MockBackend, table: UsePricingTableReturn, key: string): Promise<void> {
    expect(table.bind.planAction({ key, name: key })).toMatchObject({ 'aria-disabled': 'true', 'data-state': 'idle' })
    await press(table, key)
    for (const action of ['createCheckout', 'changePlan', 'cancelSubscription']) expect(backend.callsTo(`backend:${action}`)).toEqual([])
    expect([table.pending.value, table.error.value]).toEqual([null, null])
  }
  const FREE = { ...PRICING, plans: [plan('free', { month: price('prod_free', 0) }, { free: true }), ...PRICING.plans] }

  it('starts no checkout while the current plan is not known, and does once it is', async () => {
    // The pricing is in, and `getBilling` has not answered: the caller reads as a manager until it does.
    const backend = mockBackend({ user: {}, queries: { 'backend:getPricing': PRICING } })
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
    const table = await read()
    expect(table.billing.subscription.value).toBeUndefined()
    await expectIdle(backend, table, 'pro')
    backend.state.queries['backend:getBilling'] = billingRead()
    await flushPromises()
    await press(table, 'pro')
    expect(checkouts(backend)).toEqual([{ plan: 'pro', interval: 'month' }])
  })

  it('switches a subscriber to no price they are on, and only keeps a plan set to cancel, as its card does', async () => {
    const backend = buyer(PRICING, subscriptionRead('pro'))
    backend.stub('backend:uncancelSubscription', () => null)
    const table = await read()
    await expectIdle(backend, table, 'pro')
    // The same plan at its other interval is a switch.
    table.setInterval('year')
    expect(table.bind.planAction({ key: 'pro', name: 'Pro' })['aria-disabled']).toBeUndefined()
    table.setInterval('month')
    backend.state.queries['backend:getBilling'] = billingRead({ subscription: subscriptionRead('pro', { cancelAtPeriodEnd: true }) })
    await flushPromises()
    await press(table, 'pro')
    expect(backend.callsTo('backend:uncancelSubscription')).toHaveLength(1)
    expect(backend.callsTo('backend:changePlan')).toEqual([])
  })

  it('neither sells the free plan nor switches to it', async () => {
    const onNone = buyer(FREE)
    await expectIdle(onNone, await read(), 'free')
    clearNuxtData()
    // On the free plan its card is the current one, and a paid plan a first checkout.
    const onFree = buyer(FREE)
    onFree.state.queries['backend:getBilling'] = billingRead({ plan: 'free' })
    const table = await read()
    expect([table.currentPlan.value?.key, table.plans.value.filter(card => card.isCurrent).map(card => card.key)]).toEqual(['free', ['free']])
    expect(table.plans.value.find(card => card.key === 'pro')).toMatchObject({ isUpgrade: false, isDowngrade: false })
    await expectIdle(onFree, table, 'free')
    await press(table, 'pro')
    expect(checkouts(onFree)).toEqual([{ plan: 'pro', interval: 'month' }])
    clearNuxtData()
    const subscribed = buyer(FREE, subscriptionRead('pro'))
    await expectIdle(subscribed, await read(), 'free')
  })

  it('asks for no change that is scheduled already, nor one with no price in the subscription\'s currency', async () => {
    const scheduled = buyer(PRICING, subscriptionRead('pro', { pendingChange: { plan: 'starter', interval: 'month', appliesAt: Date.parse('2099-01-01T00:00:00.000Z') } }))
    await expectIdle(scheduled, await read(), 'starter')
    clearNuxtData()
    const abroad = buyer({ ...PRICING, plans: [PRICING.plans[1]!, plan('local', { month: price('prod_local', 700, { currency: 'eur' }) })] }, subscriptionRead('pro'))
    await expectIdle(abroad, await read(), 'local')
  })
})

describe('usePricingTable: what a card says', () => {
  const LIMITED: Pricing = {
    ...PRICING,
    quotas: [{ key: 'projects', description: 'projects' }, { key: 'exports', description: 'exports a month' }],
    plans: [
      plan('starter', { month: price('prod_starter', 500) }, { description: 'For a first project.', quotas: { exports: 0, projects: 1500 }, features: ['Email support'] }),
      plan('pro', { month: price('prod_pro', 900) }, { quotas: { exports: 'unlimited' } }),
    ],
    packs: [{ ...PACK, description: 'For a busy week.' }],
  }

  it('lists a plan\'s limits and its features under the catalog\'s description, a limit of none left out', async () => {
    buyer(LIMITED)
    const table = await read()
    expect(table.plans.value.map(card => [card.key, card.blurb, card.features])).toEqual([
      ['starter', 'For a first project.', ['Projects: 1,500', 'Email support']],
      ['pro', undefined, ['Exports a month: unlimited']],
    ])
    expect(table.packs.value.map(card => card.blurb)).toEqual(['For a busy week.'])
  })

  it('says the app\'s own words in their place', async () => {
    buyer(LIMITED)
    const table = await read({ plans: [{ key: 'starter', blurb: 'Start small.', features: ['Everything you need'] }], packs: [{ key: 'small', blurb: 'A little more.' }] })
    expect(table.plans.value.map(card => [card.blurb, card.features])).toEqual([['Start small.', ['Everything you need']]])
    expect(table.packs.value.map(card => card.blurb)).toEqual(['A little more.'])
  })
})

describe('usePricingTable: the current plan', () => {
  it('marks the plan the subscription is on, and its price only at the interval it is on', async () => {
    buyer(PRICING, subscriptionRead('pro'))
    const table = await read()
    expect(table.currentPlan.value).toMatchObject({ key: 'pro', interval: 'month', isCurrent: true, isCurrentPrice: true })
    table.setInterval('year')
    expect(table.currentPlan.value).toMatchObject({ key: 'pro', interval: 'year', isCurrent: true, isCurrentPrice: false })
    expect(table.plans.value.map(entry => [entry.key, entry.isUpgrade, entry.isDowngrade])).toEqual([['starter', false, true], ['pro', false, false], ['team', true, false]])
  })

  it('keeps a subscriber at a superseded price on their card, with no checkout of the plan they have', async () => {
    // The catalog moved Pro to a new product and amount: the subscription keeps the old one, which no price names.
    const repriced: Pricing = { ...PRICING, plans: [PRICING.plans[0]!, plan('pro', { month: price('prod_pro_v2', 1200) })] }
    const backend = buyer(repriced, subscriptionRead('pro', { id: 'sub_old', amount: 900 }))
    const table = await read()
    expect(table.currentPlan.value).toMatchObject({ key: 'pro', isCurrent: true, isCurrentPrice: true })
    expect(table.planAction(table.currentPlan.value!)).toEqual({ kind: 'cancel' })
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
  })
})

describe('usePricingTable: loading, failures and one action at a time', () => {
  it('is loading, with no card and no error, until the pricing and the plan are read', async () => {
    const backend = mockBackend({ user: {} })
    const table = await read()
    expect([table.plans.value, table.isLoading.value, table.isReady.value, table.error.value]).toEqual([[], true, false, null])
    backend.state.queries['backend:getPricing'] = PRICING
    backend.state.queries['backend:getBilling'] = billingRead()
    await flushPromises()
    expect([table.plans.value.map(entry => entry.key), table.isLoading.value, table.isReady.value]).toEqual([['starter', 'pro', 'team'], false, true])
  })

  it('says why the pricing could not be read', async () => {
    const backend = buyer()
    backend.fail('backend:getPricing', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    const table = await read()
    expect(table.error.value).toMatchObject({ code: 'unavailable' })
    expect(table.errorText.value).toBeTruthy()
    expect([table.isLoading.value, table.isReady.value]).toEqual([false, false])
  })

  it('runs one action at a time, busy on its own button, and holds its failure, freeing it', async () => {
    const backend = buyer()
    let fail!: () => void
    backend.stub('backend:createCheckout', () => new Promise((_resolve, reject) => {
      fail = () => reject(backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    }))
    const onError = vi.fn()
    const table = await read({ onError })
    const first = press(table, 'pro')
    await vi.waitFor(() => expect(table.pending.value).toBe('pro'))
    expect(table.isPending.value).toBe(true)
    expect(table.statusText.value).not.toBe('')
    expect(table.bind.planAction({ key: 'pro', name: 'Pro' })).toMatchObject({ 'aria-disabled': 'true', 'data-state': 'pending' })
    expect(table.bind.planAction({ key: 'team', name: 'Team' })).toMatchObject({ 'data-state': 'idle' })
    await press(table, 'team')
    expect(backend.callsTo('backend:createCheckout')).toHaveLength(1)

    fail()
    await first
    expect([table.pending.value, table.isPending.value, table.statusText.value]).toEqual([null, false, ''])
    expect(table.error.value).toMatchObject({ code: 'unavailable' })
    expect(table.errorText.value).toBeTruthy()
    expect(onError).toHaveBeenCalledExactlyOnceWith(table.error.value)
  })

  it('cancels the plan and takes it back, telling its caller', async () => {
    const backend = buyer(PRICING, subscriptionRead('pro'))
    backend.stub('backend:cancelSubscription', () => ({ canceled: true, endsAt: null }))
    backend.stub('backend:uncancelSubscription', () => null)
    const onCanceled = vi.fn()
    const onUncanceled = vi.fn()
    const table = await read({ onCanceled, onUncanceled })
    await table.cancelPlan('pro')
    await table.uncancelPlan('pro')
    expect(backend.callsTo('backend:cancelSubscription')).toEqual([expect.objectContaining({ subscriptionId: 'sub_pro' })])
    expect(backend.callsTo('backend:uncancelSubscription')).toHaveLength(1)
    expect([onCanceled, onUncanceled].map(fn => fn.mock.calls.length)).toEqual([1, 1])
  })
})
