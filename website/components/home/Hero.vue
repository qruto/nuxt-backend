<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_TALLY } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { INSTALL_COMMAND } from '~~/shared/console'
import { SITE } from '~~/shared/site'

/**
 * The first screen is a screen, and the install line is the largest thing to
 * act on in it: a well across the whole glass, right under the title, with
 * the key that copies it. It is written for the package manager picked in the
 * header (PmMenu.vue). What the package is and where to go next stand under
 * it, the first of them on the page's one GO key. The capabilities come on in
 * the corner the title leaves free, one light at a time, each in the colour
 * of its group (Capabilities.vue). Every size is a share of the glass, so the
 * corner stays free at any width. Nothing here is live:
 * the homepage never loads the backend client (test/docs/homepage.test.ts),
 * and its playground key prefetches on intent.
 *
 * Scrolled away, the screen steps back into the dark (`recede`).
 */
const [first, second] = SITE.title.split(', ')
</script>

<template>
  <section class="mx-auto w-full max-w-(--ui-container) px-4 pt-5 pb-12 sm:px-6 lg:px-8 lg:pt-7">
    <div class="lcd lcd-cast recede p-6 [--lcd-r:32px] [--lcd-rim:6px] sm:p-10 lg:p-14">
      <div
        class="dots absolute inset-0 [mask:linear-gradient(200deg,#000,transparent_62%)]"
        aria-hidden="true"
      />
      <div class="@container relative grid gap-8 lg:gap-11">
        <p class="lcd-row [&_.stamp]:leading-normal [&_.stamp]:text-(--lcd-ink)">
          <span class="pxled" />
          <span class="stamp">{{ HOME_TALLY }}</span>
        </p>

        <div class="relative grid gap-7">
          <h1 class="px-big power-on text-[19.6cqw] leading-[0.8] uppercase sm:text-[13.9cqw]">
            <span class="px block">{{ first }},</span>
            <span class="px block">{{ second }}</span>
          </h1>
          <ul
            class="grid grid-cols-12 gap-[1.6cqw] sm:absolute sm:end-0 sm:top-[1.3cqw] sm:grid-cols-6 sm:gap-x-[1.7cqw] sm:gap-y-[1.3cqw]"
            aria-hidden="true"
          >
            <li
              v-for="(entry, index) in HOME_CAPABILITIES"
              :key="entry.capability"
              class="power-on"
              :class="GROUP_HUES[entry.group]"
              :style="{ '--on': `${0.5 + index * 0.09}s` }"
            >
              <HomePixels
                :icon="CAPABILITY_ICONS[entry.capability]!"
                class="w-full sm:w-[3.7cqw]"
              />
            </li>
          </ul>
        </div>

        <HomeCommandLine
          :command="INSTALL_COMMAND"
          name="install command"
          class="text-[8.2cqw] sm:text-[5cqw]"
          large
        />

        <div class="grid items-center gap-x-14 gap-y-6 lg:grid-cols-[minmax(0,1fr)_auto]">
          <p class="text-base text-(--lcd-ink) text-pretty sm:text-lg lg:text-xl">
            {{ SITE.lead }}
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <Key
              to="/docs/start/quickstart"
              signal="go"
              class="[--k-h:46px] [--k-px:22px] [--k-r:var(--r-sm)]"
            >
              Get started
            </Key>
            <Key
              to="/playground"
              prefetch-on="interaction"
              class="[--k-h:46px] [--k-px:20px] [--k-r:var(--r-sm)]"
            >
              Open the playground
            </Key>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
