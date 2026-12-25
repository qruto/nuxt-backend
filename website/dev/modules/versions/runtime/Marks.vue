<script setup lang="ts">
import PixelMark from '../../../../components/Mark.vue'

/**
 * The mark in its three versions, one shown at a time (versions.css). `Mark`
 * is the shipped one; `rack` is three units with a lamp each; `lamps` is the
 * three signals alone, the green one lit.
 */
const AMBER = 'light-dark(#a96a00, #facc15)'
const RED = 'light-dark(#c62828, #f87171)'
const ROWS = [
  { y: 10.5, width: 15, lamp: 'var(--lcd-ok)' },
  { y: 19.5, width: 11, lamp: AMBER },
  { y: 28.5, width: 13, lamp: RED },
] as const
const LAMPS = [
  { cy: 11, r: 3.4, fill: RED },
  { cy: 20, r: 3.4, fill: AMBER },
  { cy: 31.5, r: 5.6, fill: 'var(--lcd-ok)' },
] as const
</script>

<template>
  <span class="versions-mark">
    <PixelMark />
    <svg
      v-for="version in (['rack', 'lamps'] as const)"
      :key="version"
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
      <template v-if="version === 'rack'">
        <g
          v-for="row in ROWS"
          :key="row.y"
        >
          <rect
            x="9"
            :y="row.y"
            :width="row.width"
            height="5.5"
            rx="1.4"
            style="fill: var(--lcd-ok)"
          />
          <rect
            x="29"
            :y="row.y"
            width="5.5"
            height="5.5"
            rx="1.4"
            :style="{ fill: row.lamp }"
          />
        </g>
      </template>
      <template v-else>
        <circle
          v-for="lamp in LAMPS"
          :key="lamp.cy"
          cx="22"
          :cy="lamp.cy"
          :r="lamp.r"
          :style="{ fill: lamp.fill }"
        />
      </template>
    </svg>
  </span>
</template>
