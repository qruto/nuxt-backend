<script setup lang="ts">
import { computed } from 'vue'
import { busyAttributes } from '../../../core/a11y'
import type { ApiKeyRowProps } from '../../../parts'

/**
 * One key of `<ApiKeySettings>`: its name, its status and the two ends of
 * its secret, what it may do, when it was made, ends and was last used, and
 * its buttons while it works: no new secret for a key that may do more than
 * the person. The form that changes or replaces it opens below them.
 */
defineOptions({ name: 'ApiKeyRow' })
const props = defineProps<ApiKeyRowProps>()
const { settings } = props
const { t } = settings.labels

const isWorking = computed(() => props.entry.status === 'active' || props.entry.status === 'stopped')
const form = computed(() => (settings.form.value?.key?.id === props.entry.id ? settings.form.value : null))
const isRevoking = computed(() => settings.pendingAction.value === `revoke:${props.entry.id}`)
const oldSecret = computed(() => settings.oldSecret(props.entry))
</script>

<template>
  <li
    data-api-keys="key"
    :data-status="entry.status"
  >
    <p data-api-keys="key-head">
      <span data-api-keys="key-name">{{ entry.name }}</span>
      <span data-api-keys="key-status">{{ t(`statuses.${entry.status}`) }}</span>
      <code data-api-keys="key-secret">{{ entry.start }}…{{ entry.end }}</code>
    </p>
    <p data-api-keys="key-permissions">
      {{ settings.allowed(entry).join(' · ') }}
    </p>
    <p data-api-keys="key-facts">
      {{ settings.facts(entry).join(' · ') }}
    </p>
    <p
      v-if="entry.status === 'stopped'"
      data-api-keys="key-stopped"
    >
      {{ t('stoppedHint') }}
    </p>
    <p
      v-if="oldSecret"
      data-api-keys="key-old-secret"
    >
      {{ oldSecret }}
    </p>
    <!-- Each button's accessible name says which key it acts on: a list of identical "Change" buttons is no help read out of context. -->
    <div
      v-if="isWorking"
      data-api-keys="key-actions"
    >
      <button
        data-api-keys="edit"
        :data-opens="`edit:${entry.id}`"
        type="button"
        :aria-expanded="form?.kind === 'edit'"
        :aria-label="t('editNamed', { name: entry.name })"
        @click="settings.startEdit(entry)"
      >
        {{ t('edit') }}
      </button>
      <button
        v-if="settings.canReplace(entry)"
        data-api-keys="replace"
        :data-opens="`replace:${entry.id}`"
        type="button"
        :aria-expanded="form?.kind === 'replace'"
        :aria-label="t('replaceNamed', { name: entry.name })"
        @click="settings.startReplace(entry)"
      >
        {{ t('replace') }}
      </button>
      <button
        data-api-keys="revoke"
        type="button"
        v-bind="busyAttributes(isRevoking)"
        :aria-label="isRevoking ? undefined : t('revokeNamed', { name: entry.name })"
        @click="settings.revoke(entry)"
      >
        {{ isRevoking ? t('revoking') : t('revoke') }}
      </button>
    </div>
    <ApiKeyForm
      v-if="form"
      :settings="settings"
    />
  </li>
</template>

<style src="./ApiKeyRow.css"></style>
