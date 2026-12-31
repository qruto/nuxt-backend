import { v } from 'convex/values'
import type { vMadeRole } from '../../auth/validators.js'
import { isBuiltInRole, type OwnPermission, OWN_PERMISSIONS, pluginStatements, ranksAtLeast, rolesOf } from '../../core/roles.js'
import type { Doc } from './_generated/dataModel.js'
import { mutation, query, type QueryCtx } from './_generated/server.js'

/**
 * The roles a workspace makes beside the built-in `owner`, `admin` and
 * `member`: a name and a list of permissions. A membership or an invitation
 * holds a role by its id, which never changes, so renaming one or changing
 * what it holds reaches everyone who has it at once.
 *
 * Reachable only through the app, whose functions check the caller, and
 * that nobody gives more than they hold, first
 * (`src/convex/auth/workspace-roles.ts`).
 */

/** The most members or invitations of one role a read counts. */
const HOLDERS_READ = 1000

const roleById = (ctx: QueryCtx, workspaceId: string, role: string) =>
  ctx.db.query('organizationRole').withIndex('organizationId_role', q => q.eq('organizationId', workspaceId).eq('role', role)).first()

const rolesIn = (ctx: QueryCtx, workspaceId: string) =>
  ctx.db.query('organizationRole').withIndex('organizationId_role', q => q.eq('organizationId', workspaceId)).collect()

/** The members with exactly this role: each has one, which the routes that give one see to. */
const membersWith = (ctx: QueryCtx, workspaceId: string, role: string, most = HOLDERS_READ) =>
  ctx.db.query('member').withIndex('organizationId_role', q => q.eq('organizationId', workspaceId).eq('role', role)).take(most)

/** The role a workspace made that a membership or an invitation holds; `null` for a built-in one, and for one since deleted. */
export async function madeRole(ctx: QueryCtx, workspaceId: string, held: string): Promise<Doc<'organizationRole'> | null> {
  const id = rolesOf(held).find(name => !isBuiltInRole(name))
  return id === undefined ? null : roleById(ctx, workspaceId, id)
}

/** {@link madeRole}, as the app reads it beside the role's id. */
export async function madeOf(ctx: QueryCtx, workspaceId: string, held: string): Promise<typeof vMadeRole.type> {
  const made = await madeRole(ctx, workspaceId, held)
  return made && { name: made.name, permissions: made.permissions }
}

/** Whether a membership may do one of the package's own things: by its built-in role, or by one its workspace made. */
export async function memberHolds(ctx: QueryCtx, { organizationId, role }: Pick<Doc<'member'>, 'organizationId' | 'role'>, permission: OwnPermission): Promise<boolean> {
  for (const name of rolesOf(role)) {
    if (ranksAtLeast(name, OWN_PERMISSIONS[permission])) return true
    if ((await roleById(ctx, organizationId, name))?.permissions.includes(permission)) return true
  }
  return false
}

/**
 * The accounts that may do one of the package's own things in a workspace,
 * up to `most`: its owners, then its admins, then whoever has a role that
 * holds it. Each role's own range of the member index, so the read stays
 * the same size however many members the workspace has, and a plain member
 * joining never conflicts with it.
 */
export async function holdersOf(ctx: QueryCtx, workspaceId: string, permission: OwnPermission, most: number): Promise<string[]> {
  const built = ['owner', 'admin', 'member'].filter(role => ranksAtLeast(role, OWN_PERMISSIONS[permission]))
  const made = (await rolesIn(ctx, workspaceId)).filter(role => role.permissions.includes(permission)).map(({ role }) => role)
  const holders = new Set<string>()
  for (const role of [...built, ...made]) {
    if (holders.size >= most) break
    for (const { userId } of await membersWith(ctx, workspaceId, role, most)) holders.add(userId)
  }
  return [...holders].slice(0, most)
}

/** The accounts that may do one of the package's own things in a workspace, {@link holdersOf} for the app. */
export const holders = query({
  args: { workspaceId: v.string(), permission: v.string(), most: v.number() },
  returns: v.array(v.string()),
  handler: (ctx, { workspaceId, permission, most }) => holdersOf(ctx, workspaceId, permission as OwnPermission, most),
})

/** The roles a workspace made, the first made first, each with how many members and open invitations have it. */
export const list = query({
  args: { workspaceId: v.string() },
  returns: v.array(v.object({ id: v.string(), name: v.string(), permissions: v.array(v.string()), members: v.number(), invitations: v.number() })),
  handler: async (ctx, { workspaceId }) => {
    const roles = await rolesIn(ctx, workspaceId)
    if (roles.length === 0) return []
    const invited = await openInvitations(ctx, workspaceId)
    return Promise.all(roles.sort((a, b) => a._creationTime - b._creationTime).map(async ({ role, name, permissions }) => (
      { id: role, name, permissions, members: (await membersWith(ctx, workspaceId, role)).length, invitations: invited.filter(given => given === role).length }
    )))
  },
})

/** The role each invitation still waiting for its answer gives. */
async function openInvitations(ctx: QueryCtx, workspaceId: string): Promise<string[]> {
  const now = Date.now()
  const rows = await ctx.db.query('invitation').withIndex('organizationId_status', q => q.eq('organizationId', workspaceId).eq('status', 'pending')).order('desc').take(HOLDERS_READ)
  return rows.filter(row => row.expiresAt > now).map(row => row.role ?? '')
}

/** Whether another role of the workspace reads the same, whatever its case. */
const isNameTaken = (roles: Array<Doc<'organizationRole'>>, name: string, except?: string): boolean =>
  roles.some(role => role.role !== except && role.name.toLowerCase() === name.toLowerCase())

/** Make a role. `refused`: another has its name, or the workspace has the most it may. */
export const create = mutation({
  args: { workspaceId: v.string(), name: v.string(), permissions: v.array(v.string()), max: v.number() },
  returns: v.union(v.object({ id: v.string() }), v.object({ refused: v.union(v.literal('name_taken'), v.literal('full')) })),
  handler: async (ctx, { workspaceId, name, permissions, max }) => {
    const roles = await rolesIn(ctx, workspaceId)
    if (roles.length >= max) return { refused: 'full' as const }
    if (isNameTaken(roles, name)) return { refused: 'name_taken' as const }
    const role = `role-${Array.from(crypto.getRandomValues(new Uint8Array(10)), byte => byte.toString(16).padStart(2, '0')).join('')}`
    await ctx.db.insert('organizationRole', { organizationId: workspaceId, role, name, permissions, permission: pluginStatements(permissions), createdAt: Date.now() })
    return { id: role }
  },
})

/** Rename a role or change what it holds, for everyone who has it. `refused`: the workspace has no such role, or another has the name. */
export const update = mutation({
  args: { workspaceId: v.string(), id: v.string(), name: v.string(), permissions: v.array(v.string()) },
  returns: v.union(v.null(), v.object({ refused: v.union(v.literal('unknown'), v.literal('name_taken')) })),
  handler: async (ctx, { workspaceId, id, name, permissions }) => {
    const roles = await rolesIn(ctx, workspaceId)
    const row = roles.find(role => role.role === id)
    if (!row) return { refused: 'unknown' as const }
    if (isNameTaken(roles, name, id)) return { refused: 'name_taken' as const }
    await ctx.db.patch('organizationRole', row._id, { name, permissions, permission: pluginStatements(permissions), updatedAt: Date.now() })
    return null
  },
})

/** Delete a role nobody has. `refused`: the workspace has no such role, or a member or an open invitation has it still. */
export const remove = mutation({
  args: { workspaceId: v.string(), id: v.string() },
  returns: v.union(v.null(), v.object({ refused: v.union(v.literal('unknown'), v.literal('in_use')) })),
  handler: async (ctx, { workspaceId, id }) => {
    const row = await roleById(ctx, workspaceId, id)
    if (!row) return { refused: 'unknown' as const }
    const used = (await membersWith(ctx, workspaceId, id, 1)).length > 0 || (await openInvitations(ctx, workspaceId)).includes(id)
    if (used) return { refused: 'in_use' as const }
    await ctx.db.delete('organizationRole', row._id)
    return null
  },
})
