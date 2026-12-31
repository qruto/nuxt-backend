import { v } from 'convex/values'
import type { InviteStatus } from '../../access/tickets.js'
import { vInviteStatus } from '../../access/validators.js'
import { vMadeRole, vWorkspaceInfo, vWorkspaceInvitation, vWorkspaceMember, vWorkspacesView } from '../../auth/validators.js'
import { WORKSPACE_MEMBERS_MAX } from '../../core/constants.js'
import { hasAnyRole } from '../../core/policy.js'
import type { Doc } from './_generated/dataModel.js'
import { mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { accountOf, isBanned } from './people.js'
import { madeOf, memberHolds } from './roles.js'

/**
 * What the organization plugin has no route for: a workspace's invite link,
 * the transfer of its ownership, what `useWorkspace` reads, and the reads
 * `backend.workspaces` gives an app's own functions. Each write is one
 * transaction, so two people racing for a link's last use cannot both have
 * it, and a workspace is never left without an owner on the way to a new one.
 *
 * Reachable only through the app, whose functions check the caller first
 * (`src/convex/auth/workspace-functions.ts`). The link's token is hashed
 * there too, where the auth secret is.
 */

const linkOf = (ctx: QueryCtx, workspaceId: string) =>
  ctx.db.query('workspaceInviteLinks').withIndex('workspaceId', q => q.eq('workspaceId', workspaceId)).first()

/** The invite link a token's hash names, or `null`. */
export const linkByHash = (ctx: QueryCtx, tokenHash: string): Promise<Doc<'workspaceInviteLinks'> | null> =>
  ctx.db.query('workspaceInviteLinks').withIndex('tokenHash', q => q.eq('tokenHash', tokenHash)).first()

const membership = (ctx: QueryCtx, workspaceId: string, userId: string) =>
  ctx.db.query('member').withIndex('organizationId_userId', q => q.eq('organizationId', workspaceId).eq('userId', userId)).first()

async function workspaceById(ctx: QueryCtx, workspaceId: string): Promise<typeof vWorkspaceInfo.type | null> {
  const id = ctx.db.normalizeId('organization', workspaceId)
  const row = id ? await ctx.db.get('organization', id) : null
  return row && { id: row._id, name: row.name, slug: row.slug, logo: row.logo ?? null, createdAt: row.createdAt }
}

/**
 * A link's state as whoever holds it meets it. It works while the person
 * who made it may let people in: `revoked` once they left, lost
 * `members:manage` or were banned, whatever else is true of it.
 */
export async function linkStatus(ctx: QueryCtx, link: Doc<'workspaceInviteLinks'>, now: number): Promise<InviteStatus> {
  const maker = await accountOf(ctx, link.createdBy)
  const member = maker && !isBanned(maker, now) ? await membership(ctx, link.workspaceId, link.createdBy) : null
  if (!member || !await memberHolds(ctx, member, 'members:manage')) return 'revoked'
  if (link.expiresAt <= now) return 'expired'
  return link.uses >= link.maxUses ? 'used-up' : 'valid'
}

/** The workspace's invite link, with what its token is derived from and checked by; `null` without one. */
export const inviteLink = query({
  args: { workspaceId: v.string() },
  returns: v.union(v.null(), v.object({
    tokenHash: v.string(),
    createdBy: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
    maxUses: v.number(),
    uses: v.number(),
    status: vInviteStatus,
  })),
  handler: async (ctx, { workspaceId }) => {
    const link = await linkOf(ctx, workspaceId)
    if (!link) return null
    const { tokenHash, createdBy, createdAt, expiresAt, maxUses, uses } = link
    return { tokenHash, createdBy, createdAt, expiresAt, maxUses, uses, status: await linkStatus(ctx, link, Date.now()) }
  },
})

async function dropLink(ctx: MutationCtx, workspaceId: string): Promise<boolean> {
  const link = await linkOf(ctx, workspaceId)
  if (link) await ctx.db.delete('workspaceInviteLinks', link._id)
  return link !== null
}

/** Store a workspace's invite link in place of the one it had, which stops working. */
export const replaceInviteLink = mutation({
  args: { workspaceId: v.string(), tokenHash: v.string(), createdBy: v.string(), createdAt: v.number(), expiresAt: v.number(), maxUses: v.number() },
  returns: v.null(),
  handler: async (ctx, link) => {
    await dropLink(ctx, link.workspaceId)
    await ctx.db.insert('workspaceInviteLinks', { ...link, uses: 0 })
    return null
  },
})

/** Close a workspace's invite link. Answers whether there was one. */
export const removeInviteLink = mutation({
  args: { workspaceId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { workspaceId }) => dropLink(ctx, workspaceId),
})

/** Where a link leads: its state, its workspace, who made it, and whether `userId` is a member already. `null` for a hash no link has. */
export const linkTarget = query({
  args: { tokenHash: v.string(), userId: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({ status: vInviteStatus, workspace: vWorkspaceInfo, createdBy: v.string(), member: v.boolean() })),
  handler: async (ctx, { tokenHash, userId }) => {
    const link = await linkByHash(ctx, tokenHash)
    const workspace = link && await workspaceById(ctx, link.workspaceId)
    if (!link || !workspace) return null
    return {
      status: await linkStatus(ctx, link, Date.now()),
      workspace,
      createdBy: link.createdBy,
      member: userId !== undefined && await membership(ctx, link.workspaceId, userId) !== null,
    }
  },
})

/**
 * Join a workspace through its link, counting the use in the transaction
 * that adds the member. A member already in spends nothing. `refused` says
 * why the link lets nobody in; `full`, that the workspace has the most
 * members one takes.
 */
export const joinByLink = mutation({
  args: { tokenHash: v.string(), userId: v.string() },
  returns: v.union(
    v.object({ joined: v.boolean(), workspace: vWorkspaceInfo, linkId: v.string() }),
    v.object({ refused: v.union(vInviteStatus, v.literal('full')) }),
  ),
  handler: async (ctx, { tokenHash, userId }) => {
    const now = Date.now()
    const link = await linkByHash(ctx, tokenHash)
    const workspace = link && await workspaceById(ctx, link.workspaceId)
    if (!link || !workspace) return { refused: 'unknown' as const }
    if (await membership(ctx, link.workspaceId, userId)) return { joined: false, workspace, linkId: link._id }
    const status = await linkStatus(ctx, link, now)
    if (status !== 'valid') return { refused: status }
    const members = await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', link.workspaceId)).take(WORKSPACE_MEMBERS_MAX)
    if (members.length >= WORKSPACE_MEMBERS_MAX) return { refused: 'full' as const }
    await ctx.db.patch('workspaceInviteLinks', link._id, { uses: link.uses + 1 })
    await ctx.db.insert('member', { organizationId: link.workspaceId, userId, role: 'member', createdAt: now })
    return { joined: true, workspace, linkId: link._id }
  },
})

/**
 * Make another member the workspace's owner in `from`'s place, who stays
 * on as an admin. Any other owner keeps the role. Answers the new owner's
 * account, or why nothing changed: `not-owner` for a `from` who is none,
 * `not-member` for a membership of another workspace, the caller's own, or
 * one of a banned account.
 */
export const transferOwnership = mutation({
  args: { workspaceId: v.string(), from: v.string(), memberId: v.string() },
  returns: v.union(v.object({ to: v.string() }), v.object({ refused: v.union(v.literal('not-owner'), v.literal('not-member')) })),
  handler: async (ctx, { workspaceId, from, memberId }) => {
    const owner = await membership(ctx, workspaceId, from)
    if (!owner || !hasAnyRole(owner.role, ['owner'])) return { refused: 'not-owner' as const }
    const id = ctx.db.normalizeId('member', memberId)
    const member = id ? await ctx.db.get('member', id) : null
    if (!member || member.organizationId !== workspaceId || member.userId === from) return { refused: 'not-member' as const }
    const account = await accountOf(ctx, member.userId)
    if (!account || isBanned(account, Date.now())) return { refused: 'not-member' as const }
    await ctx.db.patch('member', member._id, { role: 'owner' })
    await ctx.db.patch('member', owner._id, { role: 'admin' })
    return { to: member.userId }
  },
})

/** A workspace, or `null` for an id that names none. */
export const get = query({
  args: { workspaceId: v.string() },
  returns: v.union(v.null(), vWorkspaceInfo),
  handler: async (ctx, { workspaceId }) => workspaceById(ctx, workspaceId),
})

async function membersOf(ctx: QueryCtx, workspaceId: string): Promise<Array<typeof vWorkspaceMember.type>> {
  const rows = await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', workspaceId)).take(WORKSPACE_MEMBERS_MAX)
  const found = await Promise.all(rows.map(async ({ _id, userId, role, createdAt }) => {
    const account = await accountOf(ctx, userId)
    // A membership outlives its account for as long as an erasure runs.
    return account ? [{ id: _id, userId, role, joinedAt: createdAt, name: account.name, email: account.email, image: account.image ?? null }] : []
  }))
  return found.flat()
}

/** The workspace's members with their accounts, the earliest first. */
export const members = query({
  args: { workspaceId: v.string() },
  returns: v.array(vWorkspaceMember),
  handler: async (ctx, { workspaceId }) => membersOf(ctx, workspaceId),
})

/** The role an account has in a workspace, or `null` for one that is not in it. */
export const role = query({
  args: { workspaceId: v.string(), userId: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { workspaceId, userId }) => (await membership(ctx, workspaceId, userId))?.role ?? null,
})

/** The most workspaces of one account a read returns. */
const WORKSPACES_READ = 200

/** A workspace, and the role an account has in it. */
const vJoined = v.object({ ...vWorkspaceInfo.fields, role: v.string(), made: vMadeRole })

/** The workspaces an account is in, the `active` one among them however many there are. */
async function workspacesOf(ctx: QueryCtx, userId: string, active?: Doc<'member'> | null): Promise<Array<typeof vJoined.type>> {
  const rows = await ctx.db.query('member').withIndex('userId', q => q.eq('userId', userId)).take(WORKSPACES_READ)
  if (active && !rows.some(({ _id }) => _id === active._id)) rows.push(active)
  const found = await Promise.all(rows.map(async (row) => {
    const workspace = await workspaceById(ctx, row.organizationId)
    return workspace ? [{ ...workspace, role: row.role, made: await madeOf(ctx, row.organizationId, row.role) }] : []
  }))
  return found.flat()
}

/** The workspaces an account is in, with its role in each, the first it joined first. */
export const list = query({
  args: { userId: v.string() },
  returns: v.array(vJoined),
  handler: async (ctx, { userId }) => workspacesOf(ctx, userId),
})

const invitationView = ({ _id, organizationId, email, role, expiresAt, inviterId }: Doc<'invitation'>) =>
  ({ id: _id, workspaceId: organizationId, email, role: role ?? 'member', expiresAt, inviterId })

/**
 * The workspace's open invitations, for a member who manages the members.
 * An invitation's id lets in whoever opens it, so nobody else sees any, and
 * the app leaves out each that gives more than the member's own role holds:
 * it knows which of its permissions a built-in role has.
 */
async function invitationsOf(ctx: QueryCtx, joined: Doc<'member'>): Promise<Array<ReturnType<typeof invitationView> & { made: typeof vMadeRole.type }>> {
  if (!await memberHolds(ctx, joined, 'members:manage')) return []
  const open = await ctx.db.query('invitation').withIndex('organizationId_status', q => q.eq('organizationId', joined.organizationId).eq('status', 'pending')).take(WORKSPACE_MEMBERS_MAX)
  return Promise.all(open.map(invitationView).map(async invitation => ({ ...invitation, made: await madeOf(ctx, invitation.workspaceId, invitation.role) })))
}

/** The open invitations sent to an account's address, once it is verified, with the name of each workspace, and of the role where the workspace made it. */
async function invitationsTo(ctx: QueryCtx, userId: string): Promise<Array<ReturnType<typeof invitationView> & { workspaceName: string, roleName: string | null }>> {
  const account = await accountOf(ctx, userId)
  if (!account?.emailVerified) return []
  const open = await ctx.db.query('invitation').withIndex('email_status', q => q.eq('email', account.email.toLowerCase()).eq('status', 'pending')).take(WORKSPACES_READ)
  const found = await Promise.all(open.map(async (row) => {
    const workspace = await workspaceById(ctx, row.organizationId)
    const invitation = invitationView(row)
    return workspace ? [{ ...invitation, workspaceName: workspace.name, roleName: (await madeOf(ctx, invitation.workspaceId, invitation.role))?.name ?? null }] : []
  }))
  return found.flat()
}

/**
 * What an account sees of its workspaces, in one read: each it is in with
 * its role there (`made` for one the workspace made), the members and open
 * invitations of the active one, and the invitations it has not answered.
 * `current` is `null` without an active workspace, and for one the account
 * is not, or no longer, in.
 */
export const overview = query({
  args: { userId: v.string(), activeId: v.union(v.null(), v.string()) },
  returns: v.object({
    workspaces: v.array(vJoined),
    current: v.union(v.null(), v.object({ id: v.string(), members: v.array(vWorkspaceMember), invitations: v.array(v.object({ ...vWorkspaceInvitation.fields, made: vMadeRole })) })),
    received: vWorkspacesView.fields.received,
  }),
  handler: async (ctx, { userId, activeId }) => {
    const joined = activeId === null ? null : await membership(ctx, activeId, userId)
    return {
      workspaces: await workspacesOf(ctx, userId, joined),
      current: joined && { id: joined.organizationId, members: await membersOf(ctx, joined.organizationId), invitations: await invitationsOf(ctx, joined) },
      received: await invitationsTo(ctx, userId),
    }
  },
})
