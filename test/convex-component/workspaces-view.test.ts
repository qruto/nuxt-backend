/// <reference types="vite/client" />
import { beforeEach, describe, expect, test } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference, queryGeneric } from 'convex/server'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { WorkspacesView } from 'nuxt-backend/auth'
import { setupAudit } from '#hub/audit'
import { setupAuth } from '#hub/auth'
import { setupEmail } from '#hub/email'

// What `useWorkspace` reads, in one live query: a person's workspaces with
// their role in each, who is in the active one, and the invitations. An
// invitation's id lets in whoever opens it, so who sees which is a rule of
// its own, the one Better Auth's `list-invitations` keeps.

const DAY = 24 * 60 * 60 * 1000
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const email = setupEmail(components as never)
const { getWorkspaces } = setupAuth(components as never, queryGeneric, { email, audit: setupAudit(components as never) })
const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './auth.js': () => Promise.resolve({ getWorkspaces }),
})
const read = makeFunctionReference<'query', Record<string, never>, WorkspacesView | null>('auth:getWorkspaces')
const adapter = components.backend.adapter as unknown as Record<'create' | 'updateOne' | 'deleteOne', FunctionReference<'mutation'>>

let t: ReturnType<typeof testApp>
beforeEach(() => {
  t = testApp()
})

/** Send an invitation, as the organization plugin stores one: resolves with its id. */
async function invite(workspaceId: string, address: string, { role = 'member', status = 'pending', expiresAt = Date.now() + DAY } = {}): Promise<string> {
  const row = await t.mutation(adapter.create, { input: { model: 'invitation', data: { organizationId: workspaceId, email: address, role, status, expiresAt, createdAt: Date.now(), inviterId: 'grace' } } }) as { _id: string }
  return row._id
}

/** Acme with an owner, an admin and a member, all active in it. */
async function acme() {
  const workspaceId = await seedWorkspace(t, { name: 'Acme' })
  const person = (role: string) => asUser(t, { email: `${role}@acme.dev`, name: role, workspace: workspaceId, workspaceRole: role })
  return { workspaceId, owner: await person('owner'), admin: await person('admin'), member: await person('member') }
}

describe('getWorkspaces', () => {
  test('answers nobody who is signed out', async () => {
    expect(await t.query(read, {})).toBeNull()
  })

  test('lists a person\'s workspaces with the role in each, and who is in the active one', async () => {
    const { workspaceId, owner, member } = await acme()
    const view = (await member.query(read, {}))!
    expect(view.workspaces).toContainEqual({ id: workspaceId, name: 'Acme', slug: expect.any(String), logo: null, createdAt: expect.any(Number), role: 'member', roleName: null, permissions: [] })
    expect(view.current).toMatchObject({ id: workspaceId, members: [{ role: 'owner', email: 'owner@acme.dev' }, { role: 'admin' }, { role: 'member', userId: member.userId, name: 'member' }] })
    expect((await owner.query(read, {}))!.current!.members).toEqual(view.current!.members)
  })

  test('shows a workspace\'s open invitations to those who invite, and one that makes an owner to owners alone', async () => {
    const { workspaceId, owner, admin, member } = await acme()
    await invite(workspaceId, 'new@example.com')
    await invite(workspaceId, 'partner@example.com', { role: 'owner' })
    await invite(workspaceId, 'past@example.com', { status: 'canceled' })
    const seen = async (who: typeof owner) => (await who.query(read, {}))!.current!.invitations.map(({ email: to }) => to)
    expect(await seen(owner)).toEqual(['new@example.com', 'partner@example.com'])
    expect(await seen(admin)).toEqual(['new@example.com'])
    expect(await seen(member)).toEqual([])
  })

  test('names a role the workspace made, and shows an invitation with one only to those who hold all it gives', async () => {
    const { workspaceId, owner, admin, member } = await acme()
    const made = async (name: string, permissions: string[], who?: typeof owner) => {
      const role = `role-${name.toLowerCase()}`
      await t.mutation(adapter.create, { input: { model: 'organizationRole', data: { organizationId: workspaceId, role, name, permissions, permission: '{}', createdAt: Date.now() } } })
      if (who) await t.mutation(adapter.updateOne, { input: { model: 'member', where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: who.userId }], update: { role } } })
      return role
    }
    await made('Host', ['members:manage'], member)
    await invite(workspaceId, 'host@example.com', { role: 'role-host' })
    await invite(workspaceId, 'books@example.com', { role: await made('Bookkeeper', ['billing:manage']) })
    await invite(workspaceId, 'plain@example.com')
    const host = (await member.query(read, {}))!
    expect(host.workspaces.find(({ id }) => id === workspaceId)).toMatchObject({ role: 'role-host', roleName: 'Host', permissions: ['members:manage'] })
    expect(host.current!.invitations.map(({ email: to }) => to)).toEqual(['host@example.com', 'plain@example.com'])
    for (const who of [owner, admin]) expect((await who.query(read, {}))!.current!.invitations).toHaveLength(3)
    const invited = await asUser(t, { email: 'books@example.com' })
    expect((await invited.query(read, {}))!.received).toMatchObject([{ role: 'role-bookkeeper', roleName: 'Bookkeeper' }])
  })

  test('shows a person the invitations to their address with the workspace\'s name, once the address is theirs for certain', async () => {
    const { workspaceId, member } = await acme()
    const ada = await asUser(t, { email: 'Ada@Example.com' })
    const id = await invite(workspaceId, 'ada@example.com', { role: 'admin' })
    await invite(workspaceId, 'ada@example.com', { status: 'rejected' })
    expect((await ada.query(read, {}))!.received).toEqual([{ id, workspaceId, workspaceName: 'Acme', email: 'ada@example.com', role: 'admin', roleName: null, expiresAt: expect.any(Number), inviterId: 'grace' }])
    expect((await member.query(read, {}))!.received).toEqual([])
    await t.mutation(adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: ada.userId }], update: { emailVerified: false } } })
    expect((await ada.query(read, {}))!.received).toEqual([])
  })

  test('takes a person who was removed out of the workspace their session still names', async () => {
    const { workspaceId, member } = await acme()
    await t.mutation(adapter.deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: member.userId }] } })
    const view = (await member.query(read, {}))!
    expect(view.current).toBeNull()
    expect(view.workspaces.map(({ id }) => id)).not.toContain(workspaceId)
  })
})
