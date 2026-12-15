<script setup lang="ts">
import { HOME_CAPABILITIES, inWordsCapitalized, type HomeCapability } from '~~/shared/home'

/**
 * The capabilities as a bank of plaques, each one key into its docs: what
 * it gives an app, and a light for its state. An experimental one says so
 * in words beside its light, never by colour alone.
 */
const LIGHT: Record<HomeCapability['status'], { tone: 'ok' | 'warn', word?: string }> = {
  available: { tone: 'ok' },
  experimental: { tone: 'warn', word: 'Experimental' },
}
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-8 px-4 py-12 sm:px-6 lg:px-8">
    <div class="grid max-w-[62ch] gap-3">
      <p class="stamp">
        {{ inWordsCapitalized(HOME_CAPABILITIES.length) }} capabilities · one package
      </p>
      <EngravedTitle
        text="Everything behind a client app."
        class="font-display text-3xl font-bold [font-stretch:112%] sm:text-4xl"
      />
      <p class="engr-lt text-pretty">
        Each capability is a part of the backend a product needs before its first user signs in. They share
        one API and one look, and one command checks them all.
      </p>
      <div class="flex flex-wrap gap-3 pt-1">
        <Key
          to="/docs/start/concepts/capabilities"
          size="xs"
        >
          How capabilities work
        </Key>
        <Key
          to="/docs/build/ui"
          size="xs"
        >
          Pages and components
        </Key>
      </div>
    </div>

    <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
      <li
        v-for="entry in HOME_CAPABILITIES"
        :key="entry.capability"
      >
        <NuxtLink
          :to="entry.docs"
          class="plaque grid h-full content-start gap-2 p-5"
        >
          <span class="flex items-center gap-2.5">
            <Led :tone="LIGHT[entry.status].tone" />
            <span class="font-display text-lg font-bold [font-stretch:112%]">{{ entry.title }}</span>
            <span
              v-if="LIGHT[entry.status].word"
              class="stamp ms-auto"
            >{{ LIGHT[entry.status].word }}</span>
          </span>
          <span class="text-sm leading-snug text-(--ink-dim) text-pretty">{{ entry.gives }}</span>
        </NuxtLink>
      </li>
    </ul>
  </section>
</template>
