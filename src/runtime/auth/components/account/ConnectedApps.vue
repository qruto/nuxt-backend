<script setup lang="ts">
import { computed, ref } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import { type BackendLabels, type LabelOverrides, useLabels } from '../../../core/composables/use-labels'
import { type BackendError, failureOf } from '../../../core/utils/backend-error'
import { type ConfirmFn, useConfirmation } from '../../../core/utils/confirmation'
import { focusStranded, focusedIn, returnFocus } from '../../../core/utils/focus-return'
import { formatDate } from '../../../core/utils/format'
import { type ConnectedApp, useConnectedApps } from '../../composables/use-connected-apps'
import { useSettingsMessage } from '../../utils/settings-message'

/**
 * The AI assistants a person connected to the app, each with the workspace
 * it works in, what it may do, when it last did something, and a button that
 * ends its access at once. Above them is the address that connects one more,
 * with a button that copies it. Its logic is `useConnectedApps`, for markup
 * of your own.
 *
 * The module registers a ready-made page that renders this component (module
 * option `pages.connectedApps`), in an app whose backend has `agents`. Style
 * it by its `data-connected-apps` attributes. Disconnecting asks first,
 * through the `confirm` prop or, without one, the component's own dialog.
 */
defineOptions({ name: 'ConnectedApps' })

const props = withDefaults(defineProps<{
  /** Confirm that an assistant loses its access; return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: ConfirmFn
  /** Copy for this component, over `appConfig.backend.labels.connectedApps` and the translations. */
  labels?: LabelOverrides<BackendLabels['connectedApps']>
}>(), { confirm: undefined, labels: undefined })

const emit = defineEmits({
  disconnected: (_id: string) => true,
  error: (_error: BackendError) => true,
})

const { apps, address, isLoading, error, disconnect } = useConnectedApps()
const labels = useLabels('connectedApps', () => props.labels)
const { t, errorMessage, locale } = labels
const { note, message } = useSettingsMessage()
const confirmation = useConfirmation(() => props.confirm)
/** The connection being ended, or `null`. */
const ending = ref<string | null>(null)
const root = ref<HTMLElement | null>(null)
const said = ref<HTMLElement | null>(null)

const date = (value: number) => formatDate(value, { dateStyle: 'medium' }, locale.value)
/** What an assistant may do, in the person's words: a label is plain text, or the key of a label of the app's. */
const permissionsOf = (connection: ConnectedApp) => connection.permissions.map(({ name, label }) => ({ name, label: labels.lookup(label) ?? label }))
// A list that failed to load says why where it would be; a failure to disconnect shows in the message.
const failedToLoad = computed(() => (apps.value === undefined && error.value ? errorMessage(error.value) : null))

async function copy(): Promise<void> {
  const text = address.value
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    note.value = { ok: true, text: () => t('copied') }
  }
  catch {
    // A browser may refuse the clipboard, and has none without https: the address is on screen to copy by hand.
    note.value = { ok: false, text: () => t('copyFailed') }
  }
}

async function end(connection: ConnectedApp): Promise<void> {
  if (ending.value) return
  const names = { app: connection.app.name, workspace: connection.workspace.name }
  const pressed = focusedIn(root.value)
  if (!await confirmation.ask(t('disconnectConfirm', names))) return
  ending.value = connection.id
  try {
    await disconnect(connection.id)
    note.value = { ok: true, text: () => t('disconnected', names) }
    emit('disconnected', connection.id)
  }
  catch (cause) {
    note.value = { ok: false, text: () => errorMessage(cause) }
    emit('error', failureOf(cause))
  }
  finally {
    ending.value = null
  }
  // Its row goes with the next read, and the button with it: focus moves to what happened.
  if (pressed) setTimeout(() => focusStranded(pressed) && returnFocus(said.value), 0)
}
</script>

<template>
  <div
    ref="root"
    data-backend
    data-connected-apps="root"
    :aria-busy="isLoading || ending !== null || undefined"
  >
    <section
      v-if="address"
      data-connected-apps="add"
    >
      <h2 data-connected-apps="section-title">
        {{ t('add') }}
      </h2>
      <p data-connected-apps="hint">
        {{ t('addHint') }}
      </p>
      <div data-connected-apps="address">
        <input
          data-connected-apps="address-input"
          type="text"
          readonly
          :value="address"
          :aria-label="t('address')"
          @focus="($event.target as HTMLInputElement).select()"
        >
        <button
          data-connected-apps="copy"
          type="button"
          @click="copy()"
        >
          {{ t('copy') }}
        </button>
      </div>
    </section>
    <section data-connected-apps="connected">
      <h2 data-connected-apps="section-title">
        {{ t('list') }}
      </h2>
      <p
        v-if="isLoading"
        data-connected-apps="note"
        role="status"
        aria-live="polite"
      >
        {{ t('loading') }}
      </p>
      <p
        v-else-if="failedToLoad"
        data-connected-apps="note"
        data-tone="error"
        role="alert"
      >
        {{ failedToLoad }}
      </p>
      <p
        v-else-if="!apps?.length"
        data-connected-apps="note"
        role="status"
        aria-live="polite"
      >
        {{ t('empty') }}
      </p>
      <ul
        v-else
        data-connected-apps="list"
      >
        <li
          v-for="connection in apps"
          :key="connection.id"
          data-connected-apps="app"
        >
          <div data-connected-apps="details">
            <p data-connected-apps="name">
              <strong>{{ connection.app.name }}</strong>
              <span
                data-connected-apps="origin"
                :data-tone="connection.app.host ? 'ok' : 'warn'"
              >{{ connection.app.host ?? t('unproven') }}</span>
            </p>
            <p data-connected-apps="workspace">
              {{ t('worksIn', { workspace: connection.workspace.name }) }}
            </p>
            <ul
              v-if="connection.permissions.length > 0"
              data-connected-apps="permissions"
            >
              <li
                v-for="permission in permissionsOf(connection)"
                :key="permission.name"
                data-connected-apps="permission"
              >
                {{ permission.label }}
              </li>
            </ul>
            <p
              v-else
              data-connected-apps="no-permissions"
            >
              {{ t('noPermissions') }}
            </p>
            <p data-connected-apps="dates">
              {{ t('connectedOn', { date: date(connection.connectedAt) }) }} · {{ t('lastUsed', { date: date(connection.lastUsedAt) }) }}
            </p>
          </div>
          <button
            data-connected-apps="disconnect"
            type="button"
            v-bind="busyAttributes(ending === connection.id)"
            :aria-label="ending === connection.id ? undefined : t('disconnectNamed', { app: connection.app.name, workspace: connection.workspace.name })"
            @click="end(connection)"
          >
            {{ ending === connection.id ? t('disconnecting') : t('disconnect') }}
          </button>
        </li>
      </ul>
    </section>
    <p
      v-if="message"
      ref="said"
      tabindex="-1"
      data-connected-apps="message"
      :data-tone="message.ok ? 'ok' : 'error'"
      :role="message.ok ? 'status' : 'alert'"
      :aria-live="message.ok ? 'polite' : undefined"
    >
      {{ message.text }}
    </p>
    <ConfirmDialog
      :confirmation="confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmCancel')"
    />
  </div>
</template>

<style src="./ConnectedApps.css"></style>
