<script setup lang="ts">
import { CONSOLE_RUNS, consoleCommand, type ConsoleRun } from '~~/shared/console'
import { CAPABILITY_ICONS } from '~~/shared/pixels'

/**
 * The doctor at work: a terminal on the glass, and under it a key for each
 * capability it can check. A key types its command, and the answer comes a
 * line at a time, as it does in the reader's own: a tick and what was found
 * for each check, a warning with its fix under it, and the count at the end.
 * Every line is what `doctor --only <capability>` prints for a configured app
 * (shared/console.ts), a check on one line, cut where the glass ends; the
 * warning is never cut. It opens on the capability with something to do, so a
 * reader first sees a problem found with its fix. The device has one colour
 * at a time, its keys too: green for a clean run, amber for the other.
 */
const MARK = { pass: '✓', warn: '⚠', fail: '✗' } as const
const todo = (run: ConsoleRun) => run.lines.filter(line => line.status !== 'pass')
/** The line the doctor ends with. */
const summary = ({ lines }: ConsoleRun, problems = lines.filter(line => line.status !== 'pass')) => problems.length
  ? `${problems.length} finding${problems.length === 1 ? '' : 's'}: ${problems.map(line => line.id).join(', ')}`
  : `${lines.length} check${lines.length === 1 ? '' : 's'} ✓`

const capability = ref((CONSOLE_RUNS.find(run => todo(run).length > 0) ?? CONSOLE_RUNS[0]!).capability)
const run = computed(() => CONSOLE_RUNS.find(entry => entry.capability === capability.value)!)
const amber = computed(() => todo(run.value).length > 0)
/** The command after the word that runs it, which is the reader's package manager's (PmRun). */
const command = computed(() => consoleCommand(run.value).replace(/^npx /, ''))

/** How much of the command is typed, and how many lines are out: the page is served with all of both. */
const typed = ref(Infinity)
const out = ref(Infinity)
const ready = computed(() => out.value > run.value.lines.length)
const said = ref('')
const { run: play } = useSequence()
const TYPE = 24
function clear() {
  typed.value = 0
  out.value = 0
}
function type(announce: boolean) {
  clear()
  said.value = ''
  const { length } = command.value
  const start = length * TYPE + 420
  play([
    ...Array.from({ length }, (_, index) => [index * TYPE, () => (typed.value = index + 1)] as const),
    ...Array.from({ length: run.value.lines.length + 1 }, (_, index) => [start + index * 85, () => (out.value = index + 1)] as const),
    [start + run.value.lines.length * 85 + 60, () => {
      if (announce) said.value = `${run.value.label}: ${summary(run.value)}`
    }],
  ])
}
watch(capability, () => type(true))

const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, { blank: clear, play: () => type(false) })
</script>

<template>
  <section class="groove bay">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-x-(--space-col) gap-y-(--space-head) lg:grid-cols-2 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
      <div class="grid gap-(--space-part) lg:order-last">
        <HomeSectionHead title="One command checks it all">
          <code>doctor</code> reads your project, your deployment and your providers, and
          <DocsLink
            to="/docs/test/doctor"
            words="names the next step"
          />.
          Add <code class="whitespace-nowrap">--fix</code>, and it makes the change once you agree.
        </HomeSectionHead>
        <HomeCommandLine
          command="npx nuxt-backend doctor"
          name="doctor command"
          class="w-full max-w-md"
        />
      </div>

      <div
        ref="root"
        class="stand socket socket-line"
        :class="{ 'lcd-warn': amber }"
      >
        <div
          class="lcd grid min-h-[33rem] grid-cols-[minmax(0,1fr)] content-start gap-5 p-5 font-mono text-[12.5px] leading-[1.75] text-(--lcd-ink) sm:min-h-[31rem] sm:p-7 sm:text-[13px]"
          :class="amber ? 'lcd-warn' : 'led-ok'"
          role="group"
          aria-label="Terminal"
        >
          <p class="px text-[min(1.35rem,4.4vw)] leading-tight sm:text-2xl">
            <span
              class="opacity-55 select-none"
              aria-hidden="true"
            >$ </span><PmRun /> {{ command.slice(0, typed) }}<span
              v-if="!ready"
              class="caret"
              aria-hidden="true"
            />
          </p>
          <ol>
            <li
              v-for="(line, index) in run.lines"
              :key="line.id"
              :class="{ 'invisible': index >= out, 'truncate': line.status === 'pass', 'my-2.5': line.fixHint }"
            >
              <span class="font-bold text-(--tone)">{{ MARK[line.status] }} {{ line.title }}:</span>{{ ' ' }}{{ line.message }}
              <p
                v-if="line.fixHint"
                class="ps-6 -indent-4 font-bold"
              >
                ↳ {{ line.fixHint }}
              </p>
            </li>
          </ol>
          <p
            class="font-bold text-(--tone)"
            :class="{ invisible: !ready }"
          >
            {{ summary(run) }}
          </p>
          <p
            class="px text-2xl leading-none"
            :class="{ invisible: !ready }"
            aria-hidden="true"
          >
            <span class="opacity-55">$</span><span class="caret" />
          </p>
        </div>
        <fieldset class="bank grid-flow-row! min-w-0 grid-cols-3 [--bank-h:68px] sm:grid-cols-6 lg:grid-cols-3 xl:grid-cols-6">
          <legend class="sr-only">
            Capability to check
          </legend>
          <label
            v-for="entry in CONSOLE_RUNS"
            :key="entry.capability"
            class="k k-name [--k-dir:column] [--k-gap:9px] [--k-px:4px] has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-(--focus)"
            :class="{ 'k-down': entry.capability === capability }"
          >
            <input
              v-model="capability"
              type="radio"
              name="capability"
              class="sr-only"
              :value="entry.capability"
            >
            <HomePixels
              :icon="CAPABILITY_ICONS[entry.capability]!"
              class="size-5 [--glyph:currentColor]"
            />
            {{ entry.label }}
          </label>
        </fieldset>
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
