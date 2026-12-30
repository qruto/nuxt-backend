<script setup lang="ts">
import { SITE } from '~~/shared/site'

/**
 * How the reader starts, the first thing on the first screen after its title:
 * a switch of two keys, and under it the well it fills. A new app comes from
 * the starter with one command, the Quickstart's own, written for the package
 * manager picked in the header (CommandLine.vue); an agent takes a prompt
 * (PromptLine.vue). What else each needs stands under its well: the command for
 * an app that is there already, and a key for each agent that takes the prompt
 * from a link (AgentKeys.vue). Both ways lie in one cell, so the screen keeps
 * its size when the switch is thrown, and both are in the page as it is served.
 * Every size is a share of the glass it is on.
 */
const WAYS = [
  { key: 'app', label: 'New app', icon: 'i-pixelarticons-app-windows' },
  { key: 'agent', label: 'Your agent', icon: 'i-pixelarticons-robot' },
] as const
const way = ref<typeof WAYS[number]['key']>('app')
const shown = (key: typeof way.value) => key === way.value ? '' : 'invisible opacity-0'
</script>

<template>
  <div class="grid grid-cols-[minmax(0,1fr)] gap-4">
    <div
      class="flex gap-3.5 justify-self-start px-0.5 max-sm:justify-self-stretch max-sm:*:grow"
      role="group"
      aria-label="How to start"
    >
      <button
        v-for="{ key, label, icon } in WAYS"
        :key="key"
        type="button"
        class="k k-lcd [--k-fs:min(24px,8cqw)] [--k-gap:min(9px,3cqw)] [--k-h:42px] max-sm:[--k-px:min(8px,2.2cqw)]"
        :aria-pressed="way === key"
        @click="way = key"
      >
        <UIcon
          :name="icon"
          class="size-4.5"
        />{{ label }}
      </button>
    </div>

    <div class="grid grid-cols-[minmax(0,1fr)] *:[grid-area:1/1] *:transition-opacity *:duration-200">
      <div
        class="grid grid-cols-[minmax(0,1fr)] content-start gap-4"
        :class="shown('app')"
      >
        <HomeCommandLine
          :command="SITE.starter"
          name="command for a new app"
          class="text-[6.6cqw] sm:text-[3.95cqw]"
          large
        />
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <p class="text-(--lcd-ink) sm:text-lg">
            Have an app already? Add the module:
          </p>
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
          />
        </div>
      </div>
      <div
        class="grid grid-cols-[minmax(0,1fr)] content-start gap-4"
        :class="shown('agent')"
      >
        <HomePromptLine
          class="text-[6cqw] sm:text-[3.4cqw]"
          large
        />
        <div class="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <p class="text-(--lcd-ink) sm:text-lg">
            Paste it into your agent<span class="pointer-coarse:hidden">, or open it in one:</span><span class="pointer-fine:hidden">, in your app's folder.</span>
          </p>
          <HomeAgentKeys class="pointer-coarse:hidden" />
        </div>
      </div>
    </div>
  </div>
</template>
