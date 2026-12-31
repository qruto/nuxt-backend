<script setup lang="ts">
/**
 * What opens the search (AppSearch.vue): the dial of a radio (`dial`), where a
 * reader tunes in to a page. It is one well and nothing is set in it: the lens,
 * the words and the two keys that do the same from the keyboard are lettering
 * on its floor, a scale is cut along its foot, and a lit needle stands before
 * the words and follows the pointer. With `compact` it is the lens' key alone,
 * for the header below lg. The well is one button, and a finger's reach goes
 * past its edges.
 */
defineProps<{ compact?: boolean }>()
const { open } = useContentSearch()
const early = useEarlyPress('search', () => {
  open.value = true
})
const LABEL = 'Search the docs'
</script>

<template>
  <button
    v-if="compact"
    type="button"
    class="k [--k-h:36px] [--k-px:8px] pointer-coarse:[--k-h:44px] pointer-coarse:[--k-px:12px]"
    :class="{ 'k-down': open }"
    :aria-label="LABEL"
    aria-haspopup="dialog"
    :data-early="early"
    @click="open = true"
  >
    <UIcon
      name="i-pixelarticons-search"
      class="size-4.5"
    />
  </button>
  <button
    v-else
    type="button"
    class="slot dial flex h-10 w-full cursor-pointer items-center gap-5 px-3.5 pb-1.5 text-start text-[13px] text-(--ink-dim) [--slot-r:var(--r-sm)] hover:text-(--ink)"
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
    <span class="truncate">{{ LABEL }}</span>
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
