<script setup lang="ts">
import { GO_ICON } from '~~/shared/pixels'

/**
 * A title that leads to the page about it: the title itself is the link, with
 * a small arrow of lit pixels after its last word. A block then needs no
 * button of its own for the docs. The arrow is dim until the title is pointed
 * at or focused, then it lights and steps forward. The arrow never stands
 * alone on a line: it is held to the word before it. The link stays out of any
 * layer of its own (no `relative`, no transform): `emb` paints its face through
 * the text, and WebKit paints none through a positioned child.
 */
const props = defineProps<{ to: string, title: string }>()
const cut = computed(() => props.title.lastIndexOf(' ') + 1)
</script>

<template>
  <NuxtLink
    :to="props.to"
    class="group/docs rounded-sm py-2.5 focus-visible:outline-2 focus-visible:outline-offset-6 focus-visible:outline-(--focus)"
  >
    {{ props.title.slice(0, cut) }}<span class="whitespace-nowrap">{{ props.title.slice(cut) }}<HomePixels
      :icon="GO_ICON"
      class="ms-[0.42em] inline-block size-[0.62em] align-[0.02em] text-(--ok)! opacity-55 transition-[translate,opacity] duration-200 ease-(--ease-out) group-hover/docs:translate-x-[0.18em] group-hover/docs:opacity-100 group-focus-visible/docs:opacity-100"
    /></span>
  </NuxtLink>
</template>
