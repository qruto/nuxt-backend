<script setup lang="ts">
import { SHIP } from '~~/shared/pixels'
import { SITE } from '~~/shared/site'

/**
 * The closing: the page opens out to the sea. One screen from edge to edge,
 * with no frame, where the first is a device in its socket. On the left the
 * send-off in lit letters (shared/site.ts), its three lines the three steps,
 * with the cursor waiting after the last; on the right what the second one
 * does, the install line and the way in; and under both the water, on which a
 * container ship sails across, over and over, a dot at a time. It moves for as
 * long as it is in sight, so a press on the water drops its anchor and stills
 * the sea. The way in is lit before it is pressed, as the hero's is: it is the
 * same one. The three lines light one after another as the reader comes down to
 * them (`relay`), the last step last.
 */
const anchored = ref(false)
</script>

<template>
  <section class="mt-(--space-item) w-full [view-timeline:--screen]">
    <div class="lcd lcd-bare">
      <div class="relative mx-auto grid max-w-(--ui-container) items-end gap-x-(--space-col) gap-y-(--space-head) px-(--gutter) pt-(--space-bay) lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <h2 class="px-big text-[clamp(2.4rem,6.2vw,5.2rem)] leading-[0.94] lg:whitespace-nowrap">
          <span
            v-for="(line, index) in SITE.closing"
            :key="line"
            class="px relay block"
            :style="{ '--nth': index }"
          >{{ line }}<span
            v-if="index === SITE.closing.length - 1"
            class="caret"
          /></span>
        </h2>
        <div class="grid grid-cols-[minmax(0,1fr)] justify-items-start gap-6 pb-2">
          <p class="max-w-[46ch] font-sans text-base text-(--lcd-ink) text-pretty sm:text-lg">
            <code>nuxt-backend dev</code> writes the backend's files and sets up the environment. Open the app, and sign
            in with the code from your terminal.
          </p>
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
            class="w-full text-(--lcd-ink) [--gap:8px]! [--k-h:40px]!"
          />
          <Key
            to="/docs/start/quickstart"
            signal="go"
            class="[--k-fs:13px] [--k-h:52px] [--k-px:24px] [--k-r:var(--r)]"
          >
            Get started
          </Key>
        </div>
      </div>

      <div class="@container relative pt-(--space-bay) [--dot:clamp(6px,1vw,15px)]">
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
          class="grid gap-[calc(var(--dot)*0.6)] pb-12 [&>*]:h-[calc(var(--dot)*0.9)]"
          aria-hidden="true"
        >
          <div class="bg-[repeating-linear-gradient(90deg,var(--ok-lit)_0_calc(var(--dot)*0.9),transparent_0_var(--dot))]" />
          <div class="swell bg-[linear-gradient(90deg,transparent_calc(var(--dot)*4),var(--ok-lit)_0_calc(var(--dot)*4.9),transparent_0)] bg-[length:var(--run)_100%] opacity-60 [--run:calc(var(--dot)*7)]" />
          <div class="swell bg-[linear-gradient(90deg,var(--ok-lit)_calc(var(--dot)*0.9),transparent_0)] bg-[length:var(--run)_100%] opacity-40 [--dots:11] [--run:calc(var(--dot)*11)] [--swell:8s]" />
          <div class="swell bg-[linear-gradient(90deg,transparent_calc(var(--dot)*9),var(--ok-lit)_0_calc(var(--dot)*9.9),transparent_0)] bg-[length:var(--run)_100%] opacity-25 [--dots:17] [--run:calc(var(--dot)*17)] [--swell:17s]" />
        </div>
      </div>
    </div>
  </section>
</template>
