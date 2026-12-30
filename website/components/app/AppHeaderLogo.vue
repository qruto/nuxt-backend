<script setup lang="ts">
/**
 * The header's mark, on its screen, and the wordmark raised beside it, in
 * place of Docus's logo menu.
 * AppHeaderLeft wraps them in the link home and names it. The wordmark drops
 * out on the narrowest phones.
 */
</script>

<template>
  <span class="inline-flex h-full items-center gap-2.5 transition-[filter] duration-150 hover:brightness-115">
    <Mark />
    <span class="font-display text-[1.02rem] font-bold tracking-[0.01em] whitespace-nowrap emb-sm [font-stretch:118%] max-[420px]:hidden">nuxt-backend</span>
  </span>
</template>
