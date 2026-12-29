<script setup lang="ts">
import { MARK_COLORS, MARK_HALO_BLUR, MARK_SCAN, MARK_SHAPE, MARK_SIZE } from '~~/shared/mark'

/**
 * The house mark (shared/mark.ts), in the page's scheme by `light-dark()`.
 * Drawn inline, so a page downloads nothing for it, and decorative: the
 * wordmark beside it names the product.
 */
const id = useId()
const { light, dark } = MARK_COLORS
const line = (part: 'lit' | 'scan') => ({ stopColor: `light-dark(${light[part]}, ${dark[part]})` })
const percent = (glow: number) => `${glow * 100}%`
const halo = { fill: `light-dark(rgb(from ${light.halo} r g b / ${percent(light.glow)}), rgb(from ${dark.halo} r g b / ${percent(dark.glow)}))` }
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :viewBox="`0 0 ${MARK_SIZE} ${MARK_SIZE}`"
    class="overflow-visible"
    aria-hidden="true"
  >
    <filter
      :id="`${id}-halo`"
      x="-4"
      y="-4"
      width="24"
      height="24"
      filterUnits="userSpaceOnUse"
      color-interpolation-filters="sRGB"
    >
      <feGaussianBlur :stdDeviation="MARK_HALO_BLUR" />
    </filter>
    <linearGradient
      :id="`${id}-scan`"
      gradientUnits="userSpaceOnUse"
      x1="0"
      y1="0"
      x2="0"
      :y2="MARK_SCAN"
      spreadMethod="repeat"
    >
      <stop
        offset="0.5"
        :style="line('lit')"
      />
      <stop
        offset="0.5"
        :style="line('scan')"
      />
    </linearGradient>
    <path
      :d="MARK_SHAPE"
      :filter="`url(#${id}-halo)`"
      :style="halo"
    />
    <path
      :d="MARK_SHAPE"
      :fill="`url(#${id}-scan)`"
    />
  </svg>
</template>
