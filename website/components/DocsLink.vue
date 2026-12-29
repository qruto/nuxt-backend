<script setup lang="ts">
/**
 * A key phrase of a sentence that leads to the page about it: the words stay
 * in the ink of their sentence, and a thin green line under them says they
 * lead on. For a section's opening paragraph; words under a screen are a
 * HomeWords, and a screen with a choice has its HomeManual.
 */
const props = defineProps<{ to: string, words: string }>()
</script>

<template>
  <NuxtLink
    :to="props.to"
    prefetch-on="interaction"
    class="rounded-sm font-medium text-(--ink) underline decoration-(--ok) decoration-1 underline-offset-[0.28em] hover:decoration-2 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--focus)"
  >{{ props.words }}</NuxtLink>
</template>
