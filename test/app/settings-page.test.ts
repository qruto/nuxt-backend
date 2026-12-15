import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defineComponent, h, inject, provide } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData } from '#app'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { billingRead, pricingRead } from '../helpers/billing-reads'
import { createBackendMock, resetBackendMock } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'

// The `/settings` page by what the app serves and what the person may read:
// anything else is neither rendered nor asked for.

await registerComponents('page:settings')
const { default: SettingsPage } = await import('../../src/runtime/pages/settings.vue')

enableAutoUnmount(afterEach)
beforeEach(() => clearNuxtData())
afterEach(() => resetBackendMock())

const NONE = { page: [], isDone: true, continueCursor: '' }
/** What the server answers only whoever manages the workspace or its billing. */
const MANAGERS = ['backend:listWorkspaceActivity', 'backend:listOrders']

function person(role: 'owner' | 'member'): { asked: Set<string> } {
  const backend = createBackendMock({ user: {}, workspaces: [{ id: 'ws-1', name: 'Acme', slug: 'acme', role }], activeWorkspace: 'ws-1' })
  const asked = new Set<string>()
  const answers = {
    'backend:getPricing': pricingRead([], []),
    'backend:getBilling': billingRead({ subscription: null, canManage: role === 'owner' }),
    'backend:getCredits': [],
    'backend:listOrders': NONE,
    'backend:listUsageEvents': NONE,
    'backend:listWorkspaceActivity': NONE,
  }
  for (const [name, answer] of Object.entries(answers)) {
    backend.stub(name, () => {
      asked.add(name)
      return answer
    })
  }
  return { asked }
}

/** The page in an app whose `backend/` has every domain but these. */
const without = (...domains: string[]) => defineComponent({
  setup() {
    const api = inject(BackendApiKey, {}) as object
    provide(BackendApiKey, new Proxy(api, { get: (target, name, receiver) => (domains.includes(String(name)) ? undefined : Reflect.get(target, name, receiver)) }) as never)
    return () => h(SettingsPage)
  },
})

async function page(component: object) {
  const wrapper = await mountSuspended(component as never)
  await flushPromises()
  return wrapper
}

describe('/settings', () => {
  it('shows the workspaces and the activity alone in an app without billing, and is done loading', async () => {
    const { asked } = person('owner')
    const wrapper = await page(without('billing'))
    expect(wrapper.findAll('section[data-settings]').map(section => section.attributes('data-settings'))).toEqual(['section-workspaces'])
    expect(wrapper.find('[data-settings="root"]').attributes('aria-busy')).toBeUndefined()
    expect(wrapper.find('[data-usage="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-history="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-audit="root"]').exists()).toBe(true)
    expect([...asked]).toEqual(['backend:listWorkspaceActivity'])
  })

  it('shows an owner the charges and the workspace\'s activity', async () => {
    const { asked } = person('owner')
    const wrapper = await page(SettingsPage)
    expect(wrapper.find('[data-history="root"]').exists()).toBe(true)
    expect(wrapper.find('[data-usage="root"]').exists()).toBe(true)
    expect(wrapper.find('[data-audit="root"]').exists()).toBe(true)
    expect([...asked]).toEqual(expect.arrayContaining(MANAGERS))
  })

  it('asks for neither on a member\'s behalf: the server would refuse both', async () => {
    const { asked } = person('member')
    const wrapper = await page(SettingsPage)
    expect(wrapper.find('[data-usage="root"]').exists()).toBe(true)
    expect(wrapper.find('[data-history="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-audit="root"]').exists()).toBe(false)
    expect(MANAGERS.filter(name => asked.has(name))).toEqual([])
  })
})
