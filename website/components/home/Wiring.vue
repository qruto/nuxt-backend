<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { HOME_WIRES, inWordsCapitalized } from '~~/shared/home'

/**
 * The one file a reader writes, and what each line of it brings: the code at
 * a size that reads across a room, and beside it a readout of the line picked:
 * how many things it brings, and what they are, a row each. A group of
 * functions has a cell per function, so the longest bar is the largest group;
 * a key or a builder has what it is for. Pick a line in the code, or by its
 * small key over the figure, which is what the keyboard has. Every line's
 * readout is laid in one place, the longest of them giving it its size, so
 * nothing moves from one line to the next. Every function by name is the
 * docs', behind the key at the foot (Manual.vue).
 * Where the window has room for it, the page stops at the screen (`scene`) and
 * the scroll goes down the file, line by line: what each one brings is what the
 * section has to say. A pick goes to its own place in that scroll, which moves
 * nothing on the page, so the two never disagree.
 * A phone shows the three lines alone, without the imports over them and the
 * empty ones between: by their places in the file, so they are there before the
 * page is alive.
 * The code is the block's slot: the starter's `backend.ts` without its
 * comments, which `pnpm docs:lookups` writes into content/index.md, coloured
 * as the page is built, so no highlighter loads here.
 */
const at = ref(0)
/** Whether the reader picked the line: what the scroll goes past is not read out. */
const picked = ref(true)
const scene = useTemplateRef<HTMLElement>('scene')
const glass = useTemplateRef<HTMLElement>('glass')
/** Where the glass is in its scene and how far it can go, while the page is stopped at it. */
function place() {
  const from = glass.value!.offsetTop
  const way = scene.value!.offsetHeight - glass.value!.offsetHeight
  return from > 0 && from < way ? { from, step: way / HOME_WIRES.length } : undefined
}
useEventListener('scroll', () => {
  const now = place()
  const next = now ? Math.floor(now.from / now.step) : at.value
  if (next === at.value) return
  picked.value = false
  at.value = next
}, { passive: true })
function go(index: number) {
  picked.value = true
  at.value = index
  const now = place()
  if (now) scrollBy({ top: (index + 0.5) * now.step - now.from, behavior: 'instant' })
}

// The fence is markup of its own: a line is found by its words.
const code = useTemplateRef<HTMLElement>('code')
const wireOf = (line: Element) => HOME_WIRES.findIndex(wire => wire.line === line.textContent?.trim())
function light() {
  for (const line of code.value?.querySelectorAll<HTMLElement>('.line') ?? []) {
    const index = wireOf(line)
    line.toggleAttribute('data-wire', index >= 0)
    line.toggleAttribute('data-lit', index === at.value)
  }
}
function pick(event: Event) {
  const line = (event.target as Element).closest('[data-wire]')
  if (line) go(wireOf(line))
}
onMounted(light)
watch(at, light, { flush: 'post' })
</script>

<template>
  <section class="groove bay">
    <HomeSectionHead title="One file wires it all">
      {{ inWordsCapitalized(HOME_WIRES.length) }} lines bring <DocsLink
        to="/docs/reference/configuration/project-files"
        words="the whole backend"
      />.
      Pick one to see what it does.
    </HomeSectionHead>

    <div
      ref="scene"
      class="scene"
    >
      <div
        ref="glass"
        class="stand socket socket-line lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]"
      >
        <div
          ref="code"
          class="lines grid min-w-0 grid-cols-[minmax(0,1fr)] rounded-(--lcd-r) lg:[--bottom:var(--corner)] lg:[--end:var(--joint)] max-sm:[&_button]:hidden [&_.code-plate]:hidden [&_[data-wire]]:cursor-pointer [&_pre]:h-full [&_pre]:rounded-[inherit]! [&_pre]:[--lcd-rim:0px]! [&_pre]:px-2! [&_pre]:py-6! [&_pre]:text-xs [&_pre]:leading-[2] sm:[&_pre]:px-6! sm:[&_pre]:py-9! sm:[&_pre]:text-sm sm:[&_pre]:leading-[2.3] lg:[&_pre]:leading-[3.1] xl:[&_pre]:text-[15px] max-sm:[&_.line:is(:nth-child(-n+3),:nth-child(odd))]:hidden [&>div]:my-0! [&>div]:h-full [&>div]:rounded-[inherit]"
          @click="pick"
        >
          <slot />
        </div>

        <div class="lcd grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr] gap-7 p-6 sm:p-8 lg:[--start:var(--joint)] lg:[--top:var(--corner)]">
          <div
            class="flex flex-wrap gap-3 px-0.5 [--k-h:36px] [--k-px:13px]"
            role="group"
            aria-label="Lines of the file"
          >
            <button
              v-for="(entry, index) in HOME_WIRES"
              :key="entry.tab"
              type="button"
              class="k k-lcd"
              :aria-pressed="index === at"
              @click="go(index)"
            >
              {{ entry.tab }}
            </button>
          </div>

          <div
            class="grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] *:[grid-area:1/1/4/2]"
            role="status"
            :aria-live="picked ? 'polite' : 'off'"
          >
            <div
              v-for="(entry, index) in HOME_WIRES"
              :key="entry.unit"
              class="grid grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-6 transition-opacity duration-200"
              :class="{ 'invisible opacity-0': index !== at }"
            >
              <p class="flex items-end gap-4">
                <span class="px px-big text-[clamp(5rem,9vw,7.5rem)] leading-[0.76]">{{ entry.count }}</span>
                <span class="px text-3xl leading-[0.8]">{{ entry.unit }}</span>
              </p>
              <ul class="grid content-start gap-y-2 text-sm leading-snug text-(--lcd-ink) [--cell:2px] sm:[--cell:4px]">
                <li
                  v-for="part in entry.parts"
                  :key="part.name"
                  class="grid items-center gap-x-3 sm:gap-x-4"
                  :class="'count' in part ? 'grid-cols-[minmax(0,1fr)_calc(var(--cell)*30)_1.4rem]' : 'grid-cols-[4.6rem_minmax(0,1fr)]'"
                >
                  <template v-if="'count' in part">
                    <span class="truncate">{{ part.name }}</span>
                    <span
                      class="h-2.5 w-[calc(var(--cell)*var(--count))] bg-[repeating-linear-gradient(90deg,var(--ok-lit)_0_calc(var(--cell)*0.75),transparent_0_var(--cell))]"
                      :style="{ '--count': part.count }"
                      aria-hidden="true"
                    />
                    <span class="px -translate-y-px text-end text-lg leading-none">{{ part.count }}</span>
                  </template>
                  <template v-else>
                    <span class="px text-xl leading-none">{{ part.name }}</span>
                    <span>{{ part.what }}</span>
                  </template>
                </li>
              </ul>
              <HomeManual
                :to="entry.docs"
                :way="entry.key"
                class="mt-1"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
