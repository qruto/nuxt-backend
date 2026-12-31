import { computed, type ComputedRef, type Ref, ref } from 'vue'
import { WORKSPACE_MANAGER_ROLES } from '../../../../convex/core/constants.js'
import type { UseLabelsReturn } from '../../../core/composables/use-labels'
import type { Confirmation } from '../../../core/utils/confirmation'
import type { UseWorkspaceInviteLinkReturn } from '../../composables/use-workspace-invite-link'
import type { UseWorkspaceReturn, WorkspaceInvitation, WorkspaceMember } from '../../composables/use-workspace'
import { useReauthentication } from '../../composables/use-reauthentication'
import { hasAnyRole } from '../../utils/roles'

/** The roles the members section gives; `owner` comes with handing the workspace over. */
export type AssignableRole = 'admin' | 'member'

/** What the members section offers, as slots and markup of an app's own call it. Every action asks first where it takes something away, and never rejects: a failure is in the message region. */
export interface MembersActions {
  /** Whether the person runs the workspace (an owner or an admin): only they invite, change roles and remove. */
  canManageMembers: boolean
  /** Whether the person owns the workspace: only an owner hands it over. */
  isOwner: boolean
  /** Whether the person can leave: not its only owner, nor its only member. */
  canLeave: boolean
  /** Invite an address by email. Resolves `true` once the invitation is on its way. */
  inviteMember: (email: string, role?: AssignableRole) => Promise<boolean>
  /** Take back an invitation nobody answered yet. */
  cancelInvitation: (invitation: WorkspaceInvitation) => Promise<boolean>
  /** Make a member an admin, or an admin a member. */
  changeRole: (member: WorkspaceMember, role: AssignableRole) => Promise<boolean>
  /** Take a member out, once confirmed. */
  removeMember: (member: WorkspaceMember) => Promise<boolean>
  /** Make a member the owner in the person's place, once confirmed. */
  transferWorkspace: (member: WorkspaceMember) => Promise<boolean>
  /** Leave the workspace, once confirmed. */
  leaveWorkspace: () => Promise<boolean>
  /** Make an invite link; in place of a working one, once confirmed. */
  createInviteLink: () => Promise<boolean>
  /** Close the invite link. */
  revokeInviteLink: () => Promise<boolean>
}

/** What {@link createMembersSection} is built from. */
export interface MembersSectionContext {
  workspace: UseWorkspaceReturn
  inviteLink: UseWorkspaceInviteLinkReturn
  labels: UseLabelsReturn<'settings'>
  confirmation: Confirmation
  pending: Ref<string | null>
  run: (key: string, busy: () => string, action: () => Promise<unknown>, okText?: () => string) => Promise<boolean>
  onMemberInvited?: (invitation: WorkspaceInvitation) => void
  onWorkspaceTransferred?: (memberId: string) => void
  onWorkspaceLeft?: (id: string) => void
}

/** Who a member is, in words: their name, else their address. */
export function memberName(member: WorkspaceMember): string {
  return member.user?.name?.trim() || member.user?.email || member.userId
}

/** Build the members section of one `<WorkspaceSettings>`. */
export function createMembersSection(context: MembersSectionContext): ComputedRef<MembersActions> {
  const { workspace, inviteLink, confirmation, pending, run } = context
  const { t } = context.labels
  // Letting people in and changing who runs the workspace take a recent sign-in.
  const { withReauthentication } = useReauthentication()
  const asking = ref(false)

  const here = () => workspace.current.value?.name ?? ''
  /** Ask first, once: `false` while an action runs or a question is open already. */
  async function confirmed(text: string): Promise<boolean> {
    if (pending.value !== null || asking.value) return false
    asking.value = true
    try {
      return await confirmation.ask(text)
    }
    finally {
      asking.value = false
    }
  }

  const inviteMember: MembersActions['inviteMember'] = async (email, role = 'member') => {
    const address = email.trim()
    if (!address) return false
    return run('invite', () => t('members.inviting'), async () => {
      context.onMemberInvited?.(await withReauthentication(() => workspace.invite({ email: address, role })))
    }, () => t('members.invited', { email: address }))
  }
  const removeMember: MembersActions['removeMember'] = async (member) => {
    const name = memberName(member)
    return await confirmed(t('members.removeConfirm', { name, workspace: here() }))
      && run(`remove:${member.id}`, () => t('members.removing'), () => withReauthentication(() => workspace.removeMember(member.id)), () => t('members.removed', { name }))
  }
  const transferWorkspace: MembersActions['transferWorkspace'] = async (member) => {
    const [name, title] = [memberName(member), here()]
    return await confirmed(t('members.transferConfirm', { name, workspace: title }))
      && run(`transfer:${member.id}`, () => t('members.transferring'), async () => {
        await withReauthentication(() => workspace.transfer(member.id))
        context.onWorkspaceTransferred?.(member.id)
      }, () => t('members.transferred', { name, workspace: title }))
  }
  const leaveWorkspace = async () => {
    const [id, title] = [workspace.current.value?.id, here()]
    if (!id) return false
    return await confirmed(t('members.leaveConfirm', { workspace: title }))
      && run('leave', () => t('members.leaving'), async () => {
        await workspace.leave(id)
        context.onWorkspaceLeft?.(id)
      }, () => t('members.left', { workspace: title }))
  }
  const createInviteLink = async () => {
    if (inviteLink.link.value?.state === 'active' && !await confirmed(t('inviteLink.replaceConfirm'))) return false
    return run('link:create', () => t('inviteLink.creating'), () => withReauthentication(() => inviteLink.create()), () => t('inviteLink.created'))
  }

  return computed(() => {
    const { role, members } = { role: workspace.role.value, members: workspace.members.value }
    const isOwner = hasAnyRole(role, 'owner')
    const owners = members.filter(member => hasAnyRole(member.role, 'owner')).length
    return {
      canManageMembers: hasAnyRole(role, WORKSPACE_MANAGER_ROLES),
      isOwner,
      canLeave: members.length > 1 && (!isOwner || owners > 1),
      inviteMember,
      cancelInvitation: ({ id, email }) => run(`invitation:${id}`, () => t('members.canceling'), () => workspace.cancelInvitation(id), () => t('members.invitationCanceled', { email })),
      changeRole: (member, next) => run(`role:${member.id}`, () => t('members.changingRole'), () => withReauthentication(() => workspace.updateMemberRole(member.id, next)), () => t('members.roleChanged', { name: memberName(member), role: t(`members.roles.${next}`) })),
      removeMember,
      transferWorkspace,
      leaveWorkspace,
      createInviteLink,
      revokeInviteLink: () => run('link:revoke', () => t('inviteLink.revoking'), () => inviteLink.revoke(), () => t('inviteLink.revoked')),
    }
  })
}
