import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#app'
import type { InviteLinkPreview } from 'nuxt-backend/auth'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { backendError } from '#hub/errors'
import { forgetInvite, keptInvite } from '../../src/runtime/access/utils/kept-invite'
import { registerComponents } from '../helpers/register-components'

// The page a workspace's invite link opens, `/join#<token>`, over the backend
// mock: the token taken off the address and kept through the sign-in, the
// workspace named to whoever holds the link, and joining it, which makes it
// the active one.

const navigate = vi.hoisted(() => vi.fn())
mockNuxtImport('navigateTo', () => navigate)

await registerComponents('JoinWorkspace')
const { default: JoinWorkspace } = await import('../../src/runtime/auth/components/workspaces/JoinWorkspace.vue')

const TOKEN = '0123456789ABCDEFGHJKMNPQRS'
const ACME = { id: 'acme', name: 'Acme', logo: null }
const ADA = { id: 'ada', name: 'Ada' }

enableAutoUnmount(afterEach)
beforeEach(() => {
  clearNuxtData()
  forgetInvite()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/join')
})
afterEach(() => {
  mockBackend().reset()
  vi.clearAllMocks()
})

/** The backend a link leads into: what its token opens, and joining it, which puts the person in the workspace. */
function backendWith(preview: Partial<InviteLinkPreview> | null = {}, user: Record<string, unknown> | null = ADA): MockBackend {
  const backend = mockBackend({ ...(user ? { user } : {}), workspaces: [{ id: 'own', name: 'Own', slug: 'own' }], activeWorkspace: 'own' })
  backend.stub('backend:previewInviteLink', ({ token }: { token: string }) => (preview && token === TOKEN ? { status: 'valid', workspace: ACME, member: false, ...preview } : null))
  backend.stub('backend:joinWorkspace', () => {
    backend.state.workspaces.push({ id: 'acme', name: 'Acme', slug: 'acme', createdAt: 0, role: 'member' })
    return { workspaceId: 'acme', joined: true }
  })
  return backend
}

async function page(hash = `#${TOKEN}`): Promise<VueWrapper> {
  window.history.replaceState(null, '', `/join${hash}`)
  const wrapper = await mountSuspended(JoinWorkspace, { route: false })
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-invitation="${name}"]`)
const state = (wrapper: VueWrapper) => part(wrapper, 'join').attributes('data-state')

describe('the page of an invite link', () => {
  // First: a link opened later stays with the tab, as it does in a browser.
  it('reads nothing without a link, and says there is none', async () => {
    const backend = backendWith()
    const wrapper = await page('')
    expect(state(wrapper)).toBe('closed')
    expect(backend.callsTo('backend:previewInviteLink')).toEqual([])
  })

  it('names the workspace, takes the token off the address, and joins at one press', async () => {
    const backend = backendWith()
    const wrapper = await page()
    expect(window.location.hash).toBe('')
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'message').find('strong').text()).toBe('Acme')
    expect(part(wrapper, 'sign-in').exists()).toBe(false)

    await part(wrapper, 'accept').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:joinWorkspace')).toEqual([{ token: TOKEN }])
    expect(state(wrapper)).toBe('joined')
    expect(backend.state.activeWorkspace).toBe('acme')
    expect(wrapper.emitted('joined')).toEqual([[ACME]])
    // Nothing for a new account to hand over: this person has one.
    expect(keptInvite()).toBeNull()

    await part(wrapper, 'open').trigger('click')
    await flushPromises()
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('sends a signed-out person to sign in and back, the link kept in the tab and handed to a closed app\'s sign-up', async () => {
    const backend = backendWith({}, null)
    const wrapper = await page()
    expect(state(wrapper)).toBe('ready')
    expect(part(wrapper, 'accept').exists()).toBe(false)
    expect(part(wrapper, 'sign-in').attributes('href')).toBe('/login?redirect=%2Fjoin')
    expect(keptInvite()).toBe(TOKEN)
    wrapper.unmount()

    // Back from the sign-in: the address has no token now.
    backend.signIn(ADA as never)
    const back = await page('')
    expect(state(back)).toBe('ready')
    await part(back, 'accept').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:joinWorkspace')).toEqual([{ token: TOKEN }])
  })

  it('opens the workspace for someone who is in it already', async () => {
    const backend = backendWith({ member: true, status: 'used-up' })
    backend.state.workspaces.push({ id: 'acme', name: 'Acme', slug: 'acme', createdAt: 0, role: 'member' })
    const wrapper = await page()
    expect(state(wrapper)).toBe('member')
    await part(wrapper, 'open').trigger('click')
    await flushPromises()
    expect(backend.callsTo('backend:joinWorkspace')).toEqual([])
    expect(backend.state.activeWorkspace).toBe('acme')
    expect(navigate).toHaveBeenCalledOnce()
  })

  it.each<[string, Partial<InviteLinkPreview> | null, string]>([
    ['opens nothing', null, 'This invite link doesn\'t work. Ask whoever sent it for a new one.'],
    ['ended', { status: 'expired' }, 'This invite link has expired. Ask whoever sent it for a new one.'],
    ['has no places left', { status: 'used-up' }, 'Every place on this invite link is taken. Ask whoever sent it for a new one.'],
  ])('says so when the link %s', async (_what, preview, sentence) => {
    backendWith(preview)
    const wrapper = await page()
    expect(state(wrapper)).toBe('closed')
    expect(part(wrapper, 'message').attributes('role')).toBe('alert')
    expect(part(wrapper, 'message').text()).toBe(sentence)
    expect(wrapper.findAll('button, a')).toEqual([])
  })

  it('says why joining was refused, in the app\'s words, and leaves the button to try again', async () => {
    const backend = backendWith()
    backend.stub('backend:joinWorkspace', () => {
      throw backendError('forbidden', { reason: 'join_refused', message: 'Ask for an @acme.dev address.' })
    })
    const wrapper = await page()
    await part(wrapper, 'accept').trigger('click')
    await flushPromises()
    expect(part(wrapper, 'failure').text()).toBe('Ask for an @acme.dev address.')
    expect(state(wrapper)).toBe('ready')
    expect(wrapper.emitted('joined')).toBeUndefined()
    expect(wrapper.emitted('error')).toHaveLength(1)
  })

  it('counts a person as joined when only the switch to the workspace failed, and switches as they open it', async () => {
    const backend = backendWith()
    let isDown = true
    backend.stub('organization.setActive', () => {
      if (isDown) throw new Error('offline')
      backend.state.activeWorkspace = 'acme'
      return { id: 'acme' }
    })
    const wrapper = await page()
    await part(wrapper, 'accept').trigger('click')
    await flushPromises()
    expect(state(wrapper)).toBe('joined')
    expect(backend.state.activeWorkspace).toBe('own')
    isDown = false
    await part(wrapper, 'open').trigger('click')
    await flushPromises()
    expect(backend.state.activeWorkspace).toBe('acme')
  })
})
