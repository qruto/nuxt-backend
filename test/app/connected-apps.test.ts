import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { useRuntimeConfig } from '#imports'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { ConnectedApp } from '../../src/convex/agents/index'
import { registerComponents } from '../helpers/register-components'

// <ConnectedApps> over the backend mock: the assistants a person connected
// and what each may do, the address that connects one more, and a button
// that ends an assistant's access once the person confirmed it.

const { ConnectedApps } = await registerComponents('ConnectedApps', 'page:security')
const { default: SecurityPage } = await import('../../src/runtime/pages/security.vue')

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  vi.unstubAllGlobals()
})

const ADDRESS = 'https://panels.example/mcp'
const DAY = 24 * 60 * 60 * 1000
const claude: ConnectedApp = {
  id: 'connection-1',
  app: { name: 'Claude', host: 'claude.ai' },
  workspace: { id: 'workspace-1', name: 'Studio' },
  permissions: [{ name: 'strips:read', label: 'See your strips' }],
  connectedAt: Date.parse('2026-12-01T12:00:00Z'),
  lastUsedAt: Date.parse('2026-12-20T12:00:00Z'),
  expiresAt: Date.now() + 30 * DAY,
}
const cursor: ConnectedApp = { ...claude, id: 'connection-2', app: { name: 'Cursor', host: null }, permissions: [] }

let backend: MockBackend
beforeEach(() => {
  backend = mockBackend({ user: {}, queries: { 'backend:listConnectedApps': { address: ADDRESS, apps: [claude, cursor] } } })
  backend.stub('backend:disconnectApp', ({ connectionId }: { connectionId: string }) => {
    const { apps } = backend.state.queries['backend:listConnectedApps'] as { apps: ConnectedApp[] }
    backend.state.queries['backend:listConnectedApps'] = { address: ADDRESS, apps: apps.filter(app => app.id !== connectionId) }
    return null
  })
})

async function show(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ConnectedApps!, { props, attachTo: document.body }) as VueWrapper
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-connected-apps="${name}"]`)
const names = (wrapper: VueWrapper) => wrapper.findAll('[data-connected-apps="name"] strong').map(name => name.text())
const press = async (wrapper: VueWrapper, name: string) => {
  ;(part(wrapper, name).element as HTMLElement).focus()
  await part(wrapper, name).trigger('click')
  await flushPromises()
}

describe('the list of <ConnectedApps>', () => {
  it('shows each assistant with what proves its name, its workspace, its permissions and its dates', async () => {
    const wrapper = await show()
    expect(names(wrapper)).toEqual(['Claude', 'Cursor'])
    const [first, second] = wrapper.findAll('[data-connected-apps="app"]')
    expect(first!.get('[data-connected-apps="origin"]').text()).toBe('claude.ai')
    expect(first!.get('[data-connected-apps="workspace"]').text()).toBe('Works in Studio')
    expect(first!.findAll('[data-connected-apps="permission"]').map(item => item.text())).toEqual(['See your strips'])
    expect(first!.get('[data-connected-apps="dates"]').text()).toMatch(/Connected Dec 1, 2026.*Last used Dec 20, 2026/)
    expect(second!.get('[data-connected-apps="origin"]').text()).toBe('unchecked name')
    expect(second!.get('[data-connected-apps="origin"]').attributes('data-tone')).toBe('warn')
    expect(second!.get('[data-connected-apps="no-permissions"]').text()).toContain('only')
  })

  it('names each button by the assistant it ends, starting with the word on it', async () => {
    const wrapper = await show()
    expect(wrapper.findAll('[data-connected-apps="disconnect"]').map(button => button.attributes('aria-label'))).toEqual(['Disconnect Claude from Studio', 'Disconnect Cursor from Studio'])
  })

  it('leaves out a connection that ran out', async () => {
    backend.state.queries['backend:listConnectedApps'] = { address: ADDRESS, apps: [{ ...claude, expiresAt: Date.now() - 1 }, cursor] }
    expect(names(await show())).toEqual(['Cursor'])
  })

  it('says that it loads, then that nothing is connected', async () => {
    backend.state.queries['backend:listConnectedApps'] = undefined
    const wrapper = await show()
    expect(part(wrapper, 'root').attributes('aria-busy')).toBe('true')
    expect(part(wrapper, 'note').text()).toBe('Loading connected apps…')
    backend.state.queries['backend:listConnectedApps'] = { address: ADDRESS, apps: [] }
    await flushPromises()
    expect(part(wrapper, 'note').text()).toBe('No assistant is connected.')
    expect(part(wrapper, 'root').attributes('aria-busy')).toBeUndefined()
  })

  it('says why it could not be read, in an alert', async () => {
    backend.fail('backend:listConnectedApps', backendError('unavailable', { service: 'agents', reason: 'unconfigured' }))
    const wrapper = await show()
    expect(part(wrapper, 'note').attributes('role')).toBe('alert')
    expect(part(wrapper, 'list').exists()).toBe(false)
  })

  it('is empty, with no address, for someone signed out', async () => {
    backend.signOut()
    const wrapper = await show()
    expect(part(wrapper, 'add').exists()).toBe(false)
    expect(part(wrapper, 'note').text()).toBe('No assistant is connected.')
  })
})

describe('the address of <ConnectedApps>', () => {
  it('copies it, and says so', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const wrapper = await show()
    expect((part(wrapper, 'address-input').element as HTMLInputElement).value).toBe(ADDRESS)
    await press(wrapper, 'copy')
    expect(writeText).toHaveBeenCalledExactlyOnceWith(ADDRESS)
    expect(part(wrapper, 'message').text()).toBe('Address copied.')
    expect(part(wrapper, 'message').attributes('role')).toBe('status')
  })

  it.each([
    ['refuses the clipboard', { clipboard: { writeText: async () => { throw new Error('denied') } } }],
    ['has none, on a page without https', {}],
  ])('asks the person to copy it by hand when the browser %s', async (_case, navigator) => {
    vi.stubGlobal('navigator', navigator)
    const wrapper = await show()
    await press(wrapper, 'copy')
    expect(part(wrapper, 'message').text()).toContain('copy it yourself')
    expect(part(wrapper, 'message').attributes('role')).toBe('alert')
  })
})

describe('disconnecting an assistant', () => {
  it('asks first, and does nothing on a no', async () => {
    const confirm = vi.fn(async () => false)
    const wrapper = await show({ confirm })
    await press(wrapper, 'disconnect')
    expect(confirm).toHaveBeenCalledExactlyOnceWith('Disconnect Claude? It loses access to Studio at once.')
    expect(backend.callsTo('backend:disconnectApp')).toEqual([])
    expect(names(wrapper)).toEqual(['Claude', 'Cursor'])
  })

  it('ends its access, says so, and moves focus there once its button is gone', async () => {
    const wrapper = await show({ confirm: () => true })
    await press(wrapper, 'disconnect')
    expect(backend.callsTo('backend:disconnectApp')).toEqual([{ connectionId: 'connection-1' }])
    expect(names(wrapper)).toEqual(['Cursor'])
    expect(part(wrapper, 'message').text()).toBe('Claude is disconnected.')
    expect(wrapper.emitted('disconnected')).toEqual([['connection-1']])
    await vi.waitFor(() => expect(document.activeElement).toBe(part(wrapper, 'message').element))
  })

  it('ends one at a time', async () => {
    backend.stub('backend:disconnectApp', () => new Promise(() => {}))
    const wrapper = await show({ confirm: () => true })
    const [first, second] = wrapper.findAll('[data-connected-apps="disconnect"]')
    await first!.trigger('click')
    await flushPromises()
    expect(first!.text()).toBe('Disconnecting…')
    expect(first!.attributes('aria-disabled')).toBe('true')
    await second!.trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:disconnectApp')).toHaveLength(1)
  })

  it('keeps it in the list after a failure, says why, and hands the failure over', async () => {
    backend.fail('backend:disconnectApp', new Error('Server unreachable'))
    const wrapper = await show({ confirm: () => true })
    await press(wrapper, 'disconnect')
    expect(names(wrapper)).toEqual(['Claude', 'Cursor'])
    expect(part(wrapper, 'message').attributes('role')).toBe('alert')
    expect(wrapper.emitted('disconnected')).toBeUndefined()
    expect(wrapper.emitted('error')).toHaveLength(1)
  })
})

describe('the security page', () => {
  const config = () => useRuntimeConfig().public as { backend?: unknown }
  let original: unknown
  beforeEach(() => {
    original = config().backend
  })
  afterEach(() => {
    config().backend = original
  })
  const link = async (path: string | false) => {
    config().backend = { ...original as object, pages: { connectedApps: path } }
    const page = await mountSuspended(SecurityPage, { global: { stubs: { SecuritySettings: true, AccountData: true, AuditLog: true } } })
    return page.find('[data-security="connected-apps"] a')
  }

  it('links to the list, at the path the app gave it', async () => {
    const connected = await link('/settings/assistants')
    expect(connected.attributes('href')).toBe('/settings/assistants')
    expect(connected.text()).toBe('Connected apps')
  })

  it('has no such link where the app has no such page: its backend has no `agents`', async () => {
    expect((await link(false)).exists()).toBe(false)
  })
})
