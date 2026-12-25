<script setup lang="ts">
import { HOME_FILES, HOME_WIRES } from '~~/shared/home'

/**
 * The wiring: the one file as an editor shows it, and beside it a counter
 * with a line for each of its three lines of code. Point at one and it lights
 * in the file. Under them, the folder by who writes each file after `init`.
 * The code is the block's slot: a fence `pnpm docs:lookups` writes into
 * content/index.md from templates/starter/backend/backend.ts, coloured as
 * the page is built, so no highlighter loads here.
 */
const at = ref(0)

// The fence is markup of its own: the lit line is found by its words.
const code = useTemplateRef<HTMLElement>('code')
function light() {
  for (const line of code.value?.querySelectorAll<HTMLElement>('.line') ?? []) line.toggleAttribute('data-lit', line.textContent?.trim() === HOME_WIRES[at.value]!.line)
}
onMounted(light)
watch(at, light)
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
    <HomeSectionHead title="One file wires it all.">
      This is the whole of it. Point at a count to see the line that brings it.
    </HomeSectionHead>

    <div class="grid gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-10">
      <div class="p-[7px]">
        <Lcd
          label="What each line brings"
          class="gap-0! p-2! sm:p-2.5! lg:h-full"
        >
          <button
            v-for="(entry, index) in HOME_WIRES"
            :key="entry.unit"
            type="button"
            class="@container relative grid cursor-pointer content-center rounded-lg p-4 text-start transition-[background-color] duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ok-lit)"
            :class="{ 'bg-(--ok-lit)/12': index === at }"
            :aria-pressed="index === at"
            @click="at = index"
            @pointerenter="at = index"
          >
            <span
              class="flex flex-wrap items-baseline gap-x-4 transition-opacity duration-150"
              :class="{ 'opacity-60': index !== at }"
            >
              <span class="px text-[clamp(4rem,26cqw,6.5rem)] leading-[0.8]">{{ entry.count }}</span>
              <span class="px text-3xl leading-none">{{ entry.unit }}</span>
            </span>
            <span class="mt-3 block font-sans text-sm leading-snug text-(--lcd-ink) text-pretty">{{ entry.what }}</span>
          </button>
        </Lcd>
      </div>

      <div
        ref="code"
        class="unit lines min-w-0 p-3 [&_pre]:text-xs [&_pre]:leading-[1.8] xl:[&_pre]:text-sm [&>div]:my-0"
      >
        <slot />
      </div>
    </div>

    <!-- The folder, and who writes each file after init. -->
    <div class="grid gap-6">
      <div class="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
        <h3 class="font-display text-xl font-bold [font-stretch:112%]">
          Who writes the folder
        </h3>
        <NuxtLink
          to="/docs/reference/configuration/project-files"
          class="text-(--ok) underline-offset-4 hover:underline"
        >
          What each file holds
        </NuxtLink>
      </div>
      <dl class="grid gap-x-10 gap-y-8 md:grid-cols-3">
        <div
          v-for="group in HOME_FILES"
          :key="group.owner"
          class="grid content-start gap-3 border-t border-(--edge-hi) pt-4"
        >
          <dt class="flex items-center gap-2.5 font-semibold">
            <Led :tone="group.owner === 'Yours' ? 'ok' : 'off'" />{{ group.owner }}
          </dt>
          <dd class="flex flex-wrap gap-2">
            <code
              v-for="file in group.files"
              :key="file"
              class="text-xs"
            >{{ file }}</code>
          </dd>
          <dd class="text-sm text-(--ink-dim) text-pretty">
            {{ group.what }}
          </dd>
        </div>
      </dl>
    </div>
  </section>
</template>
