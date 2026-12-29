import { computed, type ComputedRef, type MaybeRefOrGetter, ref, toValue } from 'vue'
import { busyAttributes } from '../../core/a11y'
import { alertDevice, alertSessions, type SignInAlert, type SignInAlertsApi, useSignInAlertsState } from '../components/account/security-alerts'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { defineBindings } from '../../core/utils/bindings'
import { DATE_AND_TIME, formatDate } from '../../core/utils/format'
import { type LabelGroupOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { type SessionInfo, type SessionsApi, useSessions } from './use-sessions'

export type { SignInAlert } from '../components/account/security-alerts'

export interface UseSignInAlertsOptions {
  /** Override the injected `api.backend`: `listSignInAlerts`, and the session functions a sign-out uses. */
  api?: SignInAlertsApi & SessionsApi
  /** Copy for the alerts, over app config and the translations: the `security` group's alert keys. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'security'> | undefined>
}

export interface UseSignInAlertsReturn {
  /** The account's latest sign-ins from a device it had not used before, and with its recovery code, newest first and live. `[]` signed out, `undefined` until the first read lands. */
  alerts: ComputedRef<SignInAlert[] | undefined>
  /** `true` until the first read lands. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while `signOut` runs. */
  isPending: ComputedRef<boolean>
  /** Why the last sign-out failed, else why the alerts could not be read, else `null`. A sign-out clears its own failure when the next one starts. */
  error: ComputedRef<BackendError | null>
  /** The device an alert names, in words: `Firefox · macOS`, `Browser · iOS`, or "Unknown device". */
  device: (alert: SignInAlert) => string
  /** When it signed in, in the person's language. */
  date: (alert: SignInAlert) => string
  /** The alert as one sentence: "New sign-in from Firefox · macOS, 3/11/2026, 09:12", or the recovery code's. */
  sentence: (alert: SignInAlert) => string
  /** A session of the alert's device that is still signed in, another browser's before this one's; `undefined` once they all ended. Its `current` says it is this browser's. */
  sessionOf: (alert: SignInAlert) => SessionInfo | undefined
  /** Whether a sign-out applies: the device is still signed in, in a session that is not this browser's. */
  canSignOut: (alert: SignInAlert) => boolean
  /** Sign the alert's device out of every session it opened, but for this browser's. The list of sessions updates on its own. Rejects with the failure, which `error` also holds. */
  signOut: (alert: SignInAlert) => Promise<void>
  /** What the status says: "No new device has signed in to your account." once the list is empty; empty otherwise. */
  status: ComputedRef<string>
  /** The alerts' words, for markup of your own: the `security` group (`alertSignOut`, `thisDevice`, …). */
  labels: UseLabelsReturn<'security'>
  /**
   * Attribute bindings, with the accessibility attributes, for markup of
   * your own. Spread `root`, `status` and `error` as they are
   * (`v-bind="alerts.bind.root"`); `alert` and `signOut` are functions of
   * one alert that return its attributes (`v-bind="alerts.bind.signOut(alert)"`).
   */
  bind: {
    /** The list: `data-alerts="root"`, busy while the alerts load or a sign-out runs. */
    readonly root: Record<string, unknown>
    /** One alert's row: `data-state` says a new device or the recovery code. */
    alert: (alert: SignInAlert) => Record<string, unknown>
    /** One alert's sign-out button: its click, `aria-disabled` while it signs out, named after the device and the time. */
    signOut: (alert: SignInAlert) => Record<string, unknown>
    /** A polite live region, always in the page: put `status` in it. */
    readonly status: Record<string, unknown>
    /** An alert for `error`: render it while `error` is set, with `labels.errorMessage(error)` in it. */
    readonly error: Record<string, unknown>
  }
}

/** An alert's key: the time and the session it opened. */
const keyOf = (alert: SignInAlert) => `${alert.at}:${alert.sessionId ?? ''}`

/**
 * What an account shows around its sign-ins, without the markup: the
 * latest sign-ins from a device it had not used before, and with its
 * recovery code (the ones the person is also emailed about), each with its
 * device and time, and a button that signs that device out while it is
 * still signed in and is not this browser. `<SecuritySettings>`' Alerts
 * section is this with the package's markup. Reads `listSignInAlerts` and
 * the session functions of `backend/backend.ts`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const signIns = useSignInAlerts()
 * const { t } = signIns.labels
 * </script>
 * <template>
 *   <ul v-bind="signIns.bind.root">
 *     <li v-for="alert in signIns.alerts.value" :key="`${alert.at}:${alert.sessionId ?? ''}`" v-bind="signIns.bind.alert(alert)">
 *       {{ signIns.sentence(alert) }}
 *       <button v-if="signIns.canSignOut(alert)" v-bind="signIns.bind.signOut(alert)">{{ t('alertSignOut') }}</button>
 *     </li>
 *   </ul>
 *   <p v-bind="signIns.bind.status">{{ signIns.status.value }}</p>
 * </template>
 * ```
 */
export function useSignInAlerts(options: UseSignInAlertsOptions = {}): UseSignInAlertsReturn {
  const labels = useLabels('security', () => toValue(options.labels))
  const read = useSignInAlertsState(options.api)
  const sessions = useSessions(options.api ? { api: options.api } : {})
  const signingOut = ref<string | null>(null)
  const failure = ref<BackendError | null>(null)

  const device = (alert: SignInAlert) => alertDevice(alert, labels.t)
  const date = (alert: SignInAlert) => formatDate(alert.at, DATE_AND_TIME, labels.locale.value)
  const sentence = (alert: SignInAlert) => labels.t(alert.recovery ? 'alertRecovery' : 'alertNewDevice', { device: device(alert), date: date(alert) })
  const live = (alert: SignInAlert) => alertSessions(alert, sessions.sessions.value)
  const elsewhere = (alert: SignInAlert) => live(alert).filter(session => !session.current)
  const sessionOf = (alert: SignInAlert) => elsewhere(alert)[0] ?? live(alert)[0]
  const canSignOut = (alert: SignInAlert) => elsewhere(alert).length > 0

  async function signOut(alert: SignInAlert): Promise<void> {
    const open = elsewhere(alert)
    if (!open.length || signingOut.value) return
    failure.value = null
    signingOut.value = keyOf(alert)
    try {
      for (const session of open) await sessions.revoke(session.id)
    }
    catch (cause) {
      failure.value = failureOf(cause)
      throw cause
    }
    finally {
      signingOut.value = null
    }
  }

  const isPending = computed(() => signingOut.value !== null)
  const error = computed(() => failure.value ?? read.error.value)
  const status = computed(() => (!read.error.value && read.alerts.value?.length === 0 ? labels.t('alertsEmpty') : ''))

  return {
    alerts: read.alerts,
    isLoading: read.isLoading,
    isReady: read.isReady,
    isPending,
    error,
    device,
    date,
    sentence,
    sessionOf,
    canSignOut,
    signOut,
    status,
    labels,
    bind: defineBindings({
      root: () => ({ 'data-alerts': 'root', 'aria-busy': read.isLoading.value || isPending.value ? 'true' : undefined }),
      alert: (alert: SignInAlert) => ({ 'data-alerts': 'alert', 'data-state': alert.recovery ? 'recovery' : 'new-device' }),
      signOut: (alert: SignInAlert) => {
        const pending = signingOut.value === keyOf(alert)
        return {
          'type': 'button',
          'data-alerts': 'sign-out',
          ...busyAttributes(pending),
          'aria-label': pending ? undefined : labels.t('alertSignOutNamed', { device: device(alert), date: date(alert) }),
          'onClick': () => {
            if (!signingOut.value) signOut(alert).catch(() => {})
          },
        }
      },
      status: () => ({ 'role': 'status', 'aria-live': 'polite', 'data-alerts': 'status' }),
      error: () => ({ 'role': 'alert', 'data-alerts': 'error' }),
    }),
  }
}
