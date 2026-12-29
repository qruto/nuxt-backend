<script setup lang="ts">
/**
 * A coding agent at work on the glass: what the person asked for, the three
 * things the agent does with the package, and the lines it writes. It plays
 * once as it comes into view.
 */
const ASKED = 'Sell a Pro plan with 400 credits a month'
const STEPS = [
  { did: 'Read', what: 'the billing skill' },
  { did: 'Wrote', what: 'billing.catalog.ts' },
  { did: 'Ran', what: 'doctor, all checks passed' },
] as const
const WROTE = ['pro: {', '  name: \'Pro\',', '  prices: { month: 1200 },', '  credits: { meter: \'credits\', units: 400 },', '},'] as const
const DONE = 'Pro is on your pricing page. Everyone on it gets their credits each month.'

/** How far the session is: the steps, the lines under the second, and the answer. */
const END = 9
const at = ref(END)
/** The step each beat belongs to: the read, the write with its lines, the run, the answer. */
const step = computed(() => at.value < 2 ? at.value : at.value < 2 + WROTE.length ? 2 : 3)
const lines = computed(() => at.value - 1)
const { run } = useSequence()
const root = useTemplateRef<HTMLElement>('root')
usePlayOnce(root, {
  blank: () => (at.value = 0),
  play: () => run(Array.from({ length: END }, (_, index) => [[500, 1300, 1500, 1700, 1900, 2100, 2300, 3100, 3700][index]!, () => (at.value = index + 1)] as const)),
})
</script>

<template>
  <div ref="root">
    <Lcd
      label="An agent session"
      class="content-start gap-8 p-6! sm:p-9!"
    >
      <p class="px text-[clamp(1.6rem,3.2vw,2.5rem)] leading-none text-balance">
        &gt; {{ ASKED }}
      </p>
      <ol class="grid gap-3">
        <li
          v-for="(entry, index) in STEPS"
          :key="entry.did"
          class="grid gap-3 transition-opacity duration-200"
          :class="{ 'opacity-0': index >= step }"
        >
          <p class="grid grid-cols-[auto_3.6rem_minmax(0,1fr)] items-center gap-3">
            <span class="pxled" /><span class="px text-xl leading-none">{{ entry.did }}</span><span class="text-sm text-(--lcd-ink) wrap-anywhere">{{ entry.what }}</span>
          </p>
          <div
            v-if="index === 1"
            class="slot overflow-x-auto py-4 font-mono text-xs leading-relaxed text-(--lcd-ink) sm:ms-6 sm:text-[13px]"
          >
            <p
              v-for="(line, number) in WROTE"
              :key="number"
              class="px-4 whitespace-pre max-sm:ps-13 max-sm:-indent-9 max-sm:whitespace-pre-wrap transition-opacity duration-150"
              :class="{ 'opacity-0': number >= lines }"
            >
              <span
                class="me-3 font-bold text-(--ok-lit)"
                aria-hidden="true"
              >+</span>{{ line }}
            </p>
          </div>
        </li>
      </ol>
      <p
        class="max-w-[52ch] font-sans text-base leading-relaxed text-(--lcd-ink) transition-opacity duration-200"
        :class="{ 'opacity-0': at < END }"
      >
        {{ DONE }}
      </p>
    </Lcd>
  </div>
</template>
