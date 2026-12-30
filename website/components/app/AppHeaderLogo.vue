<script setup lang="ts">
/**
 * The header's mark, on its screen, and the wordmark raised beside it, in
 * place of Docus's logo menu.
 * AppHeaderLeft wraps them in the link home and names it.
 */
</script>

<template>
  <span class="inline-flex h-full items-center gap-2.5 transition-[filter] duration-150 hover:brightness-115">
    <Mark />
    <span class="font-display text-lg leading-none whitespace-nowrap emb-sm">nuxt-backend</span>
  </span>
</template>
