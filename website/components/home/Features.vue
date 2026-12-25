<script setup lang="ts">
import { HOME_FEATURES, isExperimental } from '~~/shared/home'

/**
 * The features at work: a wall of instruments, each of its own kind
 * (components/home/instrument): a screen where the feature is one, and
 * tubes, lamps, switches or a letter where it is not. The words stand under
 * each, and the widths alternate, so no two rows match.
 */
const WIDTH = ['lg:col-span-7', 'lg:col-span-5', 'lg:col-span-7', 'lg:col-span-5', 'lg:col-span-5', 'lg:col-span-7'] as const
const ORDER = ['auth', 'billing', 'data', 'ai', 'flags', 'email'] as const
const wall = ORDER.map((capability, index) => ({ ...HOME_FEATURES.find(entry => entry.capability === capability)!, width: WIDTH[index]! }))
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:gap-16 lg:px-8 lg:py-24">
    <HomeSectionHead title="The parts you would rather not build.">
      Press, flip and slide: each one shows a feature at work. They are drawings on this page, and the
      <NuxtLink
        to="/playground"
        prefetch-on="interaction"
        class="text-(--ok) underline underline-offset-4"
      >playground</NuxtLink> runs the real ones.
    </HomeSectionHead>

    <div class="grid gap-x-8 gap-y-16 lg:grid-cols-12 lg:gap-y-20">
      <article
        v-for="feature in wall"
        :key="feature.capability"
        class="grid grid-cols-[minmax(0,1fr)] grid-rows-[1fr_auto] gap-5"
        :class="feature.width"
      >
        <HomeInstrument :capability="feature.capability" />
        <div class="relative grid content-start justify-items-start gap-2.5 px-[7px] lg:min-h-44">
          <h3 class="flex flex-wrap items-center gap-x-4 gap-y-2 font-display text-2xl font-bold [font-stretch:112%]">
            {{ feature.title }}
            <span
              v-if="isExperimental(feature.capability)"
              class="flex items-center gap-2"
            ><Led tone="warn" /><span class="stamp">Experimental</span></span>
          </h3>
          <p class="max-w-[58ch] text-(--ink-dim) text-pretty">
            {{ feature.body }}
          </p>
          <NuxtLink
            :to="feature.docs"
            class="text-(--ok) underline-offset-4 hover:underline"
          >
            How it works<span class="sr-only">: {{ feature.title }}</span>
          </NuxtLink>
        </div>
      </article>
    </div>
  </section>
</template>
