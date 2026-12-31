import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import type { Billing, OwnedPack, Pack } from '#hub/billing-records'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { DIGITAL_CONTENT_CONSENT } from '../../src/convex/billing/consent'
import { billingRead, packRead, planRead, pricingRead, subscriptionRead } from '../helpers/billing-reads'
import { registerComponents } from '../helpers/register-components'

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

const { appConfig } = vi.hoisted(() => ({ appConfig: { backend: {} as Record<string, unknown> } }))
mockNuxtImport('useAppConfig', () => () => appConfig)

await registerComponents('PricingTable', 'WorkspaceSettings', 'UpgradePrompt', 'GiftForm', 'WithdrawalButton')
const { default: PricingTable } = await import('../../src/runtime/billing/components/PricingTable.vue')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')
const { default: UpgradePrompt } = await import('../../src/runtime/billing/components/UpgradePrompt.vue')
const { default: GiftForm } = await import('../../src/runtime/billing/components/GiftForm.vue')
const { default: WithdrawalButton } = await import('../../src/runtime/billing/components/WithdrawalButton.vue')
const { isLifetimePack } = await import('../../src/runtime/billing/utils/lifetime-pack')

// What one payment sells for good, a feature or a plan, in every packaged
// place that shows it: the pricing table, the settings, the upgrade prompt,
// the gift form and the withdrawal button. A pack of credits
// beside it stays what it was.

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => {
  mockBackend().reset()
  appConfig.backend = {}
})

const EXPORT = packRead('export4k', 'prod_export', { name: 'Export in 4K', amount: 900, features: ['4K export'], featureKeys: ['export_4k'] })
const LIFETIME = packRead('lifetime', 'prod_lifetime', { name: 'Lifetime access', amount: 24900, plan: 'pro', covers: ['basic', 'pro'] })
const CREDITS = packRead('credits', 'prod_credits', { name: '100 credits', credits: { meter: 'credits', units: 100, rollover: true } })
const PLANS = [planRead('basic', { month: 'prod_basic' }), planRead('pro', { month: 'prod_pro' }, { featureKeys: ['reports'] }), planRead('team', { month: 'prod_team' })]
const PRICING = pricingRead(PLANS, [EXPORT, LIFETIME, CREDITS])

const since = Date.parse('2026-08-01T12:00:00.000Z')
const OWNED_EXPORT: OwnedPack = { pack: 'export4k', name: 'Export in 4K', since }
const OWNED_PRO: OwnedPack = { pack: 'lifetime', name: 'Lifetime access', plan: 'pro', since }
/** `getBilling` for a workspace that holds Pro for good. */
const holdsPro = (fields: Partial<Billing> = {}): Billing => billingRead({
  subscription: subscriptionRead('pro', { id: 'owned:lifetime', owned: OWNED_PRO, interval: null, currentPeriodEnd: null, amount: 0 }),
  subscriptions: [],
  canTrial: true,
  owned: [OWNED_PRO],
  covered: { plans: ['basic', 'pro'], packs: ['lifetime'] },
  ...fields,
})

function backendWith(billing: Billing = billingRead(), user: Record<string, unknown> | null = { name: 'Ada' }): MockBackend {
  const backend = mockBackend({ user, queries: { 'backend:getPricing': PRICING, 'backend:getBilling': billing, 'backend:getFeatures': { plans: [], benefits: [] } } })
  backend.stub('backend:createCheckout', () => ({ url: 'https://checkout.example.com/1' }))
  return backend
}

async function table(options: Parameters<typeof mountSuspended>[1] = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(PricingTable, options)
  await flushPromises()
  return wrapper
}

/** The card with this name, whatever region it stands in. */
const card = (wrapper: VueWrapper, name: string) => {
  const found = wrapper.findAll('[data-pricing="pack"], [data-pricing="plan"]').find(item => item.find('[data-pricing="pack-name"], [data-pricing="plan-name"]').text().startsWith(name))
  if (!found) throw new Error(`No card named ${name}`)
  return found
}
const buy = async (wrapper: VueWrapper, name: string) => {
  await card(wrapper, name).find('[data-pricing="pack-action"]').trigger('click')
  await flushPromises()
}
const checkouts = (backend: MockBackend) => backend.callsTo('backend:createCheckout') as Record<string, unknown>[]

describe('a pack that sells a feature or a plan for good', () => {
  it('is told from a pack of credits, also by an answer from before packs could sell one', () => {
    expect([EXPORT, LIFETIME, CREDITS].map(isLifetimePack)).toEqual([true, true, false])
    const { featureKeys: _, ...older } = CREDITS
    expect(isLifetimePack(older as Pack)).toBe(false)
  })
})

describe('<PricingTable> with packs sold for good', () => {
  it('shows them in a region of their own, above the credit packs: paid once, and what each gives', async () => {
    backendWith()
    const wrapper = await table()
    const region = (name: string) => wrapper.findAll(`[data-pricing="${name}"] [data-pricing="pack-name"]`).map(item => item.text())
    expect(region('lifetime')).toEqual(['Export in 4K', 'Lifetime access'])
    expect(region('packs')).toEqual(['100 credits'])
    expect(card(wrapper, 'Export in 4K').find('[data-pricing="pack-once"]').text()).toBe('One-time payment')
    expect(card(wrapper, 'Export in 4K').findAll('[data-pricing="pack-feature"]').map(item => item.text())).toEqual(['4K export'])
    expect(card(wrapper, 'Lifetime access').findAll('[data-pricing="pack-feature"]').map(item => item.text())).toEqual(['Everything in Pro, with nothing to renew'])
    expect(card(wrapper, '100 credits').find('[data-pricing="pack-once"]').exists()).toBe(false)
    expect(wrapper.find('[data-pricing="lifetime"]').element.compareDocumentPosition(wrapper.find('[data-pricing="packs"]').element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('does not list a feature the pack is named after', async () => {
    const named = packRead('export4k', 'prod_export', { name: 'Export in 4K', amount: 900, features: ['Export in 4K'], featureKeys: ['export_4k'] })
    backendWith().stub('backend:getPricing', () => pricingRead(PLANS, [named]))
    const wrapper = await table()
    expect(card(wrapper, 'Export in 4K').find('[data-pricing="pack-features"]').exists()).toBe(false)
  })

  it('sells one with no box to tick, and asks for the credits\' consent on the credit packs alone', async () => {
    const backend = backendWith()
    const wrapper = await table()
    expect(wrapper.findAll('[data-pricing="digital-consent"]')).toHaveLength(1)
    expect(wrapper.find('[data-pricing="lifetime"]').element.compareDocumentPosition(wrapper.find('[data-pricing="digital-consent"]').element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await buy(wrapper, 'Export in 4K')
    await buy(wrapper, 'Lifetime access')
    expect(checkouts(backend).map(({ pack }) => pack)).toEqual(['export4k', 'lifetime'])
    expect(checkouts(backend).filter(args => 'digitalConsent' in args)).toEqual([])
    await buy(wrapper, '100 credits')
    expect(checkouts(backend)).toHaveLength(2)
  })

  it('asks one box, above them, for a feature that is digital content, and never for a plan', async () => {
    appConfig.backend = { billing: { digitalConsent: 'content' } }
    const backend = backendWith()
    const wrapper = await table()
    const boxes = wrapper.findAll('[data-pricing="digital-consent"]')
    expect(boxes.map(box => box.text())).toEqual([DIGITAL_CONTENT_CONSENT.text])
    expect(boxes[0]!.element.compareDocumentPosition(wrapper.find('[data-pricing="lifetime"]').element)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    await buy(wrapper, 'Export in 4K')
    expect(checkouts(backend)).toEqual([])
    // The plan is a service: it sells unticked, and its checkout says nothing of a consent.
    await buy(wrapper, 'Lifetime access')
    expect(checkouts(backend)).toHaveLength(1)
    expect(checkouts(backend)[0]).not.toHaveProperty('digitalConsent')
    await wrapper.find('[data-pricing="digital-consent-box"]').setValue(true)
    await buy(wrapper, 'Export in 4K')
    expect(checkouts(backend).at(-1)).toMatchObject({ pack: 'export4k', digitalConsent: 'content' })
  })

  it('says what is owned in place of its button, and offers neither the pack nor a plan it holds', async () => {
    backendWith(holdsPro({ owned: [OWNED_PRO, OWNED_EXPORT], covered: { plans: ['basic', 'pro'], packs: ['lifetime', 'export4k'] } }))
    const wrapper = await table()
    for (const name of ['Export in 4K', 'Lifetime access']) {
      expect(card(wrapper, name).attributes('data-owned'), name).toBeDefined()
      expect(card(wrapper, name).find('[data-pricing="pack-owned"]').text(), name).toBe('Yours for good')
      expect(card(wrapper, name).find('[data-pricing="pack-action"]').exists(), name).toBe(false)
    }
    // Pro is held, and gives all Basic gives: neither is sold. Team is more, and its button checks it out.
    for (const name of ['Basic', 'Pro']) expect(card(wrapper, name).find('[data-pricing="plan-owned"]').text(), name).toBe('Yours for good')
    expect(card(wrapper, 'Team').find('[data-intent="subscribe"]').exists()).toBe(true)
    // Nothing the customer portal could change.
    expect(wrapper.find('[data-pricing="portal"]').exists()).toBe(false)
  })

  it('tells a subscriber that the plan for good ends the subscription to it, and to a plan it covers', async () => {
    const note = async (plan: string, fields: Parameters<typeof subscriptionRead>[1] = {}) => {
      backendWith(billingRead({ subscription: subscriptionRead(plan, fields) }))
      const wrapper = await table()
      expect(card(wrapper, 'Export in 4K').find('[data-pricing="pack-ends-subscription"]').exists()).toBe(false)
      return card(wrapper, 'Lifetime access').find('[data-pricing="pack-ends-subscription"]').exists()
    }
    expect(await note('pro')).toBe(true)
    expect(await note('basic')).toBe(true)
    // Team is not part of Pro: its subscription goes on. A canceled one ends by itself.
    expect(await note('team')).toBe(false)
    expect(await note('pro', { cancelAtPeriodEnd: true })).toBe(false)
  })

  it.each([['Export in 4K', 'export4k'], ['100 credits', 'credits']])('sends a visitor to sign in and back to the pack: %s', async (name, key) => {
    backendWith(billingRead(), null)
    const wrapper = await table({ route: '/pricing?ref=blog&plan=team' })
    const link = card(wrapper, name).find('a[data-intent="sign-in"]')
    expect(link.text()).toBe('Sign in to buy')
    const back = new URL(link.attributes('href')!, 'https://app.example.com').searchParams.get('redirect')
    expect(back).toBe(`/pricing?ref=blog&pack=${key}`)
  })

  it('brings the card a ?pack= link asks for into view, marked', async () => {
    backendWith()
    const scrolled: string[] = []
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.querySelector('[data-pricing="pack-name"]')?.textContent ?? '')
    }
    try {
      const wrapper = await table({ route: '/pricing?pack=lifetime' })
      expect(card(wrapper, 'Lifetime access').attributes('data-requested')).toBeDefined()
    }
    finally {
      HTMLElement.prototype.scrollIntoView = original
    }
    expect(scrolled).toEqual(['Lifetime access'])
  })

  it('draws the region through its `lifetime` slot, with its packs', async () => {
    backendWith()
    const wrapper = await table({ slots: { lifetime: ({ lifetime }: { lifetime: Array<{ key: string }> }) => h('p', { id: 'own' }, lifetime.map(pack => pack.key).join(' ')) } })
    expect(wrapper.find('#own').text()).toBe('export4k lifetime')
    expect(wrapper.find('[data-pricing="packs"]').exists()).toBe(true)
  })

  it('leaves the buying to who manages the billing', async () => {
    backendWith(billingRead({ canManage: false }))
    const wrapper = await table()
    expect(wrapper.find('[data-pricing="lifetime"] [data-pricing="pack-action"]').exists()).toBe(false)
  })
})

describe('the settings', () => {
  const settings = async (...sections: string[]) => {
    const wrapper = await mountSuspended(WorkspaceSettings, { props: { sections } as never })
    await flushPromises()
    return wrapper
  }

  it('names the plan held for good and since when, offers no cancel, and lists what is owned', async () => {
    backendWith(holdsPro({ owned: [OWNED_PRO, OWNED_EXPORT] }))
    const wrapper = await settings('billing')
    const state = wrapper.find('[data-settings="plan-status"]')
    expect(state.attributes('data-state')).toBe('owned')
    expect(state.text()).toContain('Yours for good')
    expect(wrapper.find('[data-settings="section-billing"]').text()).toContain('since Aug 1, 2026')
    expect(wrapper.find('[data-settings="cancel"]').exists()).toBe(false)
    expect(wrapper.find('[data-settings="pause"]').exists()).toBe(false)
    expect(wrapper.findAll('[data-settings="owned-pack"] [data-settings="owned-name"]').map(item => item.text())).toEqual(['Lifetime access', 'Export in 4K'])
  })

  it('lists a feature owned beside a running subscription, which keeps its own state', async () => {
    backendWith(billingRead({ subscription: subscriptionRead('team'), owned: [OWNED_EXPORT] }))
    const wrapper = await settings('billing')
    expect(wrapper.find('[data-settings="plan-status"]').attributes('data-state')).toBe('active')
    expect(wrapper.findAll('[data-settings="owned-pack"]')).toHaveLength(1)
    expect(wrapper.find('[data-settings="cancel"]').exists()).toBe(true)
  })

  it('tops credits up with credit packs alone', async () => {
    const backend = backendWith()
    backend.state.queries['backend:getCredits'] = { meters: [{ meterId: 'meter_1', name: 'credits', balance: 1, creditedUnits: 5, consumedUnits: 4 }] }
    const wrapper = await settings('credits')
    expect(wrapper.findAll('[data-settings="topup-pack"]')).toHaveLength(1)
    expect(wrapper.find('[data-settings="topup-pack"]').text()).toContain('100 credits')
  })
})

describe('<UpgradePrompt>', () => {
  const prompt = async (props: Record<string, unknown>) => {
    const wrapper = await mountSuspended(UpgradePrompt, { props })
    await flushPromises()
    return { message: wrapper.find('[data-upgrade="message"]').text(), action: wrapper.find('[data-upgrade="action"]') }
  }

  it('offers the pack that sells a feature no plan has, on its card of the pricing page', async () => {
    backendWith()
    const { message, action } = await prompt({ feature: 'export_4k' })
    expect(message).toContain('Export in 4K')
    expect(action.text()).toBe('Buy Export in 4K')
    expect(action.attributes('href')).toBe('/pricing?pack=export4k')
  })

  it('links to the plan first, and names the pack beside it, when both give the feature', async () => {
    const backend = backendWith()
    backend.state.queries['backend:getPricing'] = pricingRead([planRead('pro', { month: 'prod_pro' }, { featureKeys: ['export_4k'] })], [EXPORT])
    const { message, action } = await prompt({ feature: 'export_4k' })
    expect(message).toMatch(/Pro.*Export in 4K/)
    expect(action.attributes('href')).toBe('/pricing?plan=pro')
  })

  it('takes a refusal\'s own packs', async () => {
    backendWith()
    const { action } = await prompt({ feature: 'export_4k', plans: [], packs: ['export4k'] })
    expect(action.attributes('href')).toBe('/pricing?pack=export4k')
  })
})

describe('gifts and withdrawals', () => {
  it('gives one as a gift, under a tab that no longer says credits', async () => {
    const pass = planRead('pro', { month: 'prod_pro' }, { gift: { lengths: [{ months: 3, amount: 2700, currency: 'usd', monthly: 900 }] } })
    const tabs = async (packs: Pack[]) => {
      backendWith().state.queries['backend:getPricing'] = pricingRead([pass], packs)
      const wrapper = await mountSuspended(GiftForm)
      await flushPromises()
      return { kinds: wrapper.findAll('[data-gift="kinds"] [data-gift="option"]').map(option => option.text()), packs: wrapper.find('[data-gift="packs"]').text() }
    }
    const mixed = await tabs([EXPORT, CREDITS])
    expect(mixed.kinds).toEqual(['A one-time purchase', 'A plan'])
    expect(mixed.packs).toContain('Export in 4K')
    clearNuxtData()
    expect((await tabs([CREDITS])).kinds).toEqual(['Credits', 'A plan'])
  })

  it('says a withdrawal ends it, and what comes back', async () => {
    const backend = backendWith()
    const purchase = { kind: 'pack', orderId: 'ord_1', pack: 'export4k', name: 'Export in 4K', lifetime: true, startedAt: Date.now(), endsAt: Date.now() + 86_400_000 * 3, currency: 'usd', credits: { unused: 0, bought: 0 } }
    for (const [refund, words] of [[900, 'What you bought ends now, and $9 goes back'], [null, 'What you bought ends now. We email you a receipt']] as const) {
      backend.state.queries['backend:getWithdrawal'] = { periods: [{ ...purchase, refund }] }
      const wrapper = await mountSuspended(WithdrawalButton)
      await flushPromises()
      await wrapper.find('[data-withdrawal="button"]').trigger('click')
      await flushPromises()
      expect(wrapper.find('[data-withdrawal="confirm-text"]').text()).toContain(words)
      wrapper.unmount()
    }
  })
})
