import type { organization } from 'better-auth/plugins'
import { defaultAc } from 'better-auth/plugins/organization/access'
import type { GenericDataModel } from 'convex/server'
import type { GuardVerdict, WorkspaceEvent, WorkspaceOptions } from './types.js'
import { APIError } from 'better-auth/api'
import { WORKSPACE_MEMBERS_MAX } from '../core/constants.js'
import { logBackend } from '../core/log.js'
import { announceEntity, deletionRefusal } from './entities.js'
import { authRefusal, withRefusals } from './refusals.js'
import { type AuthHookCtx, requestSession } from './request-session.js'
import { type AuthRuntime, asMutationCtx, hookAdapter } from './runtime.js'

/** The organization plugin's options. */
type OrganizationOptions = NonNullable<Parameters<typeof organization>[0]>

// Workspaces (the organization plugin's organizations): the one every new
// session activates.

/**
 * Resolve the workspace a new session should activate: the user's first
 * membership, or their personal workspace, made here when they have none.
 * `name` is the account's display name, which names a workspace made here.
 * It goes through the Better Auth adapter the session hook carries:
 * organization and owner membership rows written as the organization plugin
 * writes them. `joined` hears of the personal workspace the user became the
 * owner of here, and whether it was made for them.
 *
 * A personal workspace can outlive its owner's membership. Left empty, it is
 * the user's again; still held by others, it stays with them, and the user
 * gets a new one under a slug of its own. Creating the old slug again would
 * break the organization's unique slug, and with it every sign-in of the
 * account.
 */
export async function ensureActiveWorkspace(
  userId: string,
  hookCtx: unknown,
  name?: string,
  joined?: (workspace: PluginOrganization, created: boolean) => Promise<void>,
): Promise<string | undefined> {
  const adapter = hookAdapter(hookCtx)
  if (!adapter) return undefined
  const find = async <Row>(model: string, field: string, value: string) => await adapter.findOne({ model, where: [{ field, value }] }) as Row | null
  const membership = await find<{ organizationId?: string }>('member', 'userId', userId)
  if (membership?.organizationId) return membership.organizationId
  const createdAt = new Date()
  const slug = `personal-${userId.toLowerCase()}`
  const personal = await find<PluginOrganization>('organization', 'slug', slug)
  let workspace = personal && !await find('member', 'organizationId', personal.id) ? personal : null
  const created = workspace === null
  if (!workspace) {
    const data = { name: name ? `${name}'s workspace` : 'Personal workspace', slug: personal ? `${slug}-${randomSuffix()}` : slug }
    const { id } = await adapter.create({ model: 'organization', data: { ...data, createdAt } }) as { id: string }
    workspace = { id, ...data }
  }
  await adapter.create({ model: 'member', data: { organizationId: workspace.id, userId, role: 'owner', createdAt } })
  await joined?.(workspace, created)
  return workspace.id
}

/** Eight hex characters: a fresh slug beside a personal workspace someone else now holds. */
function randomSuffix(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** A row of the organization plugin, as its hooks hand it over. */
type PluginOrganization = { id: string, name: string, slug: string }
type PluginMember = { userId: string, role: string }

/** A workspace as the package's hooks pass it on. */
const workspaceOf = ({ id, name, slug }: PluginOrganization): WorkspaceEvent['workspace'] => ({ id, name, slug })

/**
 * Tell the app's `'workspace:created'` hook, then billing: a workspace is a
 * billing entity, and its free plan starts after the hook ran. A hook that
 * throws fails the request, and billing still hears. `personal`: made for
 * the user by the package, so its free months are theirs, not its own.
 */
async function announceWorkspace<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, workspace: PluginOrganization, userId: string, personal = false): Promise<void> {
  const ctx = asMutationCtx(runtime?.ctx)
  try {
    if (ctx) await runtime?.onWorkspaceCreated?.(ctx, { workspace: workspaceOf(workspace), userId })
  }
  finally {
    await announceEntity(runtime, { kind: 'workspace', id: workspace.id, ...(personal ? { personalOf: userId } : {}) })
  }
}

/**
 * The hooks of the personal workspace a sign-in gave its account, in the
 * order the plugin's create route runs them: its owner joined, then it was
 * created.
 */
export async function announcePersonalWorkspace<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, workspace: PluginOrganization, created: boolean, userId: string): Promise<void> {
  const ctx = asMutationCtx(runtime?.ctx)
  try {
    if (ctx) await runtime?.onMemberAdded?.(ctx, { workspace: workspaceOf(workspace), userId, role: 'owner' })
  }
  finally {
    if (created) await announceWorkspace(runtime, workspace, userId, true)
  }
}

/**
 * Tell the app's `'member:removed'` hook of a member who left by their own
 * hand: the plugin runs its hook for a removal alone. Nothing is read
 * without the hook.
 */
export async function announceLeaving<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, hookCtx: { path?: string, context?: unknown }): Promise<void> {
  const ctx = asMutationCtx(runtime?.ctx)
  const onMemberRemoved = runtime?.onMemberRemoved
  if (!onMemberRemoved || !ctx || hookCtx.path !== '/organization/leave') return
  const member = (hookCtx.context as { returned?: unknown } | undefined)?.returned as Partial<PluginMember & { organizationId: string }> | undefined
  if (!member || member instanceof Error || !member.organizationId || !member.userId) return
  const workspace = await hookAdapter(hookCtx)?.findOne({ model: 'organization', where: [{ field: 'id', value: member.organizationId }] }) as PluginOrganization | null | undefined
  if (workspace) await onMemberRemoved(ctx, { workspace: workspaceOf(workspace), userId: member.userId, role: member.role ?? 'member' })
}

/** The routes that can take the caller's active workspace away. */
const LEAVING_ROUTES: ReadonlySet<string> = new Set(['/organization/leave', '/organization/delete', '/organization/remove-member'])

/**
 * A caller who left or deleted the workspace they were in goes on in
 * another: the one their next sign-in would open
 * ({@link ensureActiveWorkspace}). The plugin leaves the session with none,
 * and every `member` function would refuse it.
 */
export async function reopenWorkspace<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: AuthHookCtx): Promise<void> {
  if (!LEAVING_ROUTES.has(ctx.path) || (ctx.context as { returned?: unknown }).returned instanceof Error) return
  const caller = await requestSession(ctx, { lenient: true })
  if (!caller) return
  // As the route left it: the request may still hold the session read before.
  const session = await ctx.context.adapter.findOne<{ token: string, activeOrganizationId?: string | null }>({ model: 'session', where: [{ field: 'id', value: caller.session.id }] })
  if (!session || session.activeOrganizationId) return
  const { id, name } = caller.user as { id: string, name?: string }
  const activeOrganizationId = await ensureActiveWorkspace(id, ctx, name, (workspace, created) => announcePersonalWorkspace(runtime, workspace, created, id))
  if (activeOrganizationId) await ctx.context.internalAdapter.updateSession(session.token, { activeOrganizationId })
}

/** Whether an account is a member of a workspace. */
async function isMember(ctx: AuthHookCtx, userId: string, organizationId: string): Promise<boolean> {
  return await ctx.context.adapter.findOne({ model: 'member', where: [{ field: 'userId', value: userId }, { field: 'organizationId', value: organizationId }] }) !== null
}

/**
 * A switch to a workspace the caller is not in is refused before the route
 * runs, in its own words: the plugin takes the active workspace away first,
 * and the caller would be left in none.
 */
export async function assertSwitchesToOwn(ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== '/organization/set-active') return
  const { organizationId, organizationSlug } = (ctx.body ?? {}) as { organizationId?: unknown, organizationSlug?: unknown }
  const caller = await requestSession(ctx, { lenient: true })
  if (!caller) return
  const target = typeof organizationId === 'string' && organizationId
    ? organizationId
    : typeof organizationSlug === 'string' && organizationId !== null
      ? (await ctx.context.adapter.findOne<{ id: string }>({ model: 'organization', where: [{ field: 'slug', value: organizationSlug }] }))?.id
      : undefined
  if (!target || await isMember(ctx, caller.user.id, target)) return
  throw new APIError('FORBIDDEN', { code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION', message: 'User is not a member of the organization' })
}

/**
 * Accepting an invitation leaves the person in the workspace they were in:
 * the plugin opens the joined one, and `/organization/set-active` is there
 * for whoever wants that. One who was in none goes on in the joined one.
 */
export async function keepWorkspace(ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== '/organization/accept-invitation' || (ctx.context as { returned?: unknown }).returned instanceof Error) return
  // The session as the request brought it, read before the route ran.
  const caller = await requestSession(ctx, { lenient: true })
  const { token, activeOrganizationId } = (caller?.session ?? {}) as { token?: string, activeOrganizationId?: string | null }
  if (!caller || !token || !activeOrganizationId || !await isMember(ctx, caller.user.id, activeOrganizationId)) return
  await ctx.context.internalAdapter.updateSession(token, { activeOrganizationId })
}

/**
 * After a workspace is deleted, everything else of it is erased, as a
 * deleted account's is; then the app's `'workspace:deleted'` hook runs. The
 * workspace is gone already, so an erasure that cannot start fails nothing.
 */
async function eraseWorkspace<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: NonNullable<ReturnType<typeof asMutationCtx<DM>>>, organization: PluginOrganization, userId: string): Promise<void> {
  try {
    await runtime?.account?.forget(ctx as never, { workspaceId: organization.id })
  }
  catch (error) {
    logBackend('error', 'account.erasure_failed', 'A deleted workspace\'s erasure could not start; run backend.account.forget with its `workspaceId`.', error)
  }
  await runtime?.onWorkspaceDeleted?.(ctx, { workspace: workspaceOf(organization), userId })
}

/** The slug to store for the one a request sent, refused on `slug` when it is empty or another workspace's, as the plugin refuses a taken one. */
async function acceptedSlug<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, slug: string, workspaceId?: string): Promise<string> {
  const ctx = asMutationCtx(runtime?.ctx)
  if (!ctx || !runtime?.acceptSlug) return slug
  const accepted = await runtime.acceptSlug(ctx, slug, workspaceId)
  if (accepted === null) throw authRefusal('invalid_input', { field: 'slug' })
  return accepted
}

/** `/organization/check-slug` answers for what creating a workspace would: the plugin's own check knows the slugs in use alone. */
export async function checkSlug<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== '/organization/check-slug' || (ctx.context as { returned?: unknown }).returned instanceof Error) return
  const { slug } = (ctx.body ?? {}) as { slug?: unknown }
  if (typeof slug === 'string') await acceptedSlug(runtime, slug)
}

/** What a guard of the app's (`canCreate`, `canInvite`) refuses with: its message, if it wrote one; `null` for a yes. */
export function guardRefusal(verdict: GuardVerdict): { message?: string } | null {
  if (verdict === true) return null
  const message = typeof verdict === 'object' && verdict !== null && typeof verdict.message === 'string' && verdict.message ? verdict.message : undefined
  return message ? { message } : {}
}

/**
 * The organization plugin's options, from the package's own workspace
 * options: no upstream option passes through. The hooks run with the
 * request's Convex ctx.
 *
 * @internal
 */
export function organizationOptions<DM extends GenericDataModel>(
  workspaces: WorkspaceOptions<DM> | undefined,
  runtime: AuthRuntime<DM> | undefined,
  sendInvitationEmail: OrganizationOptions['sendInvitationEmail'] | undefined,
): OrganizationOptions {
  const ctx = asMutationCtx(runtime?.ctx)
  const { invitationExpiresIn, canCreate, canInvite } = workspaces ?? {}
  const { onMemberAdded, onMemberRemoved } = runtime ?? {}
  const memberAdded = onMemberAdded && ctx
    ? async ({ member, organization }: { member: PluginMember, organization: PluginOrganization }) => onMemberAdded(ctx, { workspace: workspaceOf(organization), userId: member.userId, role: member.role })
    : undefined
  return {
    // The roles a workspace makes are rows of the plugin's, so an invitation
    // and a change of role take one, and its routes ask it what its holder
    // may do. The package's own functions make them (workspace-roles.ts):
    // the plugin's routes for that are off.
    ac: defaultAc as unknown as OrganizationOptions['ac'],
    dynamicAccessControl: { enabled: true },
    schema: { organizationRole: { additionalFields: { name: { type: 'string', required: true }, permissions: { type: 'string[]', required: true } } } },
    // The plugin's own limits are 100 of each, and the first is how many members its reads return too.
    membershipLimit: WORKSPACE_MEMBERS_MAX,
    invitationLimit: WORKSPACE_MEMBERS_MAX,
    // The plugin counts in seconds.
    ...(invitationExpiresIn === undefined ? {} : { invitationExpiresIn: Math.round(invitationExpiresIn / 1000) }),
    ...(sendInvitationEmail ? { sendInvitationEmail } : {}),
    organizationHooks: withRefusals({
      // One form for every slug, and none another workspace has or had: mail to it may still come (components/backend/slugs.ts).
      beforeCreateOrganization: async ({ organization, user }) => {
        const slug = organization.slug && await acceptedSlug(runtime, organization.slug)
        const refused = canCreate && ctx ? guardRefusal(await canCreate(ctx, { userId: user.id, email: user.email.toLowerCase(), name: organization.name ?? '', slug: slug ?? '' })) : null
        if (refused) throw authRefusal('forbidden', { reason: 'workspace_refused', ...refused })
        return slug ? { data: { ...organization, slug } } : undefined
      },
      beforeUpdateOrganization: async ({ organization, member }) => organization.slug
        ? { data: { ...organization, slug: await acceptedSlug(runtime, organization.slug, member.organizationId) } }
        : undefined,
      // A workspace the plugin made, through its create route or the
      // server's own `auth.api.createOrganization`.
      afterCreateOrganization: async ({ organization, user }) => {
        await announceWorkspace(runtime, organization, user.id)
      },
      // A workspace that still holds a paid subscription stays: deleted, it
      // would go on being billed with no workspace left to cancel it from.
      beforeDeleteOrganization: async ({ organization }) => {
        const reason = await deletionRefusal(runtime, { kind: 'workspace', id: organization.id })
        if (reason) throw authRefusal('forbidden', { reason })
      },
      ...(ctx
        ? { afterDeleteOrganization: async ({ organization, user }) => eraseWorkspace(runtime, ctx, organization, user.id) }
        : {}),
      ...(canInvite && ctx
        ? {
            beforeCreateInvitation: async ({ invitation }) => {
              const refused = guardRefusal(await canInvite(ctx, { via: 'email', email: invitation.email.toLowerCase(), role: invitation.role, workspaceId: invitation.organizationId, inviterId: invitation.inviterId }))
              if (refused) throw authRefusal('forbidden', { reason: 'invitation_refused', ...refused })
            },
          }
        : {}),
      ...(memberAdded ? { afterAddMember: memberAdded, afterAcceptInvitation: memberAdded } : {}),
      ...(ctx
        ? {
            afterRemoveMember: async ({ member, organization }) => {
              // Whoever was taken out may still hold the invite link: it closes with their membership.
              await runtime?.closeInviteLink?.(ctx, organization.id)
              await onMemberRemoved?.(ctx, { workspace: workspaceOf(organization), userId: member.userId, role: member.role })
            },
          }
        : {}),
    }),
  }
}
