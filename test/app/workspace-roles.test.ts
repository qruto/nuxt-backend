import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#app'
import type { WorkspaceRole } from 'nuxt-backend/auth'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { backendError } from '#hub/errors'
import { usePermissions, type UsePermissionsReturn } from '../../src/runtime/auth/composables/use-permissions'
import { useWorkspaceRoles, type UseWorkspaceRolesReturn } from '../../src/runtime/auth/composables/use-workspace-roles'
import { registerComponents } from '../helpers/register-components'

// The roles a workspace makes of its own, over the backend mock: the
// settings section that makes, changes and deletes one, what of it a person
// with less than an owner's rights may touch, where the focus goes after
// each, and giving one to a member; then the two composables beneath it.

await registerComponents('WorkspaceSettings')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')

enableAutoUnmount(afterEach)
beforeEach(() => clearNuxtData())
afterEach(() => {
  mockBackend().reset()
  vi.restoreAllMocks()
})

const role = (id: string, name: string, permissions: string[] = [], members = 0, invitations = 0): WorkspaceRole => ({ id, name, permissions, members, invitations })
const EDITOR = role('role-editor', 'Editor', ['strips:write'], 1, 1)
const AUDITOR = role('role-auditor', 'Auditor', ['workspace:activity'])
const member = (id: string, name: string, held: string) => ({ id: `m-${id}`, userId: id, role: held, joinedAt: 1, name, email: `${id}@acme.dev`, image: null })
/** What a role may hold in this app: one permission of its own that every member has, one its admins have, and the package's. */
const GRANTABLE = [
  { name: 'strips:write', label: 'Draw strips', role: 'member' },
  { name: 'strips:publish', label: 'Publish strips', role: 'admin' },
  { name: 'members:manage', label: 'settings.roles.can.members', role: 'admin' },
  { name: 'roles:manage', label: 'settings.roles.can.roles', role: 'admin' },
  { name: 'workspace:activity', label: 'settings.roles.can.activity', role: 'admin' },
] as const
const EVERYTHING = GRANTABLE.map(({ name }) => name)

/** Acme as Ada sees it, holding `permissions`: with the roles it made, which the mock's functions change as the server does. */
function acme({ permissions = EVERYTHING, roles = [EDITOR, AUDITOR], held = 'owner', max = 20, assignable = ['member', 'admin', ...roles.map(({ id }) => id)] }: { permissions?: string[], roles?: WorkspaceRole[], held?: string, max?: number, assignable?: string[] } = {}): MockBackend {
  const backend = mockBackend({
    user: { id: 'ada', name: 'Ada', email: 'ada@acme.dev' },
    workspaces: [{ id: 'acme', name: 'Acme', slug: 'acme', role: held, permissions, members: [member('ada', 'Ada', held), member('grace', 'Grace', 'role-editor')] }],
    activeWorkspace: 'acme',
  })
  const list = (next: WorkspaceRole[]) => {
    roles = next
    backend.state.queries['backend:listWorkspaceRoles'] = { roles, permissions: [...GRANTABLE], assignable, max }
  }
  list(roles)
  backend.stub('backend:createWorkspaceRole', ({ name, permissions: holds }: { name: string, permissions: string[] }) => {
    list([...roles, role('role-new', name, holds)])
    return { id: 'role-new' }
  })
  backend.stub('backend:updateWorkspaceRole', ({ id, ...changed }: { id: string, name: string, permissions: string[] }) => {
    list(roles.map(entry => entry.id === id ? { ...entry, ...changed } : entry))
    return null
  })
  backend.stub('backend:deleteWorkspaceRole', ({ id }: { id: string }) => {
    list(roles.filter(entry => entry.id !== id))
    return null
  })
  return backend
}

async function settings(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(WorkspaceSettings, { props: { sections: ['roles'], confirm: () => true, ...props }, attachTo: document.body })
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-settings="${name}"]`)
const parts = (wrapper: VueWrapper, name: string) => wrapper.findAll(`[data-settings="${name}"]`)
/** One role's row. */
const row = (wrapper: VueWrapper, name: string) => parts(wrapper, 'role').find(entry => entry.find('[data-settings="role-name"]').text() === name)!
/** The form's checkboxes, by what stands beside each. */
const boxes = (wrapper: VueWrapper) => parts(wrapper, 'role-permission').map(entry => ({ label: entry.find('[data-settings="role-permission-label"]').text(), ...(({ checked, disabled }) => ({ checked, disabled }))(entry.find<HTMLInputElement>('input').element) }))
const box = (wrapper: VueWrapper, name: string) => wrapper.find<HTMLInputElement>(`[data-settings="input-role-permission"][value="${name}"]`)
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.settings
async function press(target: { trigger: (event: string) => Promise<unknown> }, event = 'click') {
  await target.trigger(event)
  await flushPromises()
}

describe('the roles in the settings', () => {
  it('are listed by name, with what each can do in words and how many people have it', async () => {
    acme({ roles: [EDITOR, AUDITOR, role('role-guest', 'Guest')] })
    const wrapper = await settings()
    const read = (name: string) => ['role-abilities', 'role-holders'].map(field => row(wrapper, name).find(`[data-settings="${field}"]`).text())
    expect(read('Editor')).toEqual(['Draw strips', '2 people'])
    expect(read('Auditor')).toEqual(['See what happened in the workspace', 'Nobody has it yet'])
    expect(read('Guest')).toEqual(['Can only look around', 'Nobody has it yet'])
    // One somebody has is not offered to delete.
    expect(parts(wrapper, 'role').map(entry => entry.find('[data-settings="delete-role"]').exists())).toEqual([false, true, true])
  })

  it('are made in a form that starts with what every member can do, and hands the focus back', async () => {
    const backend = acme({ roles: [] })
    const wrapper = await settings()
    expect(part(wrapper, 'role-list').exists()).toBe(false)
    await press(part(wrapper, 'add-role'))
    expect([focused(), part(wrapper, 'add-role').exists()]).toEqual(['input-role-name', false])
    expect(boxes(wrapper).map(({ checked }) => checked)).toEqual([true, false, false, false, false])
    // No name, no role.
    await part(wrapper, 'input-role-name').setValue('   ')
    await press(part(wrapper, 'role-form'), 'submit')
    expect(backend.callsTo('backend:createWorkspaceRole')).toEqual([])
    await part(wrapper, 'input-role-name').setValue(' Publisher ')
    await box(wrapper, 'strips:publish').setValue(true)
    await press(part(wrapper, 'role-form'), 'submit')
    expect(backend.callsTo('backend:createWorkspaceRole')).toEqual([{ name: 'Publisher', permissions: ['strips:write', 'strips:publish'] }])
    expect(row(wrapper, 'Publisher').find('[data-settings="role-abilities"]').text()).toBe('Draw strips · Publish strips')
    expect([part(wrapper, 'role-form').exists(), focused()]).toEqual([false, 'add-role'])
    expect(part(wrapper, 'message').text()).toContain('Publisher')
  })

  it('are renamed and changed in the same form, which closes without a word at Cancel', async () => {
    const backend = acme()
    const wrapper = await settings()
    await press(row(wrapper, 'Editor').find('[data-settings="edit-role"]'))
    expect([focused(), (part(wrapper, 'input-role-name').element as HTMLInputElement).value]).toEqual(['input-role-name', 'Editor'])
    expect(boxes(wrapper)[0]).toEqual({ label: 'Draw strips', checked: true, disabled: false })
    await part(wrapper, 'input-role-name').setValue('Artist')
    await press(part(wrapper, 'close-role'))
    expect([backend.callsTo('backend:updateWorkspaceRole'), row(wrapper, 'Editor').exists()]).toEqual([[], true])
    expect(document.activeElement).toBe(row(wrapper, 'Editor').find('[data-settings="edit-role"]').element)

    await press(row(wrapper, 'Editor').find('[data-settings="edit-role"]'))
    // The draft thrown away left nothing behind.
    expect((part(wrapper, 'input-role-name').element as HTMLInputElement).value).toBe('Editor')
    await part(wrapper, 'input-role-name').setValue('Artist')
    await box(wrapper, 'strips:write').setValue(false)
    await press(part(wrapper, 'role-form'), 'submit')
    expect(backend.callsTo('backend:updateWorkspaceRole')).toEqual([{ id: 'role-editor', name: 'Artist', permissions: [] }])
    expect(document.activeElement).toBe(row(wrapper, 'Artist').find('[data-settings="edit-role"]').element)
  })

  it('keep the form and what was typed when the server refuses, saying why', async () => {
    const backend = acme()
    backend.stub('backend:createWorkspaceRole', () => {
      throw backendError('invalid_input', { field: 'name', reason: 'role_name_taken' })
    })
    const wrapper = await settings()
    await press(part(wrapper, 'add-role'))
    await part(wrapper, 'input-role-name').setValue('editor')
    await press(part(wrapper, 'role-form'), 'submit')
    expect((part(wrapper, 'input-role-name').element as HTMLInputElement).value).toBe('editor')
    expect(part(wrapper, 'message').attributes('role')).toBe('alert')
    expect(part(wrapper, 'message').text()).toMatch(/name/i)
  })

  it('offer to one who holds less only what they hold: the rest shows as it is, and says why it can\'t change', async () => {
    const backend = acme({ permissions: ['strips:write', 'roles:manage'], held: 'role-keeper', roles: [role('role-boss', 'Boss', ['strips:write', 'members:manage'])] })
    const wrapper = await settings()
    await press(row(wrapper, 'Boss').find('[data-settings="edit-role"]'))
    expect(boxes(wrapper).map(({ checked, disabled }) => [checked, disabled])).toEqual([[true, false], [false, true], [true, true], [false, false], [false, true]])
    expect(parts(wrapper, 'role-permission-hint').map(hint => hint.text())).toEqual(Array.from({ length: 3 }, () => 'Your own role can\'t do this'))
    await box(wrapper, 'strips:write').setValue(false)
    await press(part(wrapper, 'role-form'), 'submit')
    // What they don't hold stays in the role.
    expect(backend.callsTo('backend:updateWorkspaceRole')).toEqual([{ id: 'role-boss', name: 'Boss', permissions: ['members:manage'] }])
  })

  it('are deleted once the person says so, and the focus goes to the heading', async () => {
    const backend = acme()
    let answer = false
    const wrapper = await settings({ confirm: () => answer })
    await press(row(wrapper, 'Auditor').find('[data-settings="delete-role"]'))
    expect(backend.callsTo('backend:deleteWorkspaceRole')).toEqual([])
    answer = true
    // The form that was changing it closes with it.
    await press(row(wrapper, 'Auditor').find('[data-settings="edit-role"]'))
    await press(row(wrapper, 'Auditor').find('[data-settings="delete-role"]'))
    expect(backend.callsTo('backend:deleteWorkspaceRole')).toEqual([{ id: 'role-auditor' }])
    expect(parts(wrapper, 'role-name').map(name => name.text())).toEqual(['Editor'])
    expect([part(wrapper, 'role-form').exists(), focused()]).toEqual([false, 'section-title'])
  })

  it('stop being offered at the most a workspace may make, and are nobody\'s to see without the right', async () => {
    acme({ max: 2 })
    const full = await settings()
    expect([parts(full, 'role').length, part(full, 'add-role').exists()]).toEqual([2, false])
    full.unmount()
    for (const given of [{ permissions: ['strips:write'], held: 'member' }, { max: 0, roles: [] }]) {
      clearNuxtData()
      acme(given)
      const none = await settings()
      expect(part(none, 'section-roles').exists(), JSON.stringify(given)).toBe(false)
      none.unmount()
    }
    // Turned off, the ones made before can still be changed and deleted.
    clearNuxtData()
    acme({ max: 0 })
    expect(part(await settings(), 'section-roles').exists()).toBe(true)
  })
})

describe('a role in the members section', () => {
  it('is named beside its member, and given to another by its id', async () => {
    const backend = acme()
    const wrapper = await settings({ sections: ['members'] })
    const grace = () => parts(wrapper, 'member').find(entry => entry.text().includes('Grace'))!
    const select = () => grace().find<HTMLSelectElement>('[data-settings="member-role-select"]')
    expect(select().element.value).toBe('role-editor')
    expect(select().findAll('option').map(option => option.text())).toEqual(['Member', 'Admin', 'Editor', 'Auditor'])
    await select().setValue('role-auditor')
    await flushPromises()
    expect(backend.callsTo('organization.updateMemberRole')).toEqual([{ memberId: 'm-grace', role: 'role-auditor', organizationId: 'acme' }])
    await part(wrapper, 'input-invite-email').setValue('new@acme.dev')
    await part(wrapper, 'input-invite-role').setValue('role-editor')
    await press(part(wrapper, 'invite-form'), 'submit')
    expect(backend.callsTo('organization.inviteMember')).toEqual([{ email: 'new@acme.dev', role: 'role-editor', organizationId: 'acme' }])
    expect(part(wrapper, 'invitation').text()).toContain('Editor')
  })

  it('stands as words where the person may not give it', async () => {
    acme({ permissions: ['members:manage'], held: 'role-office', assignable: ['member'] })
    const wrapper = await settings({ sections: ['members'] })
    const grace = parts(wrapper, 'member').find(entry => entry.text().includes('Grace'))!
    expect(grace.find('select').exists()).toBe(false)
    expect(grace.find('[data-settings="member-role"]').text()).toBe('Editor')
  })
})

/** A composable as a page calls it. */
async function within<T>(use: () => T): Promise<T> {
  let made!: T
  await mountSuspended(defineComponent({
    setup() {
      made = use()
      return () => h('p')
    },
  }))
  return made
}

describe('usePermissions', () => {
  it('answers for the active workspace and any other, live, and no while it does not know', async () => {
    const backend = mockBackend({
      user: { id: 'ada' },
      workspaces: [{ id: 'acme', name: 'Acme', slug: 'acme', role: 'role-editor', roles: [EDITOR] }, { id: 'own', name: 'Own', slug: 'own', role: 'owner' }],
      activeWorkspace: 'acme',
    })
    const answers = backend.state.queries
    answers['backend:getWorkspaces'] = () => undefined
    const permissions: UsePermissionsReturn = await within(() => usePermissions())
    expect([permissions.can('strips:write'), permissions.permissions.value, permissions.isLoading.value]).toEqual([false, [], true])
    delete answers['backend:getWorkspaces']
    await flushPromises()
    expect(permissions.isReady.value).toBe(true)
    expect(['strips:write', 'billing:manage', 'made:up'].map(name => permissions.can(name))).toEqual([true, false, false])
    expect([permissions.can('billing:manage', 'own'), permissions.can('billing:manage', 'elsewhere')]).toEqual([true, false])
    expect(permissions.permissions.value).toEqual(['strips:write'])
    backend.state.workspaces[0]!.role = 'admin'
    await flushPromises()
    expect([permissions.can('billing:manage'), permissions.can('strips:write')]).toEqual([true, false])
  })

  it('says no signed out, and with the reason when it could not be read', async () => {
    mockBackend({ user: null })
    const visitor = await within(() => usePermissions())
    await flushPromises()
    expect([visitor.can('strips:write'), visitor.permissions.value]).toEqual([false, []])
    const backend = mockBackend({ user: {}, workspaces: [{ id: 'acme', name: 'Acme', slug: 'acme', role: 'owner' }], activeWorkspace: 'acme' })
    backend.fail('backend:getWorkspaces', backendError('rate_limited', { retryAfter: 1 }))
    const failed = await within(() => usePermissions())
    await flushPromises()
    expect([failed.can('billing:manage'), failed.error.value?.code]).toEqual([false, 'rate_limited'])
  })
})

describe('useWorkspaceRoles', () => {
  it('names every role and permission in the reader\'s words, and changes the roles', async () => {
    const backend = acme()
    const roles: UseWorkspaceRolesReturn = await within(() => useWorkspaceRoles())
    await flushPromises()
    expect(['owner', 'role-editor', 'role-gone'].map(roles.nameOf)).toEqual(['Owner', 'Editor', 'role-gone'])
    expect(roles.permissions.value.map(({ label }) => label)).toEqual(['Draw strips', 'Publish strips', 'Invite people, and change or remove members', 'Add and change roles', 'See what happened in the workspace'])
    expect(await roles.create({ name: 'Guest', permissions: [] })).toEqual({ id: 'role-new' })
    await roles.update('role-new', { name: 'Visitor', permissions: [] })
    await flushPromises()
    expect(roles.nameOf('role-new')).toBe('Visitor')
    await roles.remove('role-new')
    await flushPromises()
    expect(roles.roles.value.map(({ id }) => id)).toEqual(['role-editor', 'role-auditor'])
    backend.stub('backend:deleteWorkspaceRole', () => {
      throw backendError('invalid_input', { field: 'id', reason: 'role_in_use' })
    })
    await expect(roles.remove('role-editor')).rejects.toMatchObject({ data: { reason: 'role_in_use' } })
    expect(roles.error.value).toMatchObject({ code: 'invalid_input', data: { reason: 'role_in_use' } })
  })
})
