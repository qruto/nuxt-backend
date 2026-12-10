<script setup lang="ts">
import type { NuxtError } from '#app'
import { useHead } from '#imports'
import NuxtErrorPage from '#app/components/nuxt-error-page.vue'
import { useLabels } from '../../core/composables/use-labels'

/**
 * The error page of an app with none of its own (no `error.vue` in the app
 * or a layer): a 403, the page guard's included, shows `<AccessDenied>` as
 * the whole page, with the document's title and language; every other
 * error, Nuxt's own page. An app's `error.vue` replaces it.
 *
 * @internal
 */
defineOptions({ name: 'BackendErrorPage' })
const props = defineProps<{
  /** The error Nuxt shows. */
  error: NuxtError
}>()
// Decided once, as Nuxt's own page decides: the page goes when the error clears.
const denied = Number(props.error.status) === 403
if (denied) {
  const { t, locale } = useLabels('access')
  useHead({ title: () => t('title'), htmlAttrs: { lang: () => locale.value ?? 'en' } })
}
</script>

<template>
  <main v-if="denied">
    <!-- By name, so an app's own <AccessDenied> wins; lazy, as the error page ships in every app's entry. -->
    <LazyAccessDenied :error="error" />
  </main>
  <NuxtErrorPage
    v-else
    :error="error"
  />
</template>
