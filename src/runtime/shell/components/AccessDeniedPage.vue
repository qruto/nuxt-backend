<script setup lang="ts">
import type { NuxtError } from '#app'
import { useHead } from '#imports'
import { useLabels } from '../../core/composables/use-labels'

/**
 * A 403 as the whole page: `<AccessDenied>` inside the page's main landmark,
 * with the document's title and language. The module's error page loads it
 * on demand, so the labels it reads stay out of every app's entry.
 *
 * @internal
 */
defineOptions({ name: 'AccessDeniedPage' })
defineProps<{
  /** The error page's `error`. */
  error: NuxtError
}>()
const { t, locale } = useLabels('access')
useHead({ title: () => t('title'), htmlAttrs: { lang: () => locale.value ?? 'en' } })
</script>

<template>
  <main>
    <!-- By name, so an app's own <AccessDenied> wins. -->
    <AccessDenied :error="error" />
  </main>
</template>
