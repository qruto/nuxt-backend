<script setup lang="ts">
import type { HomeKey } from '~~/shared/home'

/**
 * The words under a screen: its title, the default slot as one sentence or
 * two, and a key that says what the reader does next (`way`), in the colour
 * the screen has. All of it is one link to that page: the title is the link,
 * and its name says the key's words too; its reach covers the rest, so the key
 * is drawn and is not a second stop. The key lights, and the title is
 * underlined, wherever the pointer is on the words. `beside` stands in the
 * title's line, outside the link's name. The relief is on the letters alone:
 * a `filter` on the link would keep its reach to its own line, and so would
 * the sinking of a pressed link (app.css), which it gives up: a click that
 * began on the words would end beside them.
 */
const props = defineProps<{ to: string, title: string, way: HomeKey }>()
</script>

<template>
  <div class="group/words relative -my-3 grid grid-rows-[auto_1fr_auto] justify-items-start gap-y-(--space-near) rounded-(--r) px-3 py-3 has-focus-visible:outline-2 has-focus-visible:outline-(--focus)">
    <h3 class="flex flex-wrap items-center gap-x-4 gap-y-2 font-display leading-tight font-bold [font-stretch:112%]">
      <NuxtLink
        :to="props.to"
        class="decoration-(--c) decoration-2 underline-offset-[0.24em] outline-none group-hover/words:underline after:absolute after:inset-0 active:translate-none active:filter-none"
      >
        <span class="emb emb-hue block">{{ props.title }}</span><span class="sr-only">: {{ props.way.label }}</span>
      </NuxtLink>
      <slot name="beside" />
    </h3>
    <p class="max-w-[52ch] text-base leading-relaxed text-(--ink-dim) text-pretty">
      <slot />
    </p>
    <span
      class="k k-name pointer-events-none mt-2 [--k-ink:var(--c)] [--k-px:15px] group-hover/words:shadow-[var(--leak),var(--key-shadow)] group-has-active/words:translate-y-px group-has-active/words:shadow-[var(--leak),var(--key-shadow-down)]"
      aria-hidden="true"
    ><UIcon
      :name="props.way.icon"
      class="size-4"
    />{{ props.way.label }}</span>
  </div>
</template>
