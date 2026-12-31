import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, provide } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import { backendError } from '#hub/errors'
import type { Plan, Pricing, Subscription } from '#hub/billing-records'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { PLAN_STATES, useWorkspaceBilling, type UseWorkspaceBillingReturn } from '../../src/runtime/billing/components/workspace-billing'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { finishingCheckout } from '../../src/runtime/billing/utils/checkout-return'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

// useWorkspaceBilling over the backend mock, the way a billing settings page
// of an app's own reads it: the state the plan is in, a failed read as a
// failure rather than a plan, a finishing checkout as busy, what each state
// offers in order, and the pause's months counted as the provider counts them.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => {
  mockBackend().reset()
  finishingCheckout.value = false
})

const PERIOD_END = '2099-03-15T00:00:00.000Z'
const price = (productId: string, amount: number) => ({ productId, amount, currency: 'usd', monthly: amount })
const plan = (key: string, name: string, productId: string, amount: number): Plan => ({ key, name, description: null, retired: false, prices: { month: price(productId, amount) }, features: [], featureKeys: [] })
const PRICING: Pricing = { plans: [plan('pro', 'Pro', 'prod_pro', 900), plan('team', 'Team', 'prod_team', 2900)], packs: [], currency: 'usd', currencies: ['usd'] }

/** The subscription `getBilling` answers: an active Pro plan unless told otherwise. */
const subscription = (fields: Partial<Subscription> = {}): Subscription => subscriptionRead('pro', { id: 'sub_1', currentPeriodEnd: Date.parse(PERIOD_END), ...fields })
/** A gifted Pro pass, ending on 2099-04-15. */
const gifted = (): Subscription => subscription({ id: 'pass:gift_1', interval: null, pass: { plan: 'pro', months: 3, startedAt: 0, endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })

function backendWith(current: Subscription | null = subscription(), canManage = true): MockBackend {
  return mockBackend({
    user: {},
    queries: {
      'backend:getBilling': billingRead({ subscription: current, canManage }),
      'backend:getFeatures': { plans: [], benefits: [] },
      'backend:getPricing': PRICING,
    },
  })
}

async function section(): Promise<UseWorkspaceBillingReturn> {
  let read!: UseWorkspaceBillingReturn
  await mountSuspended(defineComponent({
    setup() {
      read = useWorkspaceBilling()
      return () => h('div')
    },
  }))
  await flushPromises()
  return read
}

describe('useWorkspaceBilling: the plan\'s state', () => {
  it('reads every state a running plan can be in, in the order they are tried, and what each offers', async () => {
    const pro = { pack: 'lifetime', name: 'Lifetime access', plan: 'pro', since: 0 }
    const cases: Array<[Partial<Subscription>, string, string[]]> = [
      [gifted(), 'gifted', ['keep-gifted']],
      [{ id: 'owned:lifetime', owned: pro, interval: null, currentPeriodEnd: null }, 'owned', ['portal']],
      [{ status: 'past_due' }, 'past_due', ['portal', 'change-plan', 'cancel']],
      [{ status: 'paused', resumesAt: Date.parse('2099-05-01T00:00:00.000Z') }, 'paused', ['resume', 'portal']],
      [{ cancelAtPeriodEnd: true }, 'canceling', ['uncancel', 'portal']],
      [{ resumesAt: Date.parse('2099-05-01T00:00:00.000Z') }, 'pausing', ['resume', 'portal', 'change-plan', 'cancel']],
      [{ pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse(PERIOD_END) } }, 'changing', ['cancel-change', 'portal', 'pause', 'cancel']],
      [{ status: 'trialing', trialEnd: Date.parse(PERIOD_END) }, 'trialing', ['portal', 'change-plan', 'cancel']],
      [{}, 'active', ['portal', 'change-plan', 'pause', 'cancel']],
    ]
    for (const [fields, state, actions] of cases) {
      const backend = backendWith(subscription(fields))
      if (fields.owned) backend.state.queries['backend:getBilling'] = billingRead({ subscription: subscription(fields), owned: [fields.owned], covered: { plans: ['pro'], packs: ['lifetime'] } })
      const read = await section()
      expect(read.state.value, state).toBe(state)
      expect(read.actions.value, state).toEqual(actions)
    }
    // The order the Subscriptions page lists.
    expect(cases.map(([, state]) => state)).toEqual([...PLAN_STATES])
  })

  it('reads a failed read as a failure, never as a plan, and offers nothing on it', async () => {
    const backend = backendWith()
    backend.fail('backend:getBilling', backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    const read = await section()
    expect(read.state.value).toBe('error')
    expect(read.error.value).toMatchObject({ code: 'unavailable' })
    expect(read.isLoading.value).toBe(false)
    expect(read.actions.value).toEqual([])
  })

  it('is loading until the plan is known, and busy while a return from checkout finishes', async () => {
    const backend = backendWith()
    // A read that answers nothing yet is still loading.
    backend.state.queries['backend:getBilling'] = () => undefined
    const loading = await section()
    expect(loading.state.value).toBe('loading')
    expect(loading.isLoading.value).toBe(true)
    backendWith()
    const read = await section()
    expect(read.isLoading.value).toBe(false)
    finishingCheckout.value = true
    expect(read.isLoading.value).toBe(true)
  })

  it('reads the free plan, or none, as free, with nothing to offer', async () => {
    backendWith(null).state.queries['backend:getBilling'] = billingRead({ plan: 'free' })
    const free = await section()
    expect(free.state.value).toBe('free')
    expect(free.actions.value).toEqual([])
    backendWith(null)
    expect((await section()).state.value).toBe('free')
  })

  it('settles on no plan in an app without billing, rather than loading for ever', async () => {
    mockBackend({ user: {} })
    let read!: UseWorkspaceBillingReturn
    const Section = defineComponent({ setup: () => {
      read = useWorkspaceBilling()
      return () => null
    } })
    await mountSuspended(defineComponent({ setup: () => {
      provide(BackendApiKey, {})
      return () => h(Section)
    } }))
    await flushPromises()
    expect([read.state.value, read.isLoading.value, read.isReady.value, read.error.value]).toEqual(['free', false, true, null])
    expect(read.actions.value).toEqual([])
  })

  it('offers a member who manages no billing nothing, whatever the state', async () => {
    backendWith(subscription(), false)
    const read = await section()
    expect(read.state.value).toBe('active')
    expect(read.actions.value).toEqual([])
  })
})

describe('useWorkspaceBilling: what each offer waits for', () => {
  it('offers no pause with one scheduled already, on a plan set to end, past due or in its trial', async () => {
    for (const fields of [{ resumesAt: Date.parse('2099-06-01T00:00:00.000Z') }, { cancelAtPeriodEnd: true }, { status: 'past_due' }, { status: 'trialing', trialEnd: Date.parse(PERIOD_END) }] satisfies Array<Partial<Subscription>>) {
      backendWith(subscription(fields))
      const read = await section()
      expect(read.pausable.value, JSON.stringify(fields)).toBe(false)
      expect(read.actions.value, JSON.stringify(fields)).not.toContain('pause')
    }
  })

  it('offers no pause on a provider that cannot pause until a date (Stripe, Dodo, Creem), whose server says so', async () => {
    mockBackend({
      user: {},
      queries: {
        'backend:getBilling': billingRead({ subscription: subscription(), capabilities: { ...billingRead().capabilities, pause: 'until-resumed' } }),
        'backend:getFeatures': { plans: [], benefits: [] },
        'backend:getPricing': PRICING,
      },
    })
    const read = await section()
    expect(read.state.value).toBe('active')
    expect(read.pausable.value).toBe(false)
    expect(read.actions.value).toEqual(['portal', 'change-plan', 'cancel'])
  })

  it('offers no switch while a change is scheduled, the plan is set to end or paused, nor with no other price', async () => {
    for (const fields of [{ pendingChange: { plan: 'team', interval: 'month', appliesAt: Date.parse(PERIOD_END) } }, { cancelAtPeriodEnd: true }, { status: 'paused' }] satisfies Array<Partial<Subscription>>) {
      backendWith(subscription(fields))
      expect((await section()).switchable.value, JSON.stringify(fields)).toBe(false)
    }
    const backend = backendWith()
    backend.state.queries['backend:getPricing'] = { ...PRICING, plans: PRICING.plans.slice(0, 1) }
    expect((await section()).switchable.value).toBe(false)
  })

  it('offers no second cancellation on a plan set to end or paused', async () => {
    for (const fields of [{ cancelAtPeriodEnd: true }, { status: 'paused' }] satisfies Array<Partial<Subscription>>) {
      backendWith(subscription(fields))
      expect((await section()).cancellable.value, JSON.stringify(fields)).toBe(false)
    }
  })
})

describe('useWorkspaceBilling: the pause and a gifted plan', () => {
  it('resumes a pause on the same day of the month, or its last when the month is shorter', async () => {
    backendWith(subscription({ currentPeriodEnd: Date.parse('2099-01-31T00:00:00.000Z') }))
    const read = await section()
    expect(read.pauseLengths).toEqual([1, 2, 3])
    // Jan 31 and a month is Feb 28, never Mar 3.
    expect(read.resumesAfter(1)).toEqual(new Date('2099-02-28T00:00:00.000Z'))
    expect(read.resumesAfter(2)).toEqual(new Date('2099-03-31T00:00:00.000Z'))
  })

  it('pauses from the period\'s end for the months asked, resuming by itself after them', async () => {
    const backend = backendWith()
    backend.stub('backend:pauseSubscription', () => null)
    await (await section()).pause(2)
    expect(backend.callsTo('backend:pauseSubscription')).toEqual([{ subscriptionId: 'sub_1', resumesAt: Date.parse('2099-05-15T00:00:00.000Z') }])
  })

  it('says why a pause was refused, and rejects', async () => {
    const backend = backendWith()
    backend.fail('backend:pauseSubscription', backendError('invalid_input', { field: 'resumesAt' }))
    const read = await section()
    await expect(read.pause(1)).rejects.toThrow()
    expect(read.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'resumesAt' } })
  })

  it('keeps a gifted plan by checking its plan out, at the price the server picks for it', async () => {
    const backend = backendWith(gifted())
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/pro' }))
    await (await section()).keepGifted({ redirect: false })
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ plan: 'pro' })])
  })

  it('switches through its plan change, priced as the section prices it', async () => {
    const backend = backendWith()
    backend.stub('backend:changePlan', () => null)
    const read = await section()
    expect(read.change.targets.value?.map(target => `${target.name} · ${target.price}`)).toEqual(['Team · $29/mo'])
    await read.change.switchTo('team', 'month')
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_1', plan: 'team', interval: 'month' }])
  })
})
