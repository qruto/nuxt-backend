<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import { useSecuritySettings } from '../../composables/use-security-settings'
import { focusedIn, focusStranded, returnFocus } from '../../../core/utils/focus-return'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import { provideSecuritySettingsContext, type SecuritySection, type SecuritySettingsSlots, type SecuritySlotContext } from './security-settings'
import { type BackendError, failureOf } from '../../../core/utils/backend-error'

/**
 * Everything that guards the account: passkeys, the authenticator app,
 * sessions, sign-in alerts and signing out. A person adds, renames or
 * removes a passkey, and signs out one device or all the others. Each of the
 * latest sign-ins from a new device has a button that signs the device out,
 * while its session lasts. The account's export and deletion are in
 * `<AccountData>`, which the security page renders beside it. To write your
 * own markup, use `useSecuritySettings` with a `<ReauthenticateDialog>`
 * beside it, for the actions that ask for a recent sign-in.
 *
 * It's built from the parts `SecurityPasskeys`, `SecurityTwoFactor` and
 * `SecuritySessions`. Style it by its `data-security` attributes, or replace
 * a region through its slot, which receives `SecuritySlotContext`.
 * Destructive actions ask first, through the `confirm` prop or, without one,
 * the component's own confirmation dialog.
 *
 * Adding or removing a passkey, and turning the authenticator app on or off,
 * takes a recent sign-in. When the session's is older,
 * `<ReauthenticateDialog>` (rendered here) asks the person to confirm it's
 * them, then the action runs again. Revoking a session never asks.
 */
defineOptions({ name: 'SecuritySettings' })

const props = withDefaults(defineProps<{
  sections?: SecuritySection[]
  /** Confirm destructive actions; return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: (message: string) => boolean | Promise<boolean>
  /** Copy for this component, over `appConfig.backend.labels.security` and the translations. */
  labels?: LabelOverrides<BackendLabels['security']>
}>(), { sections: () => ['passkeys', 'two-factor', 'sessions', 'alerts', 'danger'], confirm: undefined, labels: undefined })

const emit = defineEmits({
  'passkey-added': () => true,
  'passkey-removed': (_id: string) => true,
  'two-factor-enabled': () => true,
  'two-factor-disabled': () => true,
  'session-revoked': (_id: string) => true,
  'sessions-revoked': () => true,
  'signed-out': () => true,
  'error': (_error: BackendError) => true,
})
const slots = defineSlots<SecuritySettingsSlots>()

const security = useSecuritySettings({
  // A getter, so the prop the app passes later is the one asked.
  get confirm() {
    return props.confirm
  },
  labels: () => props.labels,
})
const { passkeys, twoFactor, sessions, alerts, confirmation, message, busy } = security
const { t } = security.labels
const root = ref<HTMLElement | null>(null)

/**
 * After an action, the button pressed may be gone (a revoked session, a
 * removed passkey) or have nothing left to do (no other session to sign
 * out). If it held focus, focus moves to the outcome, or to the next button
 * of its section, or to the section, never to the page. `field` selects
 * what the action opened for the person to fill in, which comes first.
 */
async function settleFocus(pressed: HTMLElement, section: HTMLElement | null, field?: string): Promise<void> {
  await nextTick()
  if (!focusStranded(pressed)) return
  const opened = field ? section?.querySelector<HTMLElement>(field) : null
  const outcome = root.value?.querySelector<HTMLElement>('[data-security="message"]')
  const next = section?.isConnected ? [...section.querySelectorAll<HTMLButtonElement>('button')].find(button => !button.disabled) : undefined
  returnFocus(opened ?? outcome ?? next ?? (section?.isConnected ? section : null))
}

/**
 * Run one of the composable's actions for the parts: its event once it
 * happened, `error` when it failed (the message says why), then focus
 * settles. A second press of a busy button does nothing: the button stays
 * focusable (`aria-disabled`) rather than `disabled`, which would drop
 * focus to the page.
 */
async function act(action: () => Promise<boolean>, done?: () => void, field?: string): Promise<void> {
  // Asked before the action: its outcome may take the button, and its row, away.
  const pressed = focusedIn(root.value)
  const section = pressed?.closest<HTMLElement>('section') ?? null
  try {
    if (await action()) done?.()
  }
  catch (cause) {
    emit('error', failureOf(cause))
  }
  if (pressed) await settleFocus(pressed, section, field)
}

const signOut = () => act(security.signOut, () => emit('signed-out'))

const context = computed<SecuritySlotContext>(() => ({
  user: security.user.value,
  passkeys,
  twoFactor,
  sessions,
  alerts,
  message: message.value,
  isPending: security.isPending.value,
  pendingAction: security.pendingAction.value,
  signOut,
}))

provideSecuritySettingsContext({
  labels: security.labels,
  context,
  slots,
  busy,
  date: security.date,
  editing: security.editing,
  editName: security.editName,
  passkeyName: security.passkeyName,
  addPasskey: () => act(security.addPasskey, () => emit('passkey-added')),
  removePasskey: row => act(() => security.removePasskey(row), () => emit('passkey-removed', row.id)),
  recoveryCode: security.recoveryCode,
  setPasskeyOnly: on => act(() => security.setPasskeyOnly(on)),
  twoFactorCode: security.twoFactorCode,
  backupCodes: security.backupCodes,
  startTwoFactor: () => act(security.startTwoFactor, undefined, '[data-security="input-two-factor-code"]'),
  confirmTwoFactor: () => act(security.confirmTwoFactor, () => emit('two-factor-enabled')),
  disableTwoFactor: () => act(security.disableTwoFactor, () => emit('two-factor-disabled')),
  regenerateBackupCodes: () => act(security.regenerateBackupCodes),
  saveRename: row => act(() => security.saveRename(row)),
  // Renaming swaps the name for a field: focus it, since the person asked for it.
  startRename: (row) => {
    security.startRename(row)
    void nextTick(() => root.value?.querySelector<HTMLElement>('[data-security="input-passkey-name"]')?.focus())
  },
  revokeSession: row => act(() => security.revokeSession(row), () => emit('session-revoked', row.id)),
  revokeOthers: () => act(security.revokeOthers, () => emit('sessions-revoked')),
  deviceName: security.deviceName,
})
</script>

<template>
  <div
    ref="root"
    data-backend
    data-security="root"
    :aria-busy="security.isPending.value ? 'true' : undefined"
  >
    <template
      v-for="section in sections"
      :key="section"
    >
      <slot
        v-if="section === 'passkeys'"
        name="passkeys"
        v-bind="context"
      >
        <SecurityPasskeys :passkeys="passkeys" />
      </slot>
      <slot
        v-else-if="section === 'two-factor'"
        name="two-factor"
        v-bind="context"
      >
        <SecurityTwoFactor :two-factor="twoFactor" />
      </slot>
      <slot
        v-else-if="section === 'sessions'"
        name="sessions"
        v-bind="context"
      >
        <SecuritySessions :sessions="sessions" />
      </slot>
      <slot
        v-else-if="section === 'alerts'"
        name="alerts"
        v-bind="context"
      >
        <SecurityAlerts :alerts="alerts" />
      </slot>
      <slot
        v-else-if="section === 'danger'"
        name="danger"
        v-bind="context"
      >
        <section
          data-security="section-danger"
          tabindex="-1"
        >
          <h2 data-security="section-title">
            {{ t('danger') }}
          </h2>
          <button
            data-security="sign-out"
            type="button"
            v-bind="busyAttributes(busy('sign-out'))"
            @click="signOut"
          >
            {{ busy('sign-out') ? t('signingOut') : t('signOut') }}
          </button>
        </section>
      </slot>
    </template>
    <!-- A failure interrupts (`alert` is implicitly assertive); a confirmation waits its turn as a polite status. Focus rests here when the button pressed went with the action. -->
    <p
      v-if="message"
      data-security="message"
      tabindex="-1"
      :data-tone="message.ok ? 'ok' : 'error'"
      :role="message.ok ? 'status' : 'alert'"
      :aria-live="message.ok ? 'polite' : undefined"
    >
      {{ message.text }}
    </p>
    <slot
      name="footer"
      v-bind="context"
    />
    <ReauthenticateDialog />
    <ConfirmDialog
      :confirmation="confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmCancel')"
    />
  </div>
</template>

<style src="./SecuritySettings.css"></style>
