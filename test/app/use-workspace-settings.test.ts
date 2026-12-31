import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import { backendError } from '#hub/errors'
import type { Subscription } from '#hub/billing-records'
import { billingRead, packRead, planRead, pricingRead, subscriptionRead } from '../helpers/billing-reads'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { useWorkspaceSettings, type UseWorkspaceSettingsOptions, type UseWorkspaceSettingsReturn } from '../../src/runtime/auth/composables/use-workspace-settings'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

// useWorkspaceSettings over the backend mock, the way a settings page of an
// app's own reads it: the plan and the packs named by the catalog, one action
// at a time with one message, a failure worded rather than thrown.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => mockBackend().reset())

const PRICING = pricingRead(
  [planRead('free', {}, { free: true, name: 'Free' }), planRead('pro', { month: 'prod_pro', year: 'prod_pro_year' }, { name: 'Pro' }), planRead('team', { month: 'prod_team' }, { name: 'Team' })],
  [packRead('small', 'prod_small', { name: 'Small' })],
)

function holding(subscription: Subscription | null): MockBackend {
  return mockBackend({
    user: {},
    queries: {
      'backend:getPricing': PRICING,
      'backend:getBilling': billingRead({ subscription }),
      'backend:getFeatures': { plans: [], benefits: [] },
      'backend:getCredits': [{ meter: 'credits', meterId: 'm1', name: 'Credits', balance: 5, credited: 5, consumed: 0 }],
    },
  })
}

async function read(options: UseWorkspaceSettingsOptions = {}): Promise<UseWorkspaceSettingsReturn> {
  let settings!: UseWorkspaceSettingsReturn
  await mountSuspended(defineComponent({
    setup() {
      settings = useWorkspaceSettings(options)
      return () => h('div')
    },
  }))
  await flushPromises()
  return settings
}

describe('useWorkspaceSettings', () => {
  it('names the plan as the catalog does, the free one as free, and claims none while it is not known', async () => {
    const backend = holding(subscriptionRead('pro'))
    const settings = await read()
    expect(settings.context.value).toMatchObject({ planName: 'Pro', planState: 'active', cancelAtPeriodEnd: false })
    expect([settings.planName('team'), settings.packName('small'), settings.packName('gone')]).toEqual(['Team', 'Small', undefined])
    backend.state.queries['backend:getBilling'] = billingRead({ plan: 'free' })
    await flushPromises()
    expect(settings.context.value.planName).toBe('Free')
    backend.state.queries['backend:getBilling'] = () => undefined
    clearNuxtData()
    const loading = await read()
    expect([loading.context.value.planName, loading.isLoading.value]).toEqual(['—', true])
  })

  it('names a gifted plan by its plan', async () => {
    holding(subscriptionRead('team', { id: 'pass:g1', interval: null, pass: { plan: 'team', months: 3, startedAt: 0, endsAt: Date.parse('2099-04-15T00:00:00.000Z') } }))
    expect((await read()).context.value).toMatchObject({ planName: 'Team', planState: 'gifted' })
  })

  it('switches the plan to a price, saying how it went and telling its caller', async () => {
    const backend = holding(subscriptionRead('pro'))
    backend.stub('backend:changePlan', () => {
      backend.state.queries['backend:getBilling'] = billingRead({ subscription: subscriptionRead('team') })
      return null
    })
    const onPlanChanged = vi.fn()
    const settings = await read({ onPlanChanged })
    await settings.context.value.switchPlan({ plan: 'team', interval: 'month' })
    expect(backend.callsTo('backend:changePlan')).toEqual([{ subscriptionId: 'sub_pro', plan: 'team', interval: 'month' }])
    expect(onPlanChanged).toHaveBeenCalledExactlyOnceWith('team', 'month')
    expect(settings.message.value).toEqual({ ok: true, text: 'The plan is now Team, billed monthly.' })
  })

  // Dodo's sandbox, 2026-12-29: the card was declined 17 seconds after "The plan is now Atelier".
  it('claims no new plan while the provider has yet to charge for it, and says so once it reads back', async () => {
    const backend = holding(subscriptionRead('pro'))
    backend.stub('backend:changePlan', () => null)
    const settings = await read()
    vi.useFakeTimers()
    try {
      const switching = settings.context.value.switchPlan({ plan: 'team', interval: 'month' })
      await vi.advanceTimersByTimeAsync(2000)
      await switching
    }
    finally {
      vi.useRealTimers()
    }
    expect(settings.message.value).toEqual({ ok: true, text: 'Team, billed monthly starts once its payment goes through. Nothing changes until then.' })
    backend.state.queries['backend:getBilling'] = billingRead({ subscription: subscriptionRead('team') })
    await flushPromises()
    expect(settings.message.value).toEqual({ ok: true, text: 'The plan is now Team, billed monthly.' })
  })

  it('tops up by a pack\'s key, and does nothing for one not on sale', async () => {
    const backend = holding(null)
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/small' }))
    const onToppedUp = vi.fn()
    const settings = await read({ onToppedUp })
    settings.context.value.digitalConsent.value = true
    await settings.context.value.buyPack('gone')
    await settings.context.value.buyPack('small')
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ pack: 'small' })])
    expect(onToppedUp).toHaveBeenCalledExactlyOnceWith('small')
  })

  it('runs one action at a time, and words a failure rather than throwing it', async () => {
    const backend = holding(subscriptionRead('pro'))
    let fail!: () => void
    backend.stub('backend:cancelSubscription', () => new Promise((_resolve, reject) => {
      fail = () => reject(backendError('unavailable', { service: 'billing', reason: 'unexpected' }))
    }))
    const onError = vi.fn()
    const onPlanCanceled = vi.fn()
    const settings = await read({ onError, onPlanCanceled })
    const canceling = settings.context.value.cancelPlan()
    await vi.waitFor(() => expect(settings.isPending.value).toBe(true))
    expect(settings.statusText.value).not.toBe('')
    await settings.context.value.buyPack('small')
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
    fail()
    await canceling
    expect([settings.isPending.value, settings.message.value?.ok]).toEqual([false, false])
    expect(settings.message.value?.text).toBeTruthy()
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'unavailable' }))
    expect(onPlanCanceled).not.toHaveBeenCalled()
  })

  it('shows every section by default', async () => {
    holding(null)
    expect((await read()).sections.value).toEqual(['workspaces', 'members', 'roles', 'billing', 'credits'])
  })

  it('asks for no pricing while it shows neither the plan nor the credits', async () => {
    const backend = holding(null)
    const asked = vi.fn(() => PRICING)
    backend.stub('backend:getPricing', asked)
    expect((await read({ sections: ['workspaces'] })).sections.value).toEqual(['workspaces'])
    expect(asked).not.toHaveBeenCalled()
  })
})
