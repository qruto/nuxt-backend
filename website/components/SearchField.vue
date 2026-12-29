<script setup lang="ts">
/**
 * What opens the search (AppSearch.vue): a well, since it is where a reader
 * writes, or with `compact` the lens alone, for the header below lg. It is one
 * size under a pointer and a finger: a finger's reach goes past its edges, not
 * the field itself. Its label drops a hair, because the face stands high in
 * its line. It is
 * Nuxt UI's search button without the tooltip nobody sees here, which put an
 * engine that positions popups in every page's initial JavaScript.
 */
defineProps<{ compact?: boolean }>()
const { open } = useContentSearch()
const early = useEarlyPress('search', () => {
  open.value = true
})
const LABEL = 'Search the docs'
</script>

<template>
  <UButton
    v-if="compact"
    color="neutral"
    variant="ghost"
    icon="i-lucide-search"
    :aria-label="LABEL"
    aria-haspopup="dialog"
    class="search-field slot"
    :data-early="early"
    @click="open = true"
  />
  <UButton
    v-else
    color="neutral"
    variant="outline"
    icon="i-lucide-search"
    :label="LABEL"
    aria-haspopup="dialog"
    class="search-field slot relative h-8 w-full cursor-pointer gap-2 px-2.5 py-0! text-(--ink-dim) [--slot-r:var(--r-sm)] after:absolute after:inset-x-0 after:-inset-y-1.5 hover:text-(--ink)"
    :data-early="early"
    :ui="{ leadingIcon: 'size-3.5 text-current', label: 'text-[13px] translate-y-[0.0625em]' }"
    @click="open = true"
  >
    <template #trailing>
      <span class="ms-auto hidden items-center gap-1 lg:flex">
        <UKbd
          v-for="key in ['meta', 'k']"
          :key="key"
          :value="key"
          variant="subtle"
          size="sm"
        />
      </span>
    </template>
  </UButton>
</template>
