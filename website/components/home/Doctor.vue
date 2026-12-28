<script setup lang="ts">
import { CONSOLE_RUNS, CONSOLE_GLYPH, CONSOLE_PHONE_ROWS, consoleCommand, consoleSummary, consoleTranscript, foldsOnPhone, typedRows, type ConsoleRun, type ConsoleLine } from '~~/shared/console'
import { HOME_FINDINGS } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { runWith } from '~~/shared/pm'

/**
 * The doctor: the one command, what it is good for, and the console that
 * shows it. It opens
 * on the capability with something to say, so the first thing a reader sees
 * is a problem found with its fix. Pick a capability and the LCD types what
 * `npx nuxt-backend doctor --only <capability>` prints for a configured app
 * (shared/console.ts). The page renders the whole transcript. Typing never
 * moves anything: the untyped rest of each row keeps its place, invisible,
 * so the LCD has the size of the whole transcript from the first character.
 * It types when one is picked, and once on the way in if the LCD was out
 * of sight as the page loaded; a reader who sees it at once keeps it whole.
 * Reduced motion never types. Screen readers get the transcript as the
 * terminal prints it, line by line, and a pick announces the command and
 * its summary.
 *
 * The capabilities are six dials along the top of the one screen, a radio
 * group. Every dial is the same size: its ring is cut into as many parts as
 * the capability has checks, and one that waits for a person is left dark, so
 * each has its own count and none stands over another. The glass has one
 * colour at a time: green for a clean run, and all of it amber for one with
 * something to do. A pick lights its ring part by
 * part as the transcript under it is typed. The transcript is set in two
 * columns, what was checked and what was found, across the whole glass, and
 * the screen is as tall as its transcript: a short run leaves no empty glass.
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

/** What it is good for, in a reader's words, each led by what it is told by: how many findings, and the two flags. */
const GOOD_FOR = [
  { hue: 'hue-cyan', sign: String(HOME_FINDINGS.all), title: 'Things it looks for', body: 'Your project, your deployment and your providers, from the first key to the last webhook.' },
  { hue: 'hue-orange', sign: '-\u2060-\u2060fix', title: 'Fixes with your yes', body: 'Every finding names its fix and links to the page about it. This flag makes the change once you agree.' },
  { hue: 'hue-green', sign: '-\u2060-\u2060prod', title: 'Clears you for launch', body: `Run it in CI: ${HOME_FINDINGS.failProduction} of them are cleared before production goes out.` },
] as const

type Tone = 'command' | ConsoleLine['status'] | 'hint' | 'summary-ok' | 'summary-warn'
/** `cut` is where a finding's name ends and what it found begins. */
interface Row { tone: Tone, text: string, cut?: number }

const rows = computed<Row[]>(() => [
  { tone: 'command', text: `$ ${command.value}`.replace('--', '-\u2060-\u2060') },
  ...run.value.lines.flatMap((line): Row[] => [
    { tone: line.status, text: `${CONSOLE_GLYPH[line.status]} ${line.title}: ${line.message}`, cut: line.title.length + 4 },
    ...(line.fixHint ? [{ tone: 'hint' as const, text: `↳ ${line.fixHint}` }] : []),
  ]),
  { tone: clean(run.value) ? 'summary-ok' : 'summary-warn', text: consoleSummary(run.value.lines) },
])

/** What the terminal prints, line by line, for assistive technology. */
const transcript = computed(() => consoleTranscript(run.value).filter(Boolean))

// The fold: the reader's choice holds from one key to the next.
const expanded = ref(false)
const foldable = computed(() => rows.value.length > CONSOLE_PHONE_ROWS + 1)

const CHECKED: readonly Tone[] = ['pass', 'warn', 'fail']

// Typing: the number of characters shown. The server renders them all.
const typed = ref(Number.POSITIVE_INFINITY)
const parts = computed(() => typedRows(rows.value.map(row => row.text), typed.value))
/** A row's columns, each with what is typed of it and what is not yet. */
const columns = (index: number) => {
  const { text, cut } = rows.value[index]!
  const typedTo = parts.value[index]!.shown.length
  return (cut ? [[0, cut], [cut, text.length]] as const : [[0, text.length]] as const)
    .map(([from, to]) => ({ shown: text.slice(from, Math.max(from, Math.min(to, typedTo))), rest: text.slice(Math.max(from, Math.min(to, typedTo)), to) }))
}
const finished = computed(() => parts.value.at(-1)!.rest === '')
/** How many checks of the run the transcript has reached: how much of its ring is lit. */
const reached = computed(() => rows.value.filter((row, index) => CHECKED.includes(row.tone) && parts.value[index]!.shown).length)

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

/** One part of a dial's ring, `index` of `count`, on a circle whose length is `count` tens. */
const arc = (index: number, count: number) => ({ 'pathLength': count * 10, 'stroke-dasharray': `${count > 4 ? 8 : 9.2} ${count * 10}`, 'stroke-dashoffset': -index * 10 })

const lcdId = useId()
const lcd = useTemplateRef<HTMLElement>('lcd')
let observer: IntersectionObserver | undefined
onMounted(() => {
  const screen = lcd.value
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
  }, { threshold: 0.12 })
  observer.observe(screen)
})

// What a press says to assistive technology, once per press.
const said = ref('')
watch(capability, () => {
  observer?.disconnect()
  type()
  // The glass takes the height of the new transcript, eased.
  const screen = lcd.value
  if (screen && !reducedMotion()) {
    const from = screen.offsetHeight
    nextTick(() => screen.animate([{ height: `${from}px` }, { height: `${screen.offsetHeight}px` }], { duration: 260, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }))
  }
  said.value = `${command.value}: ${consoleSummary(run.value.lines)}`
})
onBeforeUnmount(() => {
  observer?.disconnect()
  clearInterval(timer)
})
</script>

<template>
  <section class="groove mx-auto w-full max-w-(--ui-container)">
    <div class="grid gap-12 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
      <div class="grid gap-x-16 gap-y-10 lg:grid-cols-2">
        <div class="grid content-start justify-items-start gap-6">
          <HomeSectionHead title="One command checks it all.">
            <code>doctor</code> reads your whole setup and tells you the next step.
          </HomeSectionHead>
          <HomeCommandLine
            command="npx nuxt-backend doctor"
            name="doctor command"
            class="w-full max-w-md"
          />
          <DocsLink
            to="/docs/test/doctor"
            about="doctor"
          />
        </div>
        <ul class="grid content-center gap-6">
          <li
            v-for="reason in GOOD_FOR"
            :key="reason.title"
            class="grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-x-5 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:gap-x-6"
          >
            <span
              class="lcd lcd-hue grid h-20 place-items-center [--lcd-r:18px] sm:h-24"
              :class="reason.hue"
            ><span class="px text-3xl leading-none sm:text-4xl">{{ reason.sign }}</span></span>
            <div class="grid gap-1.5">
              <h3 class="font-display text-lg leading-tight font-bold [font-stretch:112%]">
                {{ reason.title }}
              </h3>
              <p class="max-w-[58ch] text-(--ink-dim) text-pretty">
                {{ reason.body }}
              </p>
            </div>
          </li>
        </ul>
      </div>

      <div class="grid justify-items-start gap-5">
        <div
          class="rise lcd w-full"
          :class="clean(run) ? 'led-ok' : 'lcd-warn'"
        >
          <fieldset
            class="relative grid min-w-0 grid-cols-3 gap-1 p-2 sm:grid-cols-6 sm:gap-2"
            :aria-controls="lcdId"
          >
            <legend class="sr-only">
              Capability to check
            </legend>
            <label
              v-for="entry in CONSOLE_RUNS"
              :key="entry.capability"
              class="group grid cursor-pointer justify-items-center gap-1.5 rounded-(--r) px-1 pt-4 pb-3 text-center has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-(--c) sm:pt-6 sm:pb-4"
              :class="entry.capability === capability ? 'bg-(--sink) shadow-(--slot)' : 'hover:bg-(--sink)/50'"
            >
              <input
                v-model="capability"
                type="radio"
                name="capability"
                class="sr-only"
                :value="entry.capability"
              >
              <span
                class="relative mb-1.5 grid size-20 place-items-center sm:size-24 lg:size-30"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 100 100"
                  class="absolute inset-0 size-full -rotate-90 overflow-visible"
                >
                  <circle
                    v-for="(line, index) in entry.lines"
                    :key="line.id"
                    cx="50"
                    cy="50"
                    r="44"
                    fill="none"
                    stroke="var(--c)"
                    stroke-width="9"
                    v-bind="arc(index, entry.lines.length)"
                    class="transition-opacity duration-200"
                    :class="line.status !== 'pass' ? 'opacity-10' : entry.capability !== capability ? 'opacity-45 group-hover:opacity-75' : index < reached ? '' : 'opacity-15'"
                  />
                </svg>
                <HomePixels
                  :icon="CAPABILITY_ICONS[entry.capability]!"
                  class="size-8 sm:size-9 lg:size-12"
                />
              </span>
              <span class="px text-xl leading-none lg:text-2xl">{{ entry.label }}</span>
              <span class="text-xs text-(--lcd-ink)">{{ clean(entry) ? `${entry.lines.length} checks` : `${entry.lines.filter(line => line.status !== 'pass').length} to do` }}</span>
            </label>
          </fieldset>
          <div
            :id="lcdId"
            ref="lcd"
            class="overflow-clip border-t border-(--c)/20 font-mono"
            role="group"
            aria-label="Doctor output"
          >
            <div class="grid p-5 pt-4 sm:p-8 sm:pt-6 lg:px-10">
              <template
                v-for="(row, index) in rows"
                :key="`${capability}-${index}`"
              >
                <!-- Where a phone folds the transcript: the rows it leaves out. -->
                <div
                  v-if="foldable && !expanded && index === rows.length - 1"
                  class="lcd-row py-1 sm:hidden"
                  aria-hidden="true"
                >
                  <span class="px text-base leading-snug">…</span>
                </div>
                <div
                  class="lcd-row items-baseline gap-x-8! py-1.5"
                  :class="{
                    'max-sm:hidden': !expanded && foldsOnPhone(index, rows.length),
                    'border-t border-(--c)/12': index && !row.tone.startsWith('hint'),
                    '-mx-4 rounded-t-(--r) bg-(--sink) px-4 pt-3': row.tone === 'warn',
                    '-mx-4 mb-2 rounded-b-(--r) bg-(--sink) px-4 pb-3 lg:ps-[calc(24rem+3rem)]': row.tone === 'hint',
                    'pb-3': !index,
                    'max-lg:flex-wrap': index,
                  }"
                  aria-hidden="true"
                >
                  <span
                    v-for="(column, at) in columns(index)"
                    :key="at"
                    class="px leading-snug wrap-anywhere"
                    :class="[index && index < rows.length - 1 ? 'text-base sm:text-lg' : 'text-xl sm:text-2xl', { 'lg:w-96 lg:shrink-0': row.cut && !at, 'max-lg:-mt-1 max-lg:w-full max-lg:opacity-85': row.cut && at }]"
                  >{{ column.shown }}<span class="invisible">{{ column.rest }}</span></span>
                  <span
                    v-if="!index"
                    class="px ms-auto text-3xl leading-none transition-opacity duration-150 sm:text-5xl"
                    :class="{ 'opacity-0': !finished }"
                  >{{ passed }}/{{ run.lines.length }}</span>
                </div>
              </template>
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
          </div>
        </div>
        <Key
          v-if="foldable"
          class="sm:hidden"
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
  </section>
</template>
