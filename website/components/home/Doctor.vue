<script setup lang="ts">
import { CONSOLE_RUNS, consoleCommand, type ConsoleRun } from '~~/shared/console'
import { CAPABILITY_ICONS } from '~~/shared/pixels'

/**
 * The doctor: the one command, and a glass that answers it. Under the glass
 * six keys, a radio group, each a dial whose ring is cut into as many parts as
 * the capability has checks; one that waits for a person is left dark, and its
 * dial is amber. On the glass the answer for the one that is down: how many
 * passed, in one large figure, and either the next step or that all is clear.
 * The answers are laid in one place, the longest of them giving it its size.
 * It opens on the capability with something
 * to do, so a reader first sees a problem found with its fix. The figures and
 * the finding are what `doctor --only <capability>` reports for a configured
 * app (shared/console.ts); its whole output is the docs'. The glass has one
 * colour at a time: green for a clean run, all of it amber for the other.
 */
const todo = (run: ConsoleRun) => run.lines.filter(line => line.status !== 'pass')
const capability = ref((CONSOLE_RUNS.find(run => todo(run).length > 0) ?? CONSOLE_RUNS[0]!).capability)
const run = computed(() => CONSOLE_RUNS.find(entry => entry.capability === capability.value)!)
const finding = computed(() => todo(run.value)[0])
/** Every answer in words, by capability. */
const answers = CONSOLE_RUNS.map((entry) => {
  const [first] = todo(entry)
  return {
    capability: entry.capability,
    title: first?.title ?? 'Nothing left to do',
    next: first?.fixHint?.replaceAll('`', '') ?? entry.clear,
  }
})

/** One part of a dial's ring, `index` of `count`, on a circle whose length is `count` tens. */
const arc = (index: number, count: number) => ({ 'pathLength': count * 10, 'stroke-dasharray': `${count > 4 ? 8 : 9.2} ${count * 10}`, 'stroke-dashoffset': -index * 10 })
</script>

<template>
  <section class="groove bay">
    <div class="grid grid-cols-[minmax(0,1fr)] items-center gap-x-(--space-col) gap-y-(--space-head) lg:grid-cols-2 xl:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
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
        class="rise socket"
        :class="{ 'lcd-warn': finding }"
      >
        <div
          class="lcd grid content-between gap-9 p-6 pt-7 sm:min-h-72 sm:p-9"
          :class="finding ? 'lcd-warn' : 'led-ok'"
          role="status"
        >
          <p class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
            <span
              class="px text-[clamp(5rem,9vw,7.5rem)] leading-[0.76]"
              :class="{ 'px-big': !finding }"
            >{{ run.lines.length - todo(run).length }}/{{ run.lines.length }}</span>
            <span class="px text-2xl leading-none">{{ finding ? `${todo(run).length} to do` : 'All clear' }}</span>
          </p>
          <div class="grid *:[grid-area:1/1]">
            <p
              v-for="answer in answers"
              :key="answer.capability"
              class="grid content-start gap-2"
              :class="{ invisible: answer.capability !== capability }"
            >
              <span class="px text-3xl leading-[0.95] text-balance">{{ answer.title }}</span>
              <span class="max-w-[52ch] text-base leading-snug text-(--lcd-ink) text-pretty">{{ answer.next }}</span>
            </p>
          </div>
          <span class="sr-only">{{ consoleCommand(run) }}</span>
        </div>
        <fieldset class="bank grid-flow-row! min-w-0 grid-cols-3 [--bank-h:92px] sm:grid-cols-6 lg:grid-cols-3 xl:grid-cols-6">
          <legend class="sr-only">
            Capability to check
          </legend>
          <label
            v-for="entry in CONSOLE_RUNS"
            :key="entry.capability"
            class="k k-name [--k-dir:column] [--k-px:4px] has-focus-visible:outline-2 has-focus-visible:-outline-offset-4 has-focus-visible:outline-(--focus)"
            :class="[todo(entry).length ? '[--bloom:var(--warn-bloom)] [--c:var(--lcd-warn)]' : 'hue-green', { 'k-down': entry.capability === capability }]"
          >
            <input
              v-model="capability"
              type="radio"
              name="capability"
              class="sr-only"
              :value="entry.capability"
            >
            <span
              class="relative grid size-11 place-items-center"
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
                  stroke-width="8"
                  v-bind="arc(index, entry.lines.length)"
                  :class="{ 'opacity-20': line.status !== 'pass' }"
                />
              </svg>
              <HomePixels
                :icon="CAPABILITY_ICONS[entry.capability]!"
                class="size-4.5"
              />
            </span>
            {{ entry.label }}
          </label>
        </fieldset>
      </div>
    </div>
  </section>
</template>
