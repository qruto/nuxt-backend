<script setup lang="ts">
import type { NuxtError } from '#app'
import { defineAsyncComponent } from 'vue'
import NuxtErrorPage from '#app/components/nuxt-error-page.vue'

/**
 * The error page of an app with none of its own (no `error.vue` in the app
 * or a layer): a 403 shows `<AccessDenied>` as the whole page, a 503 says
 * the page can't load right now and offers to try again, both with the
 * document's title and language and both answers of the page guard; every
 * other error, Nuxt's own page. An app's `error.vue` replaces it.
 *
 * It ships in every app's entry, so it imports nothing of the package's
 * own: each page, and the labels it reads, loads when its error shows.
 *
 * @internal
 */
defineOptions({ name: 'BackendErrorPage' })
const props = defineProps<{
  /** The error Nuxt shows. */
  error: NuxtError
}>()
const AccessDeniedPage = defineAsyncComponent(() => import('./AccessDeniedPage.vue'))
const UnavailablePage = defineAsyncComponent(() => import('./UnavailablePage.vue'))
// Decided once, as Nuxt's own page decides: the page goes when the error clears.
const status = Number(props.error.status)
</script>

<template>
  <AccessDeniedPage
    v-if="status === 403"
    :error="error"
  />
  <UnavailablePage v-else-if="status === 503" />
  <NuxtErrorPage
    v-else
    :error="error"
  />
</template>
