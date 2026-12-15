import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { navigateTo, useRouter } from '#imports'
import { backendError } from '#hub/errors'
import { createBackendMock, resetBackendMock, type BackendMock } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'

// The way past <ConsentPrompt>'s blocking question: the documents it asks
// about stay readable, and whoever will not accept them can sign out.

const { ConsentPrompt } = await registerComponents('ConsentPrompt')

enableAutoUnmount(afterEach)

let backend: BackendMock
const consent = (kind: string, url: string) => ({ kind, version: '2026-10-01', url, required: true, grantedVersion: null, grantedAt: null, current: false })

beforeEach(() => {
  backend = createBackendMock({ user: { email: 'ada@example.com' } })
  backend.state.queries['backend:getConsents'] = { consents: [consent('terms', '/legal/terms'), consent('house-rules', '/house-rules')], missing: ['terms', 'house-rules'], storage: null, minimumAge: null }
})
afterEach(async () => {
  resetBackendMock()
  await navigateTo('/')
})

const open = async (route: string) => {
  const wrapper = await mountSuspended(ConsentPrompt!, { route, attachTo: document.body })
  await flushPromises()
  return wrapper
}
const dialog = () => document.querySelector('[data-consent="dialog"]')

describe('the consent dialog', () => {
  it('never covers a legal page, nor a page of the app a consent links to', async () => {
    for (const page of ['/legal/terms', '/legal/privacy', '/legal/subprocessors', '/legal/accessibility', '/house-rules', '/house-rules/']) {
      await open(page)
      expect(dialog(), page).toBeNull()
    }
    await open('/studio')
    expect(dialog()).not.toBeNull()
  })

  it('comes back once the person leaves the document', async () => {
    await open('/legal/terms')
    expect(dialog()).toBeNull()
    await navigateTo('/studio')
    await flushPromises()
    expect(dialog()).not.toBeNull()
  })

  it('signs out from beside Accept, and lands on the sign-in page', async () => {
    await open('/studio')
    const signOut = document.querySelector<HTMLButtonElement>('[data-consent="actions"] [data-consent="sign-out"]')!
    expect(signOut.textContent?.trim()).toBe('Sign out')
    signOut.click()
    await flushPromises()
    expect(backend.callsTo('signOut')).toHaveLength(1)
    expect(backend.callsTo('backend:grantConsent')).toEqual([])
    expect(dialog()).toBeNull()
    await expect.poll(() => useRouter().currentRoute.value.path).toBe('/login')
  })

  it('says a sign-out that failed, and keeps the question open', async () => {
    backend.fail('signOut', backendError('unavailable', { service: 'auth', reason: 'down' }))
    await open('/studio')
    document.querySelector<HTMLButtonElement>('[data-consent="sign-out"]')!.click()
    await flushPromises()
    expect(document.querySelector('[data-consent="error"]')?.textContent?.trim()).toBe('Could not sign you out. Try again.')
    expect(dialog()).not.toBeNull()
  })
})
