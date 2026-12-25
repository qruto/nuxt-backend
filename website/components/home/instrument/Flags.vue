<script setup lang="ts">
/**
 * Flags: a rollout as a hundred lamps, one per percent of the people, with
 * a fader that lights them, and a kill switch. The lamps light in a fixed
 * scattered order, so a wider rollout keeps everyone it had.
 */
function scatter(index: number) {
  const hash = Math.imul(index + 1, 0x9E3779B1)
  const mixed = Math.imul(hash ^ (hash >>> 15), 0x85EBCA77)
  return (mixed ^ (mixed >>> 13)) >>> 0
}
/** The place of each lamp in the order they light. */
const LAMPS = Array.from({ length: 100 }, (_, index) => index)
  .sort((a, b) => scatter(a) - scatter(b))
  .reduce<number[]>((places, lamp, place) => (places[lamp] = place, places), [])
const share = ref(25)
const paused = ref(false)
const said = ref('')
watch(paused, value => (said.value = value ? 'AI is paused.' : 'AI is running.'))
</script>

<template>
  <HomeInstrumentShell :said="said">
    <div
      class="unit grid content-between gap-6 p-6"
      role="group"
      aria-label="Flags"
    >
      <p class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <code class="text-sm">newEditor</code>
        <span><span class="font-display text-2xl font-bold tabular-nums">{{ share }}%</span> of people</span>
      </p>
      <div
        class="grid grid-cols-20 justify-items-center gap-y-3"
        aria-hidden="true"
      >
        <span
          v-for="(place, lamp) in LAMPS"
          :key="lamp"
          class="led [--led-size:clamp(8px,1vw,12px)]"
          :class="place < share ? 'led-ok' : 'led-off'"
        />
      </div>
      <input
        v-model.number="share"
        type="range"
        min="0"
        max="100"
        class="fader"
        aria-label="Share of people who get newEditor"
        :aria-valuetext="`${share}% of people`"
        :style="{ '--level': share / 100 }"
      >
    </div>
    <template #keys>
      <label class="flex cursor-pointer items-center gap-3 text-sm">
        <input
          v-model="paused"
          type="checkbox"
          role="switch"
          class="flip led-err"
        >
        <span><code>pause_ai</code><span class="text-(--ink-dim)">: AI is {{ paused ? 'paused, and nothing is charged' : 'running' }}</span></span>
      </label>
    </template>
  </HomeInstrumentShell>
</template>
