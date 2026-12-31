import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { v } from 'convex/values'
import { backendError } from '../core/errors.js'
import { activeWorkspaceId, callerId, type PackagedBuilders } from '../core/packaged.js'
import { checkPermissions, type Permissions } from '../core/permissions.js'
import { type AdapterFindOne, createAccessReads } from '../core/policy.js'
import { BUILT_IN_ROLES, isBuiltInRole, permissionsHeld, type RolePermission, rolesOf } from '../core/roles.js'
import { authRefusal } from './refusals.js'
import { type AuthHookCtx, requestSession } from './request-session.js'
import type { AuthRuntime } from './runtime.js'
import type { AuthSetupComponents } from './types.js'
import { vWorkspaceRoles } from './validators.js'

// The roles a workspace makes of its own, beside the built-in owner, admin
// and member: the functions its settings page calls, and the one rule every
// way of giving a role is held to. The rows are the component's
// (components/backend/roles.ts).
//
// The rule: nobody gives, changes or takes away more than they hold. Someone
// who may only manage members can't make themselves, or a friend, an admin.

/** The most roles a workspace makes unless `auth.workspaces.customRoles` says otherwise. */
const CUSTOM_ROLES = 20
/** The most `auth.workspaces.customRoles` may say: a person reads the list. */
export const CUSTOM_ROLES_MAX = 100
/** The longest name of a role. */
const NAME_MAX = 40

/** A role a workspace made. */
export interface WorkspaceRole {
  /** What a membership holds, and `updateMemberRole` takes. It never changes. */
  id: string
  name: string
  permissions: string[]
  /** How many members have it, and how many open invitations give it. */
  members: number
  invitations: number
}

/** The roles of a workspace, for the page that makes them and the one that gives them. */
export interface WorkspaceRoles {
  /** The ones the workspace made, the first made first. */
  roles: WorkspaceRole[]
  /** Everything a role may hold, in the order a page lists it, each with the lowest built-in role that has it. */
  permissions: RolePermission[]
  /** The roles the caller may give a member or take away, the built-in ones first: nobody gives more than they hold. None for one who doesn't manage the members, and never `owner`, which comes with handing the workspace over. */
  assignable: string[]
  /** How many roles the workspace may make; `0` in an app that turned them off. */
  max: number
}

type Refused<Reason extends string> = { refused: Reason }

/** The component's functions, as the auth domain calls them. */
interface RoleRefs {
  list: FunctionReference<'query', 'internal', { workspaceId: string }, WorkspaceRole[]>
  create: FunctionReference<'mutation', 'internal', { workspaceId: string, name: string, permissions: string[], max: number }, { id: string } | Refused<'name_taken' | 'full'>>
  update: FunctionReference<'mutation', 'internal', { workspaceId: string, id: string, name: string, permissions: string[] }, null | Refused<'unknown' | 'name_taken'>>
  remove: FunctionReference<'mutation', 'internal', { workspaceId: string, id: string }, null | Refused<'unknown' | 'in_use'>>
}

/** The component's reads and writes of the roles workspaces made. */
export const roleRefs = (components: Pick<AuthSetupComponents, 'backend'>): RoleRefs => (components.backend as unknown as { roles: RoleRefs }).roles
const readsOf = (components: AuthSetupComponents) => createAccessReads((components.backend as unknown as { adapter: { findOne: AdapterFindOne } }).adapter.findOne)

/** What the role functions are built from. */
export interface RoleOptions {
  /** The app's permissions, checked; an auth instance of its own knows the package's alone. */
  permissions?: Permissions
  /** Whether a workspace pays here, so a role may include its billing. */
  billing?: boolean
  /** Whether a workspace has API keys here, so a role may include making them. */
  apiKeys?: boolean
  /** Whether a workspace has webhooks here, so a role may include managing them. */
  webhooks?: boolean
}

/** Refuse a role that gives something its giver doesn't hold. */
function assertWithin(held: readonly string[], given: readonly string[], what: string): void {
  const beyond = given.filter(permission => !held.includes(permission))
  if (beyond.length > 0) throw backendError('forbidden', { reason: 'beyond_own_role' }, `[nuxt-backend] ${what}: you can't give or take away what your own role doesn't hold: ${beyond.join(', ')}.`)
}

/** The refusals of the component's writes, as a page words them. */
const REFUSALS = {
  unknown: { field: 'id' },
  name_taken: { field: 'name', reason: 'role_name_taken' },
  full: { field: 'name', reason: 'too_many_roles' },
  in_use: { field: 'id', reason: 'role_in_use' },
} as const

const refusal = (reason: keyof typeof REFUSALS, what: string) => backendError('invalid_input', REFUSALS[reason], `[nuxt-backend] ${what}: ${reason}.`)

/** The packaged functions of the roles a workspace makes. */
export function workspaceRoleFunctions({ components, fn, max = CUSTOM_ROLES, permissions = checkPermissions(), billing = false, apiKeys = false, webhooks = false, record }: RoleOptions & {
  components: AuthSetupComponents
  fn: PackagedBuilders
  max?: number
  record: NonNullable<AuthRuntime['audit']>['recordBackendEvent']
}) {
  const refs = roleRefs(components)
  const reads = readsOf(components)
  // What the app has turned off is nothing to give.
  const offered: Record<string, boolean> = { 'billing:manage': billing, 'api-keys:manage': apiKeys, 'webhooks:manage': webhooks }
  const grantable = permissions.grantable.filter(({ name }) => offered[name] ?? true)
  const isGrantable = (permission: string) => grantable.some(({ name }) => name === permission)

  /** The name and the permissions as they are stored, or the refusal. */
  const checked = (name: string, given: readonly string[], what: string): { name: string, permissions: string[] } => {
    const trimmed = name.trim().replace(/\s+/g, ' ')
    if (!trimmed || trimmed.length > NAME_MAX) throw backendError('invalid_input', { field: 'name', reason: 'role_name' }, `[nuxt-backend] ${what}: a role's name is 1 to ${NAME_MAX} characters.`)
    if ((BUILT_IN_ROLES as readonly string[]).includes(trimmed.toLowerCase())) throw refusal('name_taken', what)
    const unknown = given.find(permission => !isGrantable(permission))
    if (unknown !== undefined) throw backendError('invalid_input', { field: 'permissions' }, `[nuxt-backend] ${what}: ${JSON.stringify(unknown)} is nothing a role can hold here.`)
    // In the declared order, each once.
    return { name: trimmed, permissions: grantable.flatMap(({ name }) => given.includes(name) ? [name] : []) }
  }

  /** The active workspace, and what the caller holds there. */
  const callerHeld = async (ctx: Parameters<typeof callerId>[0] & Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>): Promise<{ workspaceId: string, held: string[] }> => {
    const workspaceId = await activeWorkspaceId(ctx)
    const role = await reads.memberRole(ctx as never, await callerId(ctx), workspaceId) ?? ''
    return { workspaceId, held: await reads.held(ctx as never, { workspaceId, role }, permissions.ranks) }
  }

  // Any member reads the roles, as they read who has which.
  const listWorkspaceRoles = fn.query('listWorkspaceRoles', {
    policy: { access: 'member' },
    args: {},
    returns: v.union(vWorkspaceRoles, v.null()),
    handler: async (ctx): Promise<WorkspaceRoles> => {
      const { workspaceId, held } = await callerHeld(ctx)
      // A permission the app has no more, or turned off, is neither shown nor saved again.
      const roles = (await ctx.runQuery(refs.list, { workspaceId })).map(role => ({ ...role, permissions: role.permissions.filter(isGrantable) }))
      const given = new Map([
        ...BUILT_IN_ROLES.map(role => [role, permissionsHeld(role, new Set(), permissions.ranks)] as const),
        ...roles.map(role => [role.id, permissionsHeld('', new Set(role.permissions), permissions.ranks)] as const),
      ])
      // Everyone has what a plain member has: it is never more than the giver's own.
      const assignable = [...given].filter(([role, holds]) => role !== 'owner' && (role === 'member' || holds.every(permission => held.includes(permission)))).map(([role]) => role)
      return { roles, permissions: [...grantable], assignable: held.includes('members:manage') ? assignable : [], max }
    },
  })

  // Making a role gives nobody anything yet; what it holds is still held to
  // the caller's own rights, so giving it later needs no second look.
  const createWorkspaceRole = fn.mutation('createWorkspaceRole', {
    policy: { access: 'member', permission: 'roles:manage', recentSignIn: true },
    args: { name: v.string(), permissions: v.array(v.string()) },
    returns: v.object({ id: v.string() }),
    handler: async (ctx, asked) => {
      const what = 'createWorkspaceRole'
      const role = checked(asked.name, asked.permissions, what)
      const { workspaceId, held } = await callerHeld(ctx)
      assertWithin(held, role.permissions, what)
      const made = await ctx.runMutation(refs.create, { workspaceId, ...role, max })
      if ('refused' in made) throw refusal(made.refused, what)
      await record(ctx as never, { type: 'workspace.role_created', entityId: workspaceId, targetId: made.id, data: { role: role.name, permissions: role.permissions } })
      return made
    },
  })

  // A change reaches everyone who has the role at once. Only what changes is
  // held to the caller's rights: they may rename a role that holds more.
  const updateWorkspaceRole = fn.mutation('updateWorkspaceRole', {
    policy: { access: 'member', permission: 'roles:manage', recentSignIn: true },
    args: { id: v.string(), name: v.string(), permissions: v.array(v.string()) },
    returns: v.null(),
    handler: async (ctx, { id, ...asked }) => {
      const what = 'updateWorkspaceRole'
      const role = checked(asked.name, asked.permissions, what)
      const { workspaceId, held } = await callerHeld(ctx)
      const before = await reads.workspaceRole(ctx as never, workspaceId, id)
      if (!before) throw refusal('unknown', what)
      const had = before.permissions.filter(isGrantable)
      assertWithin(held, [...had.filter(permission => !role.permissions.includes(permission)), ...role.permissions.filter(permission => !had.includes(permission))], what)
      const refused = await ctx.runMutation(refs.update, { workspaceId, id, ...role })
      if (refused) throw refusal(refused.refused, what)
      await record(ctx as never, { type: 'workspace.role_updated', entityId: workspaceId, targetId: id, data: { role: role.name, permissions: role.permissions } })
      return null
    },
  })

  // Only a role nobody has goes: its members are given another one first, so
  // none is left holding nothing without anyone having chosen it.
  const deleteWorkspaceRole = fn.mutation('deleteWorkspaceRole', {
    policy: { access: 'member', permission: 'roles:manage', sensitive: true },
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const workspaceId = await activeWorkspaceId(ctx)
      const name = (await reads.workspaceRole(ctx as never, workspaceId, id))?.name
      const refused = await ctx.runMutation(refs.remove, { workspaceId, id })
      if (refused || name === undefined) throw refusal(refused?.refused ?? 'unknown', 'deleteWorkspaceRole')
      await record(ctx as never, { type: 'workspace.role_deleted', entityId: workspaceId, targetId: id, data: { role: name } })
      return null
    },
  })

  return { listWorkspaceRoles, createWorkspaceRole, updateWorkspaceRole, deleteWorkspaceRole }
}

/** What each role a membership or an invitation names holds, and its name: what the auth routes ask. */
export interface RoleReads {
  /** Everything a role holds in a workspace. */
  held: (ctx: unknown, membership: { workspaceId: string, role: string }) => Promise<string[]>
  /** What people call a role: the name of one the workspace made; `null` for a built-in one, and for one since deleted. */
  nameOf: (ctx: unknown, membership: { workspaceId: string, role: string }) => Promise<string | null>
}

/** The reads the auth routes check a role with. */
export function roleReads(components: AuthSetupComponents, permissions: Permissions = checkPermissions()): RoleReads {
  const reads = readsOf(components)
  return {
    held: (ctx, membership) => reads.held(ctx as never, membership, permissions.ranks, true),
    nameOf: async (ctx, { workspaceId, role }) => {
      const made = rolesOf(role).find(name => !isBuiltInRole(name))
      return made ? (await reads.workspaceRole(ctx as never, workspaceId, made))?.name ?? null : null
    },
  }
}

/**
 * Say what the role an invitation gives is called (`roleName`), on the
 * route the person invited reads it by: they are no member yet, and could
 * read the workspace's roles nowhere else.
 */
export async function nameInvitedRole<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: AuthHookCtx): Promise<void> {
  const { roleReads: roles, ctx: convex } = runtime ?? {}
  if (!roles || !convex || ctx.path !== '/organization/get-invitation') return
  const context = ctx.context as { returned?: unknown }
  if (!context.returned || typeof context.returned !== 'object' || context.returned instanceof Error) return
  const invitation = context.returned as { organizationId?: string, role?: string | null }
  context.returned = { ...invitation, roleName: invitation.organizationId && invitation.role ? await roles.nameOf(convex, { workspaceId: invitation.organizationId, role: invitation.role }) : null }
}

/** A role as a route's body carries it: one name, or a list of them. */
const rolesIn = (role: unknown): string[] => [role].flat().flatMap(name => typeof name === 'string' ? rolesOf(name) : [])

/**
 * Hold inviting, changing a role and taking a member out to the rule above,
 * before the plugin's route runs: the plugin asks only whether the caller
 * may manage members, so without this one who may do nothing else could
 * make an admin. The role given and the one taken away must both be within
 * the caller's own. A plain member's is what everyone has, so it is within
 * anyone's. One person has one role: a list of several is refused.
 *
 * A caller who is no member, and a member the route won't find, are the
 * route's to refuse.
 */
export async function assertGivesOwnRights(roles: RoleReads, ctx: unknown, request: AuthHookCtx): Promise<void> {
  const body = (request.body ?? {}) as { organizationId?: unknown, role?: unknown, memberId?: unknown, memberIdOrEmail?: unknown, email?: unknown, resend?: unknown }
  const session = await requestSession(request, { lenient: true })
  const workspaceId = body.organizationId || (session?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId
  if (!session || typeof workspaceId !== 'string') return
  const given = rolesIn(body.role)
  if (given.length > 1) throw authRefusal('invalid_input', { field: 'role' })
  const { adapter } = request.context
  const membership = (where: Array<{ field: string, value: string }>) => adapter.findOne<{ role: string, organizationId: string }>({ model: 'member', where })
  const caller = await membership([{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: session.user.id }])
  if (!caller) return
  const touched = new Set([...given, ...await rolesTouched(adapter, workspaceId, body)])
  touched.delete('member')
  if (touched.size === 0) return
  const held = await roles.held(ctx, { workspaceId, role: caller.role })
  for (const role of touched) {
    const beyond = (await roles.held(ctx, { workspaceId, role })).filter(permission => !held.includes(permission))
    if (beyond.length > 0) throw authRefusal('forbidden', { reason: 'beyond_own_role' })
  }
}

type RequestAdapter = AuthHookCtx['context']['adapter']

/** The roles a request changes or sends again, beside the one it names: the member's own, or the open invitation's. */
async function rolesTouched(adapter: RequestAdapter, workspaceId: string, body: { memberId?: unknown, memberIdOrEmail?: unknown, email?: unknown, resend?: unknown }): Promise<string[]> {
  if (body.resend === true && typeof body.email === 'string') {
    const open = await adapter.findMany<{ role?: string | null }>({ model: 'invitation', where: [{ field: 'email', value: body.email.toLowerCase() }, { field: 'organizationId', value: workspaceId }, { field: 'status', value: 'pending' }] })
    return open.flatMap(({ role }) => rolesOf(role ?? ''))
  }
  const target = body.memberId ?? body.memberIdOrEmail
  if (typeof target !== 'string' || !target) return []
  const userId = target.includes('@') ? (await adapter.findOne<{ id: string }>({ model: 'user', where: [{ field: 'email', value: target.toLowerCase() }] }))?.id : undefined
  if (target.includes('@') && !userId) return []
  const member = await adapter.findOne<{ role: string, organizationId: string }>({ model: 'member', where: userId ? [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }] : [{ field: 'id', value: target }] })
  return member?.organizationId === workspaceId ? rolesOf(member.role) : []
}
