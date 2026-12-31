import { computed, type ComputedRef } from 'vue'
import type { FunctionReference } from 'convex/server'
import { useMutation } from 'nuxt-convex-module/client'
import { unwrapAuth } from '../utils/auth-result'
import { useActions } from '../../core/utils/actions'
import { type BackendError, failureOf, getBackendError } from '../../core/utils/backend-error'
import { missingFunction } from '../../core/utils/missing-function'
import { useApiNamespace } from '../../core/utils/namespace'
import { useAccountReads } from '../utils/account-reads'
import { useActiveWorkspace } from '../utils/active-workspace'
import { useAuthRead } from '../utils/auth-read'
import { useAuthSession } from '../utils/auth-session'
import { useWorkspaceClaim } from '../utils/workspace-claim'
import { useLabels } from '../../core/composables/use-labels'

/** A workspace. */
export interface Workspace {
  id: string
  name: string
  slug: string
  logo?: string | null
  createdAt: Date | number
}

/** What {@link UseWorkspaceReturn.update} changes: only the fields given. */
export interface WorkspaceUpdate {
  name?: string
  /** Stored in lower case with hyphens; one another workspace has or had is refused. */
  slug?: string
  /** An address of a picture; `''` takes it off. */
  logo?: string
}

/** A workspace member row. */
export interface WorkspaceMember {
  id: string
  workspaceId: string
  userId: string
  role: string
  createdAt?: Date | number | string
  user?: { id?: string, email?: string, name?: string, image?: string | null }
}

/** The active workspace with its members and invitations. */
export interface ActiveWorkspace extends Workspace {
  members: readonly WorkspaceMember[]
  invitations: readonly WorkspaceInvitation[]
}

/** An invitation to a workspace. */
export interface WorkspaceInvitation {
  id: string
  email: string
  role?: string | null
  status: string
  workspaceId: string
  inviterId: string
  expiresAt: Date | number | string
}

/** An invitation the signed-in user has received. */
export type ReceivedInvitation = WorkspaceInvitation

/** A single invitation with its workspace/inviter context (accept-page data). */
export interface InvitationDetails extends WorkspaceInvitation {
  workspaceName: string
  workspaceSlug: string
  inviterEmail: string
}

export interface UseWorkspaceReturn {
  /** Every workspace the user belongs to. */
  workspaces: ComputedRef<Workspace[]>
  /** The active workspace (with members + invitations), `null` when none. */
  current: ComputedRef<ActiveWorkspace | null>
  /** The user's membership in the active workspace. */
  member: ComputedRef<WorkspaceMember | null>
  /** The user's role *within the active workspace* (owner/admin/member or custom). */
  role: ComputedRef<string | null>
  /** Members of the active workspace. */
  members: ComputedRef<WorkspaceMember[]>
  /** The active workspace's pending invitations, live. */
  invitations: ComputedRef<WorkspaceInvitation[]>
  /** `true` while workspace state is loading. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /**
   * Why the last action failed, else why the workspace state could not be
   * read, else `null`. An action clears its own failure when the next one
   * starts, and signing out clears it.
   */
  error: ComputedRef<BackendError | null>
  /**
   * Switch the active workspace. Refreshes the backend token (the active
   * workspace rides on its claims) and re-authenticates the live connection,
   * so all workspace-scoped queries re-run against the new workspace. The
   * browser's other tabs share the session and follow.
   */
  setActive: (workspaceId: string) => Promise<void>
  /** Create a workspace (users can own several); it becomes the active one. Resolves with it: its `slug` is stored in lower case with hyphens, and one another workspace has or had is refused. */
  create: (args: { name: string, slug: string, logo?: string }) => Promise<Workspace>
  /**
   * Change a workspace's name, slug or logo (the active one unless
   * `workspaceId` names another). Owners and admins only.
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
  /** Invite someone to the active workspace (they receive an accept-link email). Resolves with the invitation. */
  invite: (args: { email: string, role?: string, workspaceId?: string }) => Promise<WorkspaceInvitation>
  /** Leave a workspace (defaults to the active one). The last owner can't leave. */
  leave: (workspaceId?: string) => Promise<void>
  /** Give a member of the active workspace another built-in role: `owner`, `admin` or `member` (owner and admins only). */
  updateMemberRole: (memberId: string, role: 'owner' | 'admin' | 'member') => Promise<void>
  /** Take a member out of the active workspace (owner and admins only). */
  removeMember: (memberId: string) => Promise<void>
  /**
   * Accept a received invitation. The active workspace stays the active
   * one; with `activate: true`, or with none before, the joined one becomes it.
   * Resolves with the new membership once the server accepted: a switch that
   * fails afterwards does not undo that, and shows in `error` instead.
   */
  acceptInvitation: (invitationId: string, options?: { activate?: boolean }) => Promise<WorkspaceMember>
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
  /** Invitations the signed-in user has received (across workspaces). */
  listReceivedInvitations: () => Promise<ReceivedInvitation[]>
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

/** The function `backend/backend.ts` deploys beside the auth client's routes. */
interface WorkspaceApi {
  transferWorkspace?: FunctionReference<'mutation', 'public', { memberId: string }, null>
}

/** Better Auth's names a membership or an invitation arrives with. */
interface UpstreamRow { organizationId?: string, organizationName?: string, organizationSlug?: string }

/** A member row with the workspace's id under its own name. */
function memberOf(row: WorkspaceMember & UpstreamRow): WorkspaceMember {
  const { organizationId, ...member } = row
  return { ...member, ...(organizationId === undefined ? {} : { workspaceId: organizationId }) }
}

/** An invitation with the workspace's id, name and slug under their own names. */
function invitationOf<T extends WorkspaceInvitation>(row: T & UpstreamRow): T {
  const { organizationId, organizationName, organizationSlug, ...invitation } = row
  return {
    ...invitation,
    ...(organizationId === undefined ? {} : { workspaceId: organizationId }),
    ...(organizationName === undefined ? {} : { workspaceName: organizationName }),
    ...(organizationSlug === undefined ? {} : { workspaceSlug: organizationSlug }),
  } as T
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
  const api = useApiNamespace<WorkspaceApi>('auth')
  const runTransfer = api?.transferWorkspace ? useMutation(api.transferWorkspace) : null

  const list = useAuthRead(client, 'useListOrganizations')
  const active = useAuthRead(client, 'useActiveOrganization')
  const activeMember = useAuthRead(client, 'useActiveMember')
  const refetch = () => Promise.all([list.value.refetch(), active.value.refetch(), activeMember.value.refetch()])
  const { own, isReading } = useAccountReads(auth, refetch)

  const signedOut = computed(() => !auth.isLoading.value && !auth.isAuthenticated.value)
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run: runAction } = actions
  const failure = actions.error
  // A rejected action says why in the package's words, in the reader's
  // language (the `errors` labels), never the auth library's English: the
  // auth error stays its `cause`, so `getBackendError` still reads its code.
  const { errorMessage } = useLabels('errors')
  const run: typeof runAction = (call, options) => runAction(call, options).catch((cause: unknown) => {
    // The package's own setup message (a missing workspace to leave) is for the developer, as written.
    if (cause instanceof Error && cause.message.startsWith('[nuxt-backend]')) throw cause
    // A refusal with no catalog code reads as the unexpected one: never the auth library's own sentence.
    throw new Error(errorMessage(getBackendError(cause) ? cause : null), { cause })
  })
  const isPendingRead = () => [list, active, activeMember].some(read => read.value.isPending)
  const readFailure = computed(() => {
    const cause = list.value.error ?? active.value.error ?? activeMember.value.error
    return cause ? failureOf(cause) : null
  })

  const refreshWorkspaceClaim = useWorkspaceClaim(auth)

  // The session is one for every tab: a switch in another moves this one too,
  // or its header would name one workspace and its queries answer for the other.
  const movedTo = useActiveWorkspace(auth, { refetch, refreshClaim: refreshWorkspaceClaim })

  const switchTo = async (workspaceId: string): Promise<void> => {
    unwrapAuth(await client.organization.setActive({ organizationId: workspaceId }))
    movedTo(workspaceId)
    await refreshWorkspaceClaim()
  }

  /** The workspace an action is about: the one named, else the active one. */
  const targetOf = (workspaceId: string | undefined, action: string): string => {
    const target = workspaceId ?? active.value.data?.id
    if (!target) throw new Error(`[nuxt-backend] No workspace to ${action}: pass its id, or set an active workspace.`)
    return target
  }

  const current = computed((): ActiveWorkspace | null => {
    const data = own(active.value) as (Workspace & { members?: Array<WorkspaceMember & UpstreamRow>, invitations?: Array<WorkspaceInvitation & UpstreamRow> }) | null | undefined
    if (!data) return null
    return { ...data, members: (data.members ?? []).map(memberOf), invitations: (data.invitations ?? []).map(row => invitationOf(row)) }
  })

  return {
    workspaces: computed(() => [...(own(list.value) ?? [])]),
    current,
    member: computed(() => {
      const data = own(activeMember.value) as (WorkspaceMember & UpstreamRow) | null | undefined
      return data ? memberOf(data) : null
    }),
    role: computed(() => own(activeMember.value)?.role ?? null),
    members: computed(() => [...(current.value?.members ?? [])]),
    invitations: computed(() => (current.value?.invitations ?? []).filter(invitation => invitation.status === 'pending')),
    isLoading: computed(() => isReading() || isPendingRead()),
    isReady: computed(() => signedOut.value || (!auth.isLoading.value && !isReading() && !isPendingRead() && readFailure.value === null)),
    isPending,
    error: computed(() => (signedOut.value ? null : failure.value ?? readFailure.value)),
    setActive: workspaceId => run(() => switchTo(workspaceId)),
    // Creating a workspace makes it the active one, and leaving can drop it —
    // both change the token claim, so re-authenticate like setActive does.
    create: args => run(async () => {
      const created = unwrapAuth<Workspace & { members?: unknown }>(await client.organization.create(args))
      movedTo(created.id)
      await refreshWorkspaceClaim()
      const { members: _members, ...workspace } = created
      return workspace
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
    // The package's own function, so the auth client's reads are told of it here.
    transfer: memberId => run(async () => {
      if (!runTransfer) throw missingFunction('transferWorkspace', 'useWorkspace()')
      await runTransfer({ memberId })
      await refetch()
    }),
    // Each action names the workspace on screen: without an id the server
    // takes the session's, which another tab may just have changed.
    invite: ({ email, role = 'member', workspaceId }) => run(async () =>
      invitationOf(unwrapAuth<WorkspaceInvitation & UpstreamRow>(await client.organization.inviteMember({ email, role: role as 'member', organizationId: workspaceId ?? active.value.data?.id })))),
    leave: workspaceId => run(async () => {
      unwrapAuth(await client.organization.leave({ organizationId: targetOf(workspaceId, 'leave') }))
      await refreshWorkspaceClaim()
    }),
    updateMemberRole: (memberId, role) => run(async () => {
      unwrapAuth(await client.organization.updateMemberRole({ memberId, role, organizationId: active.value.data?.id }))
    }),
    removeMember: memberId => run(async () => {
      unwrapAuth(await client.organization.removeMember({ memberIdOrEmail: memberId, organizationId: active.value.data?.id }))
    }),
    // Accepting adds a membership (a claim-relevant change) — refresh the
    // claim like the other membership changes do.
    acceptInvitation: (invitationId, options) => run(async () => {
      const member = memberOf(unwrapAuth<{ member: WorkspaceMember & UpstreamRow }>(await client.organization.acceptInvitation({ invitationId })).member)
      // The server keeps the workspace the person was in: only one who had none is in the joined one now.
      await refreshWorkspaceClaim()
      if (options?.activate && member.workspaceId) {
        // The invitation is accepted either way: a failed switch is the
        // person's to retry, not a reason to report the join as failed.
        await runAction(() => switchTo(member.workspaceId), { background: true, silent: true }).catch(() => undefined)
      }
      return member
    }),
    declineInvitation: invitationId => run(async () => {
      unwrapAuth(await client.organization.rejectInvitation({ invitationId }))
    }),
    cancelInvitation: invitationId => run(async () => {
      unwrapAuth(await client.organization.cancelInvitation({ invitationId }))
    }),
    // Reads, run as actions so `error` and `isPending` cover them: never reported to `backend:error`.
    getInvitation: invitationId => run(async () => {
      try {
        return invitationOf(unwrapAuth<InvitationDetails & UpstreamRow>(await client.organization.getInvitation({ query: { id: invitationId } })))
      }
      catch (cause) {
        if (invitationNotFound(cause)) return null
        throw cause
      }
    }, { silent: true }),
    listReceivedInvitations: () => run(async () =>
      (unwrapAuth<Array<ReceivedInvitation & UpstreamRow> | null>(await client.organization.listUserInvitations()) ?? []).map(row => invitationOf(row)), { silent: true }),
  }
}
