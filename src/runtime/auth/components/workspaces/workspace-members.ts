import { computed, type ComputedRef, type Ref, ref } from 'vue'
import type { UseLabelsReturn } from '../../../core/composables/use-labels'
import type { Confirmation } from '../../../core/utils/confirmation'
import type { UsePermissionsReturn } from '../../composables/use-permissions'
import type { UseWorkspaceInviteLinkReturn } from '../../composables/use-workspace-invite-link'
import type { UseWorkspaceRolesReturn, WorkspaceRole, WorkspaceRoleInput } from '../../composables/use-workspace-roles'
import type { UseWorkspaceReturn, WorkspaceInvitation, WorkspaceMember } from '../../composables/use-workspace'
import { useReauthentication } from '../../composables/use-reauthentication'
import { hasAnyRole } from '../../utils/roles'

/** What the members and the roles sections offer, as slots and markup of an app's own call it. Every action asks first where it takes something away, and never rejects: a failure is in the message region. */
export interface MembersActions {
  /** Whether the person's role manages the members (`members:manage`): only then they invite, change roles and remove. */
  canManageMembers: boolean
  /** Whether it manages the workspace's own roles (`roles:manage`), in an app that has them. */
  canManageRoles: boolean
  /** The roles the person may give and take away, each as people call it. `owner` comes with handing the workspace over. */
  assignableRoles: Array<{ id: string, name: string }>
  /** What people call a role: a built-in one's word, or the name the workspace gave it. */
  roleName: (role: string) => string
  /** Whether the person owns the workspace: only an owner hands it over. */
  isOwner: boolean
  /** Whether the person can leave: not its only owner, nor its only member. */
  canLeave: boolean
  /** Invite an address by email, as a member unless `role` is another. Resolves `true` once the invitation is on its way. */
  inviteMember: (email: string, role?: string) => Promise<boolean>
  /** Take back an invitation nobody answered yet. */
  cancelInvitation: (invitation: WorkspaceInvitation) => Promise<boolean>
  /** Give a member another role: `admin`, `member`, or the id of one the workspace made. */
  changeRole: (member: WorkspaceMember, role: string) => Promise<boolean>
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
  /** Make a role, or with an `id` rename that one or change what it holds. */
  saveRole: (role: WorkspaceRoleInput & { id?: string }) => Promise<boolean>
  /** Delete a role nobody has, once confirmed. */
  deleteRole: (role: WorkspaceRole) => Promise<boolean>
}

/** What {@link createMembersSection} is built from. */
export interface MembersSectionContext {
  workspace: UseWorkspaceReturn
  inviteLink: UseWorkspaceInviteLinkReturn
  permissions: UsePermissionsReturn
  roles: UseWorkspaceRolesReturn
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
  return member.name.trim() || member.email
}

/** Build the members section of one `<WorkspaceSettings>`. */
export function createMembersSection(context: MembersSectionContext): ComputedRef<MembersActions> {
  const { workspace, inviteLink, permissions, roles, confirmation, pending, run } = context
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

  const saveRole: MembersActions['saveRole'] = async ({ id, name, permissions: holds }) => {
    const role = { name: name.trim(), permissions: [...holds] }
    if (!role.name) return false
    return run(`role-save:${id ?? 'new'}`, () => t('roles.saving'), () => withReauthentication(() => (id === undefined ? roles.create(role) : roles.update(id, role)) as Promise<unknown>), () => t('roles.saved', { name: role.name }))
  }
  const deleteRole: MembersActions['deleteRole'] = async ({ id, name }) =>
    await confirmed(t('roles.deleteConfirm', { name }))
    && run(`role-delete:${id}`, () => t('roles.deleting'), () => roles.remove(id), () => t('roles.deleted', { name }))

  return computed(() => {
    const members = workspace.members.value
    const isOwner = hasAnyRole(workspace.role.value, 'owner')
    const owners = members.filter(member => hasAnyRole(member.role, 'owner')).length
    return {
      canManageMembers: permissions.can('members:manage'),
      canManageRoles: permissions.can('roles:manage') && (roles.max.value > 0 || roles.roles.value.length > 0),
      assignableRoles: roles.assignable.value.map(id => ({ id, name: roles.nameOf(id) })),
      roleName: roles.nameOf,
      isOwner,
      canLeave: members.length > 1 && (!isOwner || owners > 1),
      inviteMember,
      cancelInvitation: ({ id, email }) => run(`invitation:${id}`, () => t('members.canceling'), () => workspace.cancelInvitation(id), () => t('members.invitationCanceled', { email })),
      changeRole: (member, next) => run(`role:${member.id}`, () => t('members.changingRole'), () => withReauthentication(() => workspace.updateMemberRole(member.id, next)), () => t('members.roleChanged', { name: memberName(member), role: roles.nameOf(next) })),
      removeMember,
      transferWorkspace,
      leaveWorkspace,
      createInviteLink,
      revokeInviteLink: () => run('link:revoke', () => t('inviteLink.revoking'), () => inviteLink.revoke(), () => t('inviteLink.revoked')),
      saveRole,
      deleteRole,
    }
  })
}
