<script setup lang="ts">
/**
 * A homepage section's heading: a large title standing on the metal (`emb`)
 * and below it the default slot as its one paragraph. With `to` the title
 * leads to the section's page in the docs (DocsLink). The two rise into
 * place as they scroll in. The screens carry the light, so the title carries none.
 * It shrinks with the column it is in.
 */
const props = defineProps<{ title: string, to?: string }>()
</script>

<template>
  <header class="rise @container grid w-full max-w-[44rem] gap-5">
    <h2 class="emb font-display text-[clamp(1.9rem,min(4vw,8.4cqw),3.1rem)] leading-[1.1] font-bold text-balance [font-stretch:112%]">
      <DocsLink
        v-if="props.to"
        :to="props.to"
        :title="props.title"
      />
      <template v-else>
        {{ props.title }}
      </template>
    </h2>
    <p
      v-if="$slots.default"
      class="text-base leading-relaxed text-(--ink-dim) text-pretty sm:text-lg sm:leading-relaxed"
    >
      <slot />
    </p>
  </header>
</template>
