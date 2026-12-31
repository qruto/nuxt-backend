<script setup lang="ts">
import type { ApiKeySecretProps } from '../../../parts'

/**
 * A new secret of `<ApiKeySettings>`, with a button that copies it: on the
 * page until the person closes it, and never shown again.
 */
defineOptions({ name: 'ApiKeySecret' })
const props = defineProps<ApiKeySecretProps>()
const { settings } = props
const { t } = settings.labels
const { partId, copyState } = settings
const selectAll = (event: FocusEvent) => (event.target as HTMLInputElement).select()
</script>

<template>
  <div
    v-if="settings.issued.value"
    data-api-keys="secret"
    role="group"
    :aria-labelledby="partId('secret-title')"
  >
    <h3
      :id="partId('secret-title')"
      data-api-keys="secret-title"
    >
      {{ t('secretTitle', { name: settings.issued.value.name }) }}
    </h3>
    <p
      :id="partId('secret-hint')"
      data-api-keys="secret-hint"
    >
      {{ t('secretHint') }}
    </p>
    <input
      data-api-keys="secret-value"
      type="text"
      readonly
      autocomplete="off"
      spellcheck="false"
      :aria-label="t('secret')"
      :aria-describedby="partId('secret-hint')"
      :value="settings.issued.value.secret"
      @focus="selectAll"
    >
    <button
      data-api-keys="copy"
      type="button"
      @click="settings.copy()"
    >
      {{ copyState === 'copied' ? t('copied') : t('copy') }}
    </button>
    <button
      data-api-keys="dismiss"
      type="button"
      @click="settings.dismiss()"
    >
      {{ t('done') }}
    </button>
    <p
      data-api-keys="copy-status"
      role="status"
      aria-live="polite"
    >
      {{ copyState === 'failed' ? t('copyFailed') : '' }}
    </p>
  </div>
</template>

<style src="./ApiKeySecret.css"></style>
