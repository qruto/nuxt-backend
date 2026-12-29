<script setup lang="ts">
/**
 * The mark and the wordmark, as the docs header wears them
 * (AppHeaderLogo.vue), with a stamped line under the name: the playground's
 * topbar, the sign-in card and the offline card.
 *
 * On the narrowest phones the stamped line drops out. With `compact` (a bar
 * with keys beside it) the whole wordmark does too, below 520px; screen
 * readers still read it.
 */
const props = withDefaults(defineProps<{
  /** The stamped line under the name: `playground`, `access`. */
  sub: string
  compact?: boolean
}>(), { compact: false })
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-2.5">
    <Mark class="size-8 flex-none" />
    <span
      class="grid min-w-0 gap-1"
      :class="{ 'max-[520px]:sr-only': props.compact }"
    >
      <span class="font-display text-[1.02rem] leading-none font-bold tracking-[0.01em] whitespace-nowrap emb-sm [font-stretch:118%]">nuxt-backend</span>
      <span class="stamp max-[380px]:sr-only">{{ props.sub }}</span>
    </span>
  </span>
</template>
