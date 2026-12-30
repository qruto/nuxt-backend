<script setup lang="ts">
/**
 * Sign-in, as an app shows it. The keypad types a code into its cells. The
 * reader opens the sheet a phone or a laptop opens for a passkey: whose it
 * is, a finger on the ring, and it is done, with nothing typed. Either way
 * ends in the same place, a person in a workspace of their own. Any six
 * digits open it: it is a drawing.
 */
const CODE = '482917'
const DIGITS = '1234567890'
const PERSON = { name: 'Ada', email: 'ada@example.com' } as const
type Step = 'code' | 'reading' | 'read' | 'in'
const step = ref<Step>('in')
const typed = ref(CODE)
const way = ref<'a code' | 'a passkey'>('a code')
const said = ref('')
const { run, stop } = useSequence()
const sheet = computed(() => step.value === 'reading' || step.value === 'read')

/** Back to an empty code. */
function clear() {
  stop()
  step.value = 'code'
  typed.value = ''
  said.value = ''
}
const bank = useTemplateRef<HTMLElement>('bank')
function signOut() {
  clear()
  said.value = 'Signed out.'
  // Its key goes with the page it is on: the focus moves to the first digit.
  bank.value?.querySelector('button')?.focus({ preventScroll: true })
}
/** Whether the code is typing itself, on the way in. */
let playing = false
function press(digit: string) {
  if (step.value !== 'code' || playing) clear()
  playing = false
  if (typed.value.length === CODE.length) return
  typed.value += digit
  if (typed.value.length === CODE.length) run([[450, () => enter('a code')]])
}
function usePasskey() {
  clear()
  playing = false
  step.value = 'reading'
  run([
    [1200, () => (step.value = 'read')],
    [1750, () => enter('a passkey')],
  ])
}
function enter(how: typeof way.value, announce = true) {
  playing = false
  way.value = how
  step.value = 'in'
  if (announce) said.value = `Signed in with ${how}.`
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, {
  blank: clear,
  play: () => {
    playing = true
    run([
      ...[...CODE].map((_, index) => [350 + index * 170, () => (typed.value = CODE.slice(0, index + 1))] as const),
      [1800, () => enter('a code', false)],
    ])
  },
})
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <Lcd
        label="Sign-in"
        class="lcd-hue p-0!"
      >
        <!-- One cell for the pages, so the screen keeps one size. -->
        <div class="grid *:[grid-area:1/1]">
          <div
            class="grid content-between gap-7 p-6 transition-opacity duration-200 sm:p-8"
            :class="step === 'in' ? 'invisible opacity-0' : sheet ? 'opacity-30' : ''"
            :aria-hidden="step !== 'code'"
          >
            <p class="grid gap-2">
              <span class="px text-4xl leading-none sm:text-5xl">Check your email</span>
              <span class="text-sm text-(--lcd-ink)">We sent a code to {{ PERSON.email }}</span>
            </p>
            <div
              class="grid grid-cols-6 gap-1.5 sm:gap-2"
              aria-hidden="true"
            >
              <span
                v-for="index in CODE.length"
                :key="index"
                class="slot grid aspect-[4/5] place-items-center [--slot-r:var(--r-sm)]"
                :class="{ 'outline-2 outline-(--c)': typed.length === index - 1 && step === 'code' }"
              ><span class="px text-5xl leading-none sm:text-6xl">{{ typed[index - 1] }}</span></span>
            </div>
          </div>

          <!-- Signed in: a place of their own. -->
          <div
            class="grid content-between gap-7 p-6 transition-opacity duration-200 sm:p-8"
            :class="{ 'invisible opacity-0': step !== 'in' }"
          >
            <p class="lcd-row min-h-7 text-sm text-(--lcd-ink)">
              <span class="pxled" />Signed in with {{ way }}
              <button
                type="button"
                class="k k-xs ms-auto"
                @click="signOut"
              >
                Sign out
              </button>
            </p>
            <p class="px text-[clamp(3.5rem,6.6vw,6.25rem)] leading-[0.82] whitespace-nowrap">
              Hello, {{ PERSON.name }}
            </p>
            <p class="lcd-row text-sm text-(--lcd-ink)">
              <span class="pxled" />{{ PERSON.name }}'s workspace is ready
            </p>
          </div>

          <!-- The sheet the reader's own device brings up. -->
          <div
            class="relative z-1 m-2 grid self-end justify-items-center gap-4 rounded-(--r-sm) bg-linear-to-b from-(--go-hi) to-(--go-lo) px-6 pt-6 pb-7 text-center text-(--go-ink) shadow-[inset_0_1px_0_var(--go-rim)] transition-[translate,opacity] duration-300 ease-(--ease-out)"
            :class="{ 'invisible translate-y-[110%] opacity-0': !sheet }"
            aria-hidden="true"
          >
            <p class="grid gap-1">
              <span class="font-display text-lg leading-tight font-bold [font-stretch:108%]">Use your passkey?</span>
              <span class="text-sm">Sign in to Panels as {{ PERSON.email }}</span>
            </p>
            <span class="relative grid size-24 place-items-center">
              <svg
                viewBox="0 0 96 96"
                class="absolute inset-0 -rotate-90"
                fill="none"
                stroke="currentColor"
                stroke-width="5"
              >
                <circle
                  cx="48"
                  cy="48"
                  r="44"
                  opacity="0.2"
                />
                <circle
                  cx="48"
                  cy="48"
                  r="44"
                  pathLength="1"
                  stroke-dasharray="1"
                  class="transition-[stroke-dashoffset] ease-linear"
                  :class="sheet ? 'duration-1000 [stroke-dashoffset:0]' : 'duration-0 [stroke-dashoffset:1]'"
                />
              </svg>
              <UIcon
                :name="step === 'read' ? 'i-pixelarticons-check' : 'i-pixelarticons-key-solid'"
                class="size-13"
              />
            </span>
            <span class="text-sm font-semibold">{{ step === 'read' ? 'Done' : 'Touch the reader' }}</span>
          </div>
        </div>
      </Lcd>
      <template #keys>
        <div
          ref="bank"
          class="bank grid-flow-row! grid-cols-[repeat(5,minmax(0,1fr))_minmax(0,1.5fr)]"
          role="group"
          aria-label="Type any code, or use a passkey"
        >
          <button
            v-for="digit in DIGITS"
            :key="digit"
            type="button"
            class="k px-0! [--k-fs:16px]"
            @click="press(digit)"
          >
            {{ digit }}
          </button>
          <button
            type="button"
            class="k col-start-6 row-span-2 row-start-1 h-auto! flex-col gap-2.5! px-0! [--k-ink:var(--ok)]"
            :class="{ 'k-down': sheet }"
            @click="usePasskey"
          >
            <UIcon
              name="i-pixelarticons-key-solid"
              class="size-10"
            />Passkey
          </button>
        </div>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
