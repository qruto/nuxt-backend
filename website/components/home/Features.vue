<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_FEATURES, isExperimental } from '~~/shared/home'

/**
 * The features at work. Each stands free on the ground, and only distance
 * parts them: its screen and the keys that work it, level in one socket
 * (components/home/instrument), are one device, the words about it stand
 * close by, and the next feature is three times as far away. Every one is
 * built the same way, so two of a row share every line. A screen is lit in
 * the colour of its group, as its icon is on the first screen and its
 * service in the next section (Capabilities.vue).
 */
const ORDER = ['auth', 'billing', 'ai', 'flags', 'email', 'data'] as const
const panels = ORDER.map(capability => ({
  ...HOME_FEATURES.find(entry => entry.capability === capability)!,
  hue: GROUP_HUES[HOME_CAPABILITIES.find(entry => entry.capability === capability)!.group],
}))
</script>

<template>
  <section class="bay">
    <HomeSectionHead title="Ready on day one.">
      Each screen is a feature to try. The <NuxtLink
        to="/playground"
        prefetch-on="interaction"
        class="text-(--ok) underline decoration-1 underline-offset-4 hover:decoration-2"
      >playground</NuxtLink> runs the real ones.
    </HomeSectionHead>

    <div class="grid gap-x-(--space-item) gap-y-[calc(var(--space-item)*1.35)] lg:grid-cols-2">
      <article
        v-for="panel in panels"
        :key="panel.capability"
        class="rise grid min-w-0 grid-cols-[minmax(0,1fr)] gap-(--space-part) lg:row-span-2 lg:grid-rows-subgrid"
      >
        <HomeInstrument
          :capability="panel.capability"
          :class="panel.hue"
        />
        <div class="grid content-start justify-items-start gap-(--space-near) px-1">
          <h3 class="emb-sm flex flex-wrap items-center gap-x-4 gap-y-2 font-display text-2xl leading-tight font-bold [font-stretch:112%]">
            {{ panel.title }}
            <span
              v-if="isExperimental(panel.capability)"
              class="flex items-center gap-2"
            ><Led tone="warn" /><span class="stamp">Experimental</span></span>
          </h3>
          <p class="max-w-[52ch] leading-relaxed text-(--ink-dim) text-pretty">
            {{ panel.body }}
          </p>
          <DocsLink
            :to="panel.docs"
            :about="panel.title"
            class="mt-3"
          />
        </div>
      </article>
    </div>
  </section>
</template>
