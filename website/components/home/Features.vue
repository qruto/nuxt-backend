<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_FEATURES, isExperimental } from '~~/shared/home'

/**
 * The features at work, as the panels of one device: the ground itself,
 * parted by a raised line (`ridge`). Every panel is built the same way, its
 * screen, the keys joined under it (components/home/instrument), then the
 * words, so two of a row share every line. A screen is lit in the colour of
 * its group, as its icon is on the first screen and its service in the next
 * section (Capabilities.vue).
 */
const ORDER = ['auth', 'billing', 'ai', 'flags', 'email', 'data'] as const
const panels = ORDER.map(capability => ({
  ...HOME_FEATURES.find(entry => entry.capability === capability)!,
  hue: GROUP_HUES[HOME_CAPABILITIES.find(entry => entry.capability === capability)!.group],
}))
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
    <HomeSectionHead title="Ready on day one.">
      Each panel is a feature to try. The <NuxtLink
        to="/playground"
        prefetch-on="interaction"
        class="text-(--ok) underline decoration-1 underline-offset-4 hover:decoration-2"
      >playground</NuxtLink> runs the real ones.
    </HomeSectionHead>

    <div class="ridge lg:grid-cols-2">
      <article
        v-for="panel in panels"
        :key="panel.capability"
        class="grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto] p-(--gap) [--gap:8px]"
      >
        <HomeInstrument
          :capability="panel.capability"
          :class="panel.hue"
        />
        <div class="grid content-start justify-items-start gap-3 px-4 pt-8 pb-6 sm:px-6 sm:pt-9 sm:pb-7 lg:min-h-52">
          <h3 class="emb-sm flex flex-wrap items-center gap-x-4 gap-y-2 font-display text-2xl leading-tight font-bold [font-stretch:112%]">
            {{ panel.title }}
            <span
              v-if="isExperimental(panel.capability)"
              class="flex items-center gap-2"
            ><Led tone="warn" /><span class="stamp">Experimental</span></span>
          </h3>
          <p class="max-w-[54ch] text-(--ink-dim) text-pretty">
            {{ panel.body }}
          </p>
          <DocsLink
            :to="panel.docs"
            :about="panel.title"
            class="mt-2"
          />
        </div>
      </article>
    </div>
  </section>
</template>
