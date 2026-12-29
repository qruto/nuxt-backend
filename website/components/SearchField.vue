<script setup lang="ts">
/**
 * What opens the search (AppSearch.vue): a well, since it is where a reader
 * writes, or with `compact` the lens alone, for the header below lg. It is
 * Nuxt UI's search button without the tooltip nobody sees here, which put an
 * engine that positions popups in every page's initial JavaScript.
 */
defineProps<{ compact?: boolean }>()
const { open } = useContentSearch()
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
    @click="open = true"
  />
  <UButton
    v-else
    color="neutral"
    variant="outline"
    icon="i-lucide-search"
    :label="LABEL"
    aria-haspopup="dialog"
    class="search-field slot h-[34px] w-full cursor-pointer pointer-coarse:h-11 gap-2.5 px-3 text-(--ink-dim) [--slot-r:10px] hover:text-(--ink)"
    :ui="{ leadingIcon: 'size-4 text-current', label: 'text-sm' }"
    @click="open = true"
  >
    <template #trailing>
      <span class="ms-auto hidden items-center gap-1 lg:flex">
        <UKbd
          v-for="key in ['meta', 'k']"
          :key="key"
          :value="key"
          variant="subtle"
        />
      </span>
    </template>
  </UButton>
</template>
