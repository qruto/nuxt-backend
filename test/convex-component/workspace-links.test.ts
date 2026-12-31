/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { InviteLink, InviteLinkPreview, WorkspaceOptions } from 'nuxt-backend/auth'
import { setupAccess } from '#hub/access'
import { setupAudit } from '#hub/audit'
import { setupAuth } from '#hub/auth'
import { setupEmail } from '#hub/email'
import { getBackendError } from '#hub/errors'
import { INVITE_LINK_TTL, INVITE_LINK_USES, WORKSPACE_MEMBERS_MAX } from '#hub/constants'
import { OWN_RANKS } from '../../src/convex/core/roles'
import { formatAuthSecret } from '../../src/convex/core/secrets'
import { workspaceReads } from '../../src/convex/auth/workspace-functions'

// A workspace's invite link and the transfer of its ownership over the
// mounted component: a workspace has one link at a time, whose token is
// derived under the auth secret so only its hash is kept; it lets people in
// as members until it ends, is used up, is closed, or its maker no longer
// runs the workspace; whoever holds it may read where it leads; and it
// admits a new address while the app is closed, as an invitation by email
// does. A transfer makes one member the owner and leaves the last one an
// admin, in one transaction.

const SECRET = 'a-test-secret-that-is-long-enough-1234'
const NEXT_SECRET = 'the-secret-a-rotation-writes-9876543210abcd'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const audit = setupAudit(components as never)
const email = setupEmail(components as never)

/** What the hooks and billing's part of a transfer heard, one line each. */
const heard: string[] = []

/** An app whose workspaces run under `workspaces`, with its reads and its sign-up gate re-exported for the tests. */
function workspaceApp(workspaces: WorkspaceOptions = {}) {
  const auth = setupAuth(components as never, queryGeneric, {
    email,
    audit,
    workspaces,
    onMemberAdded: async (_ctx, { workspace, userId, role }) => void heard.push(`added ${workspace.name} ${userId} ${role}`),
    ownerChanged: async (_ctx, { entityId, from }) => void heard.push(`billed ${entityId} ${from}`),
  })
  const access = setupAccess(components as never, { phases: ['invite-only', 'public'], audit, workspaceInvitations: 2, workspaceLinks: workspaces.inviteLink !== false })
  const reads = workspaceReads(components as never, OWN_RANKS)
  const { getInviteLink, createInviteLink, revokeInviteLink, previewInviteLink, joinWorkspace, transferWorkspace } = auth
  return backendTest(defineSchema({}), {
    './_generated/api.js': () => Promise.resolve({}),
    './auth.js': () => Promise.resolve({ getInviteLink, createInviteLink, revokeInviteLink, previewInviteLink, joinWorkspace, transferWorkspace }),
    './audit.js': () => Promise.resolve(audit.api),
    './access.js': () => Promise.resolve({
      ...access.api,
      admission: queryGeneric({ args: { email: v.string(), code: v.string() }, handler: async (ctx, input) => access.gate.admission(ctx, input) }),
      redeem: mutationGeneric({ args: { email: v.string(), code: v.string(), ticket: v.string() }, handler: async (ctx, input) => access.gate.redeem(ctx, input as never) }),
    }),
    './reads.js': () => Promise.resolve({
      get: queryGeneric({ args: { id: v.string() }, handler: async (ctx, { id }) => reads.get(ctx, id) }),
      members: queryGeneric({ args: { id: v.string() }, handler: async (ctx, { id }) => reads.members(ctx, id) }),
      role: queryGeneric({ args: { id: v.string(), userId: v.string() }, handler: async (ctx, { id, userId }) => reads.role(ctx, id, userId) }),
      list: queryGeneric({ args: { userId: v.string() }, handler: async (ctx, { userId }) => reads.list(ctx, userId) }),
    }),
  })
}
const testApp = workspaceApp()
type App = ReturnType<typeof testApp>
type User = Awaited<ReturnType<typeof asUser>>

const getInviteLink = makeFunctionReference<'query', Record<string, never>, InviteLink | null>('auth:getInviteLink')
const createInviteLink = makeFunctionReference<'mutation', { expiresIn?: number, maxUses?: number }, InviteLink>('auth:createInviteLink')
const revokeInviteLink = makeFunctionReference<'mutation', Record<string, never>, null>('auth:revokeInviteLink')
const previewInviteLink = makeFunctionReference<'query', { token: string }, InviteLinkPreview | null>('auth:previewInviteLink')
const joinWorkspace = makeFunctionReference<'mutation', { token: string }, { workspaceId: string, joined: boolean }>('auth:joinWorkspace')
const transferWorkspace = makeFunctionReference<'mutation', { memberId: string }, null>('auth:transferWorkspace')
const admission = makeFunctionReference<'query', { email: string, code: string }, { phase: string, ticket: string | null, invite: string | null }>('access:admission')
const redeem = makeFunctionReference<'mutation', { email: string, code: string, ticket: string }, { ticket: string } | { refused: string }>('access:redeem')
const listWorkspaceActivity = makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: string | null } }, { page: Array<{ type: string, data: Record<string, unknown> }> } | null>('audit:listWorkspaceActivity')
const readMembers = makeFunctionReference<'query', { id: string }, Array<{ userId: string, role: string }>>('reads:members')

const adapter = components.backend.adapter as unknown as Record<'findOne', FunctionReference<'query'>> & Record<'create' | 'updateOne' | 'deleteOne', FunctionReference<'mutation'>>

let t: App

beforeEach(() => {
  vi.stubEnv('AUTH_SECRET', SECRET)
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T10:00:00Z') })
  heard.length = 0
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** A refusal's code and fields, flat, beside the sentence a person reads. */
async function refusalOf(call: Promise<unknown>) {
  try {
    await call
  }
  catch (error) {
    const refusal = getBackendError(error)
    return refusal && { code: refusal.code, ...refusal.data, message: refusal.message }
  }
  return null
}

/** A moment, to the second: two writes never share a millisecond here. */
const about = (at: number) => expect.toSatisfy((value: number) => Math.abs(value - at) < 1000)

/** The token of a link that lets people in. */
function tokenOf(link: InviteLink | null): string {
  if (link?.state !== 'active') throw new Error(`no link: ${JSON.stringify(link)}`)
  return link.token
}

const memberId = async (app: App, workspaceId: string, userId: string) =>
  (await app.query(adapter.findOne, { model: 'member', where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }] }) as { _id: string })._id
const updateRow = (app: App, model: string, id: string, update: Record<string, unknown>) => app.mutation(adapter.updateOne, { input: { model, where: [{ field: '_id', value: id }], update } })
const roles = async (app: App, workspaceId: string) => Object.fromEntries((await app.query(readMembers, { id: workspaceId })).map(({ userId, role }) => [userId, role]))

/** Acme, run by Grace, with Ada to be let in. */
async function acme(app: App = t) {
  const workspaceId = await seedWorkspace(app, { name: 'Acme' })
  const grace = await asUser(app, { email: 'grace@acme.dev', workspace: workspaceId, workspaceRole: 'owner' })
  const ada = await asUser(app, { email: 'Ada@Example.com' })
  return { workspaceId, grace, ada }
}

/** Another person in the workspace. */
const person = (app: App, workspaceId: string, role: string, address: string): Promise<User> => asUser(app, { email: address, workspace: workspaceId, workspaceRole: role })

describe('a workspace\'s invite link', () => {
  test('is none until a manager makes it, then the same one every time they read it', async () => {
    const { workspaceId, grace } = await acme()
    expect(await grace.query(getInviteLink, {})).toEqual({ state: 'none' })
    const link = await grace.mutation(createInviteLink, {})
    expect(link).toEqual({ state: 'active', token: expect.stringMatching(/^[0-9A-Z]{26}$/), uses: 0, maxUses: INVITE_LINK_USES, expiresAt: about(Date.now() + INVITE_LINK_TTL), createdBy: grace.userId })
    expect(await grace.query(getInviteLink, {})).toEqual(link)
    const admin = await person(t, workspaceId, 'admin', 'admin@acme.dev')
    expect(await admin.query(getInviteLink, {})).toEqual(link)
  })

  test('is never stored: the row keeps a hash of the token', async () => {
    const { workspaceId, grace } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    const row = await t.query(components.backend.workspaces.inviteLink as unknown as FunctionReference<'query'>, { workspaceId })
    expect(row).toMatchObject({ tokenHash: expect.any(String), uses: 0 })
    expect(JSON.stringify(row)).not.toContain(token)
  })

  test('is a manager\'s to make, read and close, in person and recently signed in', async () => {
    const { workspaceId, grace } = await acme()
    await grace.mutation(createInviteLink, {})
    const member = await person(t, workspaceId, 'member', 'member@acme.dev')
    expect(await member.query(getInviteLink, {})).toBeNull()
    expect(await t.query(getInviteLink, {})).toBeNull()
    for (const change of [createInviteLink, revokeInviteLink]) {
      expect(await refusalOf(member.mutation(change, {}))).toMatchObject({ code: 'forbidden', reason: 'permission' })
      expect(await refusalOf(t.mutation(change, {}))).toMatchObject({ code: 'unauthenticated' })
    }
    const stale = await asUser(t, { email: 'stale@acme.dev', workspace: workspaceId, workspaceRole: 'admin', signedInAt: Date.now() - HOUR })
    expect(await refusalOf(stale.mutation(createInviteLink, {}))).toMatchObject({ code: 'reauthentication_required' })
    // Closing it lets nobody in, so it waits on nothing.
    await stale.mutation(revokeInviteLink, {})
    expect(await grace.query(getInviteLink, {})).toEqual({ state: 'none' })
  })

  test('is not an administrator\'s to read or use as the person they are signed in as', async () => {
    const { workspaceId, grace } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    const visiting = await asUser(t, { email: 'owner@acme.dev', workspace: workspaceId, workspaceRole: 'owner', impersonatedBy: 'an-administrator' })
    expect(await visiting.query(getInviteLink, {})).toBeNull()
    const outsider = await asUser(t, { email: 'out@example.com', impersonatedBy: 'an-administrator' })
    expect(await refusalOf(outsider.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'forbidden' })
  })

  test('ends sooner or lets in fewer when its maker says so, never later or more than the app does', async () => {
    const { grace } = await acme()
    expect(await grace.mutation(createInviteLink, { expiresIn: DAY, maxUses: 3 })).toMatchObject({ maxUses: 3, expiresAt: about(Date.now() + DAY) })
    for (const expiresIn of [HOUR - 1, INVITE_LINK_TTL + 1, 0, -DAY]) expect(await refusalOf(grace.mutation(createInviteLink, { expiresIn })), String(expiresIn)).toMatchObject({ code: 'invalid_input', field: 'expiresIn' })
    for (const maxUses of [0, 1.5, INVITE_LINK_USES + 1]) expect(await refusalOf(grace.mutation(createInviteLink, { maxUses })), String(maxUses)).toMatchObject({ code: 'invalid_input', field: 'maxUses' })
  })

  test('takes the place of the one before it, made in the same moment too', async () => {
    const { grace, ada } = await acme()
    const first = tokenOf(await grace.mutation(createInviteLink, {}))
    const second = tokenOf(await grace.mutation(createInviteLink, {}))
    expect(second).not.toBe(first)
    expect(await ada.query(previewInviteLink, { token: first })).toBeNull()
    expect(await refusalOf(ada.mutation(joinWorkspace, { token: first }))).toMatchObject({ code: 'invalid_input', field: 'inviteLink' })
    expect((await ada.query(previewInviteLink, { token: second }))?.status).toBe('valid')
  })

  test('outlives a rotation of the secret while the former one is kept, and reads as none once it is not', async () => {
    const { grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    vi.stubEnv('AUTH_SECRET', formatAuthSecret([{ version: 2, value: NEXT_SECRET }, { version: 1, value: SECRET }]))
    expect(tokenOf(await grace.query(getInviteLink, {}))).toBe(token)
    expect((await ada.query(previewInviteLink, { token }))?.status).toBe('valid')
    vi.stubEnv('AUTH_SECRET', NEXT_SECRET)
    expect(await grace.query(getInviteLink, {})).toEqual({ state: 'none' })
    expect(await ada.query(previewInviteLink, { token })).toBeNull()
  })

  test('says it was made and closed on the workspace\'s activity, without its token', async () => {
    const { grace } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, { maxUses: 5 }))
    await grace.mutation(revokeInviteLink, {})
    // Nothing left to close.
    await grace.mutation(revokeInviteLink, {})
    const trail = (await grace.query(listWorkspaceActivity, { paginationOpts: { numItems: 20, cursor: null } }))!.page
    expect(trail.map(({ type }) => type)).toEqual(['workspace.invite_link_revoked', 'workspace.invite_link_created'])
    expect(trail[1]!.data).toEqual({ maxUses: 5 })
    expect(JSON.stringify(trail)).not.toContain(token)
  })
})

describe('where a link leads', () => {
  test('is the workspace\'s name and logo for whoever holds it, signed in or not', async () => {
    const { workspaceId, grace, ada } = await acme()
    await updateRow(t, 'organization', workspaceId, { logo: 'https://acme.dev/logo.svg' })
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    const workspace = { id: workspaceId, name: 'Acme', logo: 'https://acme.dev/logo.svg' }
    expect(await t.query(previewInviteLink, { token })).toEqual({ status: 'valid', workspace, member: false })
    expect(await ada.query(previewInviteLink, { token })).toEqual({ status: 'valid', workspace, member: false })
    expect(await grace.query(previewInviteLink, { token })).toEqual({ status: 'valid', workspace, member: true })
  })

  test('is nothing for a token no link has', async () => {
    const { grace } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    for (const other of ['', 'nonsense', `${token}0`, token.slice(1), 'A'.repeat(5000)]) expect(await t.query(previewInviteLink, { token: other }), other.slice(0, 30)).toBeNull()
  })

  test('says when it ended, and when it let in everyone it could', async () => {
    const { grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, { expiresIn: DAY, maxUses: 1 }))
    await ada.mutation(joinWorkspace, { token })
    const [grown, late] = [await asUser(t, { email: 'grown@example.com' }), await asUser(t, { email: 'late@example.com' })]
    expect((await grown.query(previewInviteLink, { token }))?.status).toBe('used-up')
    expect(await refusalOf(grown.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'invalid_input', field: 'inviteLink', reason: 'link_used_up' })
    expect(await grace.query(getInviteLink, {})).toMatchObject({ state: 'used-up', uses: 1, maxUses: 1 })
    vi.setSystemTime(Date.now() + DAY + 1000)
    expect((await late.query(previewInviteLink, { token }))?.status).toBe('expired')
    expect(await refusalOf(late.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'invalid_input', field: 'inviteLink', reason: 'link_expired' })
  })
})

describe('joining through a link', () => {
  test('makes the person a member, spends one use, and tells the hook and the trail', async () => {
    const { workspaceId, grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    expect(await ada.mutation(joinWorkspace, { token })).toEqual({ workspaceId, joined: true })
    expect(await roles(t, workspaceId)).toEqual({ [grace.userId]: 'owner', [ada.userId]: 'member' })
    expect(await grace.query(getInviteLink, {})).toMatchObject({ state: 'active', uses: 1 })
    expect(heard).toEqual([`added Acme ${ada.userId} member`])
    const [joined] = (await grace.query(listWorkspaceActivity, { paginationOpts: { numItems: 20, cursor: null } }))!.page
    expect(joined).toMatchObject({ type: 'workspace.invitation_accepted', data: { role: 'member', via: 'link' } })
    // A second click spends nothing and tells nobody.
    expect(await ada.mutation(joinWorkspace, { token })).toEqual({ workspaceId, joined: false })
    expect(await grace.query(getInviteLink, {})).toMatchObject({ uses: 1 })
    expect(heard).toHaveLength(1)
  })

  test('asks for a signed-in person, and a token that opens something', async () => {
    const { grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    expect(await refusalOf(t.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'unauthenticated' })
    const refused = await refusalOf(ada.mutation(joinWorkspace, { token: 'nonsense' }))
    expect(refused).toMatchObject({ code: 'invalid_input', field: 'inviteLink' })
    expect(refused).not.toHaveProperty('reason')
  })

  test.each([
    ['left', async (app: App, workspaceId: string, grace: User) => app.mutation(adapter.deleteOne, { input: { model: 'member', where: [{ field: '_id', value: await memberId(app, workspaceId, grace.userId) }] } })],
    ['became a member', async (app: App, workspaceId: string, grace: User) => updateRow(app, 'member', await memberId(app, workspaceId, grace.userId), { role: 'member' })],
    ['was banned', async (app: App, _workspaceId: string, grace: User) => updateRow(app, 'user', grace.userId, { banned: true })],
  ])('is over once whoever made the link %s', async (_what, change) => {
    const { workspaceId, grace, ada } = await acme()
    const other = await person(t, workspaceId, 'owner', 'other@acme.dev')
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    await change(t, workspaceId, grace)
    expect(await ada.query(previewInviteLink, { token })).toBeNull()
    expect(await refusalOf(ada.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'invalid_input', field: 'inviteLink' })
    expect(await other.query(getInviteLink, {})).toEqual({ state: 'none' })
  })

  test('is refused by the app\'s own rule, in its words, before a use is spent', async () => {
    const canInvite = vi.fn<NonNullable<WorkspaceOptions['canInvite']>>(async (_ctx, { email }) => email.endsWith('@acme.dev') || { allowed: false, message: 'Ask for an @acme.dev address.' })
    const app = workspaceApp({ canInvite })()
    const { workspaceId, grace, ada } = await acme(app)
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    expect(await refusalOf(ada.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'forbidden', reason: 'join_refused', message: 'Ask for an @acme.dev address.' })
    expect(canInvite).toHaveBeenLastCalledWith(expect.anything(), { via: 'link', email: 'ada@example.com', role: 'member', workspaceId, inviterId: grace.userId })
    expect(await grace.query(getInviteLink, {})).toMatchObject({ uses: 0 })
    const linus = await asUser(app, { email: 'linus@acme.dev' })
    expect(await linus.mutation(joinWorkspace, { token })).toEqual({ workspaceId, joined: true })
  })

  test('is refused once the workspace has the most members one takes', async () => {
    const { workspaceId, grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    for (let seeded = 1; seeded < WORKSPACE_MEMBERS_MAX; seeded++) {
      await t.mutation(adapter.create, { input: { model: 'member', data: { organizationId: workspaceId, userId: `someone-${seeded}`, role: 'member', createdAt: 0 } } })
    }
    expect(await refusalOf(ada.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'forbidden', reason: 'workspace_full' })
    expect(await grace.query(getInviteLink, {})).toMatchObject({ uses: 0 })
  })
})

describe('an app\'s own limits on links', () => {
  test('hold for each link made', async () => {
    const app = workspaceApp({ inviteLink: { expiresIn: 2 * DAY, maxUses: 10 } })()
    const { grace } = await acme(app)
    expect(await grace.mutation(createInviteLink, {})).toMatchObject({ maxUses: 10, expiresAt: about(Date.now() + 2 * DAY) })
    expect(await refusalOf(grace.mutation(createInviteLink, { maxUses: 11 }))).toMatchObject({ field: 'maxUses' })
  })

  test('turn them off, those made before too', async () => {
    const { workspaceId, grace, ada } = await acme()
    const token = tokenOf(await grace.mutation(createInviteLink, {}))
    const row = await t.query(components.backend.workspaces.inviteLink as unknown as FunctionReference<'query'>, { workspaceId })
    expect((await ada.query(previewInviteLink, { token }))?.status).toBe('valid')
    const off = workspaceApp({ inviteLink: false })()
    const there = await acme(off)
    const { status: _status, uses: _uses, ...kept } = row as Record<string, unknown>
    await off.mutation(components.backend.workspaces.replaceInviteLink as unknown as FunctionReference<'mutation'>, { ...kept, workspaceId: there.workspaceId, createdBy: there.grace.userId })
    expect(await there.grace.query(getInviteLink, {})).toEqual({ state: 'off' })
    expect(await refusalOf(there.grace.mutation(createInviteLink, {}))).toMatchObject({ code: 'forbidden', reason: 'invite_links_off' })
    expect(await there.ada.query(previewInviteLink, { token })).toBeNull()
    expect(await refusalOf(there.ada.mutation(joinWorkspace, { token }))).toMatchObject({ code: 'invalid_input', field: 'inviteLink' })
    expect(await off.query(admission, { email: 'new@example.com', code: token })).toMatchObject({ ticket: null, invite: 'unknown' })
  })

  test('are checked when the app starts', () => {
    const refused = (inviteLink: unknown) => () => workspaceApp({ inviteLink } as never)
    expect(refused({ expiresIn: 7 })).toThrow('an hour at least, not 7')
    expect(refused({ maxUses: 0 })).toThrow('from 1 to 1000, not 0')
    expect(refused({ uses: 3 })).toThrow('not `uses`')
    expect(refused(true)).toThrow('`false`, or an object')
  })
})

describe('a link while the app is closed', () => {
  test('admits a new address as an invitation by email does, counted with those', async () => {
    const { grace } = await acme()
    const code = tokenOf(await grace.mutation(createInviteLink, {}))
    expect(await t.query(admission, { email: 'one@example.com', code })).toEqual({ phase: 'invite-only', ticket: 'workspace-invitation', invite: 'valid' })
    expect(await t.mutation(redeem, { email: 'one@example.com', code, ticket: 'workspace-invitation' })).toMatchObject({ ticket: 'workspace-invitation' })
    // Signing up is not joining: that spends the use.
    expect(await grace.query(getInviteLink, {})).toMatchObject({ uses: 0 })
    await t.mutation(redeem, { email: 'two@example.com', code, ticket: 'workspace-invitation' })
    // The app lets one account's workspace invitations admit two.
    expect(await t.query(admission, { email: 'three@example.com', code })).toMatchObject({ ticket: null, invite: 'used-up' })
    expect(await t.mutation(redeem, { email: 'three@example.com', code, ticket: 'workspace-invitation' })).toEqual({ refused: 'used-up' })
  })

  test('admits nobody once it is closed or ended', async () => {
    const { grace } = await acme()
    const code = tokenOf(await grace.mutation(createInviteLink, { expiresIn: DAY }))
    vi.setSystemTime(Date.now() + DAY + 1000)
    expect(await t.query(admission, { email: 'one@example.com', code })).toMatchObject({ ticket: null, invite: 'expired' })
    await grace.mutation(revokeInviteLink, {})
    expect(await t.query(admission, { email: 'one@example.com', code })).toMatchObject({ ticket: null, invite: 'unknown' })
  })
})

describe('handing a workspace over', () => {
  test('makes the member its owner and leaves the last one an admin, and tells billing and the trail', async () => {
    const { workspaceId, grace } = await acme()
    const linus = await person(t, workspaceId, 'member', 'linus@acme.dev')
    await grace.mutation(transferWorkspace, { memberId: await memberId(t, workspaceId, linus.userId) })
    expect(await roles(t, workspaceId)).toEqual({ [grace.userId]: 'admin', [linus.userId]: 'owner' })
    expect(heard).toEqual([`billed ${workspaceId} ${grace.userId}`])
    const [handed] = (await linus.query(listWorkspaceActivity, { paginationOpts: { numItems: 20, cursor: null } }))!.page
    expect(handed).toMatchObject({ type: 'workspace.transferred', subject: { id: linus.userId } })
    // Not theirs to hand over again, on a token that still says owner.
    expect(await refusalOf(grace.mutation(transferWorkspace, { memberId: await memberId(t, workspaceId, linus.userId) }))).toMatchObject({ code: 'forbidden', reason: 'permission' })
  })

  test('keeps the link of the owner who stays on as an admin', async () => {
    const { workspaceId, grace } = await acme()
    const linus = await person(t, workspaceId, 'admin', 'linus@acme.dev')
    const link = await grace.mutation(createInviteLink, {})
    await grace.mutation(transferWorkspace, { memberId: await memberId(t, workspaceId, linus.userId) })
    expect(await linus.query(getInviteLink, {})).toEqual(link)
  })

  test('is an owner\'s alone, recently signed in, to another member who can sign in', async () => {
    const { workspaceId, grace, ada } = await acme()
    const linus = await person(t, workspaceId, 'admin', 'linus@acme.dev')
    const [own, his] = [await memberId(t, workspaceId, grace.userId), await memberId(t, workspaceId, linus.userId)]
    expect(await refusalOf(linus.mutation(transferWorkspace, { memberId: his }))).toMatchObject({ code: 'forbidden', reason: 'permission' })
    const stale = await asUser(t, { email: 'stale@acme.dev', workspace: workspaceId, workspaceRole: 'owner', signedInAt: Date.now() - HOUR })
    expect(await refusalOf(stale.mutation(transferWorkspace, { memberId: his }))).toMatchObject({ code: 'reauthentication_required' })
    const elsewhere = await memberId(t, ada.workspaceId!, ada.userId)
    for (const id of [own, elsewhere, linus.userId, 'nobody']) expect(await refusalOf(grace.mutation(transferWorkspace, { memberId: id })), id).toMatchObject({ code: 'invalid_input', field: 'memberId' })
    await updateRow(t, 'user', linus.userId, { banned: true })
    expect(await refusalOf(grace.mutation(transferWorkspace, { memberId: his }))).toMatchObject({ code: 'invalid_input', field: 'memberId' })
    expect(await roles(t, workspaceId)).toMatchObject({ [grace.userId]: 'owner', [linus.userId]: 'admin' })
    expect(heard).toEqual([])
  })
})

describe('backend.workspaces', () => {
  test('reads a workspace, its people, a role, and the workspaces of an account', async () => {
    const { workspaceId, grace, ada } = await acme()
    await grace.mutation(createInviteLink, {}).then(link => ada.mutation(joinWorkspace, { token: tokenOf(link) }))
    const read = <T>(name: string, args: Record<string, unknown>) => t.query(makeFunctionReference<'query', Record<string, unknown>, T>(`reads:${name}`), args)
    expect(await read('get', { id: workspaceId })).toEqual({ id: workspaceId, name: 'Acme', slug: expect.any(String), logo: null, createdAt: expect.any(Number) })
    expect(await read('get', { id: 'nothing' })).toBeNull()
    expect(await read('members', { id: workspaceId })).toEqual([
      { id: await memberId(t, workspaceId, grace.userId), userId: grace.userId, role: 'owner', joinedAt: expect.any(Number), name: 'grace', email: 'grace@acme.dev', image: null },
      expect.objectContaining({ userId: ada.userId, role: 'member' }),
    ])
    expect(await read('role', { id: workspaceId, userId: ada.userId })).toBe('member')
    expect(await read('role', { id: ada.workspaceId!, userId: grace.userId })).toBeNull()
    expect(await read<Array<{ id: string, role: string }>>('list', { userId: ada.userId })).toEqual([
      expect.objectContaining({ id: ada.workspaceId, role: 'owner' }),
      expect.objectContaining({ id: workspaceId, name: 'Acme', role: 'member' }),
    ])
  })
})
