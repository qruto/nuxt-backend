<script setup lang="ts">
/**
 * Turns the sounds of the site's keys off and on (useKeySounds). It holds
 * something of the reader's, so it is a well, like the package manager
 * beside it. Turned on, it answers with the sound of a switch.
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
    class="slot grid size-[34px] shrink-0 cursor-pointer place-items-center text-(--ink) [--slot-r:10px] hover:text-(--ok) aria-[checked=false]:text-(--ink-dim) pointer-coarse:size-11"
    @pointerenter="load"
    @focus="load"
    @click="flip"
  >
    <UIcon
      :name="on ? 'i-lucide-volume-2' : 'i-lucide-volume-off'"
      class="size-4.5"
    />
  </button>
</template>
