<script setup lang="ts">
import { SHIP } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The closing: the first screen's twin, in the same frame between the same
 * margins, so the page ends as it began. On it the send-off in lit letters
 * (shared/site.ts) with the cursor waiting after it, the install line, and
 * at the foot of the glass a container ship that sails across, over and over,
 * a dot at a time. It moves for as long as it is in sight, so a press on the
 * water drops its anchor and stills the sea. The hero holds the page's one GO key, so the key here is of the glass.
 */
const anchored = ref(false)
</script>

<template>
  <section class="mx-auto w-full max-w-(--ui-container) px-(--gutter) pb-(--space-item)">
    <div class="lcd lcd-cast [--lcd-r:32px] [--lcd-rim:8px] sm:[--lcd-rim:10px]">
      <div
        class="dots absolute inset-0 [mask:linear-gradient(200deg,#000,transparent_62%)]"
        aria-hidden="true"
      />
      <div class="relative grid justify-items-center gap-(--space-part) px-5 pt-(--space-head) text-center sm:px-12 sm:pt-20">
        <h2 class="px-big text-[clamp(2.5rem,7vw,5.75rem)] leading-[0.86] text-balance">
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
          <code>nuxt-backend dev</code> writes the backend's files and sets up the environment. Open the app, and sign
          in with the code from your terminal.
        </p>
        <div class="mt-4 grid max-w-full justify-items-center gap-(--space-part)">
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
            class="text-2xl sm:text-3xl"
            large
          />
          <Key
            to="/docs/start/quickstart"
            class="[--k-h:46px] [--k-px:22px] [--k-r:var(--r-sm)]"
          >
            Get started
          </Key>
        </div>
      </div>

      <div class="@container relative pt-(--space-item) [--dot:clamp(5px,0.72vw,10px)]">
        <!-- Over the whole strip, which stays where it is as the ship goes by. -->
        <button
          type="button"
          class="absolute inset-0 z-1 cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-(--ok-lit) motion-reduce:hidden"
          aria-label="Stop the ship"
          :aria-pressed="anchored"
          @click="anchored = !anchored"
        />
        <HomePixels
          :icon="SHIP"
          class="sail block w-[calc(var(--dot)*44)]"
        />
        <!-- The sea: rows of the ship's own pixels, thinner as it deepens, each running back at its own pace. -->
        <div
          class="grid gap-[calc(var(--dot)*0.6)] pb-10 [&>*]:h-[calc(var(--dot)*0.9)]"
          aria-hidden="true"
        >
          <div class="bg-[repeating-linear-gradient(90deg,var(--ok-lit)_0_calc(var(--dot)*0.9),transparent_0_var(--dot))]" />
          <div class="swell bg-[linear-gradient(90deg,transparent_calc(var(--dot)*4),var(--ok-lit)_0_calc(var(--dot)*4.9),transparent_0)] bg-[length:var(--run)_100%] opacity-60 [--run:calc(var(--dot)*7)]" />
          <div class="swell bg-[linear-gradient(90deg,var(--ok-lit)_calc(var(--dot)*0.9),transparent_0)] bg-[length:var(--run)_100%] opacity-40 [--dots:11] [--run:calc(var(--dot)*11)] [--swell:8s]" />
        </div>
      </div>
    </div>
  </section>
</template>
