import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, reactive } from 'vue'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { mockBackend } from 'nuxt-backend/test-utils'
import { DIGITAL_CONSENT, DIGITAL_CONTENT_CONSENT, PLAN_CONSENT } from '../../src/convex/billing/consent'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { registerComponents } from '../helpers/register-components'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

const { appConfig } = vi.hoisted(() => ({ appConfig: { backend: {} as Record<string, unknown> } }))
mockNuxtImport('useAppConfig', () => () => appConfig)

await registerComponents('PricingTable', 'WorkspaceSettings', 'BackendNotices', 'BillingCheckoutLink', 'PricingDigitalConsent')
const { useDigitalConsent } = await import('../../src/runtime/billing/utils/digital-consent')
const { default: PricingTable } = await import('../../src/runtime/billing/components/PricingTable.vue')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')
const { default: BackendNotices } = await import('../../src/runtime/shell/components/BackendNotices.vue')
const { default: BillingCheckoutLink } = await import('../../src/runtime/billing/components/BillingCheckoutLink.vue')

// The EU consent of a credit pack: every packaged place that sells one shows
// one unticked box, sells nothing before it is ticked, and opens the checkout
// with `digitalConsent: true`, which the server keeps as proof. With
// `appConfig.backend.billing.digitalConsent: 'content'` the box and the proof
// are digital content's; `false` takes the box away, and the checkout then
// says nothing of a consent.

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  appConfig.backend = {}
})

const PACK = { key: 'small', productId: 'prod_small', name: 'Small', description: null, amount: 500, currency: 'usd', isBestValue: false, credits: { meter: 'credits', units: 50, rollover: true } }

function buyer() {
  const backend = mockBackend({
    user: { name: 'Ada' },
    queries: {
      'backend:getPricing': { plans: [], packs: [PACK], currency: 'usd', currencies: ['usd'] },
      'backend:getBilling': billingRead({}),
      'backend:getCredits': { meters: [{ meterId: 'meter_1', name: 'credits', balance: 1, creditedUnits: 5, consumedUnits: 4 }] },
    },
  })
  backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
  return backend
}

/** Each place that sells a pack: its mount, and the control that buys. */
const PLACES: Array<[string, () => Promise<VueWrapper>, string]> = [
  ['<PricingTable>', () => mountSuspended(PricingTable), '[data-pricing="pack-action"]'],
  ['<WorkspaceSettings>', () => mountSuspended(WorkspaceSettings, { props: { sections: ['credits'] } }), '[data-settings="topup-pack"]'],
  ['the low-credits notice', () => mountSuspended(BackendNotices), 'button[data-credits="action"]'],
  ['<BillingCheckoutLink pack>', () => mountSuspended(BillingCheckoutLink, { props: { pack: 'small' }, slots: { default: () => h('span', 'Buy') } }), '[data-billing="checkout-link"]'],
]

describe('the consent box of a pack', () => {
  it.each(PLACES)('%s sells a pack only once it is ticked, and its checkout says so', async (place, mount, buy) => {
    const backend = buyer()
    const wrapper = await mount()
    await flushPromises()
    // The notice is on every page: it asks once someone buys.
    if (place === 'the low-credits notice') {
      expect(wrapper.find('[data-pricing="digital-consent"]').exists()).toBe(false)
      await wrapper.find(buy).trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-credits="banner"] [data-pricing="digital-consent"]').exists()).toBe(true)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    }
    const box = wrapper.find<HTMLInputElement>('[data-pricing="digital-consent-box"]')
    expect(box.element.checked).toBe(false)
    expect(wrapper.find('[data-pricing="digital-consent"]').text()).toBe(DIGITAL_CONSENT.text)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
    await box.setValue(true)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ pack: 'small', digitalConsent: true })])
  })

  it.each(PLACES)('%s asks for digital content with the option on content', async (place, mount, buy) => {
    appConfig.backend = { billing: { digitalConsent: 'content' } }
    const backend = buyer()
    const wrapper = await mount()
    await flushPromises()
    if (place === 'the low-credits notice') {
      await wrapper.find(buy).trigger('click')
      await flushPromises()
    }
    expect(wrapper.find('[data-pricing="digital-consent"]').text()).toBe(DIGITAL_CONTENT_CONSENT.text)
    await wrapper.find<HTMLInputElement>('[data-pricing="digital-consent-box"]').setValue(true)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ pack: 'small', digitalConsent: 'content' })])
  })

  it('says in words why nothing was sold', async () => {
    buyer()
    const table = await mountSuspended(PricingTable)
    await flushPromises()
    await table.find('[data-pricing="pack-action"]').trigger('click')
    await flushPromises()
    expect(table.find('[role="alert"]').text()).toContain('Tick the box first')
  })

  it.each(PLACES)('%s asks nothing with the option off', async (_place, mount, buy) => {
    appConfig.backend = { billing: { digitalConsent: false } }
    const backend = buyer()
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.find('[data-pricing="digital-consent"]').exists()).toBe(false)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toHaveLength(1)
    expect(backend.callsTo('backend:createCheckout')[0]).not.toHaveProperty('digitalConsent')
  })

  it('leaves the question to a link whose app asked it', async () => {
    const backend = buyer()
    const link = await mountSuspended(BillingCheckoutLink, { props: { pack: 'small', digitalConsent: true }, slots: { default: () => h('span', 'Buy') } })
    await flushPromises()
    expect(link.find('[data-pricing="digital-consent"]').exists()).toBe(false)
    await link.find('a').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ digitalConsent: true })])
  })

  it('takes the tick back when the words change under it', async () => {
    const billing = reactive<{ digitalConsent: true | 'content' }>({ digitalConsent: true })
    appConfig.backend = { billing }
    let box!: ReturnType<typeof useDigitalConsent>
    await mountSuspended({ setup: () => {
      box = useDigitalConsent(() => true)
      return () => h('div')
    } })
    box.agreed.value = true
    expect(box.option()).toEqual({ digitalConsent: true })
    billing.digitalConsent = 'content'
    expect(box.agreed.value).toBe(false)
    expect(() => box.option()).toThrow()
  })
})

// The box of a plan, which `appConfig.backend.billing.planConsent` turns on.
describe('the consent box of a plan', () => {
  const PRO = { key: 'pro', name: 'Pro', description: null, retired: false, prices: { month: { productId: 'prod_pro', amount: 900, currency: 'usd', monthly: 900 } }, features: [], featureKeys: [] }
  const pass = subscriptionRead('pro', { id: 'pass:gift_1', interval: null, pass: { plan: 'pro', months: 3, startedAt: 0, endsAt: Date.parse('2099-04-15T00:00:00.000Z') } })
  function subscriber(subscription: ReturnType<typeof subscriptionRead> | null = null, packs: Array<typeof PACK> = []) {
    const backend = mockBackend({
      user: { name: 'Ada' },
      queries: {
        'backend:getPricing': { plans: [PRO], packs, currency: 'usd', currencies: ['usd'] },
        'backend:getBilling': billingRead({ subscription }),
        'backend:getFeatures': { plans: [], benefits: [] },
      },
    })
    backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
    return backend
  }
  /** Each place that sells a plan: its mount, the control that buys, and what the buyer holds. */
  const PLAN_PLACES: Array<[string, () => Promise<VueWrapper>, string, ReturnType<typeof subscriptionRead> | null]> = [
    ['<PricingTable>', () => mountSuspended(PricingTable), '[data-pricing="plan-action"]', null],
    ['<WorkspaceSettings>, to keep a gifted plan', () => mountSuspended(WorkspaceSettings, { props: { sections: ['billing'] } }), '[data-settings="keep-gifted"]', pass],
    ['<BillingCheckoutLink plan>', () => mountSuspended(BillingCheckoutLink, { props: { plan: 'pro' }, slots: { default: () => h('span', 'Buy') } }), '[data-billing="checkout-link"]', null],
  ]

  it.each(PLAN_PLACES)('%s sells a plan only once it is ticked, and its checkout says so', async (_place, mount, buy, held) => {
    appConfig.backend = { billing: { planConsent: true } }
    const backend = subscriber(held)
    const wrapper = await mount()
    await flushPromises()
    const box = wrapper.find<HTMLInputElement>('[data-pricing="digital-consent-box"]')
    expect(box.element.checked).toBe(false)
    expect(wrapper.find('[data-pricing="digital-consent"]').text()).toBe(PLAN_CONSENT.text)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([])
    await box.setValue(true)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toEqual([expect.objectContaining({ plan: 'pro', digitalConsent: true })])
  })

  it.each(PLAN_PLACES)('%s asks nothing by default', async (_place, mount, buy, held) => {
    const backend = subscriber(held)
    const wrapper = await mount()
    await flushPromises()
    expect(wrapper.find('[data-pricing="digital-consent"]').exists()).toBe(false)
    await wrapper.find(buy).trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:createCheckout')).toHaveLength(1)
    expect(backend.callsTo('backend:createCheckout')[0]).not.toHaveProperty('digitalConsent')
  })

  it('reads in the words the table was given, in both boxes', async () => {
    appConfig.backend = { billing: { planConsent: true } }
    subscriber(null, [PACK])
    const table = await mountSuspended(PricingTable, { props: { labels: { planConsent: 'Start my plan', digitalConsent: 'Give me my coins' } } })
    await flushPromises()
    expect(table.findAll('[data-pricing="digital-consent"]').map(box => box.text())).toEqual(['Start my plan', 'Give me my coins'])
  })

  it('asks a subscriber nothing: they switch the plan they bought', async () => {
    appConfig.backend = { billing: { planConsent: true } }
    subscriber(subscriptionRead('pro'))
    const table = await mountSuspended(PricingTable)
    await flushPromises()
    expect(table.find('[data-pricing="digital-consent"]').exists()).toBe(false)
  })
})
