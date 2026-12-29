import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { useNuxtApp } from '#imports'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import AppShell from '../../src/runtime/shell/components/AppShell.vue'
import PageFrame from '../../src/runtime/shell/components/PageFrame.vue'
import { registerComponents } from '../helpers/register-components'

// <AppShell> over the backend mock, the way an app tests a layout: the
// header's regions for a signed-in person and for a visitor, the workspace
// switcher (roles, switching, a switch that fails, creating one in place),
// the account menu, signing out, and a packaged page inside it.

// The shell's parts and the components it places, by name, as Nuxt registers them.
await registerComponents('AppShell', 'PageFrame')

let backend: MockBackend

const WORKSPACES = [
  { id: 'ws-1', name: 'Personal', slug: 'personal', role: 'owner' },
  { id: 'ws-2', name: 'Acme', slug: 'acme', role: 'member' },
]

/** The popover opening, as the browser reports it. */
const toggle = async (panel: { element: Element }, state: 'open' | 'closed') => {
  panel.element.dispatchEvent(Object.assign(new Event('toggle'), { newState: state, oldState: state === 'open' ? 'closed' : 'open' }))
  await flushPromises()
}

const brand = () => h('a', { href: '/' }, 'Panels')

beforeEach(() => {
  backend = mockBackend({ user: { name: 'Ada Lovelace', email: 'ada@example.com' }, workspaces: WORKSPACES, activeWorkspace: 'ws-1' })
  // The role of the person in a workspace, as the auth client's member list answers it.
  backend.stub('organization.listMembers', (args: { query: { organizationId: string } }) => ({ members: [{ role: WORKSPACES.find(workspace => workspace.id === args.query.organizationId)!.role }] }))
  backend.stub('organization.listUserInvitations', () => [])
})

describe('<AppShell> for a signed-in person', () => {
  it('puts the brand, the app\'s links, the switcher and the account menu in one banner, then the page in the one main landmark', async () => {
    const shell = await mountSuspended(AppShell, {
      slots: { brand, nav: () => h('a', { href: '/strips' }, 'Strips'), actions: () => h('button', { type: 'button' }, 'New strip'), default: () => h('p', { id: 'page' }, 'The page') },
    })
    await flushPromises()
    const header = shell.find('header[data-shell="header"]')
    expect(header.find('[data-shell="brand"]').text()).toBe('Panels')
    expect(header.find('nav[data-shell="nav"]').attributes('aria-label')).toBe('Main')
    expect(header.find('nav[data-shell="nav"]').text()).toBe('Strips')
    expect(header.find('[data-shell="end"]').text()).toContain('New strip')
    expect(header.find('[data-shell="switcher-button"]').attributes('aria-label')).toBe('Personal, switch workspace')
    const account = header.find('[data-shell="account-button"]')
    expect(account.attributes('aria-label')).toBe('Ada Lovelace, account menu')
    expect(account.attributes('aria-expanded')).toBe('false')
    expect(shell.findAll('main')).toHaveLength(1)
    expect(shell.find('main #page').text()).toBe('The page')
    // The skip link jumps to the landmark.
    expect(shell.find('[data-shell="skip"]').attributes('href')).toBe(`#${shell.find('main').attributes('id')}`)
    // The header comes before the notices region and the main landmark.
    expect(shell.element.querySelector('header')!.compareDocumentPosition(shell.element.querySelector('main')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    shell.unmount()
  })

  it('links the account menu to the pages that are on, and the admin console to an administrator alone', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    const links = () => shell.findAll('[data-shell="account-links"] a').map(link => [link.text(), link.attributes('href')])
    expect(links()).toEqual([['Profile', '/profile'], ['Security', '/security'], ['Settings', '/settings']])
    expect(shell.find('[data-shell="signed-in-as"]').text()).toBe('Signed in as ada@example.com')
    shell.unmount()

    backend.signIn({ role: 'admin' })
    const admin = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    expect(admin.findAll('[data-shell="account-links"] a').map(link => link.attributes('href'))).toEqual(['/profile', '/security', '/settings', '/admin'])
    admin.unmount()

    // An administrator the app names by a role of its own, or by id: the server says so, not the role's name.
    const linked = async (user: Parameters<MockBackend['signIn']>[0]) => {
      backend.signIn(user)
      const mounted = await mountSuspended(AppShell, { slots: { brand } })
      await flushPromises()
      const found = mounted.findAll('[data-shell="account-links"] a').some(link => link.attributes('href') === '/admin')
      mounted.unmount()
      return found
    }
    expect(await linked({ role: 'support', administrator: true })).toBe(true)
    expect(await linked({ role: 'admin', administrator: false })).toBe(false)
  })

  it('names the account by its address when it has no name yet, and draws an initial for a missing picture', async () => {
    backend.signIn({ name: '' })
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    expect(shell.find('[data-shell="account-name"]').text()).toBe('ada')
    expect(shell.find('[data-shell="avatar"]').text()).toBe('A')
    expect(shell.find('[data-shell="avatar"]').attributes('aria-hidden')).toBe('true')
    shell.unmount()
  })

  it('hides the switcher with `:switcher="false"`', async () => {
    const shell = await mountSuspended(AppShell, { props: { switcher: false }, slots: { brand } })
    await flushPromises()
    expect(shell.find('[data-shell="switcher"]').exists()).toBe(false)
    expect(shell.find('[data-shell="account"]').exists()).toBe(true)
    shell.unmount()
  })

  it('signs out and goes to the sign-in page, saying so', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await shell.find('[data-shell="sign-out"]').trigger('click')
    await flushPromises()
    expect(backend.callsTo('signOut')).toHaveLength(1)
    // The session ended, so the menu is gone with it.
    expect(shell.find('[data-shell="account"]').exists()).toBe(false)
    expect(shell.find('[data-shell="sign-in"]').exists()).toBe(true)
    shell.unmount()
  })

  it('speaks the sign-out for the whole page, and moves focus into the sign-in page', async () => {
    const page = defineComponent({ setup: () => () => [h(AppShell), h('main', { id: 'landing' })] })
    const wrapper = await mountSuspended(page, { route: '/studio', attachTo: document.body })
    await flushPromises()
    const signOut = wrapper.find('[data-shell="sign-out"]')
    ;(signOut.element as HTMLElement).focus()
    await signOut.trigger('click')
    // The menu went with the session, so its own live region could not say it.
    await expect.poll(() => document.querySelector('[data-backend-announcer]')?.textContent).toBe('You were signed out.')
    await useNuxtApp().callHook('page:finish')
    await expect.poll(() => document.activeElement?.tagName).toBe('MAIN')
    wrapper.unmount()
  })

  it('closes the menus once a link inside is followed, not when it opens elsewhere', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand }, attachTo: document.body })
    await flushPromises()
    const panel = shell.find('[data-shell="account-panel"]')
    const hide = vi.fn()
    Object.assign(panel.element, { hidePopover: hide })
    const link = panel.find('a')
    link.element.addEventListener('click', event => event.preventDefault())
    await link.trigger('click', { metaKey: true })
    await panel.find('[data-shell="signed-in-as"]').trigger('click')
    expect(hide).not.toHaveBeenCalled()
    await link.trigger('click')
    expect(hide).toHaveBeenCalledTimes(1)
    shell.unmount()
  })

  it('says a sign-out that failed, and lets the person try again', async () => {
    backend.fail('signOut', backendError('unavailable', { service: 'auth', reason: 'down' }))
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await shell.find('[data-shell="sign-out"]').trigger('click')
    await flushPromises()
    expect(shell.find('[data-shell="account"] [role="alert"]').text()).toBe('Could not sign you out. Try again.')
    expect(shell.find('[data-shell="sign-out"]').attributes('aria-disabled')).toBeUndefined()
    shell.unmount()
  })
})

describe('the workspace switcher', () => {
  it('lists the workspaces with the person\'s role in each, once it opens', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    // The active workspace's role is live; the others' are read when the menu opens.
    const rows = () => shell.findAll('[data-shell="workspace"]').map(row => row.text().replace(/\s+/g, ' ').trim())
    expect(rows()).toEqual(['Personal personal Owner Current', 'Acme acme'])
    await toggle(shell.find('[data-shell="switcher-panel"]'), 'open')
    expect(rows()).toEqual(['Personal personal Owner Current', 'Acme acme Member'])
    expect(shell.find('[data-shell="switcher-button"]').attributes('aria-expanded')).toBe('true')
    expect(shell.find('[data-shell="workspace"][aria-current="true"]').text()).toContain('Personal')
    shell.unmount()
  })

  it('counts the invitations waiting', async () => {
    backend.stub('organization.listUserInvitations', () => [{ id: 'inv-1', status: 'pending', workspaceId: 'ws-9', email: 'ada@example.com' }, { id: 'inv-2', status: 'canceled', workspaceId: 'ws-8', email: 'ada@example.com' }])
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    expect(shell.find('[data-shell="invitations"]').exists()).toBe(false)
    await toggle(shell.find('[data-shell="switcher-panel"]'), 'open')
    expect(shell.find('[data-shell="invitations"]').text()).toBe('1 invitation waiting')
    shell.unmount()
  })

  it('reads the roles and the invitations anew for the next account', async () => {
    backend.stub('organization.listUserInvitations', () => [{ id: 'inv-1', status: 'pending', workspaceId: 'ws-9', email: 'ada@example.com' }])
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await toggle(shell.find('[data-shell="switcher-panel"]'), 'open')
    expect(shell.find('[data-shell="invitations"]').exists()).toBe(true)
    backend.state.user = { ...backend.state.user!, id: 'someone-else', email: 'grace@example.com' }
    backend.stub('organization.listUserInvitations', () => [])
    await flushPromises()
    expect(shell.find('[data-shell="invitations"]').exists()).toBe(false)
    const before = backend.callsTo('organization.listUserInvitations').length
    await toggle(shell.find('[data-shell="switcher-panel"]'), 'open')
    expect(backend.callsTo('organization.listUserInvitations').length).toBeGreaterThan(before)
    shell.unmount()
  })

  it('counts the invitations again on each opening, and asks again for a role that could not be read', async () => {
    backend.stub('organization.listUserInvitations', () => [{ id: 'inv-1', status: 'pending', workspaceId: 'ws-9', email: 'ada@example.com' }])
    backend.fail('organization.listMembers', { status: 500, message: 'Down' })
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    const panel = shell.find('[data-shell="switcher-panel"]')
    const acme = () => shell.findAll('[data-shell="workspace"]')[1]!.text().replace(/\s+/g, ' ').trim()
    await toggle(panel, 'open')
    expect(acme()).toBe('Acme acme')
    await toggle(panel, 'closed')
    backend.stub('organization.listUserInvitations', () => [])
    backend.stub('organization.listMembers', () => ({ members: [{ role: 'member' }] }))
    await toggle(panel, 'open')
    expect(shell.find('[data-shell="invitations"]').exists()).toBe(false)
    expect(acme()).toBe('Acme acme Member')
    // A role that is known is not asked for again.
    const asked = backend.callsTo('organization.listMembers').length
    await toggle(panel, 'closed')
    await toggle(panel, 'open')
    expect(backend.callsTo('organization.listMembers')).toHaveLength(asked)
    shell.unmount()
  })

  it('reads the role in a workspace that arrives while the switcher is open', async () => {
    backend.stub('organization.listMembers', () => ({ members: [{ role: 'admin' }] }))
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await toggle(shell.find('[data-shell="switcher-panel"]'), 'open')
    backend.state.workspaces = [...backend.state.workspaces, { ...backend.state.workspaces[1]!, id: 'ws-3', name: 'Late', slug: 'late' }]
    await flushPromises()
    expect(shell.findAll('[data-shell="workspace"]').at(-1)!.text().replace(/\s+/g, ' ').trim()).toBe('Late late Admin')
    shell.unmount()
  })

  it('switches the active workspace and says it did', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    const acme = shell.findAll('[data-shell="workspace"]')[1]!
    await acme.trigger('click')
    await flushPromises()
    expect(backend.callsTo('organization.setActive')).toEqual([{ organizationId: 'ws-2' }])
    expect(shell.find('[data-shell="switcher"] [data-shell="status"]').text()).toBe('Switched to Acme.')
    shell.unmount()
  })

  it('keeps the old workspace active when a switch fails, and announces the failure as an alert', async () => {
    backend.fail('organization.setActive', backendError('forbidden', { reason: 'not_member' }))
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await shell.findAll('[data-shell="workspace"]')[1]!.trigger('click')
    await flushPromises()
    expect(shell.find('[data-shell="switcher"] [role="alert"]').text()).toBe('Could not switch workspaces. You are still in Personal.')
    expect(shell.find('[data-shell="switcher-button"]').attributes('aria-label')).toBe('Personal, switch workspace')
    expect(shell.find('[data-shell="workspace"][aria-current="true"]').text()).toContain('Personal')
    shell.unmount()
  })

  it('creates a workspace in place and makes it the active one', async () => {
    backend.stub('organization.create', (args: { name: string, slug: string }) => ({ id: 'ws-3', name: args.name, slug: args.slug, createdAt: 0 }))
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await shell.find('[data-shell="create-input"]').setValue('  Studio 9 ')
    await shell.find('[data-shell="create"]').trigger('submit')
    await flushPromises()
    expect(backend.callsTo('organization.create')).toEqual([{ name: 'Studio 9', slug: expect.stringMatching(/^studio-9-[0-9a-f]{8}$/) }])
    expect(shell.find('[data-shell="switcher"] [data-shell="status"]').text()).toBe('Workspace “Studio 9” created.')
    shell.unmount()
  })

  it('does not call the server for a name of spaces', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    await flushPromises()
    await shell.find('[data-shell="create-input"]').setValue('   ')
    await shell.find('[data-shell="create"]').trigger('submit')
    await flushPromises()
    expect(backend.callsTo('organization.create')).toEqual([])
    shell.unmount()
  })
})

describe('<AppShell> for a visitor', () => {
  it('shows the brand, the links and a way in, and nothing of an account', async () => {
    backend.signOut()
    const shell = await mountSuspended(AppShell, { slots: { brand, nav: () => h('a', { href: '/strips' }, 'Strips') } })
    await flushPromises()
    expect(shell.find('[data-shell="brand"]').text()).toBe('Panels')
    expect(shell.find('nav[data-shell="nav"]').text()).toBe('Strips')
    const signIn = shell.find('a[data-shell="sign-in"]')
    expect(signIn.text()).toBe('Sign in')
    expect(signIn.attributes('href')).toBe('/login')
    expect(shell.find('[data-shell="account"]').exists()).toBe(false)
    expect(shell.find('[data-shell="switcher"]').exists()).toBe(false)
    shell.unmount()
  })

  it('says it waits, and shows no way in, while the session is read', async () => {
    backend = mockBackend({ user: { name: 'Ada' }, isLoading: true })
    const shell = await mountSuspended(AppShell, { slots: { brand } })
    expect(shell.find('[data-shell="root"]').attributes('aria-busy')).toBe('true')
    expect(shell.find('[data-shell="root"] > [data-shell="status"]').text()).toBe('Loading…')
    expect(shell.find('[data-shell="sign-in"]').exists()).toBe(false)
    shell.unmount()
  })
})

describe('a packaged page inside the shell', () => {
  const page = () => h(PageFrame, { page: 'profile', family: 'profile', title: 'Profile' }, { default: () => h('p', 'Your profile') })

  it('leaves the landmark, the notices and the consent dialog to the shell, so nothing shows twice', async () => {
    const shell = await mountSuspended(AppShell, { slots: { brand, default: page } })
    await flushPromises()
    expect(shell.findAll('main')).toHaveLength(1)
    const inner = shell.find('main [data-backend-page="profile"]')
    expect(inner.element.tagName).toBe('DIV')
    expect(inner.find('h1').text()).toBe('Profile')
    expect(inner.text()).toContain('Your profile')
    // The shell's own regions, once: the notices, the status.
    expect(shell.findAll('[data-backend-region="banner"]')).toHaveLength(0)
    expect(shell.findAll('[data-backend-region="status"]')).toHaveLength(1)
    shell.unmount()
  })

  it('is its own main landmark outside the shell', async () => {
    const frame = await mountSuspended(PageFrame, { props: { page: 'profile', family: 'profile', title: 'Profile' } })
    expect(frame.findAll('main')).toHaveLength(1)
    frame.unmount()
  })
})
