<script setup lang="ts">
/**
 * What opens the search (AppSearch.vue): a well, since it is where a reader
 * writes, milled round the key that opens it. The key has the lens and stands
 * at the start of the well, a cursor waits before the words, and at the end are
 * the two keys that do the same from the keyboard; all of them go down while
 * the search is open. With `compact` it is the lens' key alone, for the header
 * below lg. The well is one button, so its keys are drawn, and a finger's
 * reach goes past its edges.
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
    class="slot group relative flex h-10 w-full cursor-pointer items-center gap-2.5 p-(--gap) text-start text-(--ink-dim) [--gap:4px] [--slot-r:calc(var(--r-xs)+var(--gap))] after:absolute after:inset-x-0 after:-inset-y-1 hover:text-(--ink)"
    aria-haspopup="dialog"
    :data-early="early"
    @click="open = true"
  >
    <span
      class="k k-cap [--k-h:32px]"
      :class="{ 'k-down': open }"
      aria-hidden="true"
    >
      <UIcon
        name="i-pixelarticons-search"
        class="size-4.5"
      />
    </span>
    <span class="flex min-w-0 items-center gap-1.5 text-[13px]"><span
      class="h-4 w-0.5 rounded-full bg-(--ok-lit) motion-safe:group-hover:animate-[caret_1s_steps(1)_5]"
      aria-hidden="true"
    /><span class="truncate">{{ LABEL }}</span></span>
    <span class="ms-auto me-1 hidden items-center gap-1 lg:flex">
      <UKbd
        v-for="key in ['meta', 'k']"
        :key="key"
        :value="key"
        class="k k-cap font-sans! [--k-h:24px]"
        :class="{ 'k-down': open }"
      />
    </span>
  </button>
</template>
