<script setup lang="ts">
/**
 * The header's mark and wordmark, in place of Docus's logo menu.
 * AppHeaderLeft wraps them in the link home and names it. The wordmark drops
 * out on the narrowest phones.
 */
</script>

<template>
  <span class="inline-flex h-full items-center gap-2.5 transition-[filter] duration-150 hover:brightness-115">
    <Mark class="size-8 flex-none" />
    <span class="font-display text-[1.02rem] font-bold tracking-[0.01em] whitespace-nowrap text-(--emb-ink) emb-sm [font-stretch:118%] max-[420px]:hidden">nuxt-backend</span>
  </span>
</template>
