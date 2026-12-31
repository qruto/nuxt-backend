<script setup lang="ts">
/**
 * The header's mark, on its screen, and the wordmark raised beside it, in
 * place of Docus's logo menu. By day the word is as dark as the first screen's
 * title.
 * AppHeaderLeft wraps them in the link home and names it.
 */
</script>

<template>
  <span class="inline-flex h-full items-center gap-2.5">
    <Mark />
    <span class="font-display text-lg leading-none whitespace-nowrap emb-sm [--emb-ink:light-dark(var(--lcd-ok),#dcebe2)]">nuxt-backend</span>
  </span>
</template>
