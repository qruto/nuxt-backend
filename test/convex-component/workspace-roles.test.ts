/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { WorkspaceOptions, WorkspaceRoles, WorkspacesView } from 'nuxt-backend/auth'
import { setupAudit } from '#hub/audit'
import { setupAuth } from '#hub/auth'
import { setupEmail } from '#hub/email'
import { getBackendError } from '#hub/errors'
import { createFunctions } from '#hub/functions'
import { checkPermissions } from '../../src/convex/core/permissions'

// The roles a workspace makes of its own, over the mounted component: a name
// and a list of permissions, the app's and the package's. Nobody gives, takes
// away or deletes more than they may; a change reaches everyone who has the
// role at once; and a role goes only once nobody has it. The routes that give
// a member one are in test/unit/workspace-roles-flow.test.ts.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const audit = setupAudit(components as never)
const email = setupEmail(components as never)

/** A comic app's permissions: one everybody has, one its admins have, one the owner keeps. */
const permissions = checkPermissions({
  'strips:write': { label: 'Draw strips', role: 'member' },
  'strips:publish': 'Publish strips',
  'site:close': { label: 'Close the site', role: 'owner' },
})
const tiers = createFunctions({ query: queryGeneric, mutation: mutationGeneric, action: actionGeneric }, { components: components as never, permissions: permissions.ranks } as never)

/** An app whose workspaces run under `workspaces`, with a function of its own that a role opens. `offers`: what it sells and serves them. */
function rolesApp(workspaces: WorkspaceOptions = {}, offers = { billing: true, apiKeys: true }) {
  const auth = setupAuth(components as never, queryGeneric, { email, audit, workspaces, roles: { permissions, ...offers } } as never)
  const { getWorkspaces, listWorkspaceRoles, createWorkspaceRole, updateWorkspaceRole, deleteWorkspaceRole, transferWorkspace } = auth
  return backendTest(defineSchema({}), {
    './_generated/api.js': () => Promise.resolve({}),
    './auth.js': () => Promise.resolve({ getWorkspaces, listWorkspaceRoles, createWorkspaceRole, updateWorkspaceRole, deleteWorkspaceRole, transferWorkspace }),
    './audit.js': () => Promise.resolve(audit.api),
    './strips.js': () => Promise.resolve({
      publish: tiers.workspace.query({ permission: 'strips:publish', args: {}, returns: v.object({ role: v.string(), permissions: v.array(v.string()) }), handler: async ({ workspace }) => ({ role: workspace.role, permissions: [...workspace.permissions] }) }),
    }),
  })
}
const testApp = rolesApp()
type App = ReturnType<typeof testApp>
type User = Awaited<ReturnType<typeof asUser>>

const getWorkspaces = makeFunctionReference<'query', Record<string, never>, WorkspacesView | null>('auth:getWorkspaces')
const listWorkspaceRoles = makeFunctionReference<'query', Record<string, never>, WorkspaceRoles | null>('auth:listWorkspaceRoles')
const createWorkspaceRole = makeFunctionReference<'mutation', { name: string, permissions: string[] }, { id: string }>('auth:createWorkspaceRole')
const updateWorkspaceRole = makeFunctionReference<'mutation', { id: string, name: string, permissions: string[] }, null>('auth:updateWorkspaceRole')
const deleteWorkspaceRole = makeFunctionReference<'mutation', { id: string }, null>('auth:deleteWorkspaceRole')
const transferWorkspace = makeFunctionReference<'mutation', { memberId: string }, null>('auth:transferWorkspace')
const publish = makeFunctionReference<'query', Record<string, never>, { role: string, permissions: string[] }>('strips:publish')
const listWorkspaceActivity = makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: string | null } }, { page: Array<{ type: string, data: Record<string, unknown> }> } | null>('audit:listWorkspaceActivity')

const adapter = components.backend.adapter as unknown as Record<'findOne', FunctionReference<'query'>> & Record<'create' | 'updateOne' | 'deleteOne', FunctionReference<'mutation'>>

let t: App

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T10:00:00Z') })
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** A refusal's code and fields, flat. */
async function refusalOf(call: Promise<unknown>) {
  try {
    await call
  }
  catch (error) {
    const refusal = getBackendError(error)
    return refusal && { code: refusal.code, ...refusal.data }
  }
  return null
}

const memberRow = async (app: App, workspaceId: string, userId: string) =>
  await app.query(adapter.findOne, { model: 'member', where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }] }) as { _id: string, role: string }
const setRole = async (app: App, { workspaceId, userId }: User, role: string) =>
  app.mutation(adapter.updateOne, { input: { model: 'member', where: [{ field: '_id', value: (await memberRow(app, workspaceId!, userId))._id }], update: { role } } })
const invited = (app: App, workspaceId: string, role: string) =>
  app.mutation(adapter.create, { input: { model: 'invitation', data: { organizationId: workspaceId, email: 'linus@acme.dev', role, status: 'pending', expiresAt: Date.now() + 7 * DAY, inviterId: 'grace', createdAt: Date.now() } } })

/** Acme, run by Grace, with Ada in it as a member. */
async function acme(app: App = t) {
  const workspaceId = await seedWorkspace(app, { name: 'Acme' })
  const grace = await asUser(app, { email: 'grace@acme.dev', workspace: workspaceId, workspaceRole: 'owner' })
  const ada = await asUser(app, { email: 'ada@acme.dev', workspace: workspaceId, workspaceRole: 'member' })
  return { workspaceId, grace, ada }
}

/** A member of a workspace who has a role made for them. */
async function withRole(app: App, workspaceId: string, by: User, role: { name: string, permissions: string[] }) {
  const { id } = await by.mutation(createWorkspaceRole, role)
  const holder = await asUser(app, { email: `${role.name.toLowerCase().replaceAll(' ', '-')}@acme.dev`, workspace: workspaceId, workspaceRole: id })
  return { id, holder }
}

describe('making a role', () => {
  test('lists what a workspace made, the first first, its permissions in the declared order and each once', async () => {
    const { workspaceId, grace, ada } = await acme()
    expect(await grace.query(listWorkspaceRoles, {})).toMatchObject({ roles: [], max: 20 })
    const editor = await grace.mutation(createWorkspaceRole, { name: '  Lead   editor ', permissions: ['members:manage', 'strips:publish', 'strips:publish', 'strips:write'] })
    vi.setSystemTime(Date.now() + HOUR / 60)
    const guest = await grace.mutation(createWorkspaceRole, { name: 'Guest', permissions: [] })
    expect(editor.id).toMatch(/^role-[0-9a-f]{20}$/)
    await setRole(t, ada, editor.id)
    await invited(t, workspaceId, guest.id)
    expect((await grace.query(listWorkspaceRoles, {}))!.roles).toEqual([
      { id: editor.id, name: 'Lead editor', permissions: ['strips:write', 'strips:publish', 'members:manage'], members: 1, invitations: 0 },
      { id: guest.id, name: 'Guest', permissions: [], members: 0, invitations: 1 },
    ])
  })

  test('offers the app\'s permissions first, then the package\'s, and its billing and its API keys only where there are any', async () => {
    const { grace } = await acme()
    expect((await grace.query(listWorkspaceRoles, {}))!.permissions).toEqual([
      { name: 'strips:write', label: 'Draw strips', role: 'member' },
      { name: 'strips:publish', label: 'Publish strips', role: 'admin' },
      { name: 'site:close', label: 'Close the site', role: 'owner' },
      ...['billing', 'members', 'roles'].map(resource => ({ name: `${resource}:manage`, label: `settings.roles.can.${resource}`, role: 'admin' })),
      { name: 'api-keys:manage', label: 'settings.roles.can.apiKeys', role: 'admin' },
      { name: 'workspace:manage', label: 'settings.roles.can.workspace', role: 'admin' },
      { name: 'workspace:activity', label: 'settings.roles.can.activity', role: 'admin' },
    ])
    const { grace: owner } = await acme(rolesApp({}, { billing: false, apiKeys: false })())
    const offered = (await owner.query(listWorkspaceRoles, {}))!.permissions.map(({ name }) => name)
    for (const name of ['billing:manage', 'api-keys:manage']) {
      expect(offered).not.toContain(name)
      expect(await refusalOf(owner.mutation(createWorkspaceRole, { name: 'Accountant', permissions: [name] }))).toMatchObject({ code: 'invalid_input', field: 'permissions' })
    }
  })

  test('refuses a name nobody could read or tell apart, and a permission no role can hold', async () => {
    const { workspaceId, grace } = await acme()
    await grace.mutation(createWorkspaceRole, { name: 'Editor', permissions: [] })
    const named = (name: string, given: string[] = []) => refusalOf(grace.mutation(createWorkspaceRole, { name, permissions: given }))
    for (const name of ['', '   ', 'x'.repeat(41)]) expect(await named(name), JSON.stringify(name)).toEqual({ code: 'invalid_input', field: 'name', reason: 'role_name' })
    // A built-in role's name, and another role's, whatever their case.
    for (const name of ['Owner', 'admin', ' MEMBER ', 'editor', 'EDITOR']) expect(await named(name), name).toEqual({ code: 'invalid_input', field: 'name', reason: 'role_name_taken' })
    for (const name of ['strips:burn', 'workspace:transfer', 'member', '']) expect(await named('Another', [name]), name).toEqual({ code: 'invalid_input', field: 'permissions' })
    // Another workspace's names are its own.
    const linus = await asUser(t, { email: 'linus@other.dev' })
    expect(linus.workspaceId).not.toBe(workspaceId)
    await linus.mutation(createWorkspaceRole, { name: 'Editor', permissions: [] })
  })

  test('stops at the number the app allows, and at none with 0', async () => {
    const { grace } = await acme(t = rolesApp({ customRoles: 2 })())
    for (const name of ['One', 'Two']) await grace.mutation(createWorkspaceRole, { name, permissions: [] })
    expect(await refusalOf(grace.mutation(createWorkspaceRole, { name: 'Three', permissions: [] }))).toEqual({ code: 'invalid_input', field: 'name', reason: 'too_many_roles' })
    const none = await acme(rolesApp({ customRoles: 0 })())
    expect((await none.grace.query(listWorkspaceRoles, {}))!.max).toBe(0)
    expect(await refusalOf(none.grace.mutation(createWorkspaceRole, { name: 'One', permissions: [] }))).toMatchObject({ reason: 'too_many_roles' })
    for (const customRoles of [-1, 1.5, 101, '5' as never]) expect(() => rolesApp({ customRoles }), String(customRoles)).toThrow('`workspaces.customRoles`')
  })

  test('is for whoever manages roles, signed in a moment ago', async () => {
    const { workspaceId, grace, ada } = await acme()
    const { id } = await grace.mutation(createWorkspaceRole, { name: 'Editor', permissions: [] })
    const changes = (caller: Pick<User, 'mutation'>) => [
      () => caller.mutation(createWorkspaceRole, { name: 'Another', permissions: [] }),
      () => caller.mutation(updateWorkspaceRole, { id, name: 'Another', permissions: [] }),
      () => caller.mutation(deleteWorkspaceRole, { id }),
    ]
    const stale = await asUser(t, { email: 'stale@acme.dev', workspace: workspaceId, workspaceRole: 'admin', signedInAt: Date.now() - HOUR })
    const outsider = await asUser(t, { email: 'outsider@other.dev', workspace: false })
    for (const change of changes(ada)) expect(await refusalOf(change())).toMatchObject({ code: 'forbidden', reason: 'permission' })
    for (const change of changes(t)) expect(await refusalOf(change())).toMatchObject({ code: 'unauthenticated' })
    // Deleting one takes nothing from anybody, so it waits on nothing.
    for (const change of changes(stale).slice(0, 2)) expect(await refusalOf(change())).toMatchObject({ code: 'reauthentication_required' })
    for (const change of changes(outsider)) expect(await refusalOf(change())).toMatchObject({ code: 'no_workspace' })
    expect((await grace.query(listWorkspaceRoles, {}))!.roles).toMatchObject([{ id, name: 'Editor' }])
    // Any member reads the roles; nobody else does.
    expect((await ada.query(listWorkspaceRoles, {}))!.roles).toHaveLength(1)
    expect(await outsider.query(listWorkspaceRoles, {})).toBeNull()
    expect(await t.query(listWorkspaceRoles, {})).toBeNull()
  })
})

describe('nobody gives more than they hold', () => {
  const beyond = { code: 'forbidden', reason: 'beyond_own_role' }

  test('one who may only make roles makes none that holds more, and adds nothing to one', async () => {
    const { workspaceId, grace } = await acme()
    const { holder } = await withRole(t, workspaceId, grace, { name: 'Role keeper', permissions: ['strips:publish', 'roles:manage'] })
    const { id: editor } = await holder.mutation(createWorkspaceRole, { name: 'Editor', permissions: ['strips:publish'] })
    for (const given of [['members:manage'], ['strips:publish', 'billing:manage'], ['site:close']]) {
      expect(await refusalOf(holder.mutation(createWorkspaceRole, { name: 'Friend', permissions: given })), given.join()).toEqual(beyond)
      expect(await refusalOf(holder.mutation(updateWorkspaceRole, { id: editor, name: 'Editor', permissions: given })), given.join()).toEqual(beyond)
    }
    // Not to their own role either.
    const own = (await memberRow(t, workspaceId, holder.userId)).role
    expect(await refusalOf(holder.mutation(updateWorkspaceRole, { id: own, name: 'Role keeper', permissions: ['strips:publish', 'roles:manage', 'members:manage'] }))).toEqual(beyond)
  })

  test('they rename a role that holds more, change what they hold of it, and take nothing else away', async () => {
    const { workspaceId, grace } = await acme()
    const { holder } = await withRole(t, workspaceId, grace, { name: 'Role keeper', permissions: ['strips:publish', 'roles:manage'] })
    const { id } = await grace.mutation(createWorkspaceRole, { name: 'Manager', permissions: ['strips:publish', 'members:manage'] })
    await holder.mutation(updateWorkspaceRole, { id, name: 'Office', permissions: ['members:manage'] })
    expect((await grace.query(listWorkspaceRoles, {}))!.roles.find(role => role.id === id)).toMatchObject({ name: 'Office', permissions: ['members:manage'] })
    expect(await refusalOf(holder.mutation(updateWorkspaceRole, { id, name: 'Office', permissions: [] }))).toEqual(beyond)
  })

  test('an admin gives nothing the owner keeps', async () => {
    const { workspaceId, grace } = await acme()
    const admin = await asUser(t, { email: 'root@acme.dev', workspace: workspaceId, workspaceRole: 'admin' })
    expect(await refusalOf(admin.mutation(createWorkspaceRole, { name: 'Closer', permissions: ['site:close'] }))).toEqual(beyond)
    await grace.mutation(createWorkspaceRole, { name: 'Closer', permissions: ['site:close'] })
  })

  test('each caller reads the roles they may give: all within their own, never the owner\'s, and none without the members', async () => {
    const { workspaceId, grace, ada } = await acme()
    const keeper = await withRole(t, workspaceId, grace, { name: 'Role keeper', permissions: ['roles:manage'] })
    const closer = await grace.mutation(createWorkspaceRole, { name: 'Closer', permissions: ['site:close'] })
    const office = await withRole(t, workspaceId, grace, { name: 'Office', permissions: ['members:manage'] })
    const admin = await asUser(t, { email: 'root@acme.dev', workspace: workspaceId, workspaceRole: 'admin' })
    const assignable = async (caller: User) => (await caller.query(listWorkspaceRoles, {}))!.assignable
    const made = [keeper.id, closer.id, office.id]
    expect(await assignable(grace)).toEqual(['member', 'admin', ...made])
    expect(await assignable(admin)).toEqual(['member', 'admin', keeper.id, office.id])
    expect(await assignable(office.holder)).toEqual(['member', office.id])
    expect(await assignable(keeper.holder)).toEqual([])
    expect(await assignable(ada)).toEqual([])
  })
})

describe('what a role opens', () => {
  test('a change reaches everyone who has it at once', async () => {
    const { workspaceId, grace, ada } = await acme()
    expect(await refusalOf(ada.query(publish, {}))).toEqual({ code: 'forbidden', reason: 'permission' })
    const { id, holder } = await withRole(t, workspaceId, grace, { name: 'Editor', permissions: ['strips:publish'] })
    expect(await holder.query(publish, {})).toMatchObject({ role: id, permissions: ['strips:publish'] })
    await grace.mutation(updateWorkspaceRole, { id, name: 'Editor', permissions: ['strips:write'] })
    expect(await refusalOf(holder.query(publish, {}))).toMatchObject({ code: 'forbidden', reason: 'permission' })
    // The same permission in another workspace's role opens nothing here.
    const linus = await asUser(t, { email: 'linus@other.dev' })
    const theirs = await linus.mutation(createWorkspaceRole, { name: 'Editor', permissions: ['strips:publish'] })
    await setRole(t, ada, theirs.id)
    expect(await refusalOf(ada.query(publish, {}))).toMatchObject({ code: 'forbidden', reason: 'permission' })
  })

  test('a caller reads what they may do in each workspace they are in, by its name where the workspace made the role', async () => {
    const { workspaceId, grace } = await acme()
    const { id, holder } = await withRole(t, workspaceId, grace, { name: 'Editor', permissions: ['strips:publish', 'billing:manage'] })
    const other = await seedWorkspace(t, { name: 'Other' })
    await t.mutation(adapter.create, { input: { model: 'member', data: { organizationId: other, userId: holder.userId, role: 'member', createdAt: Date.now() } } })
    const held = async (who: User, workspace: string) => (await who.query(getWorkspaces, {}))!.workspaces.find(entry => entry.id === workspace)
    expect(await held(holder, workspaceId)).toMatchObject({ role: id, roleName: 'Editor', permissions: ['strips:publish', 'billing:manage'] })
    expect(await held(holder, other)).toMatchObject({ role: 'member', roleName: null, permissions: ['strips:write'] })
    await grace.mutation(updateWorkspaceRole, { id, name: 'Publisher', permissions: [] })
    expect(await held(holder, workspaceId)).toMatchObject({ roleName: 'Publisher', permissions: [] })
    // The owner's is everything, the hand-over too.
    expect((await held(grace, workspaceId))!.permissions).toEqual([...permissions.ranks.keys()])
  })

  test('one who reads the activity by their role sees the roles made, changed and deleted there', async () => {
    const { workspaceId, grace, ada } = await acme()
    const page = { paginationOpts: { numItems: 20, cursor: null } }
    const { holder } = await withRole(t, workspaceId, grace, { name: 'Auditor', permissions: ['workspace:activity'] })
    const { id } = await grace.mutation(createWorkspaceRole, { name: 'Editor', permissions: [] })
    await grace.mutation(updateWorkspaceRole, { id, name: 'Publisher', permissions: ['strips:publish'] })
    await grace.mutation(deleteWorkspaceRole, { id })
    expect((await holder.query(listWorkspaceActivity, page))!.page.map(({ type, data }) => ({ type, data }))).toEqual([
      { type: 'workspace.role_deleted', data: { role: 'Publisher' } },
      { type: 'workspace.role_updated', data: { role: 'Publisher', permissions: ['strips:publish'] } },
      { type: 'workspace.role_created', data: { role: 'Editor', permissions: [] } },
      { type: 'workspace.role_created', data: { role: 'Auditor', permissions: ['workspace:activity'] } },
    ])
    expect(await ada.query(listWorkspaceActivity, page)).toBeNull()
  })

  test('a member with a role the workspace made takes it over as any other does', async () => {
    const { workspaceId, grace } = await acme()
    const { holder } = await withRole(t, workspaceId, grace, { name: 'Editor', permissions: [] })
    await grace.mutation(transferWorkspace, { memberId: (await memberRow(t, workspaceId, holder.userId))._id })
    expect([(await memberRow(t, workspaceId, holder.userId)).role, (await memberRow(t, workspaceId, grace.userId)).role]).toEqual(['owner', 'admin'])
  })
})

describe('deleting a role', () => {
  const inUse = { code: 'invalid_input', field: 'id', reason: 'role_in_use' }

  test('waits until no member has it', async () => {
    const { workspaceId, grace } = await acme()
    const { id, holder } = await withRole(t, workspaceId, grace, { name: 'Editor', permissions: [] })
    expect(await refusalOf(grace.mutation(deleteWorkspaceRole, { id }))).toEqual(inUse)
    await setRole(t, holder, 'member')
    await grace.mutation(deleteWorkspaceRole, { id })
    expect((await grace.query(listWorkspaceRoles, {}))!.roles).toEqual([])
  })

  test('waits until no open invitation gives it: one that ran out gives nothing', async () => {
    const { workspaceId, grace } = await acme()
    const { id } = await grace.mutation(createWorkspaceRole, { name: 'Editor', permissions: [] })
    await invited(t, workspaceId, id)
    expect(await refusalOf(grace.mutation(deleteWorkspaceRole, { id }))).toEqual(inUse)
    vi.setSystemTime(Date.now() + 8 * DAY)
    const root = await asUser(t, { email: 'root@acme.dev', workspace: workspaceId, workspaceRole: 'admin' })
    await root.mutation(deleteWorkspaceRole, { id })
  })

  test('finds none of another workspace\'s, to change or to delete', async () => {
    const { grace } = await acme()
    const linus = await asUser(t, { email: 'linus@other.dev' })
    const { id } = await linus.mutation(createWorkspaceRole, { name: 'Theirs', permissions: [] })
    for (const target of [id, 'role-unknown', 'admin', 'member']) {
      expect(await refusalOf(grace.mutation(updateWorkspaceRole, { id: target, name: 'Mine', permissions: [] })), target).toEqual({ code: 'invalid_input', field: 'id' })
      expect(await refusalOf(grace.mutation(deleteWorkspaceRole, { id: target })), target).toEqual({ code: 'invalid_input', field: 'id' })
    }
    expect((await linus.query(listWorkspaceRoles, {}))!.roles).toMatchObject([{ id, name: 'Theirs' }])
  })

  test('what a deleted role held is held by nobody', async () => {
    const { workspaceId, grace } = await acme()
    const { id, holder } = await withRole(t, workspaceId, grace, { name: 'Editor', permissions: ['strips:publish'] })
    // Past the function's own check, as a row lost some other way would be.
    await t.mutation(adapter.deleteOne, { input: { model: 'organizationRole', where: [{ field: 'organizationId', value: workspaceId }, { field: 'role', value: id }] } })
    expect(await refusalOf(holder.query(publish, {}))).toMatchObject({ code: 'forbidden', reason: 'permission' })
    expect((await holder.query(getWorkspaces, {}))!.workspaces).toContainEqual(expect.objectContaining({ id: workspaceId, role: id, roleName: null, permissions: [] }))
  })
})
