<script setup lang="ts">
import type { WebhookSecretProps } from '../../../parts'
import IssuedSecret from './IssuedSecret.vue'

/**
 * A new secret of `<WebhookSettings>`, with a button that copies it: on the
 * page until the person closes it, and never shown again.
 */
defineOptions({ name: 'WebhookSecret' })
const props = defineProps<WebhookSecretProps>()
const { t } = props.settings.labels
</script>

<template>
  <IssuedSecret
    family="webhooks"
    :settings="settings"
    :words="{ title: t('secretTitle', { name: settings.issued.value?.name ?? '' }), hint: t('secretHint'), secret: t('secret'), copy: t('copy'), copied: t('copied'), copyFailed: t('copyFailed'), done: t('done') }"
  />
</template>

<style src="./WebhookSecret.css"></style>
