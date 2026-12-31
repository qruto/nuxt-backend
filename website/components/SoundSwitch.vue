<script setup lang="ts">
/**
 * Turns the sounds of the site off and on (useKeySounds). Its icon alone, as
 * GitHub's is: a well says that something is written or chosen in it, and
 * this holds neither. Turned on, it answers with the sound of a switch.
 */
const { on, load, play } = useKeySounds()

function flip() {
  on.value = !on.value
  if (on.value) play('on', 'up', { patience: 1000 })
}
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    aria-label="Key sounds"
    class="grid size-9 shrink-0 cursor-pointer place-items-center rounded-full text-(--ink-dim) transition-colors hover:text-(--ink) focus-visible:outline-2 focus-visible:outline-(--focus) pointer-coarse:size-11"
    @pointerenter="load"
    @focus="load"
    @click="flip"
  >
    <UIcon
      :name="on ? 'i-pixelarticons-volume-3' : 'i-pixelarticons-volume-x'"
      class="size-5"
    />
    <IconsAhead :names="['i-pixelarticons-volume-3', 'i-pixelarticons-volume-x']" />
  </button>
</template>
