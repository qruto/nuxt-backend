<script setup lang="ts">
import { MARK_SHAPE, MARK_SIZE } from '~~/shared/mark'

/**
 * The house mark (shared/mark.ts) on a small screen of its own: the chest in
 * the glyphs' colour, a unit of it two pixels, on the glass every screen of
 * the site has, so it is lit at night and dark green on green glass by day.
 * The glass brings the scan lines and the light. Drawn inline, so a page
 * downloads nothing for it, and decorative: the wordmark beside it names the
 * product.
 */
</script>

<template>
  <span class="lcd grid size-10 flex-none place-items-center [--lcd-cast:0_0_#0000] [--lcd-r:var(--r-sm)] [--lcd-rim:2px]">
    <svg
      xmlns="http://www.w3.org/2000/svg"
      :viewBox="`0 0 ${MARK_SIZE} ${MARK_SIZE}`"
      class="size-8 overflow-visible [filter:drop-shadow(0_1px_0_light-dark(var(--pale),transparent))_drop-shadow(0_0_4px_light-dark(transparent,var(--ok-bloom)))]"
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
