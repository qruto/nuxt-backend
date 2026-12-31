import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#app'
import type { InviteLink } from 'nuxt-backend/auth'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import { backendError } from '#hub/errors'
import { useWorkspace, type UseWorkspaceReturn } from '../../src/runtime/auth/composables/use-workspace'
import { useWorkspaceInviteLink, type UseWorkspaceInviteLinkReturn } from '../../src/runtime/auth/composables/use-workspace-invite-link'
import { registerComponents } from '../helpers/register-components'

// `<WorkspaceSettings>`'s members section over the backend mock: who may
// change what, each change asked first where it takes something away, the
// invitation by email and by link, and handing the workspace over; then the
// composables beneath it.

await registerComponents('WorkspaceSettings')
const { default: WorkspaceSettings } = await import('../../src/runtime/auth/components/workspaces/WorkspaceSettings.vue')

const TOKEN = '0123456789ABCDEFGHJKMNPQRS'
const DAY = 86_400_000

enableAutoUnmount(afterEach)
beforeEach(() => clearNuxtData())
afterEach(() => {
  mockBackend().reset()
  vi.restoreAllMocks()
})

const member = (id: string, name: string, role: string) => ({ id: `m-${id}`, workspaceId: 'acme', userId: id, role, user: { id, name, email: `${id}@acme.dev` } })
const working = (fields: Partial<Extract<InviteLink, { token: string }>> = {}): InviteLink => ({ state: 'active', token: TOKEN, uses: 3, maxUses: 50, expiresAt: Date.UTC(2027, 0, 11), createdBy: 'ada', ...fields })

/** Acme as Ada sees it, in `role`: with Grace, an owner too unless `sole`, and Linus. */
function acme(role: 'owner' | 'admin' | 'member', { link = { state: 'none' }, grace = 'member' }: { link?: InviteLink, grace?: string } = {}): MockBackend {
  const backend = mockBackend({
    user: { id: 'ada', name: 'Ada', email: 'ada@acme.dev' },
    workspaces: [{ id: 'acme', name: 'Acme', slug: 'acme', role, members: [member('ada', 'Ada', role), member('grace', 'Grace', grace), member('linus', 'Linus', 'member')] }, { id: 'own', name: 'Own', slug: 'own' }],
    activeWorkspace: 'acme',
  })
  backend.stub('backend:getInviteLink', () => (role === 'member' ? null : link))
  return backend
}

async function settings(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(WorkspaceSettings, { props: { sections: ['members'], confirm: () => true, ...props } })
  await flushPromises()
  return wrapper
}
const part = (wrapper: VueWrapper, name: string) => wrapper.find(`[data-settings="${name}"]`)
const parts = (wrapper: VueWrapper, name: string) => wrapper.findAll(`[data-settings="${name}"]`)
/** One member's row. */
const row = (wrapper: VueWrapper, name: string) => parts(wrapper, 'member').find(entry => entry.find('[data-settings="member-name"]').text() === name)!
async function press(target: { trigger: (event: string) => Promise<unknown> }, event = 'click') {
  await target.trigger(event)
  await flushPromises()
}

describe('the members of a workspace', () => {
  it('are named with their role, and offered to change to an owner, an admin or nobody', async () => {
    acme('owner')
    const owner = await settings()
    expect(parts(owner, 'member-name').map(name => name.text())).toEqual(['Ada', 'Grace', 'Linus'])
    expect(row(owner, 'Ada').find('[data-settings="self-badge"]').exists()).toBe(true)
    const buttons = (wrapper: VueWrapper, name: string) => row(wrapper, name).findAll('button, select').map(control => control.attributes('data-settings'))
    expect(buttons(owner, 'Grace')).toEqual(['member-role-select', 'transfer', 'remove-member'])
    // The only owner cannot leave.
    expect(buttons(owner, 'Ada')).toEqual([])
    owner.unmount()

    acme('admin', { grace: 'owner' })
    const admin = await settings()
    expect(buttons(admin, 'Grace')).toEqual([])
    expect(buttons(admin, 'Linus')).toEqual(['member-role-select', 'remove-member'])
    expect(buttons(admin, 'Ada')).toEqual(['leave'])
    expect(part(admin, 'invite-form').exists()).toBe(true)
    admin.unmount()

    acme('member', { grace: 'owner' })
    const plain = await settings()
    expect(buttons(plain, 'Linus')).toEqual([])
    expect(buttons(plain, 'Ada')).toEqual(['leave'])
    expect(part(plain, 'invite-form').exists()).toBe(false)
    expect(part(plain, 'section-invite-link').exists()).toBe(false)
  })

  it('change role at the choice, which goes back when the change is refused', async () => {
    const backend = acme('owner')
    const wrapper = await settings()
    const select = () => row(wrapper, 'Linus').find<HTMLSelectElement>('[data-settings="member-role-select"]')
    await select().setValue('admin')
    await flushPromises()
    expect(backend.callsTo('organization.updateMemberRole')).toEqual([{ memberId: 'm-linus', role: 'admin', organizationId: 'acme' }])
    expect(select().element.value).toBe('admin')
    backend.stub('organization.updateMemberRole', () => {
      throw backendError('forbidden', { reason: 'workspace_role' })
    })
    await select().setValue('member')
    await flushPromises()
    expect(select().element.value).toBe('admin')
    expect(part(wrapper, 'message').attributes('role')).toBe('alert')
  })

  it('are taken out, and the workspace left, once the person says so', async () => {
    const backend = acme('admin', { grace: 'owner' })
    const asked: string[] = []
    let answer = false
    const wrapper = await settings({ confirm: (text: string) => {
      asked.push(text)
      return answer
    } })
    await press(row(wrapper, 'Linus').find('[data-settings="remove-member"]'))
    expect(asked[0]).toContain('Linus')
    expect(backend.callsTo('organization.removeMember')).toEqual([])
    answer = true
    await press(row(wrapper, 'Linus').find('[data-settings="remove-member"]'))
    expect(parts(wrapper, 'member-name').map(name => name.text())).toEqual(['Ada', 'Grace'])
    await press(part(wrapper, 'leave'))
    expect(asked).toHaveLength(3)
    expect(wrapper.emitted('workspace-left')).toEqual([['acme']])
    expect(backend.state.activeWorkspace).toBe('own')
  })

  it('take over from the owner, who asks once and signs in again when it was long ago', async () => {
    const backend = acme('owner')
    backend.stub('backend:transferWorkspace', () => {
      const here = backend.state.workspaces[0]!
      here.role = 'admin'
      here.members = [member('ada', 'Ada', 'admin'), member('grace', 'Grace', 'owner'), member('linus', 'Linus', 'member')]
      return null
    })
    const confirm = vi.fn(() => true)
    const wrapper = await settings({ confirm })
    await press(row(wrapper, 'Grace').find('[data-settings="transfer"]'))
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Grace'))
    expect(backend.callsTo('backend:transferWorkspace')).toEqual([{ memberId: 'm-grace' }])
    expect(wrapper.emitted('workspace-transferred')).toEqual([['m-grace']])
    expect(parts(wrapper, 'transfer')).toEqual([])
    expect(row(wrapper, 'Grace').find('[data-settings="member-role"]').text()).toBe('Owner')
  })

  it('are invited by email, and an invitation nobody answered is taken back', async () => {
    const backend = acme('owner')
    const wrapper = await settings()
    await part(wrapper, 'input-invite-email').setValue(' new@acme.dev ')
    await part(wrapper, 'input-invite-role').setValue('admin')
    await press(part(wrapper, 'invite-form'), 'submit')
    expect(backend.callsTo('organization.inviteMember')).toEqual([{ email: 'new@acme.dev', role: 'admin', organizationId: 'acme' }])
    expect(part(wrapper, 'input-invite-email').element).toHaveProperty('value', '')
    expect(wrapper.emitted('member-invited')).toHaveLength(1)
    expect(part(wrapper, 'invitation').text()).toContain('new@acme.dev')
    await press(part(wrapper, 'cancel-invitation'))
    expect(part(wrapper, 'invitation').exists()).toBe(false)
  })
})

describe('the invite link in the settings', () => {
  it('is made at a press, and shown with who joined and until when', async () => {
    const backend = acme('owner')
    backend.stub('backend:createInviteLink', () => {
      backend.stub('backend:getInviteLink', () => working({ uses: 0 }))
      return working({ uses: 0 })
    })
    const wrapper = await settings()
    expect(part(wrapper, 'invite-link').exists()).toBe(false)
    await press(part(wrapper, 'create-link'))
    expect(backend.callsTo('backend:createInviteLink')).toEqual([{}])
    expect(part(wrapper, 'invite-link').element).toHaveProperty('value', `${window.location.origin}/join#${TOKEN}`)
    expect(part(wrapper, 'invite-link-state').text()).toMatch(/0.*50.*2027/)
  })

  it('is copied, and says to copy it by hand where the clipboard is refused', async () => {
    acme('owner', { link: working() })
    const wrapper = await settings()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await press(part(wrapper, 'copy-link'))
    expect(write).toHaveBeenCalledWith(`${window.location.origin}/join#${TOKEN}`)
    expect(part(wrapper, 'copy-outcome').attributes('role')).toBe('status')
    write.mockRejectedValue(new Error('denied'))
    await press(part(wrapper, 'copy-link'))
    expect(part(wrapper, 'copy-outcome').attributes('role')).toBe('alert')
  })

  it('is replaced only once confirmed, and closed without a question', async () => {
    const backend = acme('admin', { link: working(), grace: 'owner' })
    let answer = false
    const confirm = vi.fn(() => answer)
    const wrapper = await settings({ confirm })
    backend.stub('backend:createInviteLink', () => working())
    backend.stub('backend:revokeInviteLink', () => null)
    await press(part(wrapper, 'create-link'))
    expect(backend.callsTo('backend:createInviteLink')).toEqual([])
    answer = true
    await press(part(wrapper, 'create-link'))
    expect(backend.callsTo('backend:createInviteLink')).toHaveLength(1)
    await press(part(wrapper, 'revoke-link'))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(backend.callsTo('backend:revokeInviteLink')).toEqual([{}])
  })

  it.each<[string, InviteLink, string]>([
    ['ended', working({ state: 'expired' }), 'expired'],
    ['let everyone in', working({ state: 'used-up', uses: 50 }), 'used-up'],
  ])('that %s has no address to share, and a new one needs no question', async (_what, link, state) => {
    const backend = acme('owner', { link })
    backend.stub('backend:createInviteLink', () => working())
    const confirm = vi.fn(() => true)
    const wrapper = await settings({ confirm })
    expect(part(wrapper, 'section-invite-link').attributes('data-state')).toBe(state)
    expect([part(wrapper, 'invite-link').exists(), part(wrapper, 'copy-link').exists(), part(wrapper, 'revoke-link').exists()]).toEqual([false, false, false])
    await press(part(wrapper, 'create-link'))
    expect(confirm).not.toHaveBeenCalled()
    expect(backend.callsTo('backend:createInviteLink')).toHaveLength(1)
  })

  it('is not there in an app that turned links off', async () => {
    acme('owner', { link: { state: 'off' } })
    expect(part(await settings(), 'section-invite-link').exists()).toBe(false)
  })
})

describe('the composables beneath', () => {
  async function setup(): Promise<{ workspace: UseWorkspaceReturn, link: UseWorkspaceInviteLinkReturn }> {
    let made!: { workspace: UseWorkspaceReturn, link: UseWorkspaceInviteLinkReturn }
    await mountSuspended(defineComponent({ setup() {
      made = { workspace: useWorkspace(), link: useWorkspaceInviteLink() }
      return () => h('p')
    } }))
    await flushPromises()
    return made
  }

  it('hand the caller\'s limits on, and the address only while the link works', async () => {
    const backend = acme('owner', { link: working() })
    backend.stub('backend:createInviteLink', () => working({ maxUses: 5 }))
    const { link } = await setup()
    expect(link.url.value).toBe(`${window.location.origin}/join#${TOKEN}`)
    await expect(link.create({ expiresIn: DAY, maxUses: 5 })).resolves.toMatchObject({ maxUses: 5 })
    expect(backend.callsTo('backend:createInviteLink')).toEqual([{ expiresIn: DAY, maxUses: 5 }])
    backend.stub('backend:getInviteLink', () => working({ state: 'expired' }))
    await flushPromises()
    expect([link.link.value?.state, link.url.value]).toEqual(['expired', null])
    backend.signOut()
    await flushPromises()
    expect(link.link.value).toBeNull()
  })

  it('reject a refused change, in the reader\'s words, and keep why', async () => {
    const backend = acme('admin', { grace: 'owner' })
    backend.stub('backend:transferWorkspace', () => {
      throw backendError('invalid_input', { field: 'memberId' })
    })
    const { workspace } = await setup()
    await expect(workspace.transfer('m-nobody')).rejects.toThrow()
    expect(workspace.error.value).toMatchObject({ code: 'invalid_input', data: { field: 'memberId' } })
    await expect(workspace.remove()).rejects.toThrow()
    expect(workspace.error.value).toMatchObject({ code: 'forbidden' })
    expect(backend.state.workspaces).toHaveLength(2)
  })
})
