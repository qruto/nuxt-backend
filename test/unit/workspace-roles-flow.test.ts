import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tables } from '#hub/component-schema'
import { checkPermissions } from '../../src/convex/core/permissions'
import { pluginStatements } from '../../src/convex/core/roles'
import { roleReads } from '../../src/convex/auth/workspace-roles'
import { authFlow } from '../helpers/auth-flow'

// Giving a member a role a workspace made, over the auth routes: the
// organization plugin asks only whether the caller may manage members, so
// what a role holds is held to the caller's own before its route runs.
// Making the roles is test/convex-component/workspace-roles.test.ts.

const permissions = checkPermissions({ 'strips:write': { label: 'Draw strips', role: 'member' }, 'strips:publish': 'Publish strips' })
const FIND_ONE = 'adapter.findOne'
type Row = Record<string, unknown>

/** An auth instance whose role reads look into its own database, as the component's adapter does. */
async function rolesFlow() {
  const db: Record<string, Row[]> = Object.fromEntries(Object.keys(tables).map(table => [table, []]))
  const runQuery = vi.fn(async (ref: unknown, { model, where }: { model: string, where: Array<{ field: string, value: unknown }> }) => {
    if (ref !== FIND_ONE) throw new Error(`unexpected read ${String(ref)}`)
    return db[model]!.find(row => where.every(({ field, value }) => row[field === '_id' ? 'id' : field] === value)) ?? null
  })
  const flow = await authFlow({ db, runtime: {
    ctx: { runMutation: vi.fn(), runQuery, scheduler: { runAfter: vi.fn() } } as never,
    roleReads: roleReads({ backend: { adapter: { findOne: FIND_ONE } } } as never, permissions),
  } })
  const role = (organizationId: string, name: string, held: string[]) => {
    const id = `role-${name.toLowerCase()}`
    db.organizationRole!.push({ id: `row-${db.organizationRole!.length}`, organizationId, role: id, name, permissions: held, permission: pluginStatements(held), createdAt: new Date() })
    return id
  }
  /** An account in the workspace with a role, signed in there. */
  const member = async (organizationId: string, name: string, held: string) => {
    const account = await flow.signedIn(`${name}@acme.dev`)
    const id = `member-${name}`
    db.member!.push({ id, organizationId, userId: account.userId, role: held, createdAt: new Date() })
    return { ...account, memberId: id }
  }
  const grace = await flow.signedIn('grace@acme.dev')
  const workspace = (await answer(await flow.post('/organization/create', { name: 'Acme', slug: 'acme' }, { cookie: grace.cookie }))).body as { id: string }
  const roleOf = (memberId: string) => db.member!.find(row => row.id === memberId)?.role
  return { ...flow, grace, workspace: workspace.id, role, member, roleOf }
}

const answer = async (response: Response) => ({ status: response.status, body: await response.json() as Record<string, unknown> })
/** What a route answered: `ok`, or the refusal's reason or code. */
const outcome = async (response: Response) => {
  const { status, body } = await answer(response)
  return status === 200 ? 'ok' : body.reason ?? body.field ?? body.code
}

let flow: Awaited<ReturnType<typeof rolesFlow>>

beforeEach(async () => {
  flow = await rolesFlow()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('one whose role manages members and nothing else', () => {
  /** Olga, who may manage members, among an admin, a plain member and others with the same role. */
  async function office() {
    const { workspace, role, member } = flow
    const [manager, editor, publisher] = [role(workspace, 'Office', ['members:manage']), role(workspace, 'Editor', ['strips:write']), role(workspace, 'Publisher', ['strips:publish'])]
    const olga = await member(workspace, 'olga', manager)
    const change = (memberId: string, to: unknown) => flow.post('/organization/update-member-role', { memberId, role: to, organizationId: workspace }, { cookie: olga.cookie })
    const invite = (address: string, to: unknown, more: Row = {}) => flow.post('/organization/invite-member', { email: address, role: to, organizationId: workspace, ...more }, { cookie: olga.cookie })
    const remove = (memberIdOrEmail: string) => flow.post('/organization/remove-member', { memberIdOrEmail, organizationId: workspace }, { cookie: olga.cookie })
    return { manager, editor, publisher, olga, change, invite, remove, admin: await member(workspace, 'root', 'admin'), ada: await member(workspace, 'ada', 'member') }
  }

  it('gives a member a role within their own', async () => {
    const { manager, change, ada } = await office()
    for (const to of [manager, 'member']) {
      expect(await outcome(await change(ada.memberId, to)), to).toBe('ok')
      expect(flow.roleOf(ada.memberId)).toBe(to)
    }
  })

  it('makes nobody an admin or anything else that holds more, themselves neither', async () => {
    const { editor, publisher, change, invite, ada, olga } = await office()
    for (const to of ['admin', editor, publisher]) {
      expect(await outcome(await change(ada.memberId, to)), to).toBe('beyond_own_role')
      expect(await outcome(await change(olga.memberId, to)), to).toBe('beyond_own_role')
      expect(await outcome(await invite('friend@acme.dev', to)), to).toBe('beyond_own_role')
    }
    expect(await outcome(await change(ada.memberId, 'owner'))).not.toBe('ok')
    expect([flow.roleOf(ada.memberId), flow.roleOf(olga.memberId), flow.db.invitation!.length]).toEqual(['member', 'role-office', 0])
  })

  it('takes nothing from one who holds more: no other role, and not out of the workspace, by id or by address', async () => {
    const { change, remove, admin, ada } = await office()
    expect(await outcome(await change(admin.memberId, 'member'))).toBe('beyond_own_role')
    for (const target of [admin.memberId, 'root@acme.dev', 'ROOT@acme.dev']) expect(await outcome(await remove(target)), target).toBe('beyond_own_role')
    expect(flow.roleOf(admin.memberId)).toBe('admin')
    expect(await outcome(await remove(ada.memberId))).toBe('ok')
    expect(flow.roleOf(ada.memberId)).toBeUndefined()
  })

  it('gives one role at a time, however the list is written', async () => {
    const { manager, change, invite, ada } = await office()
    for (const to of [['member', manager], `member,${manager}`, ['member,admin']]) {
      expect(await outcome(await change(ada.memberId, to)), String(to)).toBe('role')
      expect(await outcome(await invite('friend@acme.dev', to)), String(to)).toBe('role')
    }
    expect(flow.roleOf(ada.memberId)).toBe('member')
  })

  it('sends again no invitation that gives more than they hold', async () => {
    const { manager, invite } = await office()
    await flow.post('/organization/invite-member', { email: 'boss@acme.dev', role: 'admin', organizationId: flow.workspace }, { cookie: flow.grace.cookie })
    expect(flow.db.invitation).toHaveLength(1)
    expect(await outcome(await invite('boss@acme.dev', 'member', { resend: true }))).toBe('beyond_own_role')
    expect(await outcome(await invite('friend@acme.dev', manager))).toBe('ok')
    expect(await outcome(await invite('friend@acme.dev', manager, { resend: true }))).toBe('ok')
  })

  it('is found by the active workspace too, when the request names none', async () => {
    const { olga, ada } = await office()
    await flow.post('/organization/set-active', { organizationId: flow.workspace }, { cookie: olga.cookie })
    expect(await outcome(await flow.post('/organization/update-member-role', { memberId: ada.memberId, role: 'admin' }, { cookie: olga.cookie }))).toBe('beyond_own_role')
  })
})

describe('one whose role does not manage members', () => {
  it('gives nobody anything, whatever else it holds', async () => {
    const editor = flow.role(flow.workspace, 'Editor', ['strips:write', 'strips:publish', 'billing:manage', 'roles:manage'])
    const [eve, ada] = [await flow.member(flow.workspace, 'eve', editor), await flow.member(flow.workspace, 'ada', 'member')]
    const post = (path: string, body: Row) => flow.post(path, { organizationId: flow.workspace, ...body }, { cookie: eve.cookie })
    expect((await post('/organization/update-member-role', { memberId: ada.memberId, role: editor })).status).toBe(403)
    expect((await post('/organization/invite-member', { email: 'friend@acme.dev', role: 'member' })).status).toBe(403)
    expect((await post('/organization/remove-member', { memberIdOrEmail: ada.memberId })).status).toBeGreaterThanOrEqual(400)
    expect([flow.roleOf(ada.memberId), flow.db.invitation!.length]).toEqual(['member', 0])
  })

  it('changes the workspace\'s name only with a role that says so', async () => {
    const [keeper, editor] = [flow.role(flow.workspace, 'Keeper', ['workspace:manage']), flow.role(flow.workspace, 'Editor', ['strips:publish'])]
    const rename = async (name: string, held: string) => {
      const { cookie } = await flow.member(flow.workspace, name, held)
      return (await flow.post('/organization/update', { organizationId: flow.workspace, data: { name: `${name}'s` } }, { cookie })).status
    }
    expect([await rename('eve', editor), await rename('kim', keeper)]).toEqual([403, 200])
    expect(flow.db.organization!.find(row => row.id === flow.workspace)).toMatchObject({ name: 'kim\'s' })
  })
})

describe('an owner', () => {
  it('gives any role the workspace made, and none another one made', async () => {
    const ada = await flow.member(flow.workspace, 'ada', 'member')
    const editor = flow.role(flow.workspace, 'Editor', ['strips:publish', 'billing:manage'])
    const theirs = flow.role('another-workspace', 'Theirs', [])
    const change = (role: string) => flow.post('/organization/update-member-role', { memberId: ada.memberId, role, organizationId: flow.workspace }, { cookie: flow.grace.cookie })
    expect((await change(theirs)).status).toBeGreaterThanOrEqual(400)
    expect((await change('role-made-up')).status).toBeGreaterThanOrEqual(400)
    expect(flow.roleOf(ada.memberId)).toBe('member')
    expect(await outcome(await change(editor))).toBe('ok')
    expect(flow.roleOf(ada.memberId)).toBe(editor)
  })

  it('invites with one: the email and the invitation say its name, and the plugin\'s own role routes are off', async () => {
    const editor = flow.role(flow.workspace, 'Editor', ['strips:publish'])
    const invited = await flow.signedIn('ada@acme.dev')
    const invite = async (role: string, email: string) => (await answer(await flow.post('/organization/invite-member', { email, role, organizationId: flow.workspace }, { cookie: flow.grace.cookie }))).body as { id: string }
    const { id } = await invite(editor, 'ada@acme.dev')
    const { id: plain } = await invite('admin', 'linus@acme.dev')
    expect(flow.sent.filter(({ name }) => name === 'invite').map(({ data }) => data.role)).toEqual(['Editor', 'admin'])
    expect((await answer(await flow.get(`/organization/get-invitation?id=${id}`, { cookie: invited.cookie }))).body).toMatchObject({ role: editor, roleName: 'Editor' })
    const linus = await flow.signedIn('linus@acme.dev')
    expect((await answer(await flow.get(`/organization/get-invitation?id=${plain}`, { cookie: linus.cookie }))).body).toMatchObject({ role: 'admin', roleName: null })

    expect(await outcome(await flow.post('/organization/accept-invitation', { invitationId: id }, { cookie: invited.cookie }))).toBe('ok')
    expect(flow.db.member!.find(row => row.userId === invited.userId)).toMatchObject({ role: editor })

    // A role made there would skip the package's checks.
    for (const [path, body] of [['create-role', { role: 'boss', permission: {} }], ['update-role', { roleName: editor, data: { permission: {} } }], ['delete-role', { roleName: editor }]] as const) {
      expect((await flow.post(`/organization/${path}`, { organizationId: flow.workspace, ...body }, { cookie: flow.grace.cookie })).status, path).toBe(404)
    }
    for (const path of ['list-roles', `get-role?roleName=${editor}`]) expect((await flow.get(`/organization/${path}`, { cookie: flow.grace.cookie })).status, path).toBe(404)
  })
})
