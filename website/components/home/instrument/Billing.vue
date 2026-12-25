<script setup lang="ts">
/**
 * Credits as a rack of tubes, a hundred in each. A job holds a tube, which
 * turns amber; the tube goes out when the job is charged, and turns green
 * again when the job fails.
 */
const COST = 100
const TUBES = 5
const FULL = COST * TUBES
const balance = ref(FULL)
const busy = ref(false)
const ledger = ref<Array<{ id: number, text: string, refused: boolean }>>([{ id: 0, text: `Pack of ${FULL} bought`, refused: false }])
const said = ref('')
const { run } = useSequence()
let entries = 0

const left = computed(() => balance.value / COST)
const empty = computed(() => balance.value < COST)
const lamp = (tube: number) => tube <= left.value ? 'ok' : busy.value && tube === left.value + 1 ? 'warn' : undefined

function note(text: string, refused = false) {
  ledger.value = [{ id: ++entries, text, refused }, ...ledger.value].slice(0, 3)
}
function job(succeeds: boolean) {
  if (busy.value) return
  if (empty.value) {
    note('Refused: no credits', true)
    said.value = 'Refused: not enough credits.'
    return
  }
  busy.value = true
  said.value = ''
  balance.value -= COST
  note(`${COST} held`)
  run([[1100, () => {
    busy.value = false
    if (succeeds) {
      note(`-${COST} job done, charged`)
    }
    else {
      balance.value += COST
      note(`${COST} back, job failed`)
    }
    said.value = `${succeeds ? 'The job is done and charged.' : 'The job failed and its credits are back.'} ${balance.value} credits left.`
  }]])
}
function refill() {
  balance.value = FULL
  note(`Pack of ${FULL} bought`)
  said.value = `${balance.value} credits.`
}
</script>

<template>
  <HomeInstrumentShell :said="said">
    <div
      class="unit grid grid-cols-[auto_minmax(0,1fr)] gap-5 p-5 sm:gap-7 sm:p-6"
      role="group"
      aria-label="Credits"
    >
      <div
        class="flex gap-2 sm:gap-2.5"
        aria-hidden="true"
      >
        <span
          v-for="tube in TUBES"
          :key="tube"
          class="slot slot-pill grid h-full w-[min(7vw,1.75rem)] p-1.5 sm:w-8 sm:p-2"
        >
          <Strip
            v-if="lamp(tube)"
            :tone="lamp(tube)"
            vertical
            class="h-full w-full"
          />
        </span>
      </div>
      <div class="@container grid min-w-0 content-between gap-6">
        <p class="grid gap-2">
          <span class="emb font-display text-[clamp(2.4rem,34cqw,5.2rem)] leading-[0.85] font-bold tabular-nums [font-stretch:100%]">{{ balance }}</span>
          <span class="text-(--ink-dim)">credits left</span>
        </p>
        <ul class="grid min-h-[5.25rem] content-end gap-2 text-sm">
          <li
            v-for="(entry, index) in ledger"
            :key="entry.id"
            :class="entry.refused ? 'text-(--err)' : index ? 'text-(--ink-dim)' : ''"
          >
            {{ entry.text }}
          </li>
        </ul>
      </div>
    </div>
    <template #keys>
      <Key
        size="nav"
        :loading="busy"
        @click="job(true)"
      >
        <UIcon
          v-if="!busy"
          name="i-lucide-play"
          class="size-3.5"
        />Run a job
      </Key>
      <Key
        size="nav"
        signal="err"
        :loading="busy"
        @click="job(false)"
      >
        <UIcon
          v-if="!busy"
          name="i-lucide-zap-off"
          class="size-3.5"
        />Fail one
      </Key>
      <Key
        size="nav"
        class="ms-auto [--k-r:999px]"
        :aria-label="`Buy a pack of ${FULL} credits`"
        :disabled="busy || balance === FULL"
        @click="refill"
      >
        +{{ FULL }}
      </Key>
    </template>
  </HomeInstrumentShell>
</template>
