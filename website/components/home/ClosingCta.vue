<script setup lang="ts">
import { SHIP } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The closing: one screen from edge to edge, the send-off in lit letters
 * (shared/site.ts) with the cursor waiting after it, the install line, and
 * at the foot of the glass a ship that sails in as the page scrolls. The
 * hero holds the page's one GO key, so the key here is metal.
 */
</script>

<template>
  <section class="w-full pt-10 lg:pt-16">
    <div class="lcd lcd-bare lcd-cast overflow-hidden">
      <div class="relative mx-auto grid max-w-(--ui-container) justify-items-center gap-8 px-4 pt-20 text-center sm:px-6 lg:px-8 lg:pt-28">
        <h2 class="text-[clamp(2.5rem,8.4vw,7rem)] leading-[0.86] text-balance">
          <span
            v-for="(line, index) in SITE.closing"
            :key="line"
            class="px block"
          >{{ line }}<span
            v-if="index === SITE.closing.length - 1"
            class="caret"
          /></span>
        </h2>
        <p class="max-w-[58ch] font-sans text-base text-(--lcd-ink) text-pretty sm:text-lg">
          The first <code>nuxt-backend dev</code> writes the backend's files and fills in the environment for you.
          Open the app and sign in with the code in your terminal.
        </p>
        <PmChoice
          labels
          class="k-soft -mb-5 justify-center"
        />
        <div class="flex flex-wrap items-center justify-center gap-3">
          <HomeCommandSlot />
          <Key to="/docs/start/quickstart">
            Get started
          </Key>
        </div>
      </div>

      <div
        class="relative pt-14 [--dot:clamp(5px,0.72vw,10px)] lg:pt-20"
        aria-hidden="true"
      >
        <HomePixels
          :icon="SHIP"
          class="sail relative mx-auto block w-[calc(var(--dot)*44)]"
        />
        <!-- The sea: rows of the ship's own pixels, thinner as it deepens. -->
        <div class="grid gap-[calc(var(--dot)*0.6)] pb-10">
          <div class="h-[calc(var(--dot)*0.9)] bg-[repeating-linear-gradient(90deg,var(--ok-lit)_0_calc(var(--dot)*0.9),transparent_0_var(--dot))]" />
          <div class="h-[calc(var(--dot)*0.9)] bg-[repeating-linear-gradient(90deg,transparent_0_calc(var(--dot)*4),var(--ok-lit)_0_calc(var(--dot)*4.9),transparent_0_calc(var(--dot)*7))] opacity-60" />
          <div class="h-[calc(var(--dot)*0.9)] bg-[repeating-linear-gradient(90deg,var(--ok-lit)_0_calc(var(--dot)*0.9),transparent_0_calc(var(--dot)*11))] opacity-40" />
        </div>
      </div>
    </div>
  </section>
</template>
