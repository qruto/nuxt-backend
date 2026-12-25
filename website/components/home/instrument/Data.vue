<script setup lang="ts">
/**
 * Realtime data: one list on a phone and on a laptop. Flip a switch on
 * either, and the same switch moves by itself on the other.
 */
const ROWS = ['Cover', 'Rain on glass', 'Server room', 'Morning']
const DEVICES = [
  { name: 'Ada, on her phone', frame: 'rounded-[2rem] px-5 pt-7 pb-8' },
  { name: 'Ben, on a laptop', frame: 'rounded-t-2xl rounded-b-md px-6 pt-6 pb-7' },
] as const
const boards = ref(DEVICES.map(() => [true, true, false, false]))
const said = ref('')
const { run } = useSequence()

function flip(device: number, row: number) {
  const done = !boards.value[device]![row]
  boards.value[device]![row] = done
  // The other device hears of it a moment later, as a subscription does.
  run([[220, () => {
    boards.value = boards.value.map(() => [...boards.value[device]!])
    said.value = `${ROWS[row]} is ${done ? 'done' : 'open'} on both devices.`
  }]])
}
</script>

<template>
  <HomeInstrumentShell :said="said">
    <div class="grid items-end gap-6 sm:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] sm:gap-7">
      <div
        v-for="(device, at) in DEVICES"
        :key="device.name"
        class="grid"
      >
        <fieldset
          class="unit min-w-0"
          :class="device.frame"
        >
          <legend class="float-left mb-4 w-full text-sm text-(--ink-dim)">
            {{ device.name }}
          </legend>
          <ul class="clear-both grid">
            <li
              v-for="(row, index) in ROWS"
              :key="row"
            >
              <label
                class="flex min-h-13 cursor-pointer items-center justify-between gap-3 border-t border-(--edge-hi) font-medium"
                :class="{ 'sm:max-xl:text-sm': at === 0 }"
              >
                {{ row }}
                <input
                  type="checkbox"
                  role="switch"
                  class="flip"
                  :checked="boards[at]![index]"
                  @change="flip(at, index)"
                >
              </label>
            </li>
          </ul>
        </fieldset>
        <!-- The laptop's keyboard deck, a lip wider than its lid. -->
        <span
          v-if="at === 1"
          class="unit relative -mx-3 h-3.5 rounded-t-none rounded-b-xl max-sm:mx-0"
          aria-hidden="true"
        />
      </div>
    </div>
    <template #keys>
      <span class="text-sm text-(--ink-dim)">Flip a switch on either one.</span>
    </template>
  </HomeInstrumentShell>
</template>
