<script setup lang="ts">
/**
 * What every homepage instrument is: a screen that fills the space it is
 * given and what works it, in one socket and at one height, so the two are
 * one device. `said` is what the last key did, in words, for a screen reader:
 * set it when a reader pressed something, never on the way in. The instruments
 * are drawings of a feature, with no backend behind them; the section says so
 * and leads to the playground.
 */
const props = withDefaults(defineProps<{ said?: string }>(), { said: '' })
</script>

<template>
  <div class="socket socket-line h-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(23rem,1fr)]">
    <div class="grid grid-cols-[minmax(0,1fr)]">
      <slot />
    </div>
    <slot name="keys" />
    <p
      class="sr-only"
      role="status"
    >
      {{ props.said }}
    </p>
  </div>
</template>
