import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, inject, provide } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { clearNuxtData } from '#app'
import { BackendApiKey } from '../../src/runtime/core/utils/namespace'
import { billingRead, pricingRead } from '../helpers/billing-reads'
import { mockBackend } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'

// The namespaces asked for aloud: in development, each one the app lacks warns
// (the warning is compiled out here), except within `withoutWarning`.
const missed = vi.hoisted(() => [] as string[])
vi.mock('../../src/runtime/core/utils/namespace', async (original) => {
  const actual = await original<typeof import('../../src/runtime/core/utils/namespace')>()
  const quiet = new Set<string>()
  return {
    ...actual,
    withoutWarning: <T>(name: string, setup: () => T) => {
      quiet.add(name)
      try {
        return setup()
      }
      finally {
        quiet.delete(name)
      }
    },
    useBackendNamespace: (name: string, composable: string, api?: unknown) => {
      if (api === undefined && !quiet.has(name) && actual.useApiNamespace(name) === undefined) missed.push(name)
      return actual.useBackendNamespace(name, composable, api)
    },
  }
})

// The `/settings` page by what the app serves and what the person may read:
// anything else is neither rendered nor asked for.

await registerComponents('page:settings')
const { default: SettingsPage } = await import('../../src/runtime/pages/settings.vue')

enableAutoUnmount(afterEach)
beforeEach(() => clearNuxtData())
afterEach(() => mockBackend().reset())

const NONE = { page: [], isDone: true, continueCursor: '' }
/** What the server answers only whoever manages the workspace or its billing. */
const MANAGERS = ['backend:listWorkspaceActivity', 'backend:listOrders']

function person(role: 'owner' | 'member', credits: unknown = []): { asked: Set<string> } {
  const backend = mockBackend({ user: {}, workspaces: [{ id: 'ws-1', name: 'Acme', slug: 'acme', role }], activeWorkspace: 'ws-1' })
  const asked = new Set<string>()
  const answers = {
    'backend:getPricing': pricingRead([], []),
    'backend:getBilling': billingRead({ subscription: null, canManage: role === 'owner' }),
    'backend:getCredits': credits,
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
  it('shows the workspaces, the members and the activity alone in an app without billing, and is done loading', async () => {
    const { asked } = person('owner')
    const wrapper = await page(without('billing'))
    // Nothing the developer wrote asks for billing: no warning says it is missing.
    expect(missed).toEqual([])
    expect(wrapper.findAll('section[data-settings]').map(section => section.attributes('data-settings'))).toEqual(['section-workspaces', 'section-members', 'section-roles'])
    expect(wrapper.find('[data-settings="root"]').attributes('aria-busy')).toBeUndefined()
    expect(wrapper.find('[data-usage="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-history="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-audit="root"]').exists()).toBe(true)
    expect([...asked]).toEqual(['backend:listWorkspaceActivity'])
  })

  it('leaves the credits and the usage out where the catalog sells none', async () => {
    const { asked } = person('owner', { meters: [] })
    const wrapper = await page(SettingsPage)
    expect(wrapper.findAll('section[data-settings]').map(section => section.attributes('data-settings'))).toEqual(['section-workspaces', 'section-members', 'section-roles', 'section-billing'])
    expect(wrapper.find('[data-usage="root"]').exists()).toBe(false)
    expect(wrapper.find('[data-history="root"]').exists()).toBe(true)
    expect(asked.has('backend:getCredits')).toBe(true)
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
