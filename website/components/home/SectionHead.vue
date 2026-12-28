<script setup lang="ts">
/**
 * A homepage section's heading: a large title standing on the metal (`emb`)
 * and below it the default slot as its one paragraph. The two rise into
 * place as they scroll in. The screens carry the light, so the title carries none.
 * It shrinks with the column it is in.
 */
const props = defineProps<{ title: string }>()
</script>

<template>
  <header class="rise @container grid w-full max-w-[46rem] gap-4">
    <h2 class="emb font-display text-[clamp(2rem,min(4.6vw,8.8cqw),3.6rem)] leading-[1.06] font-bold text-balance [font-stretch:112%]">
      {{ props.title }}
    </h2>
    <p
      v-if="$slots.default"
      class="max-w-[62ch] text-base text-(--ink-dim) text-pretty sm:text-lg"
    >
      <slot />
    </p>
  </header>
</template>
