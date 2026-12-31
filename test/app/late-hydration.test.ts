import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { clearNuxtData, useState } from '#app'
import type { Pricing } from '#hub/billing-records'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { REGISTERED_UI } from '../../src/ui/registry'
import { billingRead, subscriptionRead } from '../helpers/billing-reads'
import { registerComponents } from '../helpers/register-components'
import { hydrateLate, serverRender } from '../helpers/server-render'

// Every packaged component, as `<LazyX>` or with `hydrate-on-visible`: its
// code comes after the page has hydrated, when the session and the live
// queries have answered. The server knew neither, so the component's first
// render has to be the server's, and what the browser knows shows after it.

// Where the provider's page opens: nowhere, here.
vi.mock('../../src/runtime/core/utils/open-url', () => ({ openUrl: vi.fn() }))

const NAMES = REGISTERED_UI.filter(entry => entry.kind === 'component').map(entry => entry.name)
const components = await registerComponents(...NAMES)

beforeEach(() => {
  clearNuxtData()
  useState('backend:pricing:currency').value = null
})
afterEach(() => mockBackend().reset())

const PRICING: Pricing = {
  plans: [{ key: 'pro', name: 'Pro', description: null, retired: false, prices: { month: { productId: 'prod_pro', amount: 900, currency: 'usd', monthly: 900 } }, features: [], featureKeys: [] }],
  packs: [{ key: 'credits100', productId: 'prod_c100', name: '100 credits', description: null, amount: 500, currency: 'usd', isBestValue: false, features: [], featureKeys: [] }],
  currency: 'usd',
  currencies: ['usd'],
}
const meter = { meterId: 'credits', name: 'credits', balance: 42, credited: 100, consumed: 58 }

/** What the server renders over: the prices, and a session it can't read. */
function onServer(): MockBackend {
  const mock = mockBackend({ queries: { 'backend:getPricing': PRICING } })
  mock.state.isLoading = true
  return mock
}

/** What the browser knows by the time the component's code is there. */
const ANSWERS = {
  'backend:getBilling': billingRead({ subscription: subscriptionRead('pro') }),
  'backend:getCredits': { meters: [meter] },
  'backend:listOrders': [],
  'backend:listGifts': [],
  'backend:listSessions': [],
  'backend:listSignInAlerts': [],
  'backend:listNotifications': { page: [], isDone: true, continueCursor: '' },
  'backend:getUnreadCount': 3,
  'backend:getAccountExport': { latest: null, remaining: 3 },
  'backend:getAccountDeletion': null,
}

async function late(name: string, arrive: (mock: MockBackend) => void) {
  const mock = onServer()
  const html = await serverRender(components[name]!)
  mock.state.isLoading = false
  arrive(mock)
  const hydrated = hydrateLate(components[name]!, html)
  await flushPromises()
  return hydrated
}

function signedIn(mock: MockBackend): void {
  mock.signIn({ name: 'Ada', role: 'admin' })
  Object.assign(mock.state.queries, ANSWERS)
}

describe('a component whose code comes after the page has hydrated', () => {
  it.each(NAMES)('<%s> takes over the server\'s HTML as it is, signed in or out', async (name) => {
    for (const arrive of [signedIn, () => {}]) {
      const { mismatches, unmount } = await late(name, arrive)
      unmount()
      expect(mismatches).toEqual([])
    }
  })

  it('then shows what the browser knows: the plan the person is on, and to a visitor the way to sign in', async () => {
    const member = await late('PricingTable', signedIn)
    expect(member.element.querySelector('[data-pricing="plan"]')?.hasAttribute('data-current')).toBe(true)
    member.unmount()
    const visitor = await late('PricingTable', () => {})
    expect(visitor.element.querySelector('[data-pricing="plan-action"]')?.getAttribute('data-intent')).toBe('sign-in')
    visitor.unmount()
  })
})
