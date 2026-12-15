import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#imports'
import { defineComponent, h } from 'vue'
import { backendError } from '#hub/errors'
import { createBackendMock, resetBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import { billingRead, planRead, pricingRead } from '../helpers/billing-reads'
import { useBillingCheckoutLink, useBillingPortalLink } from '../../src/runtime/billing/composables/use-billing-links'
import { useUpgradePrompt } from '../../src/runtime/billing/composables/use-upgrade-prompt'
import { useCancelFlow } from '../../src/runtime/billing/components/cancel-flow'
import { useWithdrawalButton } from '../../src/runtime/billing/components/withdrawal-button'
import { useGiftList } from '../../src/runtime/billing/composables/use-gift-list'

// The billing components' headless composables, over the backend mock:
// each one's loading, ready and failed states, and how its actions end. An
// action rejects with its failure in `error`; a step machine (the cancel
// flow, the withdrawal button) never rejects and keeps the failure.

let backend: BackendMock

/** Run `use` in a mounted component and hand back what it returned. */
async function setup<T>(use: () => T): Promise<T> {
  let value!: T
  await mountSuspended(defineComponent({
    setup() {
      value = use()
      return () => h('p')
    },
  }))
  await flushPromises()
  return value
}

const unavailable = () => backendError('unavailable', { service: 'billing', reason: 'unexpected' })

beforeEach(() => {
  clearNuxtData()
  backend = createBackendMock({
    user: {},
    queries: {
      'billing:getBilling': billingRead(),
    },
  })
})
afterEach(() => resetBackendMock())

describe('useBillingCheckoutLink', () => {
  it('rejects when the session cannot be created, with the failure in error, and pends while it runs', async () => {
    // The catalog names the plan the product sells, which the checkout asks for.
    backend.state.queries['billing:getPricing'] = pricingRead([planRead('pro', { month: 'prod_pro' })])
    backend.fail('billing:createCheckout', unavailable())
    const link = await setup(() => useBillingCheckoutLink('prod_pro'))
    expect(link.canManage.value).toBe(true)
    expect(link.error.value).toBeNull()
    const opening = link.open()
    expect(link.isPending.value).toBe(true)
    await expect(opening).rejects.toBeDefined()
    expect(link.isPending.value).toBe(false)
    expect(link.error.value?.code).toBe('unavailable')
  })
})

describe('the billing links', () => {
  it('load the person\'s billing access, then are ready', async () => {
    delete backend.state.queries['billing:getBilling']
    const link = await setup(() => useBillingCheckoutLink('prod_pro'))
    const portal = await setup(() => useBillingPortalLink())
    expect([link.isLoading.value, link.isReady.value, portal.isLoading.value, portal.isReady.value]).toEqual([true, false, true, false])
    backend.state.queries['billing:getBilling'] = billingRead({ canManage: false })
    await flushPromises()
    expect([link.isLoading.value, link.isReady.value, portal.isLoading.value, portal.isReady.value]).toEqual([false, true, false, true])
    expect(portal.canManage.value).toBe(false)
  })
})

describe('useBillingPortalLink', () => {
  it('rejects when the portal cannot be opened, with the failure in error', async () => {
    backend.fail('billing:createPortal', unavailable())
    const portal = await setup(() => useBillingPortalLink())
    await expect(portal.open()).rejects.toBeDefined()
    expect(portal.error.value?.code).toBe('unavailable')
    expect(portal.isPending.value).toBe(false)
  })
})

describe('useUpgradePrompt', () => {
  it('loads the pricing, then is ready with the plans that unlock the feature', async () => {
    const prompt = await setup(() => useUpgradePrompt({ feature: 'reports' }))
    expect(prompt.isLoading.value).toBe(true)
    expect(prompt.isReady.value).toBe(false)
    backend.state.queries['billing:getPricing'] = { plans: [{ key: 'pro', name: 'Pro', description: null, retired: false, features: [], featureKeys: ['reports'], prices: {} }], packs: [] }
    await flushPromises()
    expect(prompt.isReady.value).toBe(true)
    expect(prompt.plan.value?.key).toBe('pro')
    expect(prompt.error.value).toBeNull()
  })

  it('surfaces a failed pricing read, and still links to the pricing page', async () => {
    backend.fail('billing:getPricing', unavailable())
    const prompt = await setup(() => useUpgradePrompt({ feature: 'reports' }))
    expect(prompt.error.value?.code).toBe('unavailable')
    expect(prompt.isReady.value).toBe(false)
    expect(prompt.plans.value).toEqual([])
    expect(prompt.href.value).toBe('/pricing')
  })
})

describe('useCancelFlow', () => {
  it('never rejects: a failed step stays, with the BackendError in error and its words in errorText', async () => {
    backend.fail('billing:cancelSubscription', unavailable())
    const flow = await setup(() => useCancelFlow())
    expect(flow.isPending.value).toBe(false)
    const cancelling = flow.cancelNow()
    expect(flow.isPending.value).toBe(true)
    expect(flow.action.value).toBe('cancel')
    await expect(cancelling).resolves.toBeUndefined()
    expect(flow.isPending.value).toBe(false)
    expect(flow.action.value).toBeNull()
    expect(flow.step.value).toBe('question')
    expect(flow.error.value?.code).toBe('unavailable')
    expect(flow.errorText.value).toEqual(expect.any(String))
  })
})

describe('useCancelFlow\'s read', () => {
  it('loads what the server offers, then is ready', async () => {
    const flow = await setup(() => useCancelFlow())
    expect([flow.isLoading.value, flow.isReady.value]).toEqual([true, false])
    backend.state.queries['billing:getCancelFlow'] = { offers: false, reasons: [] }
    await flushPromises()
    expect([flow.isLoading.value, flow.isReady.value]).toEqual([false, true])
  })
})

describe('useGiftList', () => {
  it('loads the gifts, then is ready', async () => {
    const list = await setup(() => useGiftList())
    expect([list.isLoading.value, list.isReady.value]).toEqual([true, false])
    backend.state.queries['billing:listGifts'] = []
    await flushPromises()
    expect([list.isLoading.value, list.isReady.value]).toEqual([false, true])
  })
})

describe('useWithdrawalButton', () => {
  it('reads the period, and keeps a failed withdrawal on the confirm step without rejecting', async () => {
    const button = await setup(() => useWithdrawalButton())
    expect(button.period.value).toBeUndefined()
    expect([button.isLoading.value, button.isReady.value]).toEqual([true, false])
    backend.state.queries['billing:getWithdrawal'] = { period: { subscriptionId: 'sub_1', plan: 'pro', startedAt: 0, endsAt: Date.now() + 86_400_000 } }
    await flushPromises()
    expect(button.period.value?.plan).toBe('pro')
    expect([button.isLoading.value, button.isReady.value]).toEqual([false, true])
    backend.fail('billing:withdraw', unavailable())
    button.open()
    await expect(button.confirm()).resolves.toBeUndefined()
    expect(button.confirming.value).toBe(true)
    expect(button.error.value?.code).toBe('unavailable')
    expect(button.errorText.value).toEqual(expect.any(String))
  })

  it('holds a failed period read in error', async () => {
    backend.fail('billing:getWithdrawal', unavailable())
    const button = await setup(() => useWithdrawalButton())
    expect(button.error.value?.code).toBe('unavailable')
    expect(button.errorText.value).toBeNull()
  })
})
