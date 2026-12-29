<script setup lang="ts">
/**
 * The manual of what a screen shows: a small key with a book on it, moulded
 * of the screen's own glass. It leads to the page about the choice on the
 * screen, so it follows the choice. `about` names that page.
 */
const props = defineProps<{ to: string, about: string }>()
</script>

<template>
  <NuxtLink
    :to="props.to"
    :aria-label="`Docs: ${props.about}`"
    :title="`Docs: ${props.about}`"
    prefetch-on="interaction"
    class="k w-(--k-h) shrink-0 px-0! [--k-h:44px] focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-(--c)"
  >
    <UIcon
      name="i-lucide-book-open"
      class="size-5"
    />
  </NuxtLink>
</template>
