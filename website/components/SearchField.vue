<script setup lang="ts">
/**
 * What opens the search (AppSearch.vue): the dial of a radio (`dial`), where a
 * reader tunes in to a page. It is one well and nothing is set in it: the lens,
 * the words and the two keys that do the same from the keyboard are lettering
 * on its floor, a scale is cut along its foot, and a lit needle stands before
 * the words and follows the pointer. A phone's header has room for the lens and
 * the scale alone (`dial-small`), and there the needle runs over it once, as
 * the page comes on. The well is one button, and a finger's reach goes past its
 * edges.
 */
const { open } = useContentSearch()
const early = useEarlyPress('search', () => {
  open.value = true
})
</script>

<template>
  <button
    type="button"
    class="slot dial flex h-10 cursor-pointer items-center gap-5 px-3.5 text-start text-[13px] text-(--ink-dim) [--slot-r:var(--r-sm)] hover:text-(--ink) pointer-coarse:h-11 max-sm:dial-small sm:pb-1.5"
    aria-haspopup="dialog"
    :data-early="early"
    @click="open = true"
  >
    <UIcon
      name="i-pixelarticons-search"
      class="size-4.5 shrink-0"
      aria-hidden="true"
    />
    <i aria-hidden="true" />
    <span class="truncate max-sm:sr-only">Search the docs</span>
    <span class="ms-auto hidden items-center gap-0.5 lg:flex">
      <UKbd
        v-for="key in ['meta', 'k']"
        :key="key"
        :value="key"
        class="h-auto min-w-0 bg-transparent px-0 font-mono text-[11px] text-current shadow-none! ring-0"
      />
    </span>
  </button>
</template>
