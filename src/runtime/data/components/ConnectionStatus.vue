<script setup lang="ts">
import { computed } from 'vue'
import type { BackendLabels, LabelOverrides } from '../../core/composables/use-labels'
import { useConnectionStatus } from '../composables/use-connection-status'
import type { ConnectionStatusSlotContext, ConnectionStatusSlots } from './connection-status'

/**
 * The live connection's state, in words, for a person: nothing while it is
 * up; "Reconnecting…" once a drop has lasted `delay`; "You're offline." as
 * soon as the browser is; and how many changes wait to be sent meanwhile.
 * Display only: the client reconnects and sends the waiting changes on its
 * own, and the browser asks before a tab with unsent changes closes.
 * The logic is `useConnectionStatus`, so markup of your own can do the same.
 *
 * Every ready-made page shows it in its status region, and says nothing
 * there while the app shows one of its own, in a layout around the page.
 * It reads the client's connection state once the client has a connection,
 * never opening one itself, and the browser's online state, in the browser
 * only, and shows what they say once mounted, so a server render and its
 * hydration agree.
 *
 * An always-mounted polite live region (`data-connection="status"`, with
 * `data-state`), its copy from the `connection` labels, and a slot for
 * words or an indicator of your own.
 *
 * @example
 * ```vue
 * <ConnectionStatus :delay="3000" />
 * ```
 */
defineOptions({ name: 'ConnectionStatus' })

const props = withDefaults(defineProps<{
  /** How long a dropped connection lasts, in milliseconds, before it is shown. Going offline shows at once. */
  delay?: number
  /** Copy for this component, over `appConfig.backend.labels.connection` and the translations. */
  labels?: LabelOverrides<BackendLabels['connection']>
}>(), { delay: 1500, labels: undefined })
defineEmits({})
defineSlots<ConnectionStatusSlots>()

const connection = useConnectionStatus({ delay: () => props.delay, labels: () => props.labels })
const { t } = connection.labels
const context = computed<ConnectionStatusSlotContext>(() => ({ status: connection.status.value, pendingChanges: connection.pendingChanges.value }))

// In the template: The live region stays mounted, empty while the connection
// is up, so a drop is announced when its words appear in it.
</script>

<template>
  <div
    data-backend
    data-connection="status"
    :data-state="context.status"
    role="status"
    aria-live="polite"
  >
    <slot v-bind="context">
      <p
        v-if="context.status !== 'online'"
        data-connection="message"
      >
        {{ context.status === 'offline' ? t('offline') : t('reconnecting') }}{{ context.pendingChanges > 0 ? ` ${t('pending', { count: context.pendingChanges })}` : '' }}
      </p>
    </slot>
  </div>
</template>

<style src="./ConnectionStatus.css"></style>
