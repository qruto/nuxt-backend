<script setup lang="ts">
/**
 * The house mark: an N on a dot-matrix display. Its two posts are green, and
 * its diagonal runs through the three signals, go, attention and danger. By
 * day the display is pale glass with dark segments, as the site's screens
 * are (`light-dark()` follows the page's scheme). Drawn inline, so a page
 * downloads nothing for it, and decorative: the wordmark beside it names the
 * product.
 */
const N = ['1...1', '11..1', '1.2.1', '1..31', '1...1']
const INK = { 1: 'var(--lcd-ok)', 2: 'light-dark(#a96a00, #facc15)', 3: 'light-dark(#c62828, #f87171)' } as const
const pixels = N.flatMap((row, y) => [...row].flatMap((cell, x) => cell === '.' ? [] : [{ x: 9.5 + x * 5.2, y: 9.5 + y * 5.2, fill: INK[cell as '1'] }]))
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 44 44"
    aria-hidden="true"
  >
    <rect
      width="44"
      height="44"
      rx="11"
      style="fill: var(--lcd-bezel)"
    />
    <rect
      x="1.5"
      y="1.5"
      width="41"
      height="41"
      rx="9.5"
      style="fill: var(--lcd-ground)"
    />
    <path
      d="M4 11A8.5 8.5 0 0 1 11 2.6H33A8.5 8.5 0 0 1 40 11"
      fill="none"
      stroke="#fff"
      stroke-opacity=".22"
    />
    <rect
      v-for="pixel in pixels"
      :key="`${pixel.x} ${pixel.y}`"
      :x="pixel.x"
      :y="pixel.y"
      width="4.4"
      height="4.4"
      rx=".9"
      :style="{ fill: pixel.fill }"
    />
  </svg>
</template>
