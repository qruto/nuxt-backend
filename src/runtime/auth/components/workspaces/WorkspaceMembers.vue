<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import { valueLabel } from '../../../core/composables/use-labels'
import type { WorkspaceMembersProps } from '../../../parts'
import type { WorkspaceMember } from '../../composables/use-workspace'
import { hasAnyRole } from '../../utils/roles'
import { type AssignableRole, memberName } from './workspace-members'
import { injectWorkspaceSettingsContext } from './workspace-settings'

/** `<WorkspaceSettings>`'s members: who is in the active workspace and as what; for its owners and admins, the roles, the removal, the invitation by email and those still waiting; for an owner, handing it over; and leaving it. */
defineOptions({ name: 'WorkspaceMembers' })
const props = defineProps<WorkspaceMembersProps>()
const view = injectWorkspaceSettingsContext('WorkspaceMembers')
const { t } = view.labels

const context = computed(() => view.context.value)
const pending = (key: string) => context.value.pending === key
const members = computed(() => props.workspace.members.value)
const isSelf = (member: WorkspaceMember) => member.userId === props.workspace.member.value?.userId
const roleName = (role: string) => valueLabel(view.labels, 'settings', 'members.roles', role)
/** Whether the person may change this row: they run the workspace, and it is neither theirs nor an owner's. */
const isEditable = (member: WorkspaceMember) => context.value.canManageMembers && !isSelf(member) && !hasAnyRole(member.role, 'owner')

// The role just chosen stays on screen until the list says it: the list is read again after the change.
const chosen = reactive(new Map<string, string>())
watch(members, () => chosen.clear())
async function changeRole(member: WorkspaceMember, event: Event) {
  const role = (event.target as HTMLSelectElement).value as AssignableRole
  chosen.set(member.id, role)
  if (!await context.value.changeRole(member, role)) chosen.delete(member.id)
}

const email = ref('')
const role = ref<AssignableRole>('member')
async function invite() {
  if (await context.value.inviteMember(email.value, role.value)) email.value = ''
}
</script>

<template>
  <section
    data-settings="section-members"
    :aria-busy="workspace.isLoading.value ? 'true' : undefined"
  >
    <h3 data-settings="section-title">
      {{ t('members.title') }}
    </h3>
    <ul data-settings="member-list">
      <li
        v-for="member in members"
        :key="member.id"
        data-settings="member"
        :data-self="isSelf(member) || undefined"
      >
        <span data-settings="member-name">{{ memberName(member) }}</span>
        <span
          v-if="member.user?.name && member.user.email"
          data-settings="member-email"
        >{{ member.user.email }}</span>
        <span
          v-if="isSelf(member)"
          data-settings="self-badge"
        >{{ t('members.you') }}</span>
        <span data-settings="member-actions">
          <template v-if="isEditable(member)">
            <span
              :id="view.partId('role', member.id)"
              data-settings="member-role-label"
              hidden
            >{{ t('members.roleOf', { name: memberName(member) }) }}</span>
            <select
              data-settings="member-role-select"
              :aria-labelledby="view.partId('role', member.id)"
              :value="chosen.get(member.id) ?? member.role"
              v-bind="busyAttributes(pending(`role:${member.id}`))"
              @change="changeRole(member, $event)"
            >
              <option
                data-settings="role-option"
                value="admin"
              >
                {{ roleName('admin') }}
              </option>
              <option
                data-settings="role-option"
                value="member"
              >
                {{ roleName('member') }}
              </option>
            </select>
          </template>
          <span
            v-else
            data-settings="member-role"
          >{{ roleName(member.role) }}</span>
          <button
            v-if="context.isOwner && !isSelf(member)"
            data-settings="transfer"
            type="button"
            v-bind="busyAttributes(pending(`transfer:${member.id}`))"
            :aria-label="pending(`transfer:${member.id}`) ? undefined : t('members.transferNamed', { name: memberName(member) })"
            @click="context.transferWorkspace(member)"
          >
            {{ pending(`transfer:${member.id}`) ? t('members.transferring') : t('members.transfer') }}
          </button>
          <button
            v-if="isEditable(member)"
            data-settings="remove-member"
            type="button"
            v-bind="busyAttributes(pending(`remove:${member.id}`))"
            :aria-label="pending(`remove:${member.id}`) ? undefined : t('members.removeNamed', { name: memberName(member) })"
            @click="context.removeMember(member)"
          >
            {{ pending(`remove:${member.id}`) ? t('members.removing') : t('members.remove') }}
          </button>
          <button
            v-if="isSelf(member) && context.canLeave"
            data-settings="leave"
            type="button"
            v-bind="busyAttributes(pending('leave'))"
            @click="context.leaveWorkspace()"
          >
            {{ pending('leave') ? t('members.leaving') : t('members.leave') }}
          </button>
        </span>
      </li>
    </ul>
    <template v-if="context.canManageMembers">
      <form
        data-settings="invite-form"
        @submit.prevent="invite"
      >
        <label data-settings="label-invite">
          {{ t('members.email') }}
          <input
            v-model="email"
            data-settings="input-invite-email"
            type="email"
            autocomplete="off"
            required
          >
        </label>
        <label data-settings="label-invite-role">
          {{ t('members.role') }}
          <select
            v-model="role"
            data-settings="input-invite-role"
          >
            <option
              data-settings="role-option"
              value="member"
            >
              {{ roleName('member') }}
            </option>
            <option
              data-settings="role-option"
              value="admin"
            >
              {{ roleName('admin') }}
            </option>
          </select>
        </label>
        <button
          data-settings="invite"
          type="submit"
          v-bind="busyAttributes(pending('invite'))"
        >
          {{ pending('invite') ? t('members.inviting') : t('members.invite') }}
        </button>
      </form>
      <template v-if="workspace.invitations.value.length">
        <h4
          :id="view.partId('invitations', 'title')"
          data-settings="invitations-title"
        >
          {{ t('members.invitations') }}
        </h4>
        <ul
          data-settings="invitation-list"
          :aria-labelledby="view.partId('invitations', 'title')"
        >
          <li
            v-for="invitation in workspace.invitations.value"
            :key="invitation.id"
            data-settings="invitation"
          >
            <span data-settings="member-name">{{ invitation.email }}</span>
            <span data-settings="member-actions">
              <span data-settings="member-role">{{ roleName(invitation.role ?? 'member') }}</span>
              <button
                data-settings="cancel-invitation"
                type="button"
                v-bind="busyAttributes(pending(`invitation:${invitation.id}`))"
                :aria-label="pending(`invitation:${invitation.id}`) ? undefined : t('members.cancelInvitationNamed', { email: invitation.email })"
                @click="context.cancelInvitation(invitation)"
              >
                {{ pending(`invitation:${invitation.id}`) ? t('members.canceling') : t('members.cancelInvitation') }}
              </button>
            </span>
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style src="./WorkspaceMembers.css"></style>
