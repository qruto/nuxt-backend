<script setup lang="ts">
import { HOME_WIRES, inWordsCapitalized } from '~~/shared/home'

/**
 * The one file a reader writes, and what each line of it brings: the code at
 * a size that reads across a room, a screen that says one thing in one large
 * figure with a book that opens the page about it (Manual.vue), and under
 * them a key per line. Pick a line by its key or in the
 * code. Every line's words are laid in one place, the longest of them giving
 * it its size, so nothing moves from one line to the next. The rest of the folder, and every function by name, are the docs'.
 * A phone shows the three lines alone, without the imports over them.
 * The code is the block's slot: the starter's `backend.ts` without its
 * comments, which `pnpm docs:lookups` writes into content/index.md, coloured
 * as the page is built, so no highlighter loads here.
 */
const at = ref(0)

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
  if (line) at.value = wireOf(line)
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

    <div class="rise socket lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
      <div
        ref="code"
        class="lines grid min-w-0 rounded-(--lcd-r) lg:[--bottom:var(--joint)] lg:[--end:var(--joint)] max-sm:[&_button]:hidden [&_.code-plate]:hidden [&_[data-wire]]:cursor-pointer [&_pre]:h-full [&_pre]:rounded-[inherit]! [&_pre]:[--lcd-rim:0px]! [&_pre]:px-2! [&_pre]:py-6! [&_pre]:text-xs [&_pre]:leading-[2] sm:[&_pre]:px-6! sm:[&_pre]:py-9! sm:[&_pre]:text-sm sm:[&_pre]:leading-[2.3] xl:[&_pre]:text-base max-sm:[&_.line:not([data-wire])]:hidden [&>div]:my-0! [&>div]:h-full [&>div]:rounded-[inherit]"
        @click="pick"
      >
        <slot />
      </div>

      <div
        class="lcd grid min-h-64 grid-rows-[1fr_auto] *:[grid-area:1/1/3/2] lg:min-h-96 lg:[--start:var(--joint)] lg:[--top:var(--corner)]"
        role="status"
      >
        <div
          v-for="(entry, index) in HOME_WIRES"
          :key="entry.unit"
          class="grid grid-rows-subgrid gap-8 p-7 transition-opacity duration-200 sm:p-9"
          :class="{ 'invisible opacity-0': index !== at }"
        >
          <p class="grid content-start gap-2">
            <span class="px px-big text-[clamp(6.5rem,13vw,10.5rem)] leading-[0.76]">{{ entry.count }}</span>
            <span class="px text-4xl leading-none">{{ entry.unit }}</span>
          </p>
          <div class="flex items-start justify-between gap-6">
            <p class="max-w-[34ch] text-base leading-snug text-(--lcd-ink) text-pretty">
              {{ entry.what }}
            </p>
            <HomeManual
              :to="entry.docs"
              :about="entry.about"
              class="self-end"
            />
          </div>
        </div>
      </div>

      <div
        class="bank lg:col-span-2"
        role="group"
        aria-label="Lines of the file"
      >
        <button
          v-for="(entry, index) in HOME_WIRES"
          :key="entry.tab"
          type="button"
          class="k"
          :aria-pressed="index === at"
          @click="at = index"
        >
          {{ entry.tab }}
        </button>
      </div>
    </div>
  </section>
</template>
