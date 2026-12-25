<script setup lang="ts">
import type { ComponentPublicInstance } from 'vue'
import { CONSOLE_RUNS, CONSOLE_GLYPH, CONSOLE_PHONE_ROWS, consoleCommand, consoleSummary, consoleTranscript, foldsOnPhone, typedRows, type ConsoleRun, type ConsoleLine } from '~~/shared/console'
import { HOME_FINDINGS } from '~~/shared/home'
import { runWith } from '~~/shared/pm'

/**
 * The doctor: what it is good for, and the console that shows it. It opens
 * on the capability with something to say, so the first thing a reader sees
 * is a problem found with its fix. Press a capability's key and the LCD
 * types what
 * `npx nuxt-backend doctor --only <capability>` prints for a configured app
 * (shared/console.ts). The page renders the whole transcript. Typing never
 * moves anything: the untyped rest of each row keeps its place, invisible,
 * so the LCD has the size of the whole transcript from the first character.
 * It types when a key goes down, and once on the way in if the LCD was out
 * of sight as the page loaded; a reader who sees it at once keeps it whole.
 * Reduced motion never types. Screen readers get the transcript as the
 * terminal prints it, line by line, and a press announces the command and
 * its summary.
 *
 * The keys are one bank over the glass, as a tape deck's are: a radio group,
 * one down at a time, each with its light and how many checks it runs. In
 * the glass's corner stands the score, once the last line is in.
 *
 * A phone folds a long transcript to its first six rows and the summary,
 * with a key under the glass that shows all of it: pressed, the LCD grows
 * in place and nothing else moves. The fold is visual only: the transcript
 * a screen reader reads is always whole, and from `sm` up nothing folds.
 */
const clean = (entry: ConsoleRun) => entry.lines.every(line => line.status === 'pass')
const capability = ref((CONSOLE_RUNS.find(entry => !clean(entry)) ?? CONSOLE_RUNS[0]!).capability)
const run = computed(() => CONSOLE_RUNS.find(entry => entry.capability === capability.value)!)
const passed = computed(() => run.value.lines.filter(line => line.status === 'pass').length)
const { pm } = usePackageManager()
const command = computed(() => runWith(pm.value, consoleCommand(run.value)))

/** What it is good for, in a reader's words. */
const GOOD_FOR = [
  { title: 'It finds it first', body: `A missing webhook secret stays quiet until a customer pays. It checks your project, your deployment and your providers, and can report ${HOME_FINDINGS.all} findings.` },
  { title: 'It says what to do', body: 'Every finding names its fix and links to a page about it. With --fix it makes the changes it can, and asks before each.' },
  { title: 'It guards the launch', body: `With --prod it checks production, where ${HOME_FINDINGS.failProduction} findings stop the run. Put it in CI, and a broken setup never ships.` },
]

type Tone = 'command' | ConsoleLine['status'] | 'hint' | 'summary-ok' | 'summary-warn'
interface Row { tone: Tone, text: string }

const rows = computed<Row[]>(() => [
  { tone: 'command', text: `$ ${command.value}` },
  ...run.value.lines.flatMap((line): Row[] => [
    { tone: line.status, text: `${CONSOLE_GLYPH[line.status]} ${line.title}: ${line.message}` },
    ...(line.fixHint ? [{ tone: 'hint' as const, text: `↳ ${line.fixHint}` }] : []),
  ]),
  { tone: clean(run.value) ? 'summary-ok' : 'summary-warn', text: consoleSummary(run.value.lines) },
])

/** What the terminal prints, line by line, for assistive technology. */
const transcript = computed(() => consoleTranscript(run.value).filter(Boolean))

// The fold: the reader's choice holds from one key to the next.
const expanded = ref(false)
const foldable = computed(() => rows.value.length > CONSOLE_PHONE_ROWS + 1)

const LED: Partial<Record<Tone, string>> = { pass: 'led-ok', warn: 'led-warn', fail: 'led-err' }
const INK: Partial<Record<Tone, string>> = { 'warn': 'led-warn', 'fail': 'led-err', 'summary-warn': 'led-warn', 'hint': 'led-warn opacity-75' }

// Typing: the number of characters shown. The server renders them all.
const typed = ref(Number.POSITIVE_INFINITY)
const parts = computed(() => typedRows(rows.value.map(row => row.text), typed.value))
const finished = computed(() => parts.value.at(-1)!.rest === '')

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.classList.contains('qa-reduced')
let timer: ReturnType<typeof setInterval> | undefined
function type() {
  clearInterval(timer)
  if (reducedMotion()) {
    typed.value = Number.POSITIVE_INFINITY
    return
  }
  const total = rows.value.reduce((sum, row) => sum + row.text.length, 0)
  // Characters a millisecond: a long transcript types faster, so its result is
  // up in two seconds, on a slow machine too.
  const pace = Math.max(0.25, total / 2000)
  const started = performance.now()
  typed.value = 0
  timer = setInterval(() => {
    typed.value = Math.floor((performance.now() - started) * pace)
    if (typed.value >= total) clearInterval(timer)
  }, 16)
}

const lcdId = useId()
const lcd = useTemplateRef<ComponentPublicInstance>('lcd')
let observer: IntersectionObserver | undefined
onMounted(() => {
  const screen = lcd.value?.$el as Element | undefined
  if (!screen || reducedMotion()) return
  let first = true
  observer = new IntersectionObserver(([entry]) => {
    const visible = entry?.isIntersecting ?? false
    if (first) {
      first = false
      if (visible) {
        observer?.disconnect()
        return
      }
      // Out of sight: blank it, keeping its size, and type it in view.
      typed.value = 0
      return
    }
    if (!visible) return
    observer?.disconnect()
    type()
  }, { threshold: 0.25 })
  observer.observe(screen)
})

// What a press says to assistive technology, once per press.
const said = ref('')
watch(capability, () => {
  observer?.disconnect()
  type()
  said.value = `${command.value}: ${consoleSummary(run.value.lines)}`
})
onBeforeUnmount(() => {
  observer?.disconnect()
  clearInterval(timer)
})
</script>

<template>
  <!-- The fold tilts the console toward the reader as it scrolls in, which
       widens it by a pixel or two at the top: the section clips that, so the
       page never pans sideways. -->
  <section class="mx-auto w-full max-w-(--ui-container) overflow-x-clip">
    <div class="grid gap-10 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
      <div class="grid gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div class="grid content-start justify-items-start gap-5">
          <HomeSectionHead title="One command checks it all.">
            <code>doctor</code> tells you what is missing or set wrong, before your users do.
          </HomeSectionHead>
          <NuxtLink
            to="/docs/test/doctor"
            class="text-(--ok) underline-offset-4 hover:underline"
          >
            Diagnose your setup
          </NuxtLink>
        </div>
        <ul class="grid gap-x-8 gap-y-6 sm:grid-cols-3">
          <li
            v-for="reason in GOOD_FOR"
            :key="reason.title"
            class="grid content-start gap-2 border-t border-(--edge-hi) pt-4"
          >
            <h3 class="font-display text-lg leading-tight font-bold [font-stretch:112%]">
              {{ reason.title }}
            </h3>
            <p class="text-sm text-(--ink-dim) text-pretty">
              {{ reason.body }}
            </p>
          </li>
        </ul>
      </div>

      <div class="home-fold unit grid gap-5 p-4 sm:p-5">
        <fieldset
          class="relative grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6"
          :aria-controls="lcdId"
        >
          <legend class="sr-only">
            Capability to check
          </legend>
          <label
            v-for="entry in CONSOLE_RUNS"
            :key="entry.capability"
            class="k justify-start gap-2.5 [--k-h:46px] [--k-px:14px] has-focus-visible:outline-2 has-focus-visible:outline-offset-3 has-focus-visible:outline-(--focus) lg:max-xl:[--k-fs:10px] lg:max-xl:[--k-px:10px]"
            :class="{ 'k-down [--k-ink:var(--ok)]': entry.capability === capability }"
          >
            <input
              v-model="capability"
              type="radio"
              name="capability"
              class="sr-only"
              :value="entry.capability"
            >
            <Led :tone="entry.capability !== capability ? 'off' : clean(entry) ? 'ok' : 'warn'" />
            {{ entry.label }}
            <span class="ms-auto font-normal text-(--ink-dim)">{{ entry.lines.length }}<span class="sr-only"> checks</span></span>
          </label>
        </fieldset>
        <div class="grid min-w-0 grid-rows-[1fr_auto]">
          <Lcd
            :id="lcdId"
            ref="lcd"
            label="Doctor output"
            class="min-h-96 content-start p-5 sm:p-7 lg:min-h-[31rem] lg:pe-76"
          >
            <template
              v-for="(row, index) in rows"
              :key="`${capability}-${index}`"
            >
              <!-- Where a phone folds the transcript: the rows it leaves out. -->
              <div
                v-if="foldable && !expanded && index === rows.length - 1"
                class="lcd-row ps-[22px] sm:hidden"
                aria-hidden="true"
              >
                <span class="px text-base leading-snug">…</span>
              </div>
              <div
                class="lcd-row items-start"
                :class="{ 'mt-2': row.tone.startsWith('summary'), 'ps-[22px]': row.tone === 'hint' || row.tone === 'command', 'max-sm:hidden': !expanded && foldsOnPhone(index, rows.length) }"
                aria-hidden="true"
              >
                <span
                  v-if="LED[row.tone]"
                  class="pxled mt-1.5"
                  :class="[LED[row.tone], { invisible: !parts[index]!.shown }]"
                />
                <span
                  class="px text-base leading-snug wrap-anywhere sm:text-lg"
                  :class="INK[row.tone]"
                >{{ parts[index]!.shown }}<span class="invisible">{{ parts[index]!.rest }}</span></span>
              </div>
            </template>
            <!-- The score, in the column the transcript leaves free. -->
            <div
              class="absolute end-8 top-9 grid justify-items-end gap-3 transition-opacity duration-150 max-lg:hidden"
              :class="[finished ? '' : 'opacity-0', { 'led-warn': !clean(run) }]"
              aria-hidden="true"
            >
              <span class="px text-[7rem] leading-[0.76]">{{ passed }}/{{ run.lines.length }}</span>
              <span class="px text-2xl leading-none">{{ clean(run) ? 'nothing to do' : `${run.lines.length - passed} to look at` }}</span>
            </div>
            <ol class="sr-only">
              <li>$ {{ command }}</li>
              <li
                v-for="(line, index) in transcript"
                :key="index"
              >
                {{ line }}
              </li>
            </ol>
          </Lcd>
          <Key
            v-if="foldable"
            class="mt-5 justify-self-start sm:hidden"
            :pressed="expanded"
            :aria-controls="lcdId"
            @click="expanded = !expanded"
          >
            Show all {{ rows.length }} lines
          </Key>
          <p
            class="sr-only"
            role="status"
          >
            {{ said }}
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
