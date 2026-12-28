<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_GROUPS } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The first screen is a screen, and it says three things, each a group of
 * its own with wide glass around it: the title, with the capabilities coming
 * on beside it one light at a time, a column to a group in the group's colour
 * (Capabilities.vue); what to do, which is the install line with the key that
 * copies it and the page's one GO key next to it; and at the foot what the
 * package brings and what it is, two lines of names parted by a pixel. The
 * install line is written for the package manager picked in the header
 * (PmMenu.vue). Every size is a share of the glass. Nothing here is live:
 * the homepage never loads the backend client (test/docs/homepage.test.ts),
 * and its playground key prefetches on intent.
 *
 * Scrolled away, the screen steps back into the dark (`recede`).
 */
const [first, second] = SITE.title.split(', ')
const groups = HOME_GROUPS.map(name => HOME_CAPABILITIES.filter(entry => entry.group === name))
</script>

<template>
  <section class="mx-auto w-full max-w-(--ui-container) px-4 pt-5 pb-10 sm:px-6 lg:px-8 lg:pt-8">
    <div class="lcd lcd-cast recede px-6 py-10 [--lcd-r:32px] [--lcd-rim:8px] sm:p-12 sm:[--lcd-rim:10px] lg:px-18 lg:pt-20 lg:pb-16">
      <div
        class="dots absolute inset-0 [mask:linear-gradient(200deg,#000,transparent_62%)]"
        aria-hidden="true"
      />
      <div class="@container relative grid gap-11 sm:gap-14 lg:gap-18">
        <div class="grid gap-9 sm:flex sm:items-center sm:justify-between">
          <h1 class="px-big power-on text-[18cqw] leading-[0.84] uppercase sm:text-[10.4cqw]">
            <span class="px block">{{ first }},</span>
            <span class="px block">{{ second }}</span>
          </h1>
          <ul
            class="flex justify-between sm:gap-[2.2cqw]"
            aria-hidden="true"
          >
            <li
              v-for="(group, column) in groups"
              :key="column"
              class="flex gap-[1.6cqw] sm:flex-col sm:gap-[2.2cqw]"
              :class="GROUP_HUES[HOME_GROUPS[column]!]"
            >
              <HomePixels
                v-for="(entry, row) in group"
                :key="entry.capability"
                :icon="CAPABILITY_ICONS[entry.capability]!"
                class="power-on w-[5.6cqw] sm:w-[3.3cqw]"
                :style="{ '--on': `${0.5 + (column * 3 + row) * 0.09}s` }"
              />
            </li>
          </ul>
        </div>

        <div class="flex flex-wrap items-center gap-x-8 gap-y-5">
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
            class="grow text-[7.8cqw] sm:text-[4.6cqw] xl:text-[3.5cqw]"
            large
          />
          <div class="flex flex-wrap items-center gap-3">
            <Key
              to="/docs/start/quickstart"
              signal="go"
              class="[--k-h:50px] [--k-px:24px] [--k-r:var(--r)]"
            >
              Get started
            </Key>
            <Key
              to="/playground"
              prefetch-on="interaction"
              class="[--k-h:50px] [--k-px:20px] [--k-r:var(--r)]"
            >
              Open the playground
            </Key>
          </div>
        </div>

        <div class="grid gap-5 text-(--lcd-ink) sm:gap-3 sm:text-lg">
          <ul class="series font-semibold">
            <li
              v-for="name in SITE.brings"
              :key="name"
            >
              {{ name }}
            </li>
          </ul>
          <ul class="series">
            <li
              v-for="name in SITE.is"
              :key="name"
            >
              {{ name }}
            </li>
          </ul>
        </div>
      </div>
    </div>
  </section>
</template>
