<script setup lang="ts">
import { HOME_CAPABILITIES, HOME_TALLY } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The first screen is a screen, and everything a reader needs is on it: the
 * title across the whole glass, then the install line for the reader's own
 * package manager and the one GO key on the page. The capabilities come on in the corner the title leaves free,
 * one light at a time, as status lights do. Every size is a share of the
 * glass, so the corner stays free at any width. Nothing here is live: the
 * homepage never loads the backend client (test/docs/homepage.test.ts), and
 * its playground key prefetches on intent.
 */
const [first, second] = SITE.title.split(', ')
</script>

<template>
  <section class="mx-auto w-full max-w-(--ui-container) px-4 pt-5 pb-12 sm:px-6 lg:px-8 lg:pt-7">
    <div class="p-[7px]">
      <div class="lcd lcd-cast p-5 sm:p-8 lg:p-10">
        <div
          class="dots absolute inset-0 [mask:linear-gradient(200deg,#000,transparent_62%)]"
          aria-hidden="true"
        />
        <div class="@container relative grid gap-7 lg:gap-9">
          <p class="lcd-row [&_.stamp]:leading-normal [&_.stamp]:text-(--lcd-ink)">
            <span class="pxled" />
            <span class="stamp">{{ HOME_TALLY }}</span>
          </p>

          <div class="relative grid gap-6">
            <h1 class="power-on text-[19.6cqw] leading-[0.8] uppercase sm:text-[13.9cqw]">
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
                :class="{ 'led-warn': entry.status === 'experimental' }"
                :style="{ '--on': `${0.5 + index * 0.09}s` }"
              >
                <HomePixels
                  :icon="CAPABILITY_ICONS[entry.capability]!"
                  class="w-full sm:w-[3.7cqw]"
                />
              </li>
            </ul>
          </div>

          <div class="grid gap-x-12 gap-y-7 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-center">
            <div class="grid justify-items-start gap-5">
              <div class="grid justify-items-start gap-2.5">
                <PmChoice
                  labels
                  class="k-soft"
                />
                <HomeCommandSlot class="sm:[&_code]:text-[15px] xl:[&_code]:text-base" />
              </div>
              <div class="flex flex-wrap items-center gap-3">
                <Key
                  to="/docs/start/quickstart"
                  signal="go"
                  class="[--k-fs:13px] [--k-h:48px] [--k-px:24px]"
                >
                  Get started
                </Key>
                <Key
                  to="/playground"
                  prefetch-on="interaction"
                  class="[--k-h:48px]"
                >
                  Open the playground
                </Key>
              </div>
            </div>
            <p class="max-w-[52ch] text-base text-(--lcd-ink) text-pretty lg:text-lg">
              {{ SITE.lead }}
            </p>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
