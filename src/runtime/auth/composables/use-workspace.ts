import { computed, type ComputedRef } from 'vue'
import type { FunctionReference } from 'convex/server'
import { useMutation } from 'nuxt-convex-module/client'
import type { JoinedWorkspace, ReceivedInvitation, WorkspaceInfo, WorkspaceInvitation, WorkspaceMember, WorkspacesView } from '../../../convex/auth/types'
import { unwrapAuth } from '../utils/auth-result'
import { useActions } from '../../core/utils/actions'
import { type BackendError, getBackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useSessionGate } from '../../core/utils/session-gate'
import { combineState } from '../../core/utils/state'
import { useActiveWorkspace } from '../utils/active-workspace'
import { useAuthSession } from '../utils/auth-session'
import { useWorkspaceClaim } from '../utils/workspace-claim'
import { useLabels } from '../../core/composables/use-labels'

export type { ReceivedInvitation, WorkspaceInfo, WorkspaceInvitation, WorkspaceMember } from '../../../convex/auth/types'

/** A workspace of the signed-in person, with their role in it and what that lets them do. */
export type Workspace = JoinedWorkspace

/** What {@link UseWorkspaceReturn.update} changes: only the fields given. */
export interface WorkspaceUpdate {
  name?: string
  /** Stored in lower case with hyphens; one another workspace has or had is refused. */
  slug?: string
  /** An address of a picture; `''` takes it off. */
  logo?: string
}

/** An invitation with the workspace it leads to and who sent it, for the page that answers it. */
export interface InvitationDetails extends ReceivedInvitation {
  workspaceSlug: string
  inviterEmail: string
}

export interface UseWorkspaceReturn {
  /** Every workspace the person is in, with their role in each and what it lets them do, live. */
  workspaces: ComputedRef<Workspace[]>
  /** The active workspace, `null` when none. */
  current: ComputedRef<Workspace | null>
  /** The person's own membership of the active workspace. */
  member: ComputedRef<WorkspaceMember | null>
  /** The person's role in the active workspace: `owner`, `admin`, `member`, or the id of a role the workspace made (`current.roleName` is its name). What it lets them do is `usePermissions().can`. */
  role: ComputedRef<string | null>
  /** Members of the active workspace, live. */
  members: ComputedRef<WorkspaceMember[]>
  /** The active workspace's pending invitations, live, for whoever manages its members: those that give no more than their own role holds. Empty for anyone else. */
  invitations: ComputedRef<WorkspaceInvitation[]>
  /** The invitations waiting for the person's answer, live: from any workspace, and none that expired. */
  receivedInvitations: ComputedRef<ReceivedInvitation[]>
  /** `true` while the workspaces load. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /**
   * Why the last action failed, else why the workspaces could not be read,
   * else `null`. An action clears its own failure when the next one starts,
   * and signing out clears it.
   */
  error: ComputedRef<BackendError | null>
  /**
   * Switch the active workspace. Refreshes the backend token (the active
   * workspace rides on its claims) and re-authenticates the live connection,
   * so all workspace-scoped queries re-run against the new workspace. The
   * browser's other tabs share the session and follow.
   */
  setActive: (workspaceId: string) => Promise<void>
  /** Create a workspace (users can own several); it becomes the active one, and the person its owner. Resolves with it: its `slug` is stored in lower case with hyphens, and one another workspace has or had is refused. */
  create: (args: { name: string, slug: string, logo?: string }) => Promise<WorkspaceInfo>
  /**
   * Change a workspace's name, slug or logo (the active one unless
   * `workspaceId` names another). Takes `workspace:manage`: its owners and
   * admins have it, and a role the workspace made may.
   */
  update: (changes: WorkspaceUpdate, workspaceId?: string) => Promise<void>
  /**
   * Delete a workspace for good (the active one unless `workspaceId` names
   * another), and with it its memberships and invitations. Its owner's
   * alone, refused while it has a paid plan (`forbidden`, reason
   * `paid_subscription`), and it takes a recent sign-in: wrap it in
   * `useReauthentication().withReauthentication`.
   */
  remove: (workspaceId?: string) => Promise<void>
  /**
   * Make a member of the active workspace its owner in your place: you stay
   * on as an admin, and its plan and credits stay where they are. Its
   * owner's alone, and it takes a recent sign-in: wrap it in
   * `useReauthentication().withReauthentication`.
   */
  transfer: (memberId: string) => Promise<void>
  /** Invite someone to the active workspace (they receive an accept-link email), as a member unless `role` names another: a built-in one, or the id of one the workspace made. Takes `members:manage`, and gives no more than the person's own role holds. Resolves with the invitation. */
  invite: (args: { email: string, role?: string, workspaceId?: string }) => Promise<WorkspaceInvitation>
  /** Leave a workspace (defaults to the active one). The last owner can't leave. */
  leave: (workspaceId?: string) => Promise<void>
  /** Give a member of the active workspace another role: a built-in one (`owner`, `admin`, `member`), or the id of one the workspace made. Takes `members:manage`, and neither role may hold more than the person's own. */
  updateMemberRole: (memberId: string, role: string) => Promise<void>
  /** Take a member out of the active workspace. Takes `members:manage`, as changing a role does. */
  removeMember: (memberId: string) => Promise<void>
  /**
   * Accept a received invitation. The active workspace stays the active
   * one; with `activate: true`, or with none before, the joined one becomes it.
   * Resolves once the server accepted: a switch that fails afterwards does
   * not undo that, and shows in `error` instead.
   */
  acceptInvitation: (invitationId: string, options?: { activate?: boolean }) => Promise<{ workspaceId: string, role: string }>
  /** Decline a received invitation. */
  declineInvitation: (invitationId: string) => Promise<void>
  /** Cancel a pending invitation you (or a teammate) sent — inviter side. */
  cancelInvitation: (invitationId: string) => Promise<void>
  /**
   * A single invitation with workspace/inviter context (for the accept
   * page); `null` when there is no such invitation, or it is no longer
   * pending. Any other refusal rejects.
   */
  getInvitation: (invitationId: string) => Promise<InvitationDetails | null>
}

/**
 * Whether a failed invitation read is the server saying there is no such
 * invitation, or none still pending (expired, answered): Better Auth answers
 * exactly that with a 400, `INVITATION_NOT_FOUND` from 1.7.28 and no code
 * before it. Every other refusal carries another code
 * (`ORGANIZATION_NOT_FOUND`, `VALIDATION_ERROR`, …) or another status (not
 * the recipient, signed out), and rejects.
 */
function invitationNotFound(cause: unknown): boolean {
  const body = (cause as { cause?: { status?: unknown, code?: unknown } } | null)?.cause
  return body?.status === 400 && (!body.code || body.code === 'INVITATION_NOT_FOUND')
}

/** The functions `backend/backend.ts` deploys beside the auth client's routes. */
interface WorkspaceApi {
  getWorkspaces?: FunctionReference<'query', 'public', Record<string, never>, WorkspacesView | null>
  transferWorkspace?: FunctionReference<'mutation', 'public', { memberId: string }, null>
}

/** A time as the auth client hands it over. */
type Time = Date | number | string

/** An invitation as Better Auth answers it, with its names for the workspace. */
interface UpstreamInvitation {
  id: string
  organizationId: string
  email: string
  role?: string | null
  expiresAt: Time
  inviterId: string
}

const epoch = (time: Time): number => new Date(time).getTime()

function invitationOf({ id, organizationId, email, role, expiresAt, inviterId }: UpstreamInvitation): WorkspaceInvitation {
  return { id, workspaceId: organizationId, email, role: role ?? 'member', expiresAt: epoch(expiresAt), inviterId }
}

/**
 * The person's workspaces: the list, the switch, the members, and
 * invitations to send, accept, decline and cancel. The packaged
 * `AcceptInvitation` component and the `/accept-invitation` page are built
 * on it.
 *
 * The workspace state never throws: a failed read shows in `error`. Every
 * action resolves with its data, or rejects with an `Error` and keeps the
 * failure in `error`. The `Error`'s message is the package's label for the
 * refusal, in the reader's language, and its `cause` is the auth client's
 * error, which `getBackendError` reads. A rate-limited call has the wait as
 * `retryAfter`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { workspaces, current, setActive, error } = useWorkspace()
 * </script>
 * <template>
 *   <p v-if="error">{{ error.message }}</p>
 *   <select :value="current?.id" @change="setActive(($event.target as HTMLSelectElement).value)">
 *     <option v-for="workspace in workspaces" :key="workspace.id" :value="workspace.id">
 *       {{ workspace.name }}
 *     </option>
 *   </select>
 * </template>
 * ```
 */
export function useWorkspace(): UseWorkspaceReturn {
  const auth = useAuthSession()
  const { client } = auth
  const api = useBackendNamespace<WorkspaceApi>('auth', 'useWorkspace')
  const runTransfer = api.transferWorkspace ? useMutation(api.transferWorkspace) : null
  const { signedOut, authLoading } = useSessionGate()

  const read = useLiveQuery(api.getWorkspaces, () => (signedOut.value ? 'skip' : {}))
  const workspaces = computed<Workspace[]>(() => read.data.value?.workspaces ?? [])
  const active = computed(() => read.data.value?.current ?? null)
  const current = computed(() => workspaces.value.find(({ id }) => id === active.value?.id) ?? null)
  const members = computed(() => active.value?.members ?? [])

  const actions = useActions({ signedOut: () => signedOut.value })
  // A rejected action says why in the package's words, in the reader's
  // language (the `errors` labels), never the auth library's English: the
  // auth error stays its `cause`, so `getBackendError` still reads its code.
  const { errorMessage } = useLabels('errors')
  const run: typeof actions.run = (call, options) => actions.run(call, options).catch((cause: unknown) => {
    // The package's own setup message (a missing workspace to leave) is for the developer, as written.
    if (cause instanceof Error && cause.message.startsWith('[nuxt-backend]')) throw cause
    // A refusal with no catalog code reads as the unexpected one: never the auth library's own sentence.
    throw new Error(errorMessage(getBackendError(cause) ? cause : null), { cause })
  })

  const refreshWorkspaceClaim = useWorkspaceClaim(auth)

  // The session is one for every tab: a switch in another moves this one too,
  // or its queries would go on answering for the last workspace.
  const movedTo = useActiveWorkspace(auth, refreshWorkspaceClaim)

  const switchTo = async (workspaceId: string): Promise<void> => {
    unwrapAuth(await client.organization.setActive({ organizationId: workspaceId }))
    movedTo(workspaceId)
    await refreshWorkspaceClaim()
  }

  /** The workspace an action is about: the one named, else the active one. */
  const targetOf = (workspaceId: string | undefined, action: string): string => {
    const target = workspaceId ?? current.value?.id
    if (!target) throw new Error(`[nuxt-backend] No workspace to ${action}: pass its id, or set an active workspace.`)
    return target
  }

  return {
    workspaces,
    current,
    member: computed(() => members.value.find(({ userId }) => userId === auth.user.value?.id) ?? null),
    role: computed(() => current.value?.role ?? null),
    members,
    invitations: computed(() => active.value?.invitations ?? []),
    receivedInvitations: computed(() => (read.data.value?.received ?? []).filter(({ expiresAt }) => expiresAt > Date.now())),
    ...combineState({ reads: [read], session: { isLoading: authLoading }, actions }),
    setActive: workspaceId => run(() => switchTo(workspaceId)),
    // Creating a workspace makes it the active one, and leaving can drop it:
    // both change the token's claim, so the connection takes a new one, as in setActive.
    create: args => run(async () => {
      const { id, name, slug, logo, createdAt } = unwrapAuth<Omit<WorkspaceInfo, 'logo' | 'createdAt'> & { logo?: string | null, createdAt: Time }>(await client.organization.create(args))
      movedTo(id)
      await refreshWorkspaceClaim()
      return { id, name, slug, logo: logo ?? null, createdAt: epoch(createdAt) }
    }),
    update: ({ name, slug, logo }, workspaceId) => run(async () => {
      const data = { ...(name === undefined ? {} : { name: name.trim() }), ...(slug === undefined ? {} : { slug }), ...(logo === undefined ? {} : { logo }) }
      unwrapAuth(await client.organization.update({ data, organizationId: targetOf(workspaceId, 'update') }))
    }),
    // The session's active workspace goes with it, and so does the claim.
    remove: workspaceId => run(async () => {
      unwrapAuth(await client.organization.delete({ organizationId: targetOf(workspaceId, 'delete') }))
      await refreshWorkspaceClaim()
    }),
    transfer: memberId => run(async () => {
      if (!runTransfer) throw missingFunction('transferWorkspace', 'useWorkspace()')
      await runTransfer({ memberId })
    }),
    // Each action names the workspace on screen: without an id the server
    // takes the session's, which another tab may just have changed.
    invite: ({ email, role = 'member', workspaceId }) => run(async () =>
      invitationOf(unwrapAuth<UpstreamInvitation>(await client.organization.inviteMember({ email, role: role as 'member', organizationId: workspaceId ?? current.value?.id })))),
    leave: workspaceId => run(async () => {
      unwrapAuth(await client.organization.leave({ organizationId: targetOf(workspaceId, 'leave') }))
      await refreshWorkspaceClaim()
    }),
    updateMemberRole: (memberId, role) => run(async () => {
      unwrapAuth(await client.organization.updateMemberRole({ memberId, role: role as 'member', organizationId: current.value?.id }))
    }),
    removeMember: memberId => run(async () => {
      unwrapAuth(await client.organization.removeMember({ memberIdOrEmail: memberId, organizationId: current.value?.id }))
    }),
    // Accepting adds a membership, and can make its workspace the active
    // one: the claim follows, as after the other membership changes.
    acceptInvitation: (invitationId, options) => run(async () => {
      const { member } = unwrapAuth<{ member: { organizationId: string, role: string } }>(await client.organization.acceptInvitation({ invitationId }))
      // The server keeps the workspace the person was in: only one who had none is in the joined one now.
      await refreshWorkspaceClaim()
      if (options?.activate) {
        // The invitation is accepted either way: a failed switch is the
        // person's to retry, not a reason to report the join as failed.
        await actions.run(() => switchTo(member.organizationId), { background: true, silent: true }).catch(() => undefined)
      }
      return { workspaceId: member.organizationId, role: member.role }
    }),
    declineInvitation: invitationId => run(async () => {
      unwrapAuth(await client.organization.rejectInvitation({ invitationId }))
    }),
    cancelInvitation: invitationId => run(async () => {
      unwrapAuth(await client.organization.cancelInvitation({ invitationId }))
    }),
    // A read, run as an action so `error` and `isPending` cover it: never reported to `backend:error`.
    getInvitation: invitationId => run(async () => {
      try {
        const row = unwrapAuth<UpstreamInvitation & { organizationName: string, organizationSlug: string, inviterEmail: string, roleName?: string | null }>(await client.organization.getInvitation({ query: { id: invitationId } }))
        return { ...invitationOf(row), workspaceName: row.organizationName, workspaceSlug: row.organizationSlug, inviterEmail: row.inviterEmail, roleName: row.roleName ?? null }
      }
      catch (cause) {
        if (invitationNotFound(cause)) return null
        throw cause
      }
    }, { silent: true }),
  }
}
