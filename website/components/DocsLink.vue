<script setup lang="ts">
/**
 * The way from a block of the homepage to the page about it: a book, then
 * its label, "how it works" unless the slot says otherwise: in small
 * letters, since it goes on from the icon. `about` names
 * the page to a screen reader, which reads several of these in a row.
 */
const props = withDefaults(defineProps<{ to: string, about?: string }>(), { about: '' })
</script>

<template>
  <NuxtLink
    :to="props.to"
    class="inline-flex min-h-8 items-center gap-2.5 font-semibold text-(--ok) decoration-2 underline-offset-6 hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--focus)"
  >
    <UIcon
      name="i-lucide-book-open"
      class="size-4.5 shrink-0"
    /><span><slot>how it works</slot><span
      v-if="props.about"
      class="sr-only"
    >: {{ props.about }}</span></span>
  </NuxtLink>
</template>
