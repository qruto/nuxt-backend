<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { reloadNuxtApp, useHead } from '#imports'
import { useLabels } from '../../core/composables/use-labels'
import { focusDropped, returnFocus } from '../../core/utils/focus-return'

/**
 * A 503 as the whole page: that the page can't load right now, and a button
 * that asks for it again. The page guard answers with one when the backend
 * is out of reach. The module's error page loads it on demand, so the labels
 * it reads stay out of every app's entry.
 *
 * @internal
 */
defineOptions({ name: 'UnavailablePage' })
const { t, locale } = useLabels('unavailable')
useHead({ title: () => t('title'), htmlAttrs: { lang: () => locale.value ?? 'en' } })
const title = ref<HTMLElement | null>(null)
// The address is the page's own already, so loading it again is the retry: the server decides afresh.
const retry = (): void => reloadNuxtApp({ force: true })

// The link that led here went away with focus: the heading takes it.
onMounted(() => {
  if (focusDropped()) returnFocus(title.value)
})
</script>

<template>
  <main
    data-backend
    data-unavailable="root"
  >
    <h1
      ref="title"
      data-unavailable="title"
      tabindex="-1"
    >
      {{ t('title') }}
    </h1>
    <p data-unavailable="message">
      {{ t('message') }}
    </p>
    <button
      data-unavailable="retry"
      type="button"
      @click="retry"
    >
      {{ t('retry') }}
    </button>
  </main>
</template>

<style src="./UnavailablePage.css"></style>
