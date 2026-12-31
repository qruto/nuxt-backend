<script setup lang="ts">
import { onBeforeUnmount, ref, useId, watch } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import type { PricingInterval } from '../../../billing/composables/use-pricing'
import { useWorkspaceSettings } from '../../composables/use-workspace-settings'
import type { Workspace, WorkspaceInvitation } from '../../composables/use-workspace'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import type { ConfirmFn } from '../../../core/utils/confirmation'
import { provideWorkspaceSettingsContext, type WorkspaceSettingsSection, type WorkspaceSettingsSlots } from './workspace-settings'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * Workspace, members, plan, and credits management — the billing entity is
 * the active workspace, so switching workspaces switches the subscription.
 * Sections: workspace list + create + switch (`WorkspaceList`); the active
 * workspace's members (`WorkspaceMembers`), with their roles, invitations
 * by email, handing the workspace over and leaving it, and its invite link
 * (`WorkspaceInviteLink`), the actions that let people in or change who
 * runs it asking for a recent sign-in; the plan
 * (`WorkspaceBilling`), which follows its subscription's state (a trial's
 * end, a failed payment to update in the portal, a pause to resume, a
 * cancellation to keep the plan from, a scheduled change to cancel) with
 * what it includes, a switch to another plan or billing period that says
 * when it applies before it does, a pause of one to three months, and a
 * one-step cancellation; credits balance + top-up
 * (`WorkspaceCredits`). An app without billing shows the workspaces
 * and the members alone.
 *
 * Markup on `data-settings` hooks; replace any region via its slot — each
 * slot receives {@link WorkspaceSettingsSlotContext}. The logic is
 * `useWorkspaceSettings`, so markup of your own can do the same.
 */
defineOptions({ name: 'WorkspaceSettings' })

const props = withDefaults(defineProps<{
  sections?: WorkspaceSettingsSection[]
  /** Confirm what takes something away: a member removed, the workspace handed over or left, a new invite link. Return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: ConfirmFn
  /** Pricing page path for the "view plans" link. Default: the resolved default-page path. */
  pricingPath?: string
  /** Copy for this component, over `appConfig.backend.labels.settings` and the translations. */
  labels?: LabelOverrides<BackendLabels['settings']>
}>(), { sections: () => ['workspaces', 'members', 'billing', 'credits'], confirm: undefined, pricingPath: undefined, labels: undefined })

const emit = defineEmits({
  'workspace-created': (_workspace: Workspace) => true,
  'workspace-switched': (_id: string) => true,
  'member-invited': (_invitation: WorkspaceInvitation) => true,
  /** The workspace was handed over to this member (the member row's id). */
  'workspace-transferred': (_memberId: string) => true,
  'workspace-left': (_id: string) => true,
  'plan-canceled': () => true,
  'plan-uncanceled': () => true,
  'plan-resumed': () => true,
  'change-canceled': () => true,
  /** The plan switched, or was set to switch at the period's end, to this plan at this interval. */
  'plan-changed': (_plan: string, _interval: PricingInterval) => true,
  /** The plan was set to pause at the period's end, resuming then (epoch ms; `null` when not known). */
  'plan-paused': (_resumesAt: number | null) => true,
  'topped-up': (_key: string) => true,
  'error': (_error: BackendError) => true,
})
const slots = defineSlots<WorkspaceSettingsSlots>()

const root = ref<HTMLElement | null>(null)
const uid = useId()

// After a switch the person made, focus goes to the row of the workspace
// they switched to, not back to the top of the page: once the session says
// it is active, which the auth client refetches after `setActive` resolves.
// A switch that never shows within five seconds lets it go.
const focusTarget = ref<string | null>(null)
let expiry: ReturnType<typeof setTimeout> | undefined
const settleFocus = () => {
  focusTarget.value = null
  clearTimeout(expiry)
}

const settings = useWorkspaceSettings({
  sections: () => props.sections,
  // A getter, so the prop the app passes later is the one asked.
  get confirm() {
    return props.confirm
  },
  pricingPath: () => props.pricingPath,
  labels: () => props.labels,
  id: uid,
  onWorkspaceCreated: created => emit('workspace-created', created),
  onWorkspaceSwitched: (id) => {
    emit('workspace-switched', id)
    clearTimeout(expiry)
    focusTarget.value = id
    expiry = setTimeout(settleFocus, 5000)
  },
  onMemberInvited: invitation => emit('member-invited', invitation),
  onWorkspaceTransferred: memberId => emit('workspace-transferred', memberId),
  onWorkspaceLeft: id => emit('workspace-left', id),
  onPlanCanceled: () => emit('plan-canceled'),
  onPlanUncanceled: () => emit('plan-uncanceled'),
  onPlanResumed: () => emit('plan-resumed'),
  onChangeCanceled: () => emit('change-canceled'),
  onPlanChanged: (plan, interval) => emit('plan-changed', plan, interval),
  onPlanPaused: resumesAt => emit('plan-paused', resumesAt),
  onToppedUp: key => emit('topped-up', key),
  onError: error => emit('error', error),
})
const { workspace, inviteLink, billing, credits, sections: shown, context, message, pending, statusText, confirmation } = settings
const { t } = settings.labels

watch([() => workspace.current.value?.id, focusTarget], ([current, target]) => {
  if (!target || current !== target) return
  const rows = root.value?.querySelectorAll<HTMLElement>('[data-workspace-id]') ?? []
  ;[...rows].find(row => row.dataset.workspaceId === target)?.focus()
  settleFocus()
}, { flush: 'post' })
onBeforeUnmount(settleFocus)

provideWorkspaceSettingsContext({
  labels: settings.labels,
  context,
  slots,
  newName: settings.newName,
  partId: settings.partId,
  section: settings.section,
  packName: settings.packName,
  planName: settings.planName,
})
</script>

<template>
  <div
    ref="root"
    data-backend
    data-settings="root"
    :aria-busy="pending ? 'true' : undefined"
  >
    <template
      v-for="name in shown"
      :key="name"
    >
      <slot
        v-if="name === 'workspaces'"
        name="workspaces"
        v-bind="context"
      >
        <WorkspaceList :workspace="workspace" />
      </slot>
      <slot
        v-else-if="name === 'members'"
        name="members"
        v-bind="context"
      >
        <WorkspaceMembers :workspace="workspace" />
        <WorkspaceInviteLink
          v-if="context.canManageMembers"
          :invite-link="inviteLink"
        />
      </slot>
      <slot
        v-else-if="name === 'billing'"
        name="billing"
        v-bind="context"
      >
        <WorkspaceBilling :billing="billing" />
      </slot>
      <slot
        v-else-if="name === 'credits'"
        name="credits"
        v-bind="context"
      >
        <WorkspaceCredits :credits="credits" />
      </slot>
    </template>
    <!-- A failure interrupts (`alert` is implicitly assertive); a confirmation is read out by the status region below. -->
    <p
      v-if="message"
      data-settings="message"
      :data-tone="message.ok ? 'ok' : 'error'"
      :role="message.ok ? undefined : 'alert'"
    >
      {{ message.text }}
    </p>
    <slot
      name="footer"
      v-bind="context"
    />
    <p
      data-settings="status"
      role="status"
      aria-live="polite"
    >
      {{ statusText }}
    </p>
    <ReauthenticateDialog />
    <ConfirmDialog
      :confirmation="confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmBack')"
    />
  </div>
</template>

<style src="./WorkspaceSettings.css"></style>
