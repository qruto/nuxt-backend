<script setup lang="ts">
import { GO_ICON } from '~~/shared/pixels'

/**
 * The words under a screen: its title, and the default slot as one sentence
 * or two. All of them are one link to the page about it. The title is the
 * link by name, and its reach covers the words. A short strip of light
 * stands beside the title; under the pointer it grows along all the words,
 * and their ground sinks a little. A finger has no pointer to find that out
 * with, so there an arrow follows the title. `beside` stands in the title's
 * line, outside the link's name. The link is in no layer of its own, or
 * WebKit would paint no relief through it.
 */
const props = defineProps<{ to: string, title: string }>()
const cut = computed(() => props.title.lastIndexOf(' ') + 1)
</script>

<template>
  <div class="group/words relative -my-3 grid content-start gap-(--space-near) rounded-(--r) px-3 py-3 transition-colors duration-200 before:absolute before:start-0 before:top-4 before:bottom-4 before:w-[3px] before:origin-top before:scale-y-[0.22] before:rounded-full before:bg-(--ok) before:opacity-60 before:transition-[scale,opacity] before:duration-300 before:ease-(--ease-out) hover:bg-(--ink)/5 hover:before:scale-y-100 hover:before:opacity-100 has-focus-visible:outline-2 has-focus-visible:outline-(--focus) has-focus-visible:before:scale-y-100 has-active:bg-(--ink)/8">
    <h3 class="emb-sm flex flex-wrap items-center gap-x-4 gap-y-2 font-display leading-tight font-bold [font-stretch:112%]">
      <NuxtLink
        :to="props.to"
        class="outline-none after:absolute after:inset-0"
      >
        {{ props.title.slice(0, cut) }}<span class="whitespace-nowrap">{{ props.title.slice(cut) }}<HomePixels
          :icon="GO_ICON"
          class="ms-[0.42em] hidden size-[0.62em] align-[0.02em] text-(--ok)! [@media(hover:none)]:inline-block"
        /></span>
      </NuxtLink>
      <slot name="beside" />
    </h3>
    <p class="max-w-[52ch] text-base leading-relaxed text-(--ink-dim) text-pretty">
      <slot />
    </p>
  </div>
</template>
