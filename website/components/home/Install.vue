<script setup lang="ts">
import { SITE } from '~~/shared/site'

/**
 * How the reader starts, the first thing on the first screen after its title:
 * one well with one line in it, and three tabs (`tab`) that say whose it is. A
 * new app comes from the starter, the Quickstart's own command in the words of
 * the package manager picked in the header (CommandLine.vue); an app that is
 * there already takes the module; an agent takes a prompt (PromptLine.vue).
 * Every line has the same letters and the same key, and all three lie in one
 * place, so the well keeps its size and nothing on the page moves when another
 * tab is opened.
 * The tabs are radios and CSS shows the line that is picked, so they answer
 * before the page is alive. The first is picked by the markup and not by a
 * binding of its own: Vue would set that again as it wakes the page, over what the
 * reader has picked by then. On a phone they are words alone, which keeps
 * them in one row.
 */
const WAYS = [
  { key: 'new', label: 'New app', icon: 'i-pixelarticons-app-windows' },
  { key: 'app', label: 'Your app', icon: 'i-pixelarticons-plug' },
  { key: 'agent', label: 'Agent', icon: 'i-pixelarticons-robot' },
] as const
const LINE = 'invisible min-h-17 text-[6.4cqw] @min-[36rem]:text-[2.72cqw]'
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
          class="size-4.5 @max-[24rem]:hidden"
        />{{ label }}
      </label>
    </fieldset>

    <div class="grid grid-cols-[minmax(0,1fr)] *:[grid-area:1/1]">
      <HomeCommandLine
        :command="SITE.starter"
        name="command for a new app"
        class="rounded-ss-none! group-has-[[value=new]:checked]/ways:visible"
        :class="LINE"
        large
      />
      <HomeCommandLine
        :command="SITE.install"
        name="command for your app"
        class="group-has-[[value=app]:checked]/ways:visible"
        :class="LINE"
        large
      />
      <HomePromptLine
        class="group-has-[[value=agent]:checked]/ways:visible"
        :class="LINE"
        large
      />
    </div>
  </div>
</template>
