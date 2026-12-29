<script setup lang="ts">
/**
 * The words under a screen: its title, and the default slot as one sentence
 * or two. All of them are one link to the page about it: the title is the
 * link by name, and its reach covers the words. The key with a book on it at
 * their end says so without a pointer, as the same key does on a screen
 * (Manual.vue): a book always opens the docs. It lights, and the title is
 * underlined, wherever the pointer is on the words. `beside` stands in the
 * title's line, outside the link's name. The relief is on the letters alone:
 * a `filter` on the link would keep its reach to its own line, and so would
 * the sinking of a pressed link (app.css), which it gives up: a click that
 * began on the words would end beside them.
 */
const props = defineProps<{ to: string, title: string }>()
</script>

<template>
  <div class="group/words relative -my-3 grid grid-cols-[minmax(0,1fr)_auto] content-start items-start gap-x-6 gap-y-(--space-near) rounded-(--r) px-3 py-3 has-focus-visible:outline-2 has-focus-visible:outline-(--focus)">
    <h3 class="flex flex-wrap items-center gap-x-4 gap-y-2 font-display leading-tight font-bold [font-stretch:112%]">
      <NuxtLink
        :to="props.to"
        class="decoration-(--ok) decoration-2 underline-offset-[0.24em] outline-none group-hover/words:underline after:absolute after:inset-0 active:translate-none active:filter-none"
      >
        <span class="emb block">{{ props.title }}</span>
      </NuxtLink>
      <slot name="beside" />
    </h3>
    <span
      class="k pointer-events-none -mt-1 w-(--k-h) px-0! [--k-h:36px] group-hover/words:text-(--ok) group-hover/words:shadow-[var(--leak),var(--key-shadow)] group-has-active/words:translate-y-[2px] group-has-active/words:shadow-[var(--leak),var(--key-shadow-down)]"
      aria-hidden="true"
    ><UIcon
      name="i-lucide-book-open"
      class="size-4.5"
    /></span>
    <p class="col-span-full max-w-[52ch] text-base leading-relaxed text-(--ink-dim) text-pretty">
      <slot />
    </p>
  </div>
</template>
