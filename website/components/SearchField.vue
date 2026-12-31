<script setup lang="ts">
import { useElementHover } from '@vueuse/core'

/**
 * What opens the search (AppSearch.vue): a well with a prompt in it, lettered as
 * the titles are, and a block for a cursor. The prompt tries a few words of
 * its own (useSearchPrompt): two of them once, as the page comes alive, and
 * more for as long as a pointer rests on it, so a reader sees what there is to
 * ask for. With each word the key at its end turns to the other one that opens
 * the search. A phone's header has room for the lens and one word, and the
 * narrowest for the lens.
 * The words are a picture: the button's name never changes. The well is one
 * button, and a finger's reach goes past its edges. While the search is open the
 * field is not here: it is the top of the dialog (assets/css/flights.css).
 */
const { open } = useContentSearch()
const early = useEarlyPress('search', () => {
  open.value = true
})

const field = useTemplateRef<HTMLElement>('field')
const hovered = useElementHover(field)
const { typed, turn, type } = useSearchPrompt()

// A tap leaves its element "hovered", so the open search stops the prompt too.
watch(() => hovered.value && !open.value, over => type(over ? Infinity : 0))
// Once for the whole visit: the header stays as the reader goes from page to page.
onMounted(() => {
  if (field.value?.offsetParent && window.matchMedia('(width >= 40rem)').matches) type(2)
})
</script>

<template>
  <button
    ref="field"
    type="button"
    class="search-field slot relative flex h-9 cursor-pointer items-center gap-2 ps-2.5 pe-1.5 max-[24rem]:justify-center max-[24rem]:pe-2.5 text-start text-(--key-ink) [--slot-r:var(--r-sm)] after:absolute after:-inset-y-[5px] after:inset-x-0 after:content-['']"
    aria-haspopup="dialog"
    :aria-label="SEARCH_NAME"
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
      class="k k-cap pointer-events-none ms-auto hidden overflow-hidden lg:inline-grid [--k-fs:11px] [--k-h:24px] [--k-px:7px] [--k-track:0.02em]"
      aria-hidden="true"
    >
      <span
        v-for="(keys, index) in [['meta', 'k'], ['/']]"
        :key="index"
        class="col-start-1 row-start-1 flex justify-center gap-0.5 transition-[translate,opacity] duration-200"
        :class="turn % 2 === index ? '' : index ? 'translate-y-4 opacity-0' : '-translate-y-4 opacity-0'"
      >
        <UKbd
          v-for="key in keys"
          :key="key"
          :value="key"
          class="h-auto min-w-0 bg-transparent px-0 font-mono text-[11px] text-current shadow-none! text-shadow-none! ring-0"
        />
      </span>
    </span>
  </button>
</template>
