<script setup lang="ts">
import type { ApiKeySecretProps } from '../../../parts'
import IssuedSecret from './IssuedSecret.vue'

/**
 * A new secret of `<ApiKeySettings>`, with a button that copies it: on the
 * page until the person closes it, and never shown again.
 */
defineOptions({ name: 'ApiKeySecret' })
const props = defineProps<ApiKeySecretProps>()
const { t } = props.settings.labels
</script>

<template>
  <IssuedSecret
    family="api-keys"
    :settings="settings"
    :words="{ title: t('secretTitle', { name: settings.issued.value?.name ?? '' }), hint: t('secretHint'), secret: t('secret'), copy: t('copy'), copied: t('copied'), copyFailed: t('copyFailed'), done: t('done') }"
  />
</template>

<style src="./ApiKeySecret.css"></style>
