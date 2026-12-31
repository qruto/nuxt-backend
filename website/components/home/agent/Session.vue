<script setup lang="ts">
import { useResizeObserver } from '@vueuse/core'
import { SESSIONS } from '~~/shared/home-sessions'

/**
 * A coding agent at work on the glass: what the person asked for, the three
 * things the agent does with the package, the lines it writes and what the
 * person has at the end. The keys under it are four requests, and each plays
 * its own session (shared/home-sessions.ts). It plays once by itself as it
 * comes into view.
 */
const picked = ref(0)
const session = computed(() => SESSIONS[picked.value]!)
const steps = computed(() => [
  { did: 'Read', what: `the ${session.value.skill} skill` },
  { did: 'Wrote', what: session.value.file },
  { did: 'Ran', what: `${session.value.check}, all checks passed` },
])

/** How far the session is: the steps, the lines under the second, and the answer. */
const END = 9
const at = ref(END)
/** The step each beat belongs to: the read, the write with its lines, the run, the answer. */
const step = computed(() => at.value < 2 ? at.value : at.value < 7 ? 2 : 3)
const lines = computed(() => at.value - 1)
const said = ref('')
const { run } = useSequence()
const play = (announce = false) => run(Array.from({ length: END }, (_, index) => [[450, 1100, 1260, 1420, 1580, 1740, 1900, 2600, 3100][index]!, () => {
  at.value = index + 1
  if (announce && at.value === END) said.value = `${session.value.asked}. ${session.value.done}`
}] as const))
async function ask(index: number) {
  picked.value = index
  said.value = ''
  at.value = 0
  well.value?.[0]?.scrollTo(0, 0)
  // Emptied on the page first, so the same request asked again is read out again.
  await nextTick()
  play(true)
}
const root = useTemplateRef<HTMLElement>('root')

// The lines are code, so they scroll sideways and never break. The well takes the
// focus while they do, as a block of the docs does (plugins/code-scroll.client.ts).
const well = useTemplateRef<HTMLElement[]>('well')
const wrote = useTemplateRef<HTMLElement[]>('wrote')
const scrolls = ref(false)
useResizeObserver([() => well.value?.[0], () => wrote.value?.[0]], () => {
  const { scrollWidth = 0, clientWidth = 0 } = well.value?.[0] ?? {}
  scrolls.value = scrollWidth > clientWidth
})
usePlayOnce(root, { blank: () => (at.value = 0), play })
</script>

<template>
  <div
    ref="root"
    class="socket socket-line @container grid-cols-[minmax(0,1fr)]"
  >
    <div
      class="lcd grid min-h-[30rem] grid-cols-[minmax(0,1fr)] content-start gap-6 p-6 sm:min-h-[29rem] sm:p-8"
      role="group"
      aria-label="An agent session"
    >
      <p class="px text-[clamp(1.6rem,3vw,2.3rem)] leading-none text-balance">
        <span
          class="opacity-55"
          aria-hidden="true"
        >&gt; </span>{{ session.asked }}
      </p>
      <ol class="grid gap-3">
        <li
          v-for="(entry, index) in steps"
          :key="entry.did"
          class="grid grid-cols-[minmax(0,1fr)] gap-3 transition-opacity duration-200"
          :class="{ 'opacity-0': index >= step }"
        >
          <p class="grid grid-cols-[auto_3.6rem_minmax(0,1fr)] items-center gap-3">
            <span class="pxled" /><span class="px text-xl leading-none">{{ entry.did }}</span><span class="text-sm text-(--lcd-ink) wrap-anywhere">{{ entry.what }}</span>
          </p>
          <div
            v-if="index === 1"
            ref="well"
            class="slot overflow-x-auto overscroll-x-contain py-4 font-mono text-xs leading-relaxed text-(--lcd-ink) [scrollbar-width:thin] sm:ms-6 sm:text-[13px]"
            :tabindex="scrolls ? 0 : undefined"
          >
            <div
              ref="wrote"
              class="w-max min-w-full px-4"
            >
              <p
                v-for="(line, number) in session.wrote"
                :key="number"
                class="whitespace-pre transition-opacity duration-150"
                :class="{ 'opacity-0': number >= lines }"
              >
                <span
                  class="me-3 font-bold text-(--ok-lit)"
                  aria-hidden="true"
                >+</span>{{ line }}
              </p>
            </div>
          </div>
        </li>
      </ol>
      <p
        class="max-w-[52ch] font-sans text-base leading-relaxed text-(--lcd-ink) transition-opacity duration-200"
        :class="{ 'opacity-0': at < END }"
      >
        {{ session.done }}
      </p>
    </div>
    <div
      class="bank grid-flow-row! grid-cols-2 @min-[42rem]:grid-cols-4"
      role="group"
      aria-label="Requests to try"
    >
      <button
        v-for="(entry, index) in SESSIONS"
        :key="entry.key"
        type="button"
        class="k k-name [--k-px:6px]!"
        :aria-pressed="index === picked"
        @click="ask(index)"
      >
        <UIcon
          :name="entry.icon"
          class="size-4"
        />{{ entry.key }}
      </button>
    </div>
    <p
      class="sr-only"
      role="status"
    >
      {{ said }}
    </p>
  </div>
</template>
