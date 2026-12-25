<script setup lang="ts">
/**
 * A drawing in lit pixels (shared/pixels.ts), as one SVG path of squares
 * with a hairline between them: the glass's own icons, in the colour of the
 * screen it is on. Decorative, always beside the words it stands for; size
 * it with a width or a `size-*` class.
 */
const props = defineProps<{ icon: readonly string[] }>()

const width = computed(() => Math.max(...props.icon.map(row => row.length)))
const path = computed(() => props.icon.flatMap((row, y) => [...row].map((dot, x) => dot === '#' ? `M${x} ${y}h.9v.9h-.9z` : '')).join(''))
</script>

<template>
  <svg
    :viewBox="`0 0 ${width} ${props.icon.length}`"
    class="shrink-0 overflow-visible text-(--glyph,var(--c,var(--ok-lit))) [filter:drop-shadow(0_0_5px_light-dark(transparent,color-mix(in_srgb,currentColor_55%,transparent)))]"
    aria-hidden="true"
  >
    <path
      :d="path"
      fill="currentColor"
    />
  </svg>
</template>
