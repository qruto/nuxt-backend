<script setup lang="ts">
import { useElementHover, useIntervalFn } from '@vueuse/core'

/**
 * What opens the search (AppSearch.vue): a well with a prompt in it, lettered as
 * the titles are, and a block for a cursor. The prompt tries a few words of
 * its own: the first ones once, as the page comes alive, and more for as long
 * as a pointer rests on it, so a reader sees what there is to ask for. Then it
 * says again what it is. A phone's header has room for the lens and one word,
 * and the narrowest for the lens.
 * The words are a picture: the button's name never changes. The well is one
 * button, and a finger's reach goes past its edges.
 */
const { open } = useContentSearch()
const early = useEarlyPress('search', () => {
  open.value = true
})

const REST = 'Search the docs'
const TOPICS = ['passkeys', 'credits', 'a waitlist', 'webhooks', 'AI jobs', 'gifts', 'invoices']
/** How many ticks a whole word stands before the next. */
const HOLD = 24

const field = useTemplateRef<HTMLElement>('field')
const hovered = useElementHover(field)
const typed = ref(REST)
let topic = 0
let left = 0
let held = 0

const { pause, resume } = useIntervalFn(() => {
  const word = left > 0 ? TOPICS[topic % TOPICS.length]! : REST
  if (typed.value === word) {
    if (word === REST) return pause()
    if (++held < HOLD) return
    held = 0
    topic++
    if (!hovered.value) left--
    return
  }
  typed.value = word.startsWith(typed.value) ? word.slice(0, typed.value.length + 1) : typed.value.slice(0, -2)
}, 50, { immediate: false })

function type(words: number) {
  if (prefersStill()) return
  left = words
  resume()
}

watch(hovered, over => over ? type(1) : left = 0)
// Once for the whole visit: the header stays as the reader goes from page to page.
onMounted(() => {
  if (field.value?.offsetParent && window.matchMedia('(width >= 40rem)').matches) type(2)
})
</script>

<template>
  <button
    ref="field"
    type="button"
    class="slot relative flex h-9 cursor-pointer items-center gap-2 px-2.5 max-[24rem]:justify-center text-start text-(--key-ink) [--slot-r:var(--r-sm)] after:absolute after:-inset-y-[5px] after:inset-x-0 after:content-['']"
    aria-haspopup="dialog"
    :aria-label="REST"
    :data-early="early"
    @click="open = true"
  >
    <UIcon
      name="i-pixelarticons-search"
      class="size-4.5 shrink-0"
      aria-hidden="true"
    />
    <span
      class="flex min-w-0 items-center overflow-hidden max-[24rem]:hidden font-display text-base/5 whitespace-pre"
      aria-hidden="true"
    ><span class="max-sm:hidden">{{ typed }}</span><span class="sm:hidden">Search</span><i class="caret shrink-0 max-sm:hidden" /></span>
    <span
      class="ms-auto hidden items-center gap-0.5 lg:flex"
      aria-hidden="true"
    >
      <UKbd
        v-for="key in ['meta', 'k']"
        :key="key"
        :value="key"
        class="h-auto min-w-0 bg-transparent px-0 font-mono text-[11px] text-current shadow-none! text-shadow-none ring-0"
      />
    </span>
  </button>
</template>
