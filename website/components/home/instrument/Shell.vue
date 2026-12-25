<script setup lang="ts">
/**
 * What every homepage instrument is: a face that fills the space it is
 * given, and its keys under it. `said` is what the last key did, in words,
 * for a screen reader: set it when a reader pressed something, never on the
 * way in. The instruments are drawings of a feature, with no backend behind
 * them; the section says so and names the playground.
 */
const props = withDefaults(defineProps<{ said?: string }>(), { said: '' })
</script>

<template>
  <div class="flex h-full flex-col gap-5 p-[7px]">
    <div class="grid min-h-80 flex-1">
      <slot />
    </div>
    <div class="relative flex min-h-10 flex-wrap items-center gap-2.5">
      <slot name="keys" />
    </div>
    <p
      class="sr-only"
      role="status"
    >
      {{ props.said }}
    </p>
  </div>
</template>
