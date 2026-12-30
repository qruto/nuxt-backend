<script setup lang="ts">
import { landscape } from '~~/shared/landscape'

/**
 * Credits that wait for the work, in an app that sells pictures, all on one
 * screen: the person's credits with the key that adds more beside them, the
 * picture they asked for, and the steps its price goes through. The price
 * dims in the meter as the drawing starts, and goes out once it is whole. A
 * picture stopped half way gives it back, and turns the whole glass red.
 */
const LAMP = 10
const FULL = 500
const PRICE = 80
/** The picture is drawn in this many strokes; the failing one stops at one of them. */
const STROKES = 24
const BREAKS = 14
const ASKED = ['A lake at dawn', 'Mountains before the storm', 'The far shore'] as const

const balance = ref(FULL - PRICE)
const held = ref(0)
const drawn = ref(STROKES)
const broken = ref(false)
const jobs = ref(0)
const said = ref('')
const { run } = useSequence()
const busy = computed(() => held.value > 0)
const broke = computed(() => balance.value < PRICE)
/** How bright a cell of the meter is: to spend, held, spent. */
const cell = (index: number) => index * LAMP <= balance.value - held.value ? '' : index * LAMP <= balance.value ? 'opacity-45' : 'opacity-15'
const picture = computed(() => landscape(jobs.value))
/** What happens to the price, in order; the last is one of two. */
const steps = computed(() => [
  { name: 'Held', lit: true },
  { name: 'Drawing', lit: true },
  { name: broken.value ? 'Returned' : 'Charged', lit: !busy.value },
])

function draw(works: boolean) {
  jobs.value++
  held.value = PRICE
  drawn.value = 0
  broken.value = false
  said.value = ''
  const last = works ? STROKES : BREAKS
  const step = 95
  run([
    ...Array.from({ length: last }, (_, index) => [step * (index + 4), () => (drawn.value = index + 1)] as const),
    [step * (last + 8), () => {
      held.value = 0
      broken.value = !works
      if (works) balance.value -= PRICE
      said.value = works ? `The picture is done: ${PRICE} credits charged. ${balance.value} left.` : `The picture stopped: ${PRICE} credits returned. ${balance.value} left.`
    }],
  ])
}
function refill() {
  balance.value = FULL
  said.value = `A pack bought. ${balance.value} credits.`
}
</script>

<template>
  <HomeInstrumentShell
    :said="said"
    :class="{ 'hue-red': broken }"
  >
    <div
      class="lcd lcd-hue grid grid-rows-[auto_1fr_auto] gap-6 p-6 sm:p-8"
      :style="{ '--drawn': drawn / STROKES }"
      role="group"
      aria-label="Credits"
    >
      <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-4 sm:gap-x-9">
        <p class="flex items-center gap-3">
          <span class="px min-w-[1.35em] text-6xl leading-[0.8] tabular-nums">{{ balance - held }}</span>
          <button
            type="button"
            class="k k-lcd w-(--k-h) px-0! [--k-h:34px]"
            aria-label="Buy a pack of credits"
            :disabled="busy || balance === FULL"
            @click="refill"
          >
            <UIcon
              name="i-pixelarticons-plus"
              class="size-5"
            />
          </button>
        </p>
        <div class="grid gap-2.5">
          <span class="text-sm text-(--lcd-ink)">credits to spend</span>
          <span
            class="grid grid-cols-25 gap-[3px]"
            aria-hidden="true"
          ><span
            v-for="index in FULL / LAMP"
            :key="index"
            class="h-2 rounded-[2px] bg-(--c)"
            :class="cell(index)"
          /></span>
        </div>
      </div>

      <div
        class="relative self-center"
        aria-hidden="true"
      >
        <HomePixels
          :icon="picture"
          class="block w-full [clip-path:inset(-4px_calc(100%-var(--drawn)*100%)_-4px_-4px)]"
        />
        <!-- The head that draws, at the edge of what is drawn. -->
        <span
          v-if="busy || broken"
          class="absolute inset-y-0 start-[calc(var(--drawn)*100%)] w-[3px] bg-(--c) dark:shadow-[0_0_14px_var(--bloom)]"
        />
      </div>

      <div class="grid items-end gap-x-9 gap-y-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <p class="px text-2xl leading-none">
          “{{ ASKED[jobs % ASKED.length] }}”
        </p>
        <ol class="grid grid-cols-3 gap-2 text-xs text-(--lcd-ink)">
          <li
            v-for="step in steps"
            :key="step.name"
            class="grid gap-2"
          >
            <span
              class="slot h-2.5 [--slot-r:3px]"
              :class="{ 'bg-(--c)!': step.lit }"
            />{{ step.name }}
          </li>
        </ol>
      </div>
    </div>
    <template #keys>
      <div class="bank">
        <Key
          :loading="busy"
          :disabled="broke"
          @click="draw(true)"
        >
          <UIcon
            v-if="!busy"
            name="i-pixelarticons-image"
            class="size-4"
          />Make a picture
        </Key>
        <Key
          :disabled="busy || broke"
          @click="draw(false)"
        >
          <UIcon
            name="i-pixelarticons-undo"
            class="size-4"
          />Stop half way
        </Key>
      </div>
    </template>
  </HomeInstrumentShell>
</template>
