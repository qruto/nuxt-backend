import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#imports'
import { defineComponent, h } from 'vue'
import { ConvexError } from 'convex/values'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { registerComponents } from '../helpers/register-components'
import { planRead, pricingRead } from '../helpers/billing-reads'
import { useAccountData } from '../../src/runtime/auth/composables/use-account-data'
import { useAcceptInvitation } from '../../src/runtime/auth/composables/use-accept-invitation'
import { useConsentPrompt } from '../../src/runtime/auth/composables/use-consent-prompt'
import { useOnboardingFlow } from '../../src/runtime/auth/composables/use-onboarding-flow'
import { useAuthForm } from '../../src/runtime/auth/composables/use-auth-form'
import { useReauthenticateDialog } from '../../src/runtime/auth/composables/use-reauthenticate-dialog'

// The sign-in and account views' headless composables, over the backend
// mock: each one's reads, and how its actions end. A step machine never
// rejects; every other action rejects when it fails, and keeps the reason.

let backend: MockBackend
const DAY = 86_400_000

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

beforeEach(() => {
  clearNuxtData()
  backend = mockBackend({ user: { email: 'ada@example.com' } })
})
afterEach(() => mockBackend().reset())
enableAutoUnmount(afterEach)

describe('useAccountData', () => {
  it('makes an export, and says so', async () => {
    backend.stub('backend:exportAccountData', () => ({ url: 'https://files.example/export.json', expiresAt: Date.now() + DAY }))
    const data = await setup(() => useAccountData())
    const made = await data.exportData()
    expect(made).toBeDefined()
    expect(data.status.value).not.toBe('')
    expect(data.error.value).toBeNull()
    expect(data.isPending.value).toBe(false)
  })

  it('rejects a failed export, and keeps the reason', async () => {
    backend.fail('backend:exportAccountData', new ConvexError({ code: 'rate_limited', data: { retryAfter: 1000 } }))
    const data = await setup(() => useAccountData())
    await expect(data.exportData()).rejects.toBeDefined()
    expect(data.error.value?.code).toBe('rate_limited')
    expect(data.errorText.value).toEqual(expect.any(String))
    expect(data.isPending.value).toBe(false)
  })

  it('refuses a deletion until the address is typed', async () => {
    const data = await setup(() => useAccountData())
    data.typed.value = 'someone@else.com'
    await expect(data.deleteAccount()).resolves.toBe(false)
    expect(data.isMismatched.value).toBe(true)
    expect(backend.callsTo('deleteUser')).toEqual([])
  })

  it('keeps the account read\'s failure in error, and is unread while it loads', async () => {
    backend.fail('backend:getAccountExport', new ConvexError({ code: 'unavailable', data: {} }))
    const data = await setup(() => useAccountData())
    expect(data.error.value?.code).toBe('unavailable')
    expect(data.errorText.value).toEqual(expect.any(String))
    expect(data.latestExport.value).toBeUndefined()
  })

  it('runs one action at a time', async () => {
    const data = await setup(() => useAccountData())
    const first = data.exportData()
    await expect(data.keepAccount()).resolves.toBe(false)
    await first
  })
})

describe('useAcceptInvitation', () => {
  const invited = (email = 'ada@example.com') => mockBackend({
    user: { email: 'ada@example.com' },
    invitations: [{ id: 'inv-1', email, role: 'member', status: 'pending', workspaceId: 'ws9', workspaceName: 'Acme', inviterId: 'u9', expiresAt: Date.now() + DAY }],
  })

  it('reads the invitation, then is ready to answer it', async () => {
    invited()
    const view = await setup(() => useAcceptInvitation({ invitationId: 'inv-1' }))
    expect(view.isReady.value).toBe(true)
    expect(view.state.value).toBe('ready')
    expect(view.invitation.value).toMatchObject({ workspaceName: 'Acme' })
    await expect(view.accept()).resolves.toBe(true)
    expect(view.state.value).toBe('accepted')
    expect(view.isPending.value).toBe(false)
  })

  it('moves focus to the outcome once <AcceptInvitation> is answered: the buttons go with it', async () => {
    const { AcceptInvitation } = await registerComponents('AcceptInvitation')
    for (const answer of ['accept', 'decline']) {
      invited()
      const wrapper = await mountSuspended(AcceptInvitation!, { props: { invitationId: 'inv-1' }, attachTo: document.body })
      await flushPromises()
      const button = wrapper.findAll('button').find(candidate => candidate.text().toLowerCase().startsWith(answer))!
      ;(button.element as HTMLElement).focus()
      await button.trigger('click')
      await flushPromises()
      expect(wrapper.find('button').exists(), answer).toBe(false)
      expect(document.activeElement, answer).toBe(wrapper.find('[data-invitation="message"]').element)
      wrapper.unmount()
    }
  })

  it('has nothing to answer without an invitation', async () => {
    const view = await setup(() => useAcceptInvitation({ invitationId: 'inv-404' }))
    expect(view.state.value).toBe('missing')
    await expect(view.decline()).resolves.toBe(false)
  })

  it('is not ready when the invitation could not be read', async () => {
    backend.fail('organization.getInvitation', { status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Down' })
    const view = await setup(() => useAcceptInvitation({ invitationId: 'inv-1' }))
    expect(view.state.value).toBe('error')
    expect(view.isLoading.value).toBe(false)
    expect(view.isReady.value).toBe(false)
  })

  it('clears the failure of the last answer when the next one starts', async () => {
    backend = invited()
    const view = await setup(() => useAcceptInvitation({ invitationId: 'inv-1' }))
    backend.fail('organization.acceptInvitation', { status: 503, code: 'SERVICE_UNAVAILABLE', message: 'Down' })
    await expect(view.accept()).rejects.toBeDefined()
    expect(view.error.value).not.toBeNull()
    backend.stub('organization.acceptInvitation', () => ({ invitation: { id: 'inv-1' }, member: { id: 'm9', organizationId: 'ws9', userId: 'user-1', role: 'member' } }))
    await expect(view.accept()).resolves.toBe(true)
    expect([view.state.value, view.error.value, view.errorText.value]).toEqual(['accepted', null, null])
  })

  it('rejects a failed answer, and keeps the reason', async () => {
    backend = invited()
    const view = await setup(() => useAcceptInvitation({ invitationId: 'inv-1' }))
    // Withdrawn after the page read it.
    backend.state.invitations[0]!.status = 'canceled'
    await expect(view.accept()).rejects.toBeDefined()
    expect(view.state.value).toBe('error')
    expect(view.error.value).not.toBeNull()
    expect(view.errorText.value).toEqual(expect.any(String))
  })
})

describe('<AccountData>', () => {
  it('keeps focus on the deletion as it is scheduled and taken back: each puts another section there', async () => {
    const { AccountData } = await registerComponents('AccountData')
    backend.state.queries['backend:getAccountDeletion'] = null
    const wrapper = await mountSuspended(AccountData!, { attachTo: document.body })
    await flushPromises()
    const section = () => wrapper.find('[data-account="section-delete"]')
    for (const deletion of [{ requestedAt: Date.now(), deletesAt: Date.now() + 30 * DAY }, null]) {
      ;(section().find('button').element as HTMLElement).focus()
      backend.state.queries['backend:getAccountDeletion'] = deletion
      await flushPromises()
      expect(section().attributes('data-state')).toBe(deletion ? 'scheduled' : undefined)
      expect(document.activeElement).toBe(section().element)
    }
    wrapper.unmount()
  })
})

describe('useConsentPrompt', () => {
  beforeEach(() => {
    backend.state.queries['backend:getConsents'] = {
      consents: [{ kind: 'terms', version: '2026-10-01', url: '/terms', required: true, grantedVersion: null, grantedAt: null, current: false }],
      missing: ['terms'],
      storage: null,
      minimumAge: null,
    }
  })

  it('asks for a required kind, and accepts it once ticked', async () => {
    const granted = vi.fn()
    const prompt = await setup(() => useConsentPrompt({ onGranted: granted }))
    expect(prompt.isShown.value).toBe(true)
    expect(prompt.isBlocking.value).toBe(true)
    expect(prompt.canSubmit.value).toBe(false)
    await expect(prompt.submit()).resolves.toBe(false)
    prompt.ticked.terms = true
    await expect(prompt.submit()).resolves.toBe(true)
    expect(granted).toHaveBeenCalledWith('terms')
  })

  it('rejects a grant that fails, and keeps the reason', async () => {
    backend.fail('backend:grantConsent', new ConvexError({ code: 'invalid_input', data: { field: 'kind' } }))
    const prompt = await setup(() => useConsentPrompt())
    prompt.ticked.terms = true
    await expect(prompt.submit()).rejects.toBeDefined()
    expect(prompt.error.value?.code).toBe('invalid_input')
    expect(prompt.errorText.value).toEqual(expect.any(String))
    expect(prompt.isPending.value).toBe(false)
  })

  it('is ready once the consents and their terms were read in the browser', async () => {
    const prompt = await setup(() => useConsentPrompt())
    expect([prompt.isLoading.value, prompt.isReady.value]).toEqual([true, false])
    backend.state.queries['backend:getConsentTerms'] = null
    await flushPromises()
    expect([prompt.isLoading.value, prompt.isReady.value]).toEqual([false, true])
  })

  it('puts the question off with dismiss', async () => {
    const prompt = await setup(() => useConsentPrompt())
    prompt.dismiss()
    expect(prompt.isShown.value).toBe(false)
  })
})

describe('useOnboardingFlow', () => {
  it('leaves the plan step out while nothing is on sale, unless asked to keep it', async () => {
    expect((await setup(() => useOnboardingFlow())).steps.value).not.toContain('plan')
    expect((await setup(() => useOnboardingFlow({ keepPlan: true }))).steps.value).toContain('plan')
  })

  it('holds the person on their step when the plan step comes, and ends no first run before it is known', async () => {
    const prices = pricingRead([planRead('pro', { month: 'prod_pro' })])
    backend.stub('backend:completeOnboarding', () => ({ onboardedAt: 1 }))
    const before = await setup(() => useOnboardingFlow({ steps: ['plan', 'profile'] }))
    const after = await setup(() => useOnboardingFlow({ steps: ['profile', 'plan'] }))
    expect([before.step.value, after.step.value, after.isLast.value]).toEqual(['profile', 'profile', false])
    const pressed = after.next()
    expect(after.isPending.value).toBe(true)
    backend.state.queries['backend:getPricing'] = prices
    await flushPromises()
    await expect(pressed).resolves.toBe(true)
    expect([before.step.value, before.index.value]).toEqual(['profile', 1])
    expect([after.step.value, after.isLast.value, after.isDone.value]).toEqual(['plan', true, false])
    expect(backend.callsTo('backend:completeOnboarding')).toEqual([])
  })

  it('keeps a failed step, with the reason, and never rejects', async () => {
    backend.fail('backend:completeOnboarding', new ConvexError({ code: 'unavailable' }))
    const flow = await setup(() => useOnboardingFlow({ steps: ['profile'] }))
    await expect(flow.finish()).resolves.toBe(false)
    expect(flow.error.value?.code).toBe('unavailable')
    expect(flow.errorText.value).toEqual(expect.any(String))
  })
})

describe('useAuthForm', () => {
  it('heads the form, and words a refused step without rejecting', async () => {
    mockBackend({ user: null })
    const form = await setup(() => useAuthForm({ title: 'Welcome back' }))
    expect(form.title.value).toBe('Welcome back')
    form.email.value = 'not an address'
    await expect(form.sendCode()).resolves.toBeUndefined()
    expect(form.error.value?.code).toBe('invalid_input')
    expect(form.errorText.value).toEqual(expect.any(String))
  })
})

describe('useReauthenticateDialog', () => {
  it('stays closed while nothing asks for a sign-in, and reads passkey support once mounted', async () => {
    const dialog = await setup(() => useReauthenticateDialog())
    expect(dialog.isOpen.value).toBe(false)
    expect(dialog.passkeys.value).toBe(typeof window.PublicKeyCredential === 'function')
    expect(dialog.errorText.value).toBeNull()
  })
})
