<script setup lang="ts">
import { computed, h, ref, watch } from 'vue'
import { valueLabel, type BackendLabels, type LabelOverrides } from '../../../core/composables/use-labels'
import type { InvitationDetails } from '../../composables/use-workspace'
import { useAcceptInvitation } from '../../composables/use-accept-invitation'
import type { BackendError } from '../../../core/utils/backend-error'
import { useOutcomeFocus } from '../../../core/utils/focus-return'
import { SingleRoot, VNodes } from '../../../core/utils/vnodes'
import { provideAcceptInvitationContext, type AcceptInvitationSlots, type AcceptInvitationActionsContext } from './accept-invitation'

/**
 * Accept/decline UI for a workspace-invitation link
 * (`/accept-invitation?id=<invitationId>` — the URL invitation emails point
 * at). Loads the invitation, shows who invited the user to which workspace,
 * and offers Accept / Decline (`AcceptInvitationActions`). Accepting joins
 * the workspace and (by default) makes it the active one.
 *
 * The Nuxt module registers a ready-made page rendering this component
 * (module option `pages.acceptInvitation`). Markup with `data-invitation`
 * attributes, or replace any state via its slot (each receives the loaded
 * invitation and the actions).
 * The logic is `useAcceptInvitation`, so markup of your own can do the same.
 *
 * @example
 * ```vue
 * <AcceptInvitation @accepted="navigateTo('/')" />
 * ```
 */
defineOptions({ name: 'AcceptInvitation' })

const props = withDefaults(defineProps<{
  /** Invitation id. Defaults to the `id` query parameter of the current URL. */
  invitationId?: string
  /** Make the joined workspace active after accepting. Default `true`. */
  activate?: boolean
  /** Copy for this component, over `appConfig.backend.labels.invitation` and the translations. */
  labels?: LabelOverrides<BackendLabels['invitation']>
}>(), { invitationId: undefined, activate: true, labels: undefined })

const emit = defineEmits({
  accepted: (_invitation: InvitationDetails) => true,
  declined: (_invitation: InvitationDetails) => true,
  error: (_error: BackendError) => true,
})
const slots = defineSlots<AcceptInvitationSlots>()

const view = useAcceptInvitation({ invitationId: () => props.invitationId, activate: () => props.activate, labels: () => props.labels })
const { t, rich } = view.labels
provideAcceptInvitationContext(view.labels)
const { state, invitation, answering } = view
const pending = view.isPending
const failureText = view.errorText
// Every failure, of the read and of an answer, is handed to the app once.
watch(view.error, (failure) => {
  if (failure) emit('error', failure)
})

/** Answer for the person: the outcome is on screen, and handed to the app. */
async function run(action: 'accept' | 'decline'): Promise<void> {
  const current = invitation.value
  const answered = await view[action]().catch(() => false)
  if (!answered || !current) return
  if (action === 'accept') emit('accepted', current)
  else emit('declined', current)
}

const context = computed<AcceptInvitationActionsContext>(() => ({
  invitation: invitation.value,
  accept: () => run('accept'),
  decline: () => run('decline'),
  isPending: view.isPending.value,
  error: view.error.value ? view.labels.errorMessage(view.error.value) : '',
  answering: answering.value,
}))
// Keyed by the state only where the app has a slot for it: the package's own
// markup stays mounted through them all.
const slotProps = computed(() => ({ ...context.value, key: slots[state.value] ? state.value : 'default' }))

// The answer takes the buttons away: focus moves to the sentence that says it.
const root = ref<HTMLElement | null>(null)
const note = ref<HTMLElement | null>(null)
const { remember } = useOutcomeFocus(root, note, () => state.value === 'accepted' || state.value === 'declined')

/** Who invited the person to which workspace, the names in bold, in the reader's language. */
const invited = computed(() => {
  const current = invitation.value
  if (!current) return null
  const names = { inviter: h('strong', current.inviterEmail), workspace: h('strong', current.workspaceName) }
  return current.role ? rich('invitedAs', { ...names, role: valueLabel(view.labels, 'invitation', 'roles', current.role) }) : rich('invited', names)
})

// In the template: Every message is a live region, so a screen reader hears
// the outcome of the load and of each action without the page moving focus: a
// dead link or a failure interrupts (`alert`), everything else waits its turn
// (`status`). The wrapper reads as busy while the invitation loads and while
// an accept/decline is in flight.
</script>

<template>
  <SingleRoot>
    <slot
      :name="state"
      v-bind="slotProps"
    >
      <div
        ref="root"
        data-backend
        :data-invitation="state"
        :aria-busy="state === 'loading' || pending ? 'true' : undefined"
        :data-loading="state === 'loading' ? '' : undefined"
        @click.capture="remember"
      >
        <p
          v-if="state === 'loading'"
          data-invitation="message"
          role="status"
          aria-live="polite"
        >
          {{ t('loading') }}
        </p>
        <p
          v-else-if="state === 'missing'"
          data-invitation="message"
          role="alert"
        >
          {{ t('missing') }}
        </p>
        <p
          v-else-if="state === 'error'"
          data-invitation="message"
          role="alert"
        >
          {{ failureText }}
        </p>
        <p
          v-else-if="state === 'accepted'"
          ref="note"
          tabindex="-1"
          data-invitation="message"
          role="status"
          aria-live="polite"
        >
          {{ t('accepted', { workspace: invitation?.workspaceName ?? t('theWorkspace') }) }}
          <!-- Decoration, not content: kept off the accessible name. -->
          <span
            data-invitation="icon"
            aria-hidden="true"
          >🎉</span>
        </p>
        <p
          v-else-if="state === 'declined'"
          ref="note"
          tabindex="-1"
          data-invitation="message"
          role="status"
          aria-live="polite"
        >
          {{ t('declined') }}
        </p>
        <template v-else-if="state === 'ready'">
          <p
            data-invitation="message"
            role="status"
            aria-live="polite"
          >
            <VNodes :nodes="invited" />
          </p>
          <AcceptInvitationActions :invitation="context" />
        </template>
      </div>
    </slot>
  </SingleRoot>
</template>

<style src="./AcceptInvitation.css"></style>
