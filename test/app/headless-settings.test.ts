import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { clearNuxtData } from '#imports'
import { defineComponent, h } from 'vue'
import { backendError } from '#hub/errors'
import { mockBackend, type MockBackend } from 'nuxt-backend/test-utils'
import type { AdminUser, AdminWorkspace } from 'nuxt-backend/auth'
import { useProfileSettings } from '../../src/runtime/auth/composables/use-profile-settings'
import { useSecuritySettings } from '../../src/runtime/auth/composables/use-security-settings'
import { useAdminUsers, useAdminWorkspaces } from '../../src/runtime/auth/composables/use-admin-lists'
import type { Passkey } from '../../src/runtime/auth/composables/use-passkeys'

// The settings and admin views' headless composables, over the backend
// mock: each action resolves `true` once it happened and `false` when it did
// not run (another runs, or the person declined), and rejects when it fails,
// keeping the reason in `error` and the sentence in `errorText`.

let backend: MockBackend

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

/** An auth client refusal, as Better Auth answers one. */
const refusal = { status: 403, code: 'FORBIDDEN', message: 'Not allowed' }

beforeEach(() => {
  clearNuxtData()
  backend = mockBackend({
    user: { id: 'user-1', name: 'Ada Lovelace', email: 'ada@example.com', role: 'admin' },
    passkeys: [{ id: 'pk-1', name: 'Laptop', createdAt: new Date(0) } as unknown as Passkey],
  })
})
afterEach(() => mockBackend().reset())

describe('useProfileSettings', () => {
  it('starts from the account, saves the name and says so', async () => {
    const profile = await setup(() => useProfileSettings())
    expect(profile.name.value).toBe('Ada Lovelace')
    expect(profile.initials.value).toBe('AL')
    profile.name.value = '  Ada King '
    await expect(profile.saveName()).resolves.toBe(true)
    expect(backend.callsTo('updateUser')).toEqual([{ name: 'Ada King' }])
    expect(profile.message.value?.ok).toBe(true)
    expect(profile.error.value).toBeNull()
    expect(profile.isSavingName.value).toBe(false)
  })

  it('is ready once the account, its workspace and its email topics were read', async () => {
    const profile = await setup(() => useProfileSettings())
    const before = [profile.isLoading.value, profile.isReady.value]
    backend.state.queries['backend:getEmailPreferences'] = { topics: [], unsubscribedAll: false }
    backend.state.queries['backend:getNotificationChannels'] = null
    await flushPromises()
    expect(before).toEqual([true, false])
    expect([profile.isLoading.value, profile.isReady.value]).toEqual([false, true])
  })

  it('follows the account until the person types, and starts over with another account', async () => {
    const profile = await setup(() => useProfileSettings())
    backend.state.user!.name = 'Ada King'
    await flushPromises()
    expect(profile.name.value).toBe('Ada King')
    profile.name.value = ''
    backend.state.user!.name = 'Ada Byron'
    await flushPromises()
    expect(profile.name.value).toBe('')
    backend.state.user = { ...backend.state.user!, id: 'user-2', name: 'Grace Hopper' }
    await flushPromises()
    expect(profile.name.value).toBe('Grace Hopper')
  })

  it('keeps a name typed before the account loads', async () => {
    const account = { ...backend.state.user! }
    backend.state.user = null
    const profile = await setup(() => useProfileSettings())
    profile.name.value = 'Ada King'
    backend.state.user = account
    await flushPromises()
    expect(profile.name.value).toBe('Ada King')
    backend.state.user = { ...account, id: 'user-2', name: 'Grace Hopper' }
    await flushPromises()
    expect(profile.name.value).toBe('Grace Hopper')
  })

  it('refuses a second save while one runs', async () => {
    const profile = await setup(() => useProfileSettings())
    const first = profile.saveName()
    await expect(profile.saveName()).resolves.toBe(false)
    await first
    expect(backend.callsTo('updateUser')).toHaveLength(1)
  })

  it('rejects a failed save, and keeps the reason where the message shows it', async () => {
    backend.fail('updateUser', refusal)
    const profile = await setup(() => useProfileSettings())
    await expect(profile.saveName()).rejects.toBeDefined()
    expect(profile.error.value).not.toBeNull()
    expect(profile.errorText.value).toEqual(expect.any(String))
    expect(profile.message.value?.ok).toBe(false)
    expect(profile.isPending.value).toBe(false)
  })

  it('keeps a refused address change step in error, without rejecting', async () => {
    const profile = await setup(() => useProfileSettings({ validateEmail: () => 'Use a work address' }))
    profile.emailChange.newEmail.value = 'ada@home.example'
    await profile.emailChange.start()
    await flushPromises()
    expect(profile.error.value?.code).toBe('invalid_input')
    expect(profile.invalid('email')).toBe(true)
    expect(profile.message.value?.ok).toBe(false)
  })
})

describe('useSecuritySettings', () => {
  it('signs the other sessions out, and says so', async () => {
    const security = await setup(() => useSecuritySettings())
    await expect(security.revokeOthers()).resolves.toBe(true)
    expect(backend.callsTo('revokeOtherSessions')).toHaveLength(1)
    expect(security.message.value?.ok).toBe(true)
    expect(security.isPending.value).toBe(false)
  })

  it('runs one action of a key at a time, and says which runs', async () => {
    const security = await setup(() => useSecuritySettings())
    const first = security.revokeOthers()
    expect(security.pendingAction.value).toBe('sessions:others')
    expect(security.busy('sessions:others')).toBe(true)
    await expect(security.revokeOthers()).resolves.toBe(false)
    await first
    expect(backend.callsTo('revokeOtherSessions')).toHaveLength(1)
  })

  it('rejects a failed action, and keeps the reason', async () => {
    backend.fail('revokeOtherSessions', refusal)
    const security = await setup(() => useSecuritySettings())
    await expect(security.revokeOthers()).rejects.toBeDefined()
    expect(security.error.value).not.toBeNull()
    expect(security.errorText.value).toEqual(expect.any(String))
    expect(security.message.value?.ok).toBe(false)
    expect(security.isPending.value).toBe(false)
  })

  it('removes nothing the person declined', async () => {
    const security = await setup(() => useSecuritySettings({ confirm: () => false }))
    const [passkey] = security.passkeys.passkeys.value ?? []
    expect(passkey?.id).toBe('pk-1')
    await expect(security.removePasskey(passkey!)).resolves.toBe(false)
    expect(backend.callsTo('passkey.deletePasskey')).toEqual([])
  })

  it('takes confirm as the callback it is: an async yes removes the passkey', async () => {
    const asked: string[] = []
    const security = await setup(() => useSecuritySettings({
      confirm: async (text) => {
        asked.push(text)
        return true
      },
    }))
    await expect(security.removePasskey(security.passkeys.passkeys.value![0]!)).resolves.toBe(true)
    expect(asked).toEqual([expect.stringContaining('Laptop')])
    expect(backend.callsTo('passkey.deletePasskey')).toEqual([{ id: 'pk-1' }])
  })

  it('is ready once the account, its passkeys, its sessions and its alerts were read', async () => {
    const security = await setup(() => useSecuritySettings())
    // The sessions and the alerts are still on their way.
    expect([security.isLoading.value, security.isReady.value]).toEqual([true, false])
    backend.state.queries['backend:listSessions'] = []
    backend.state.queries['backend:listSignInAlerts'] = []
    await flushPromises()
    expect([security.isLoading.value, security.isReady.value]).toEqual([false, true])
  })

  it('without confirm, holds the question for a dialog to answer', async () => {
    const security = await setup(() => useSecuritySettings())
    const removing = security.removePasskey(security.passkeys.passkeys.value![0]!)
    await flushPromises()
    expect(security.confirmation.question.value?.text).toEqual(expect.stringContaining('Laptop'))
    security.confirmation.answer(false)
    await expect(removing).resolves.toBe(false)
  })

  it('renames a passkey in place', async () => {
    const security = await setup(() => useSecuritySettings())
    const passkey = security.passkeys.passkeys.value![0]!
    security.startRename(passkey)
    expect(security.editing.value).toBe('pk-1')
    expect(security.editName.value).toBe('Laptop')
    security.editName.value = 'Work laptop'
    await expect(security.saveRename(passkey)).resolves.toBe(true)
    expect(backend.callsTo('passkey.updatePasskey')).toEqual([{ id: 'pk-1', name: 'Work laptop' }])
    expect(security.editing.value).toBeNull()
  })
})

const account = (id: string, fields: Partial<AdminUser> = {}): AdminUser => ({
  id, email: `${id}@example.com`, name: id, image: null, role: 'user', administrator: false, banned: false, banReason: null, banExpires: null, emailVerified: true, createdAt: 0, ...fields,
} as AdminUser)
const workspace = (id: string): AdminWorkspace => ({ id, name: `Workspace ${id}`, slug: id, createdAt: 0, members: 1 } as unknown as AdminWorkspace)

describe('useAdminUsers', () => {
  beforeEach(() => {
    backend.state.queries['backend:listAdminUsers'] = { page: [account('grace'), account('alan', { banned: true })], isDone: true, continueCursor: 'end' }
    backend.state.queries['backend:getAdminUser'] = null
  })

  it('reads a page of accounts, and opens one with its ban fields fresh', async () => {
    const users = await setup(() => useAdminUsers())
    expect(users.isReady.value).toBe(true)
    expect(users.items.value.map(row => row.id)).toEqual(['grace', 'alan'])
    users.banReason.value = 'Spam'
    users.open('alan')
    expect(users.selected.value).toBe('alan')
    expect(users.drawn.value?.id).toBe('alan')
    expect(users.banReason.value).toBe('')
    expect(users.status(users.drawn.value!)).not.toBe(users.status(users.items.value[0]!))
    expect(users.own({ id: 'user-1' })).toBe(true)
  })

  it('starts each account on its own role, and saves none before the account is read', async () => {
    backend.stub('admin.setRole', () => ({ user: {} }))
    const users = await setup(() => useAdminUsers())
    const [grace, alan] = users.items.value as [AdminUser, AdminUser]
    delete backend.state.queries['backend:getAdminUser']
    users.open('grace')
    users.role.value = 'admin'
    users.open('alan')
    expect(users.role.value).toBe('user')
    await expect(users.saveRole(alan)).resolves.toBe(false)
    backend.state.queries['backend:getAdminUser'] = { user: grace, workspaces: [], sessions: [], truncated: false, ticket: null }
    await flushPromises()
    users.open('grace')
    users.role.value = 'admin'
    await flushPromises()
    await expect(users.saveRole(grace)).resolves.toBe(true)
    expect(backend.callsTo('admin.setRole')).toEqual([{ userId: 'grace', role: 'admin' }])
  })

  it('signs an account out everywhere, and says so', async () => {
    backend.stub('admin.revokeUserSessions', () => ({ success: true }))
    const users = await setup(() => useAdminUsers())
    await expect(users.revokeSessions(users.items.value[0]!)).resolves.toBe(true)
    expect(backend.callsTo('admin.revokeUserSessions')).toEqual([{ userId: 'grace' }])
    expect(users.message.value?.ok).toBe(true)
  })

  it('rejects a failed action, and keeps the reason', async () => {
    backend.fail('admin.revokeUserSessions', refusal)
    const users = await setup(() => useAdminUsers())
    await expect(users.revokeSessions(users.items.value[0]!)).rejects.toBeDefined()
    expect(users.error.value).not.toBeNull()
    expect(users.errorText.value).toEqual(expect.any(String))
    expect(users.isPending.value).toBe(false)
  })

  it('bans no one the administrator declined', async () => {
    const users = await setup(() => useAdminUsers({ confirm: () => false }))
    await expect(users.ban(users.items.value[0]!)).resolves.toBe(false)
    expect(backend.callsTo('admin.banUser')).toEqual([])
  })

  it('takes confirm as the callback it is: an async yes bans the account', async () => {
    backend.stub('admin.banUser', () => ({ user: {} }))
    const users = await setup(() => useAdminUsers({ confirm: async () => true }))
    await expect(users.ban(users.items.value[0]!)).resolves.toBe(true)
    expect(backend.callsTo('admin.banUser')).toEqual([{ userId: 'grace' }])
  })

  it('keeps the reason from the person only when asked, and asks again for the next account', async () => {
    backend.stub('admin.banUser', () => ({ user: {} }))
    const users = await setup(() => useAdminUsers({ confirm: () => true }))
    users.open('grace')
    users.banReason.value = 'Card fraud'
    users.withholdReason.value = true
    await users.ban(users.items.value[0]!)
    expect(backend.callsTo('admin.banUser')).toEqual([{ userId: 'grace', banReason: 'Card fraud', withholdReason: true }])
    users.open('alan')
    expect(users.withholdReason.value).toBe(false)
  })

  it('says forbidden before an action\'s own failure, and is not ready, once the list is refused', async () => {
    backend.fail('backend:listAdminUsers', backendError('forbidden', { reason: 'admin_only' }))
    backend.fail('admin.revokeUserSessions', { status: 429, code: 'TOO_MANY_REQUESTS', message: 'Slow down' })
    const users = await setup(() => useAdminUsers())
    expect(users.isReady.value).toBe(false)
    await expect(users.revokeSessions(account('grace'))).rejects.toBeDefined()
    expect(users.error.value?.code).toBe('forbidden')
    expect(users.isReady.value).toBe(false)
  })

  it('names the action that runs, and keeps the runner to itself', async () => {
    backend.stub('admin.revokeUserSessions', () => ({ success: true }))
    const users = await setup(() => useAdminUsers())
    const signingOut = users.revokeSessions(users.items.value[0]!)
    expect(users.pendingAction.value).toBe('sessions')
    expect(users.isPending.value).toBe(true)
    await signingOut
    expect(users.pendingAction.value).toBeNull()
    expect(Object.keys(users)).not.toContain('act')
    expect(Object.keys(users)).not.toContain('running')
  })

  it('opens the account the option names', async () => {
    const users = await setup(() => useAdminUsers({ userId: 'grace' }))
    expect(users.selected.value).toBe('grace')
  })
})

describe('useAdminWorkspaces', () => {
  it('reads a page of workspaces, and opens one', async () => {
    backend.state.queries['backend:listAdminWorkspaces'] = { page: [workspace('w1'), workspace('w2')], isDone: true, continueCursor: 'end' }
    backend.state.queries['backend:getAdminWorkspace'] = null
    const workspaces = await setup(() => useAdminWorkspaces())
    expect(workspaces.items.value.map(row => row.id)).toEqual(['w1', 'w2'])
    workspaces.open('w2')
    expect(workspaces.drawn.value?.id).toBe('w2')
    workspaces.close()
    expect(workspaces.selected.value).toBeNull()
  })
})
