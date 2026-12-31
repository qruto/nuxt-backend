<script setup lang="ts">
import { SITE } from '~~/shared/site'

/**
 * How the reader starts, the first thing on the first screen after its title:
 * two tabs (`tab`) on the well they fill, the open one of one piece with it. A
 * new app comes from the starter with one command, the Quickstart's own, written
 * for the package manager picked in the header (CommandLine.vue); an agent takes
 * a prompt (PromptLine.vue). What else each needs stands under its well: the
 * command for an app that is there already, and a key for each agent that takes
 * the prompt from a link (AgentKeys.vue). Both ways are a line of the well and a
 * line under it, so on a glass wide enough nothing under them moves when the
 * other is opened, and on a phone the shorter one leaves no hole.
 * The tabs are radios and CSS opens the way that is picked, so they answer
 * before the page is alive. The first is picked by the markup and not by a
 * binding of its own: Vue would set that again as it wakes the page, over what the
 * reader has picked by then.
 */
const WAYS = [
  { key: 'app', label: 'New app', icon: 'i-pixelarticons-app-windows' },
  { key: 'agent', label: 'Your agent', icon: 'i-pixelarticons-robot' },
] as const
const LINE = 'min-h-17 text-[6.4cqw] @min-[36rem]:text-[2.72cqw]'
</script>

<template>
  <div class="group/ways tabbed grid grid-cols-[minmax(0,1fr)]">
    <fieldset class="flex min-w-0 max-sm:[--tab-fs:min(11px,3.8cqw)] max-sm:[--tab-px:min(14px,3.4cqw)]">
      <legend class="sr-only">
        How to start
      </legend>
      <label
        v-for="({ key, label, icon }, index) in WAYS"
        :key="key"
        class="tab"
      >
        <input
          type="radio"
          name="way"
          class="sr-only"
          :value="key"
          v-bind="index ? {} : { checked: true }"
        >
        <UIcon
          :name="icon"
          class="size-4.5"
        />{{ label }}
      </label>
    </fieldset>

    <div class="*:grid *:grid-cols-[minmax(0,1fr)] *:gap-4">
      <div class="group-has-[[value=agent]:checked]/ways:hidden">
        <HomeCommandLine
          :command="SITE.starter"
          name="command for a new app"
          class="rounded-ss-none!"
          :class="LINE"
          large
        />
        <div class="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2.5">
          <p class="text-(--lcd-ink) sm:text-lg">
            Have an app already? Add the module:
          </p>
          <HomeCommandLine
            :command="SITE.install"
            name="install command"
          />
        </div>
      </div>
      <div class="group-has-[[value=app]:checked]/ways:hidden">
        <HomePromptLine
          :class="LINE"
          large
        />
        <div class="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2.5">
          <p class="text-(--lcd-ink) sm:text-lg">
            Paste it into your agent<span class="pointer-coarse:hidden">, or open it in one:</span><span class="pointer-fine:hidden">, in your app's folder.</span>
          </p>
          <HomeAgentKeys class="pointer-coarse:hidden" />
        </div>
      </div>
    </div>
  </div>
</template>
