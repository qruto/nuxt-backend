<script setup lang="ts">
import { PASSKEY_ICON } from '~~/shared/pixels'

/**
 * Sign-in: a keypad that types a code into its cells, and a fingerprint
 * reader for a passkey, which needs none. Any six digits open it: it is a
 * drawing.
 */
const CODE = '482917'
const DIGITS = '1234567890'
/** Every segment of a cell, behind the digit that is lit. */
const SEGMENTS = '8'
const typed = ref(CODE)
const way = ref<'code' | 'passkey'>('code')
const open = ref(true)
const said = ref('')
const { run, stop } = useSequence()
/** Whether the code is typing itself, on the way in. */
let playing = false

function press(digit: string) {
  if (open.value || playing || way.value === 'passkey') {
    stop()
    playing = false
    way.value = 'code'
    open.value = false
    typed.value = ''
    said.value = ''
  }
  if (typed.value.length === CODE.length) return
  typed.value += digit
  if (typed.value.length === CODE.length) run([[450, () => finish('The code is right.')]])
}
function usePasskey() {
  playing = false
  way.value = 'passkey'
  open.value = false
  said.value = ''
  run([[900, () => finish('The passkey is right.')]])
}
function finish(how?: string) {
  playing = false
  open.value = true
  if (how) said.value = `${how} Signed in.`
}

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, {
  blank: () => {
    typed.value = ''
    open.value = false
  },
  play: () => {
    playing = true
    run([
      ...[...CODE].map((_, index) => [350 + index * 170, () => (typed.value = CODE.slice(0, index + 1))] as const),
      [1700, () => finish()],
    ])
  },
})
const status = computed(() => open.value ? 'Signed in' : way.value === 'passkey' ? 'Waiting for your device' : 'Code sent, waiting')
</script>

<template>
  <div
    ref="root"
    class="h-full"
  >
    <HomeInstrumentShell :said="said">
      <Lcd
        label="Sign-in"
        class="content-between gap-6"
      >
        <p class="px text-xl leading-none">
          ada@example.com
        </p>
        <div class="@container grid min-h-28 content-center">
          <div class="text-[clamp(3.2rem,23cqw,11rem)] leading-[0.85]">
            <div
              v-if="way === 'code'"
              class="flex flex-wrap gap-x-[0.08em]"
              aria-hidden="true"
            >
              <span
                v-for="index in CODE.length"
                :key="index"
                class="relative grid w-[0.52em] place-items-center"
                :class="{ 'me-[0.2em]': index * 2 === CODE.length }"
              >
                <span class="px px-ghost">{{ SEGMENTS }}</span>
                <span class="px absolute">{{ typed[index - 1] }}</span>
              </span>
            </div>
            <div
              v-else
              class="flex items-center gap-[0.2em]"
            >
              <HomePixels
                :icon="PASSKEY_ICON"
                class="size-[1em]"
              />
              <span class="px">Passkey</span>
            </div>
          </div>
        </div>
        <p class="lcd-row">
          <span
            class="pxled"
            :class="open ? 'led-ok' : 'led-warn'"
          />
          <span
            class="px text-xl leading-none"
            :class="open ? '' : 'led-warn'"
          >{{ status }}</span>
        </p>
      </Lcd>
      <template #keys>
        <div
          class="grid grid-cols-5 gap-1.5 sm:grid-cols-10"
          role="group"
          aria-label="Type any code"
        >
          <button
            v-for="digit in DIGITS"
            :key="digit"
            type="button"
            class="k w-10 px-0! [--k-fs:14px] [--k-h:38px] [--k-r:8px] sm:w-9"
            @click="press(digit)"
          >
            {{ digit }}
          </button>
        </div>
        <button
          type="button"
          class="ms-auto flex cursor-pointer items-center gap-3 rounded-full font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--focus) max-sm:grid max-sm:justify-items-center max-sm:gap-1.5 max-sm:text-sm"
          :aria-pressed="way === 'passkey'"
          @click="usePasskey"
        >
          <span
            class="lcd grid size-13 place-items-center transition-[opacity] [--lcd-r:999px]"
            :class="{ 'lcd-cast': way === 'passkey' }"
          >
            <UIcon
              name="i-lucide-fingerprint"
              class="size-8"
              :class="way === 'passkey' ? '' : 'opacity-60'"
            />
          </span>
          Passkey
        </button>
      </template>
    </HomeInstrumentShell>
  </div>
</template>
