<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { WebhookRowProps } from '../../../parts'

/**
 * One webhook of `<WebhookSettings>`: what it is called, how it stands and
 * what helps when it does not work, its address, what it hears, and its
 * buttons. The form that changes it and what was sent to it open below them.
 */
defineOptions({ name: 'WebhookRow' })
const props = defineProps<WebhookRowProps>()
const { settings } = props
const { t } = settings.labels

const name = computed(() => settings.nameOf(props.entry))
const state = computed(() => settings.stateOf(props.entry))
const hint = computed(() => settings.stateHint(props.entry))
const form = computed(() => (settings.form.value?.entry?.id === props.entry.id ? settings.form.value : null))
const showsLog = computed(() => settings.openLog.value === props.entry.id)
const logId = computed(() => settings.partId(`log-${props.entry.id}`))
/** The buttons that act at once: each says so while its action runs. */
const actions = computed(() => [
  ...(props.entry.off
    ? [{ key: 'turnOn', hook: 'turn-on', busy: 'turningOn', run: settings.turnOn } as const]
    : [
        { key: 'test', hook: 'test', busy: 'testing', run: settings.sendTest } as const,
        { key: 'turnOff', hook: 'turn-off', busy: 'turningOff', run: settings.turnOff } as const,
      ]),
  { key: 'remove', hook: 'remove', busy: 'removing', run: settings.remove } as const,
].map(action => ({ ...action, isBusy: settings.pendingAction.value === `${action.key}:${props.entry.id}` })))
</script>

<template>
  <li
    data-webhooks="webhook"
    :data-status="state"
  >
    <p data-webhooks="webhook-head">
      <span data-webhooks="webhook-name">{{ name }}</span>
      <span data-webhooks="webhook-status">{{ t(`statuses.${state}`) }}</span>
    </p>
    <p
      v-if="hint"
      data-webhooks="webhook-hint"
    >
      {{ hint }}
    </p>
    <code data-webhooks="webhook-url">{{ entry.url }}</code>
    <p data-webhooks="webhook-events">
      {{ settings.hears(entry).join(' · ') }}
    </p>
    <!-- Each button's accessible name says which webhook it acts on: a list of identical "Change" buttons is no help read out of context. -->
    <div data-webhooks="webhook-actions">
      <button
        data-webhooks="edit"
        :data-opens="`edit:${entry.id}`"
        type="button"
        :aria-expanded="form?.kind === 'edit'"
        :aria-label="t('editNamed', { name })"
        @click="settings.startEdit(entry)"
      >
        {{ t('edit') }}
      </button>
      <button
        data-webhooks="replace"
        :data-opens="`replace:${entry.id}`"
        type="button"
        :aria-expanded="form?.kind === 'replace'"
        :aria-label="t('replaceNamed', { name })"
        @click="settings.startReplace(entry)"
      >
        {{ t('replace') }}
      </button>
      <button
        data-webhooks="log"
        type="button"
        :aria-expanded="showsLog"
        :aria-controls="showsLog ? logId : undefined"
        :aria-label="t('logNamed', { name })"
        @click="settings.toggleLog(entry)"
      >
        {{ t('log') }}
      </button>
      <button
        v-for="action in actions"
        :key="action.key"
        :data-webhooks="action.hook"
        type="button"
        v-bind="busyAttributes(action.isBusy)"
        :aria-label="action.isBusy ? undefined : t(`${action.key}Named`, { name })"
        @click="action.run(entry)"
      >
        {{ t(action.isBusy ? action.busy : action.key) }}
      </button>
    </div>
    <WebhookForm
      v-if="form"
      :settings="settings"
    />
    <WebhookDeliveries
      v-if="showsLog"
      :id="logId"
      :settings="settings"
      :entry="entry"
    />
  </li>
</template>

<style src="./WebhookRow.css"></style>
