import type { organization } from 'better-auth/plugins'
import type { GenericDataModel } from 'convex/server'
import type { Workspace } from '../core/authorization.js'
import type { WorkspaceOptions } from './types.js'
import { announceEntity, deletionRefusal } from './entities.js'
import { authRefusal, withRefusals } from './refusals.js'
import { type AuthRuntime, asMutationCtx, hookAdapter } from './runtime.js'

/** The organization plugin's options. */
type OrganizationOptions = NonNullable<Parameters<typeof organization>[0]>

// Workspaces (the organization plugin's organizations): the one every new
// session activates.

/**
 * What finding or making a user's workspace reads and writes: the auth
 * adapter in the session hook ({@link ensureActiveWorkspace}), the
 * component's own tables in the package's data migration
 * (`components/backend/migrations.ts`), so the two make the same workspace.
 */
export interface WorkspaceStore {
  /** The organization of the user's first membership, or null. */
  membershipOf: (userId: string) => Promise<string | null>
  /** The organization with this slug, or null. */
  workspaceBySlug: (slug: string) => Promise<string | null>
  /** Whether the organization has any member. */
  hasMember: (organizationId: string) => Promise<boolean>
  /** Create an organization; resolves with its id. */
  createWorkspace: (data: { name: string, slug: string }) => Promise<string>
  /** Make the user the organization's owner. */
  addOwner: (organizationId: string, userId: string) => Promise<void>
}

/**
 * The workspace a user acts in: their first membership, or their personal
 * workspace, made here when they have none. `name` is the account's display
 * name, which names a workspace made here.
 *
 * A personal workspace can outlive its owner's membership. Left empty, it is
 * the user's again; still held by others, it stays with them, and the user
 * gets a new one under a slug of its own. Creating the old slug again would
 * break the organization's unique slug, and with it every sign-in of the
 * account.
 */
export async function userWorkspace(store: WorkspaceStore, userId: string, name?: string): Promise<string> {
  const membership = await store.membershipOf(userId)
  if (membership) return membership
  const slug = `personal-${userId.toLowerCase()}`
  const personal = await store.workspaceBySlug(slug)
  const organizationId = personal && !(await store.hasMember(personal))
    ? personal
    : await store.createWorkspace({
        name: name ? `${name}'s workspace` : 'Personal workspace',
        slug: personal ? `${slug}-${randomSuffix()}` : slug,
      })
  await store.addOwner(organizationId, userId)
  return organizationId
}

/**
 * Resolve the workspace a new session should activate ({@link userWorkspace}),
 * through the Better Auth adapter the session hook carries: organization and
 * owner membership rows written as the organization plugin writes them.
 * `joined` hears of the personal workspace the user became the owner of
 * here, and whether it was made for them.
 */
export async function ensureActiveWorkspace(
  userId: string,
  hookCtx: unknown,
  name?: string,
  joined?: (workspace: PluginOrganization, created: boolean) => Promise<void>,
): Promise<string | undefined> {
  const adapter = hookAdapter(hookCtx)
  if (!adapter) return undefined
  const now = new Date()
  let personal: PluginOrganization | undefined
  let created = false
  let owner = false
  const organizationId = await userWorkspace({
    membershipOf: async id => (await adapter.findOne({ model: 'member', where: [{ field: 'userId', value: id }] }) as { organizationId?: string } | null)?.organizationId ?? null,
    workspaceBySlug: async (slug) => {
      const found = await adapter.findOne({ model: 'organization', where: [{ field: 'slug', value: slug }] }) as PluginOrganization | null
      if (found) personal = found
      return found?.id ?? null
    },
    hasMember: async id => Boolean(await adapter.findOne({ model: 'member', where: [{ field: 'organizationId', value: id }] })),
    createWorkspace: async (data) => {
      const { id } = await adapter.create({ model: 'organization', data: { ...data, createdAt: now } }) as { id: string }
      personal = { id, ...data }
      created = true
      return id
    },
    addOwner: async (organizationId, member) => {
      await adapter.create({ model: 'member', data: { organizationId, userId: member, role: 'owner', createdAt: now } })
      owner = true
    },
  }, userId, name)
  if (owner && personal) await joined?.(personal, created)
  return organizationId
}

/** Eight hex characters: a fresh slug beside a personal workspace someone else now holds. */
function randomSuffix(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(4)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** A row of the organization plugin, as its hooks hand it over. */
type PluginOrganization = { id: string, name: string, slug: string }
type PluginMember = { userId: string, role: string }

/** A workspace as the package's hooks pass it on. */
const workspaceOf = ({ id, name, slug }: PluginOrganization): Omit<Workspace, 'role'> => ({ id, name, slug })

/**
 * Tell the app's `'workspace:created'` hook, then billing: a workspace is a
 * billing entity, and its free plan starts after the hook ran. A hook that
 * throws fails the request, and billing still hears.
 */
async function announceWorkspace<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, workspace: PluginOrganization, userId: string): Promise<void> {
  const ctx = asMutationCtx(runtime?.ctx)
  try {
    if (ctx) await runtime?.onWorkspaceCreated?.(ctx, { workspace: workspaceOf(workspace), userId })
  }
  finally {
    await announceEntity(runtime, { kind: 'workspace', id: workspace.id })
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
    if (created) await announceWorkspace(runtime, workspace, userId)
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
  const { invitationExpiresIn, canInvite } = workspaces ?? {}
  const { onMemberAdded, onMemberRemoved } = runtime ?? {}
  const memberAdded = onMemberAdded && ctx
    ? async ({ member, organization }: { member: PluginMember, organization: PluginOrganization }) => onMemberAdded(ctx, { workspace: workspaceOf(organization), userId: member.userId, role: member.role })
    : undefined
  return {
    ...(invitationExpiresIn === undefined ? {} : { invitationExpiresIn }),
    ...(sendInvitationEmail ? { sendInvitationEmail } : {}),
    organizationHooks: withRefusals({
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
      ...(canInvite && ctx
        ? {
            beforeCreateInvitation: async ({ invitation }) => {
              const verdict = await canInvite(ctx, { email: invitation.email.toLowerCase(), role: invitation.role, workspaceId: invitation.organizationId, inviterId: invitation.inviterId })
              if (verdict === true) return
              const message = typeof verdict === 'object' && verdict !== null && typeof verdict.message === 'string' && verdict.message ? verdict.message : undefined
              throw authRefusal('forbidden', { reason: 'invitation_refused', ...(message ? { message } : {}) })
            },
          }
        : {}),
      ...(memberAdded ? { afterAddMember: memberAdded, afterAcceptInvitation: memberAdded } : {}),
      ...(onMemberRemoved && ctx
        ? { afterRemoveMember: async ({ member, organization }) => onMemberRemoved(ctx, { workspace: workspaceOf(organization), userId: member.userId, role: member.role }) }
        : {}),
    }),
  }
}
