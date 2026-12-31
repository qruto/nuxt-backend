import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { ApiKey } from '../../src/runtime/auth/composables/use-api-keys'
import { registerComponents } from '../helpers/register-components'

// <ApiKeySettings> over the backend mock: the keys as an owner reads them,
// the form that makes one, changes it or gives it a new secret, the secret
// shown once, and turning a key off.

const { ApiKeySettings } = await registerComponents('ApiKeySettings')

enableAutoUnmount(afterEach)
afterEach(() => {
  mockBackend().reset()
  vi.unstubAllGlobals()
})

const SECRET = 'panels_live_0123456789abcdefghijABCDEFGHIJ'
const AT = Date.parse('2026-10-19T10:00:00.000Z')
const apiKey = (id: string, fields: Partial<ApiKey> = {}): ApiKey => ({
  id, name: 'Website', permissions: ['strips:read'], status: 'active', start: 'panels_live_0123', end: 'GHIJ', creator: 'Ada', createdAt: AT, expiresAt: AT + 90 * 86_400_000,
  revokedAt: null, lastUsedAt: null, monthlyCredits: null, spent: 0, replaced: null, ...fields,
})
const PERMISSIONS = [{ name: 'strips:read', label: 'Read strips' }, { name: 'strips:write', label: 'Make and change strips' }]

let backend: MockBackend
/** The keys the workspace has, which the actions below change as the server would. */
let keys: ApiKey[]
const page = (fields: object = {}) => ({ keys: [...keys], max: 50, maxDays: 365, credits: true, assignable: PERMISSIONS.map(({ name }) => name), ...fields })
beforeEach(() => {
  keys = [apiKey('k1')]
  backend = mockBackend({ user: { email: 'ada@example.com' }, workspaces: [{ id: 'w1', name: 'Acme', slug: 'acme', role: 'owner' }], activeWorkspace: 'w1' })
  backend.stub('backend:listApiKeys', () => page())
  backend.stub('backend:listPermissions', () => PERMISSIONS)
  backend.stub('backend:getCredits', () => [])
  backend.stub('backend:createApiKey', () => ({ id: 'k2', secret: SECRET }))
  backend.stub('backend:replaceApiKey', () => ({ id: 'k1', secret: SECRET }))
  backend.stub('backend:updateApiKey', () => null)
  backend.stub('backend:revokeApiKey', () => null)
})

async function show(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ApiKeySettings!, { props, attachTo: document.body }) as VueWrapper
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-api-keys="${name}"]`)
const press = async (wrapper: VueWrapper, name: string) => {
  ;(part(wrapper, name).element as HTMLElement).focus()
  await part(wrapper, name).trigger('click')
  await flushPromises()
}
const send = async (wrapper: VueWrapper) => {
  await part(wrapper, 'form').trigger('submit')
  await flushPromises()
}
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.apiKeys

describe('the list', () => {
  it('says of each key what it may do, when it ends and was used, and what it spent', async () => {
    keys = [apiKey('k1', { permissions: ['strips:read', 'strips:write'], lastUsedAt: AT, monthlyCredits: 1500, spent: 12.5, replaced: { end: 'wxyz', expiresAt: AT + 86_400_000, lastUsedAt: AT } })]
    const wrapper = await show()
    const text = part(wrapper, 'key').text()
    expect(part(wrapper, 'key-permissions').text()).toBe('Read strips · Make and change strips')
    expect(part(wrapper, 'key-secret').text()).toBe('panels_live_0123…GHIJ')
    for (const words of ['Working', 'by Ada', 'works until Jan 17, 2027', 'last used Oct 19, 2026', '12.5 of 1,500 credits this month', 'which ends in wxyz', 'It was last used']) expect(text).toContain(words)
  })

  it('gives a key that ended no button, and says why one stopped', async () => {
    keys = [apiKey('k1', { status: 'revoked', revokedAt: AT }), apiKey('k2', { status: 'stopped', expiresAt: null })]
    const wrapper = await show()
    const [ended, stopped] = wrapper.findAll('[data-api-keys="key"]')
    expect(ended!.findAll('button')).toHaveLength(0)
    expect(ended!.text()).toContain('turned off Oct 19, 2026')
    expect(stopped!.text()).toContain('no end date')
    expect(stopped!.find('[data-api-keys="key-stopped"]').exists()).toBe(true)
    expect(stopped!.findAll('button')).toHaveLength(3)
  })

  it('renders nothing for a member who may not manage the keys, and an alert when they can\'t be read', async () => {
    backend.stub('backend:listApiKeys', () => null)
    expect(part(await show(), 'root').exists()).toBe(false)
    backend.fail('backend:listApiKeys', backendError('unavailable', { service: 'auth', reason: 'down' }))
    const wrapper = await show()
    expect(part(wrapper, 'error').attributes('role')).toBe('alert')
    expect(part(wrapper, 'create').exists()).toBe(false)
  })

  it('offers no new key once the workspace has its most, counting only the ones that work', async () => {
    keys = [apiKey('k1'), apiKey('k2', { status: 'expired' })]
    backend.stub('backend:listApiKeys', () => page({ max: 2 }))
    expect(part(await show(), 'create').exists()).toBe(true)
    backend.stub('backend:listApiKeys', () => page({ max: 1 }))
    const wrapper = await show()
    expect(part(wrapper, 'create').exists()).toBe(false)
    expect(part(wrapper, 'full').text()).toContain('it can (1)')
  })
})

describe('a new key', () => {
  it('is made with what the person chose, and its secret shows until they close it', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    const wrapper = await show()
    await press(wrapper, 'create')
    expect(focused()).toBe('input-name')
    expect(part(wrapper, 'create').attributes('aria-expanded')).toBe('true')
    await part(wrapper, 'input-name').setValue('  Accounting ')
    await wrapper.findAll('[data-api-keys="input-permission"]')[1]!.setValue(true)
    await part(wrapper, 'input-cap').setValue('500')
    await send(wrapper)
    expect(backend.callsTo('backend:createApiKey')).toEqual([{ name: 'Accounting', permissions: ['strips:write'], days: 90, monthlyCredits: 500 }])
    expect(wrapper.emitted('created')).toEqual([['k2']])
    expect(part(wrapper, 'form').exists()).toBe(false)
    expect(part(wrapper, 'secret').text()).toContain('The secret of “Accounting”')
    expect((part(wrapper, 'secret-value').element as HTMLInputElement).value).toBe(SECRET)
    expect(focused()).toBe('secret-value')

    await press(wrapper, 'copy')
    expect(writeText).toHaveBeenCalledWith(SECRET)
    expect(part(wrapper, 'copy').text()).toBe('Copied')
    await press(wrapper, 'dismiss')
    expect(wrapper.html()).not.toContain(SECRET)
    expect(focused()).toBe('create')
  })

  it('needs a name and something it may do, before the person is asked to sign in again', async () => {
    const wrapper = await show()
    await press(wrapper, 'create')
    await send(wrapper)
    expect(part(wrapper, 'form-error').text()).toContain('Give the key a name')
    expect(part(wrapper, 'input-name').attributes('aria-invalid')).toBe('true')
    expect(part(wrapper, 'input-name').attributes('aria-describedby')).toContain(part(wrapper, 'form-error').attributes('id'))
    await part(wrapper, 'input-name').setValue('Accounting')
    await send(wrapper)
    expect(part(wrapper, 'form-error').text()).toContain('at least one thing')
    expect(part(wrapper, 'permissions').attributes('aria-invalid')).toBe('true')
    expect(backend.callsTo('backend:createApiKey')).toEqual([])
    expect(wrapper.emitted('error')).toHaveLength(2)
    // Closing the form takes its refusal along, and focus goes back.
    await part(wrapper, 'form').trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(part(wrapper, 'form').exists()).toBe(false)
    expect(focused()).toBe('create')
  })

  it('works as long as the app allows, and without an end where it does', async () => {
    const ends = async (maxDays: number | null) => {
      backend.stub('backend:listApiKeys', () => page({ maxDays }))
      const wrapper = await show()
      await press(wrapper, 'create')
      const offered = wrapper.findAll('option').map(option => option.text())
      const chosen = (part(wrapper, 'input-end').element as HTMLSelectElement).selectedOptions[0]?.text.trim()
      wrapper.unmount()
      return { offered, chosen }
    }
    expect(await ends(365)).toEqual({ offered: ['30 days', '90 days', '1 year'], chosen: '90 days' })
    expect(await ends(1)).toEqual({ offered: ['1 day'], chosen: '1 day' })
    expect(await ends(730)).toEqual({ offered: ['30 days', '90 days', '1 year', '2 years'], chosen: '90 days' })
    expect((await ends(null)).offered).toEqual(['30 days', '90 days', '1 year', 'Until it is turned off'])
  })

  it('offers what the person\'s own role holds, and says so of the rest', async () => {
    backend.stub('backend:listApiKeys', () => page({ assignable: ['strips:read'] }))
    const wrapper = await show()
    await press(wrapper, 'create')
    const [read, write] = wrapper.findAll('[data-api-keys="option"]')
    expect(read!.find('input').attributes('disabled')).toBeUndefined()
    expect(write!.find('input').attributes('disabled')).toBe('')
    expect(write!.find('[data-api-keys="option-hint"]').text()).toBe('Your own role can\'t do this')
    expect(read!.find('[data-api-keys="option-hint"]').exists()).toBe(false)
  })

  it('has no cap to set in an app without billing', async () => {
    backend.stub('backend:listApiKeys', () => page({ credits: false }))
    const wrapper = await show()
    await press(wrapper, 'create')
    expect(part(wrapper, 'input-cap').exists()).toBe(false)
  })
})

describe('a key that is there', () => {
  it('changes its name, what it may do and its cap', async () => {
    keys = [apiKey('k1', { monthlyCredits: 500 })]
    const wrapper = await show()
    await press(wrapper, 'edit')
    expect((part(wrapper, 'input-name').element as HTMLInputElement).value).toBe('Website')
    expect(part(wrapper, 'input-end').exists()).toBe(false)
    await part(wrapper, 'input-name').setValue('Shop')
    await part(wrapper, 'input-cap').setValue('')
    await send(wrapper)
    expect(backend.callsTo('backend:updateApiKey')).toEqual([{ id: 'k1', name: 'Shop', permissions: ['strips:read'], monthlyCredits: null }])
    expect(part(wrapper, 'message').text()).toBe('“Shop” is saved.')
    expect(focused()).toBe('edit')
  })

  it('gets a new secret, the old one working for as long as chosen', async () => {
    const wrapper = await show()
    await press(wrapper, 'replace')
    expect((wrapper.find('input[value="week"]').element as HTMLInputElement).checked).toBe(true)
    await wrapper.find('input[value="none"]').setValue(true)
    await send(wrapper)
    expect(backend.callsTo('backend:replaceApiKey')).toEqual([{ id: 'k1', overlap: 'none', days: 90 }])
    expect(part(wrapper, 'secret').text()).toContain('The secret of “Website”')
    expect(wrapper.emitted('replaced')).toEqual([['k1']])
  })

  it('that may do more than the person gets no new secret from them, and may only lose what they lack', async () => {
    keys = [apiKey('k1', { permissions: ['strips:read', 'strips:write'] }), apiKey('k2')]
    backend.stub('backend:listApiKeys', () => page({ assignable: ['strips:read'] }))
    const wrapper = await show()
    const [more, same] = wrapper.findAll('[data-api-keys="key"]')
    expect(more!.findAll('button').map(button => button.attributes('data-api-keys'))).toEqual(['edit', 'revoke'])
    expect(same!.find('[data-api-keys="replace"]').exists()).toBe(true)
    await press(wrapper, 'edit')
    const write = wrapper.findAll('[data-api-keys="input-permission"]')[1]!
    expect(write.attributes('disabled')).toBeUndefined()
    await write.setValue(false)
    await send(wrapper)
    expect(backend.callsTo('backend:updateApiKey')).toMatchObject([{ id: 'k1', permissions: ['strips:read'] }])
  })

  it('that stopped gets one with no question about the old secret, which never works again', async () => {
    keys = [apiKey('k1', { status: 'stopped' })]
    const wrapper = await show()
    await press(wrapper, 'replace')
    expect(part(wrapper, 'overlap').exists()).toBe(false)
    expect(focused()).toBe('input-end')
    await send(wrapper)
    expect(backend.callsTo('backend:replaceApiKey')).toEqual([{ id: 'k1', overlap: 'none', days: 90 }])
  })

  it('is turned off once confirmed, and says so', async () => {
    const confirm = vi.fn(() => false)
    const wrapper = await show({ confirm })
    await press(wrapper, 'revoke')
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Turn off “Website”?'))
    expect(backend.callsTo('backend:revokeApiKey')).toEqual([])
    confirm.mockReturnValue(true)
    await press(wrapper, 'revoke')
    expect(backend.callsTo('backend:revokeApiKey')).toEqual([{ id: 'k1' }])
    expect(part(wrapper, 'message').text()).toBe('“Website” is turned off.')
    expect(wrapper.emitted('revoked')).toEqual([['k1']])
  })

  it('closes its form when it ends meanwhile', async () => {
    const wrapper = await show()
    await press(wrapper, 'edit')
    expect(part(wrapper, 'form').exists()).toBe(true)
    keys = [apiKey('k1', { status: 'revoked', revokedAt: AT })]
    backend.stub('backend:listApiKeys', () => page())
    await flushPromises()
    expect(part(wrapper, 'form').exists()).toBe(false)
  })
})

describe('a secret on the page', () => {
  it('goes when another workspace is made active', async () => {
    const wrapper = await show()
    await press(wrapper, 'replace')
    await send(wrapper)
    expect(part(wrapper, 'secret').exists()).toBe(true)
    backend = mockBackend({ user: { email: 'ada@example.com' }, workspaces: [{ id: 'w1', name: 'Acme', slug: 'acme', role: 'owner' }, { id: 'w2', name: 'Labs', slug: 'labs', role: 'owner' }], activeWorkspace: 'w2' })
    await flushPromises()
    expect(wrapper.html()).not.toContain(SECRET)
  })

  it('says how to copy it where the browser refuses', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: () => Promise.reject(new Error('denied')) } })
    const wrapper = await show()
    await press(wrapper, 'replace')
    await send(wrapper)
    await press(wrapper, 'copy')
    expect(part(wrapper, 'copy').text()).toBe('Copy')
    expect(part(wrapper, 'copy-status').text()).toContain('Select the secret')
  })
})
