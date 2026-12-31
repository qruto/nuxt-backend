<script setup lang="ts">
import { MARK_SHAPE, MARK_SIZE } from '~~/shared/mark'

/**
 * The house mark (shared/mark.ts) on a small screen of its own: the chest in
 * the glyphs' colour, a picture on a matrix whose pixels show (`lcd-mark`), so
 * it is lit at night and dark green on green glass by day. Its glow stays short
 * of the lock, which is dark. Drawn inline, so
 * a page downloads nothing for it, and decorative: the wordmark beside it
 * names the product.
 */
</script>

<template>
  <span class="lcd lcd-mark grid size-10 flex-none place-items-center">
    <svg
      xmlns="http://www.w3.org/2000/svg"
      :viewBox="`0 0 ${MARK_SIZE} ${MARK_SIZE}`"
      class="[filter:drop-shadow(0_0_1.5px_light-dark(transparent,color-mix(in_srgb,var(--ok-bloom)_55%,transparent)))]"
      shape-rendering="crispEdges"
      aria-hidden="true"
    >
      <path
        :d="MARK_SHAPE"
        fill="currentColor"
      />
    </svg>
  </span>
</template>
