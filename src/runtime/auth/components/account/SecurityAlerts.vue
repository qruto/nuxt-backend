<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { SecurityAlertsProps } from '../../../parts'
import { alertDevice, alertSessions, type SignInAlert } from './security-alerts'
import { injectSecuritySettingsContext } from './security-settings'

/**
 * `<SecuritySettings>`'s Alerts section: the account's latest sign-ins from
 * a device it had not used before, and with its recovery code, each with
 * its device and time. While the device is still signed in, its row signs
 * it out of every session it opened in one click; this browser's own is
 * marked.
 */
defineOptions({ name: 'SecurityAlerts' })
const props = defineProps<SecurityAlertsProps>()
const view = injectSecuritySettingsContext('SecurityAlerts')
const { t, errorMessage } = view.labels

const list = computed(() => props.alerts.alerts.value ?? [])
/** The sessions of an alert's device that are still signed in. */
const live = (alert: SignInAlert) => alertSessions(alert, view.context.value.sessions.sessions.value)
const elsewhere = (alert: SignInAlert) => live(alert).filter(session => !session.current)
const busy = (alert: SignInAlert) => elsewhere(alert).some(session => view.busy(`session:${session.id}`))
function signOut(alert: SignInAlert): void {
  for (const session of elsewhere(alert)) void view.revokeSession(session)
}
const device = (alert: SignInAlert) => alertDevice(alert, t)
const sentence = (alert: SignInAlert) => t(alert.recovery ? 'alertRecovery' : 'alertNewDevice', { device: device(alert), date: view.date(alert.at) })
</script>

<template>
  <section
    data-security="section-alerts"
    tabindex="-1"
    :aria-busy="alerts.isLoading.value || undefined"
  >
    <h2 data-security="section-title">
      {{ t('alerts') }}
    </h2>
    <p
      v-if="alerts.error.value"
      data-security="alerts-error"
      role="alert"
    >
      {{ errorMessage(alerts.error.value) }}
    </p>
    <p
      v-else-if="alerts.alerts.value && !list.length"
      data-security="alerts-empty"
    >
      {{ t('alertsEmpty') }}
    </p>
    <ul
      v-if="list.length"
      data-security="alert-list"
    >
      <li
        v-for="alert in list"
        :key="`${alert.at}:${alert.sessionId ?? ''}`"
        data-security="alert"
        :data-state="alert.recovery ? 'recovery' : 'new-device'"
      >
        <span data-security="alert-text">{{ sentence(alert) }}</span>
        <button
          v-if="elsewhere(alert).length"
          data-security="alert-revoke"
          type="button"
          v-bind="busyAttributes(busy(alert))"
          :aria-label="busy(alert) ? undefined : t('alertSignOutNamed', { device: device(alert), date: view.date(alert.at) })"
          @click="signOut(alert)"
        >
          {{ busy(alert) ? t('revoking') : t('alertSignOut') }}
        </button>
        <span
          v-else-if="live(alert).length"
          data-security="current-badge"
        >{{ t('thisDevice') }}</span>
      </li>
    </ul>
  </section>
</template>

<style src="./SecurityAlerts.css"></style>
