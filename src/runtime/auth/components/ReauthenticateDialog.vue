<script setup lang="ts">
import { nextTick, onMounted, ref, useId, watch } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import type { ReauthenticationStep } from '../composables/use-reauthentication'
import { useReauthenticateDialog } from '../composables/use-reauthenticate-dialog'
import { preparePasskeyPrompt } from '../utils/passkey-prompt'
import { useModalFocus } from '../../core/utils/focus-return'
import { provideReauthenticateDialogContext, type ReauthenticateDialogSlots } from './reauthenticate'
import type { BackendError } from '../../core/utils/backend-error'

/**
 * The "Confirm it's you" dialog, which opens when the server refuses an
 * action with `reauthentication_required`. The person signs in again with a
 * passkey or a code emailed to the account's own address, then the
 * authenticator app's code if the account has one. The action then runs once
 * more (`useReauthentication().withReauthentication`). When the bot check on
 * the code request asks for a click, its widget shows inside the dialog,
 * where the person can reach it. Mount the dialog yourself only in a layout
 * without `<AppShell>`, or to give it slots or labels of your own.
 *
 * It's a native modal `<dialog>`. It takes focus on its first control, keeps
 * it inside, closes on Escape or "Cancel", and gives focus back to the
 * control that had it. When it's canceled, what waits rejects with the
 * refusal.
 *
 * `<AppShell>` renders it when an action first needs it, and the packaged
 * settings components and the admin console render their own. Only one of
 * them opens at a time, yours before the shell's. To write your own markup,
 * use `useReauthenticateDialog`.
 *
 * @example
 * ```vue
 * <!-- A layout without <AppShell>. -->
 * <template>
 *   <slot />
 *   <ReauthenticateDialog />
 * </template>
 * ```
 */
defineOptions({ name: 'ReauthenticateDialog' })

const props = withDefaults(defineProps<{
  /** Copy for this dialog, over `appConfig.backend.labels.reauthenticate` and the translations. */
  labels?: LabelOverrides<BackendLabels['reauthenticate']>
}>(), { labels: undefined })

const emit = defineEmits({
  /** The person signed in again: the waiting action runs once more. */
  'reauthenticated': () => true,
  /** The person closed it: the waiting action rejects. */
  'canceled': () => true,
  /** A step failed: its `BackendError`. Its `message` is the catalog's English sentence; the dialog shows `useLabels('auth').errorMessage(error)`, in the reader's language. */
  'error': (_error: BackendError) => true,
  'step-changed': (_step: ReauthenticationStep) => true,
})
const slots = defineSlots<ReauthenticateDialogSlots>()

const reauth = useReauthenticateDialog({ labels: () => props.labels })
const { t } = reauth.labels
const open = reauth.isOpen
const id = useId()
const titleId = `${id}-title`
const errorId = `${id}-error`
const dialog = ref<HTMLDialogElement | null>(null)

// Whether this browser can run a passkey ceremony, read after mount.
const passkeys = reauth.passkeys

// Opening moves focus to the first step's first control; the dialog leaves
// the page as it closes, and focus goes back where it was (nothing outside
// a modal dialog takes focus while it is open).
const modal = useModalFocus(dialog)
const show = () => modal.show('[data-reauthenticate^="step-"] button, [data-reauthenticate^="step-"] input', preparePasskeyPrompt)

async function hide(): Promise<void> {
  if (reauth.outcome() === 'confirmed') emit('reauthenticated')
  else emit('canceled')
  await modal.hide()
}

watch(open, (now, before) => {
  if (now) void show()
  else if (before) void hide()
})
onMounted(() => {
  if (open.value) void show()
})

// The state is the app's: only the dialog that is open speaks for it.
// Each step replaces the markup that held focus: move it to the new step's first control.
watch(reauth.step, (step) => {
  if (!open.value) return
  emit('step-changed', step)
  void nextTick(() => {
    dialog.value?.querySelector<HTMLElement>('[data-reauthenticate^="step-"] input, [data-reauthenticate^="step-"] button')?.focus()
  })
})

const errorText = reauth.errorText
watch(reauth.error, (failure) => {
  if (failure && open.value) emit('error', failure)
})

provideReauthenticateDialogContext({
  labels: reauth.labels,
  passkeys,
  byPerson: action => () => {
    if (reauth.isPending.value) return
    void action()
  },
  sentId: `${id}-sent`,
  errorId,
  describesError: () => !slots.error,
  errorText,
})

const cancel = () => reauth.cancel()
</script>

<template>
  <dialog
    v-if="open"
    ref="dialog"
    data-backend
    data-reauthenticate="dialog"
    data-state="open"
    :aria-labelledby="titleId"
    :aria-busy="reauth.isPending.value ? 'true' : undefined"
    :data-loading="reauth.isPending.value ? '' : undefined"
    @cancel.prevent="cancel"
  >
    <h2
      :id="titleId"
      data-reauthenticate="title"
    >
      {{ t('title') }}
    </h2>
    <p data-reauthenticate="intro">
      {{ t('intro') }}
    </p>
    <slot
      v-if="reauth.step.value === 'choose'"
      name="choose"
      v-bind="reauth"
    >
      <ReauthenticatePasskey :flow="reauth" />
    </slot>
    <slot
      v-else-if="reauth.step.value === 'verify-code'"
      name="verify-code"
      v-bind="reauth"
    >
      <ReauthenticateCode :flow="reauth" />
    </slot>
    <slot
      v-else
      name="two-factor"
      v-bind="reauth"
    >
      <ReauthenticateTwoFactor :flow="reauth" />
    </slot>
    <slot
      v-if="errorText"
      name="error"
      v-bind="reauth"
    >
      <p
        :id="errorId"
        data-reauthenticate="error"
        role="alert"
      >
        {{ errorText }}
      </p>
    </slot>
    <div data-reauthenticate="actions">
      <slot
        name="footer"
        v-bind="reauth"
      />
      <button
        data-reauthenticate="cancel"
        type="button"
        @click="cancel"
      >
        {{ t('cancel') }}
      </button>
    </div>
  </dialog>
</template>

<style src="./ReauthenticateDialog.css"></style>
