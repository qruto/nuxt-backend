import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { encode } from 'uqr'
import { backendError } from '#hub/errors'
import { createBackendMock, resetBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'

// <SecuritySettings> over the backend mock: the passkeys while they load and
// when they cannot be read, a rename left as it was, and an authenticator
// app set up from a QR code the browser draws itself.

const { SecuritySettings, AccountData } = await registerComponents('SecuritySettings', 'AccountData')

enableAutoUnmount(afterEach)
afterEach(() => resetBackendMock())

const LINK = 'otpauth://totp/Panels:ada%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=Panels'
const passkey = { id: 'p1', name: 'Laptop', createdAt: new Date(0), deviceType: 'multiDevice' }

let backend: BackendMock
beforeEach(() => {
  backend = createBackendMock({ user: { email: 'ada@example.com' }, passkeys: [passkey as never] })
})

async function show(sections: string[]): Promise<VueWrapper> {
  const wrapper = await mountSuspended(SecuritySettings!, { props: { sections }, attachTo: document.body }) as VueWrapper
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-security="${name}"]`)
const press = async (wrapper: VueWrapper, name: string) => {
  ;(part(wrapper, name).element as HTMLElement).focus()
  await part(wrapper, name).trigger('click')
  await flushPromises()
}

describe('the passkeys of <SecuritySettings>', () => {
  it('says they load, and claims neither a list nor none meanwhile', async () => {
    backend.stub('passkey.listUserPasskeys', () => new Promise(() => {}))
    const wrapper = await show(['passkeys'])
    expect(part(wrapper, 'section-passkeys').attributes('aria-busy')).toBe('true')
    expect(part(wrapper, 'passkeys-loading').attributes('role')).toBe('status')
    expect(part(wrapper, 'passkeys-loading').text()).not.toBe('')
    expect(part(wrapper, 'passkeys-empty').exists()).toBe(false)
    expect(part(wrapper, 'passkey-list').exists()).toBe(false)
  })

  it('says why they could not be read, in an alert', async () => {
    backend.fail('passkey.listUserPasskeys', backendError('unavailable', { service: 'auth', reason: 'down' }))
    const wrapper = await show(['passkeys'])
    expect(part(wrapper, 'passkeys-error').attributes('role')).toBe('alert')
    expect(part(wrapper, 'passkeys-error').text()).not.toBe('')
    expect(part(wrapper, 'passkeys-loading').exists()).toBe(false)
    expect(part(wrapper, 'passkeys-empty').exists()).toBe(false)
  })

  it('leaves a name as it was with Cancel or Escape, and gives focus back to Rename', async () => {
    const wrapper = await show(['passkeys'])
    for (const leave of ['cancel', 'escape']) {
      await press(wrapper, 'rename')
      await part(wrapper, 'input-passkey-name').setValue('Other')
      if (leave === 'cancel') await press(wrapper, 'rename-cancel')
      else await part(wrapper, 'input-passkey-name').trigger('keydown', { key: 'Escape' })
      await flushPromises()
      expect(part(wrapper, 'input-passkey-name').exists(), leave).toBe(false)
      expect(document.activeElement, leave).toBe(part(wrapper, 'rename').element)
    }
    expect(backend.callsTo('passkey.updatePasskey')).toEqual([])
  })
})

describe('an authenticator app in <SecuritySettings>', () => {
  beforeEach(() => {
    backend.stub('twoFactor.enable', () => ({ totpURI: LINK, backupCodes: ['one', 'two'] }))
  })

  it('draws the link as a QR code in the browser, beside the link and the key, and moves to the code field', async () => {
    const wrapper = await show(['two-factor'])
    await press(wrapper, 'two-factor-start')
    await expect.poll(() => part(wrapper, 'two-factor-qr').exists()).toBe(true)
    const svg = part(wrapper, 'two-factor-qr')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).not.toBe('')
    // The link itself, with the four light modules a reader needs around it.
    const { data, size } = encode(LINK, { border: 4 })
    expect(svg.attributes('viewBox')).toBe(`0 0 ${size} ${size}`)
    expect(svg.find('path').attributes('d')!.match(/M/g)).toHaveLength(data.flat().filter(Boolean).length)
    expect(data[3]!.some(Boolean)).toBe(false)
    expect(data[4]![4]).toBe(true)
    expect(part(wrapper, 'two-factor-link').attributes('href')).toBe(LINK)
    expect(wrapper.text()).toContain('JBSWY3DPEHPK3PXP')
    expect(document.activeElement).toBe(part(wrapper, 'input-two-factor-code').element)
  })
})

describe('the headings under /security\'s title', () => {
  it('follow its h1 as h2, with no level skipped', async () => {
    const security = await show(['passkeys', 'two-factor', 'sessions', 'alerts', 'danger'])
    const data = await mountSuspended(AccountData!) as VueWrapper
    await flushPromises()
    const levels = [...security.findAll('h1, h2, h3, h4'), ...data.findAll('h1, h2, h3, h4')].map(heading => heading.element.tagName)
    expect(levels.length).toBeGreaterThanOrEqual(6)
    expect(new Set(levels)).toEqual(new Set(['H2']))
  })
})
