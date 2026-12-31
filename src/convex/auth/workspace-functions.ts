import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { v } from 'convex/values'
import { inviteHash, inviteLinkToken, type InviteStatus, rederived } from '../access/tickets.js'
import { identityOf } from '../core/caller.js'
import { INVITE_LINK_TTL, INVITE_LINK_USES } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import { activeWorkspaceId, callerId, type PackagedBuilders } from '../core/packaged.js'
import { type AdapterFindOne, createAccessReads } from '../core/policy.js'
import { OWN_RANKS, type PermissionRanks, permissionsHeld } from '../core/roles.js'
import { authSecrets, liveSecrets } from '../core/secrets.js'
import type { AuthRuntime } from './runtime.js'
import type { AuthSetupComponents, InviteLink, InviteLinkOptions, InviteLinkPreview, JoinedWorkspace, OwnerChanged, ReceivedInvitation, WorkspaceInfo, WorkspaceInvitation, WorkspaceMember, WorkspaceOptions, WorkspacesView } from './types.js'
import { vInviteLink, vInviteLinkPreview, vWorkspacesView } from './validators.js'
import { guardRefusal } from './workspaces.js'

// The workspace functions the organization plugin has no route for: the
// live read behind `useWorkspace`, the invite link and the transfer of
// ownership, and the reads `backend.workspaces` holds. The rows are the component's
// (components/backend/workspaces.ts); the link's token is derived and
// hashed here, where the auth secret is.

interface StoredLink { tokenHash: string, createdBy: string, createdAt: number, expiresAt: number, maxUses: number, uses: number, status: InviteStatus }

/** What a role the workspace made is called and holds. */
interface MadeRole { name: string, permissions: string[] }

/** A workspace an account is in, as the component reads it. */
type JoinedRow = WorkspaceInfo & { role: string, made: MadeRole | null }

/** Everything a role lets its holder do: a built-in one, or `made` by the workspace. */
const holds = (ranks: PermissionRanks, role: string, made: MadeRole | null) => permissionsHeld(role, new Set(made?.permissions), ranks)

/** The workspaces an account is in, with what it may do in each. */
const joinedOf = (rows: JoinedRow[], ranks: PermissionRanks): JoinedWorkspace[] =>
  rows.map(({ made, ...workspace }) => ({ ...workspace, roleName: made?.name ?? null, permissions: holds(ranks, workspace.role, made) }))

/** The component's workspace functions, as the auth domain calls them. */
interface WorkspaceRefs {
  inviteLink: FunctionReference<'query', 'internal', { workspaceId: string }, StoredLink | null>
  replaceInviteLink: FunctionReference<'mutation', 'internal', { workspaceId: string, tokenHash: string, createdBy: string, createdAt: number, expiresAt: number, maxUses: number }, null>
  removeInviteLink: FunctionReference<'mutation', 'internal', { workspaceId: string }, boolean>
  linkTarget: FunctionReference<'query', 'internal', { tokenHash: string, userId?: string }, { status: InviteStatus, workspace: WorkspaceInfo, createdBy: string, member: boolean } | null>
  joinByLink: FunctionReference<'mutation', 'internal', { tokenHash: string, userId: string }, { joined: boolean, workspace: WorkspaceInfo, linkId: string } | { refused: InviteStatus | 'full' }>
  transferOwnership: FunctionReference<'mutation', 'internal', { workspaceId: string, from: string, memberId: string }, { to: string } | { refused: 'not-owner' | 'not-member' }>
  get: FunctionReference<'query', 'internal', { workspaceId: string }, WorkspaceInfo | null>
  members: FunctionReference<'query', 'internal', { workspaceId: string }, WorkspaceMember[]>
  role: FunctionReference<'query', 'internal', { workspaceId: string, userId: string }, string | null>
  list: FunctionReference<'query', 'internal', { userId: string }, JoinedRow[]>
  overview: FunctionReference<'query', 'internal', { userId: string, activeId: string | null }, {
    workspaces: JoinedRow[]
    current: { id: string, members: WorkspaceMember[], invitations: Array<WorkspaceInvitation & { made: MadeRole | null }> } | null
    received: ReceivedInvitation[]
  }>
}

export const workspaceRefs = (components: Pick<AuthSetupComponents, 'backend'>): WorkspaceRefs => (components.backend as unknown as { workspaces: WorkspaceRefs }).workspaces

/** The shortest life of an invite link: an hour. A length meant in seconds falls under it. */
const MIN_LINK_TTL = 60 * 60 * 1000
/** The most people one link lets in. */
const LINK_USES_MAX = 1000

const isTtl = (value: number, most = Number.MAX_SAFE_INTEGER) => Number.isFinite(value) && value >= MIN_LINK_TTL && value <= most
const isCount = (value: number, most = LINK_USES_MAX) => Number.isInteger(value) && value >= 1 && value <= most

/** Refuse invite link options that cannot work when `backend.ts` is evaluated. */
export function assertInviteLinkOptions(options: unknown): void {
  if (options === undefined || options === false) return
  const { expiresIn, maxUses, ...unknown } = (options ?? {}) as InviteLinkOptions & Record<string, unknown>
  const [key] = Object.keys(unknown)
  if (typeof options !== 'object' || options === null || key) {
    throw new TypeError(`[nuxt-backend] defineBackend({ auth }): \`workspaces.inviteLink\` is \`false\`, or an object with \`expiresIn\` and \`maxUses\`${key ? `, not \`${key}\`` : ''}.`)
  }
  if (expiresIn !== undefined && !isTtl(expiresIn)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ auth }): \`workspaces.inviteLink.expiresIn\` is a number of milliseconds, an hour at least, not ${expiresIn}: \`7 * DAY\`, with \`DAY\` from 'nuxt-backend/server'.`)
  }
  if (maxUses !== undefined && !isCount(maxUses)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ auth }): \`workspaces.inviteLink.maxUses\` is a whole number from 1 to ${LINK_USES_MAX}, not ${maxUses}.`)
  }
}

/** What the workspace functions are built from. */
interface WorkspaceFunctionDeps<DM extends GenericDataModel> {
  components: AuthSetupComponents
  fn: PackagedBuilders
  options: WorkspaceOptions<DM> | undefined
  /** Every permission of the app, with the lowest built-in role that holds it; the package's alone by default. */
  ranks?: PermissionRanks
  runtime: Omit<AuthRuntime<DM>, 'ctx'>
  ownerChanged?: OwnerChanged
}

/** The refusal of a link that lets nobody in, on the token it was opened with. */
const deadLink = (status: InviteStatus) => backendError('invalid_input', { field: 'inviteLink', ...(status === 'expired' || status === 'used-up' ? { reason: status === 'expired' ? 'link_expired' : 'link_used_up' } : {}) }, `[nuxt-backend] joinWorkspace: the invite link is ${status}.`)

/** The packaged functions of a person's workspaces, a workspace's invite link and its transfer. */
export function workspaceFunctions<DM extends GenericDataModel>({ components, fn, options, ranks = OWN_RANKS, runtime, ownerChanged }: WorkspaceFunctionDeps<DM>) {
  const refs = workspaceRefs(components)
  const findOne = (components.backend as unknown as { adapter: { findOne: AdapterFindOne } }).adapter.findOne
  const { inviteLink = {}, canInvite } = options ?? {}
  const rule = inviteLink === false ? null : { expiresIn: inviteLink.expiresIn ?? INVITE_LINK_TTL, maxUses: inviteLink.maxUses ?? INVITE_LINK_USES }
  const record = runtime.audit!.recordBackendEvent as (ctx: unknown, event: Parameters<NonNullable<AuthRuntime['audit']>['recordBackendEvent']>[1]) => Promise<unknown>

  /** Where a token leads, and the hash it is stored under: the current secret's, or a previous one's while a rotation keeps it. */
  const opened = async (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, token: string, userId?: string) => {
    if (!rule) return null
    for (const secret of liveSecrets(authSecrets())) {
      const tokenHash = await inviteHash(secret, token)
      const target = tokenHash && await ctx.runQuery(refs.linkTarget, { tokenHash, ...(userId ? { userId } : {}) })
      if (tokenHash && target) return { tokenHash, ...target }
    }
    return null
  }

  /** The link as whoever manages the members reads it. One its maker can no longer vouch for, or whose secret retired, lets nobody in: it reads as none. */
  const linkView = async (link: StoredLink | null, workspaceId: string): Promise<InviteLink> => {
    const token = link && link.status !== 'revoked' ? await rederived(liveSecrets(authSecrets()), secret => inviteLinkToken(secret, workspaceId, link.createdAt), link.tokenHash) : null
    if (!link || !token) return { state: 'none' }
    const { uses, maxUses, expiresAt, createdBy } = link
    return { state: link.status === 'expired' || link.status === 'used-up' ? link.status : 'active', token, uses, maxUses, expiresAt, createdBy }
  }

  // The caller's workspaces with what they may do in each, who is in the
  // active one, and the invitations waiting for an answer: a page shows and
  // hides by it, and the functions behind it check again. An invitation that
  // gives more than their own role holds is not theirs to send, cancel or
  // see. The active one is the token's, as every other function reads it, so
  // the page and its data are always about the same workspace. `null` to a
  // caller signed out.
  const getWorkspaces = fn.query('getWorkspaces', {
    policy: { access: 'user' },
    args: {},
    returns: v.union(vWorkspacesView, v.null()),
    handler: async (ctx): Promise<WorkspacesView | null> => {
      const { workspaces: rows, current, received } = await ctx.runQuery(refs.overview, { userId: await callerId(ctx), activeId: await activeWorkspaceId(ctx) ?? null })
      const workspaces = joinedOf(rows, ranks)
      const own = workspaces.find(({ id }) => id === current?.id)?.permissions ?? []
      return {
        workspaces,
        current: current && {
          ...current,
          invitations: current.invitations.flatMap(({ made, ...invitation }) => invitation.role === 'member' || holds(ranks, invitation.role, made).every(permission => own.includes(permission)) ? [invitation] : []),
        },
        received,
      }
    },
  })

  // The workspace's invite link, for whoever manages its members, in person:
  // whoever reads the token can let people in. `null` to anyone else.
  const getInviteLink = fn.query('getInviteLink', {
    policy: { access: 'member', permission: 'members:manage', sensitive: true },
    args: {},
    returns: v.union(vInviteLink, v.null()),
    handler: async (ctx): Promise<InviteLink | null> => {
      if (!rule) return { state: 'off' }
      const workspaceId = await activeWorkspaceId(ctx)
      return linkView(await ctx.runQuery(refs.inviteLink, { workspaceId }), workspaceId)
    },
  })

  // A new link, in place of the one before it. Letting people in takes a
  // recent sign-in, as an invitation by email does. A shorter life or fewer
  // people than the app's own limits is the caller's to choose.
  const createInviteLink = fn.mutation('createInviteLink', {
    policy: { access: 'member', permission: 'members:manage', recentSignIn: true },
    args: { expiresIn: v.optional(v.number()), maxUses: v.optional(v.number()) },
    returns: vInviteLink,
    handler: async (ctx, asked): Promise<InviteLink> => {
      if (!rule) throw backendError('forbidden', { reason: 'invite_links_off' }, '[nuxt-backend] createInviteLink: this app turned invite links off (auth.workspaces.inviteLink).')
      const { expiresIn = rule.expiresIn, maxUses = rule.maxUses } = asked
      if (!isTtl(expiresIn, rule.expiresIn)) throw backendError('invalid_input', { field: 'expiresIn' }, `[nuxt-backend] createInviteLink: expiresIn is from an hour to ${rule.expiresIn} milliseconds.`)
      if (!isCount(maxUses, rule.maxUses)) throw backendError('invalid_input', { field: 'maxUses' }, `[nuxt-backend] createInviteLink: maxUses is a whole number from 1 to ${rule.maxUses}.`)
      const [secret] = liveSecrets(authSecrets())
      if (!secret) throw new Error('[nuxt-backend] AUTH_SECRET is not set, so an invite link cannot be made. Set it on the deployment.')
      const [workspaceId, createdBy] = [await activeWorkspaceId(ctx), await callerId(ctx)]
      const former = await ctx.runQuery(refs.inviteLink, { workspaceId })
      // The token comes of the moment it was made: never the former link's.
      const createdAt = Math.max(Date.now(), (former?.createdAt ?? 0) + 1)
      const token = await inviteLinkToken(secret, workspaceId, createdAt)
      const expiresAt = createdAt + expiresIn
      await ctx.runMutation(refs.replaceInviteLink, { workspaceId, tokenHash: (await inviteHash(secret, token))!, createdBy, createdAt, expiresAt, maxUses })
      await record(ctx, { type: 'workspace.invite_link_created', entityId: workspaceId, data: { maxUses } })
      return { state: 'active', token, uses: 0, maxUses, expiresAt, createdBy }
    },
  })

  // Closing the link lets nobody new in, so it waits on nothing: no recent
  // sign-in, and no `write`.
  const revokeInviteLink = fn.mutation('revokeInviteLink', {
    policy: { access: 'member', permission: 'members:manage' },
    limit: false,
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
      const workspaceId = await activeWorkspaceId(ctx)
      if (await ctx.runMutation(refs.removeInviteLink, { workspaceId })) await record(ctx, { type: 'workspace.invite_link_revoked', entityId: workspaceId })
      return null
    },
  })

  // Where a link leads, for whoever holds it, signed in or not: the
  // workspace's name and logo, never who made the link. `null` for a token
  // that opens nothing: never made, closed, or its maker no longer runs the
  // workspace.
  const previewInviteLink = fn.query('previewInviteLink', {
    policy: { access: 'public' },
    args: { token: v.string() },
    returns: v.union(vInviteLinkPreview, v.null()),
    handler: async (ctx, { token }): Promise<InviteLinkPreview | null> => {
      const link = await opened(ctx, token, (await identityOf(ctx))?.subject)
      if (!link || link.status === 'unknown' || link.status === 'revoked') return null
      const { id, name, logo } = link.workspace
      return { status: link.status, workspace: { id, name, logo }, member: link.member }
    },
  })

  // Joining is the person's own to do, never a visiting administrator's.
  // The use is counted in the transaction that adds the member; opening the
  // workspace is `/organization/set-active`, as after an invitation.
  const joinWorkspace = fn.mutation('joinWorkspace', {
    policy: { access: 'user', sensitive: true },
    args: { token: v.string() },
    returns: v.object({ workspaceId: v.string(), joined: v.boolean() }),
    handler: async (ctx, { token }) => {
      const userId = await callerId(ctx)
      const link = await opened(ctx, token, userId)
      if (!link) throw deadLink('unknown')
      const workspaceId = link.workspace.id
      if (link.member) return { workspaceId, joined: false }
      if (link.status !== 'valid') throw deadLink(link.status)
      if (canInvite) {
        const { email } = await ctx.runQuery(findOne as never, { model: 'user', where: [{ field: '_id', value: userId }] } as never) as { email: string }
        const refused = guardRefusal(await canInvite(ctx as never, { via: 'link', email: email.toLowerCase(), role: 'member', workspaceId, inviterId: link.createdBy }))
        if (refused) throw backendError('forbidden', { reason: 'join_refused', ...refused }, '[nuxt-backend] joinWorkspace: `workspaces.canInvite` refused this person.')
      }
      const joined = await ctx.runMutation(refs.joinByLink, { tokenHash: link.tokenHash, userId })
      if ('refused' in joined) {
        throw joined.refused === 'full'
          ? backendError('forbidden', { reason: 'workspace_full' }, '[nuxt-backend] joinWorkspace: the workspace has the most members one takes.')
          : deadLink(joined.refused)
      }
      const { name, slug } = joined.workspace
      await runtime.onMemberAdded?.(ctx as never, { workspace: { id: workspaceId, name, slug }, userId, role: 'member' })
      await record(ctx, { type: 'workspace.invitation_accepted', entityId: workspaceId, targetId: joined.linkId, data: { role: 'member', via: 'link' } })
      return { workspaceId, joined: joined.joined }
    },
  })

  // The caller hands the workspace over and stays on as an admin, in one
  // transaction. The provider's customer follows from an action of its own:
  // the workspace changes hands whatever the provider answers.
  const transferWorkspace = fn.mutation('transferWorkspace', {
    policy: { access: 'member', permission: 'workspace:transfer', recentSignIn: true },
    args: { memberId: v.string() },
    returns: v.null(),
    handler: async (ctx, { memberId }) => {
      const workspaceId = await activeWorkspaceId(ctx)
      const from = await callerId(ctx)
      const answer = await ctx.runMutation(refs.transferOwnership, { workspaceId, from, memberId })
      if ('refused' in answer) {
        throw answer.refused === 'not-owner'
          ? backendError('forbidden', { reason: 'permission' }, '[nuxt-backend] transferWorkspace: only an owner hands the workspace over.')
          : backendError('invalid_input', { field: 'memberId' }, '[nuxt-backend] transferWorkspace: name another member of this workspace.')
      }
      await record(ctx, { type: 'workspace.transferred', subjectId: answer.to, entityId: workspaceId })
      await ownerChanged?.(ctx as never, { entityId: workspaceId, from })
      return null
    },
  })

  return { getWorkspaces, getInviteLink, createInviteLink, revokeInviteLink, previewInviteLink, joinWorkspace, transferWorkspace }
}

/**
 * Workspaces as an app's own functions read them (`backend.workspaces`).
 * They check nobody: a function that reads for a caller checks the caller
 * first, as a `member` function does.
 */
export interface BackendWorkspaces {
  /** A workspace by its id, or `null`. */
  get: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, workspaceId: string) => Promise<WorkspaceInfo | null>
  /** Its members with their names and addresses, the earliest first. */
  members: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, workspaceId: string) => Promise<WorkspaceMember[]>
  /** What an account may do in it, the app's permissions and the package's: `(await backend.workspaces.permissions(ctx, id, userId)).includes('strips:write')`. Empty for one that is not a member. */
  permissions: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, workspaceId: string, userId: string) => Promise<string[]>
  /** The role an account has in it, or `null` for one that is not a member. */
  role: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, workspaceId: string, userId: string) => Promise<string | null>
  /** The workspaces an account is in, with its role in each and what it lets them do. */
  list: (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>, userId: string) => Promise<JoinedWorkspace[]>
}

/** The reads behind `backend.workspaces`. */
export function workspaceReads(components: AuthSetupComponents, ranks: PermissionRanks): BackendWorkspaces {
  const refs = workspaceRefs(components)
  const reads = createAccessReads((components.backend as unknown as { adapter: { findOne: AdapterFindOne } }).adapter.findOne)
  return {
    get: (ctx, workspaceId) => ctx.runQuery(refs.get, { workspaceId }),
    members: (ctx, workspaceId) => ctx.runQuery(refs.members, { workspaceId }),
    role: (ctx, workspaceId, userId) => ctx.runQuery(refs.role, { workspaceId, userId }),
    permissions: async (ctx, workspaceId, userId) => {
      const role = await ctx.runQuery(refs.role, { workspaceId, userId })
      return role === null ? [] : reads.held(ctx, { workspaceId, role }, ranks)
    },
    list: async (ctx, userId) => joinedOf(await ctx.runQuery(refs.list, { userId }), ranks),
  }
}
