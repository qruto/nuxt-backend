<script setup lang="ts">
import { HOME_CAPABILITIES, HOME_GROUPS, inWordsCapitalized } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'

/**
 * What an app gets, by what it is for: a column per group, and in it one
 * module per service. The service is lit on the module's glass, and a
 * milled plate at its foot names who runs it, as a machine names its maker.
 * Every module links to its docs; an experimental one is amber and says so.
 */
const groups = HOME_GROUPS.map(name => ({ name, services: HOME_CAPABILITIES.filter(entry => entry.group === name) }))
</script>

<template>
  <section class="mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
    <HomeSectionHead title="Every service, behind one API.">
      {{ inWordsCapitalized(HOME_CAPABILITIES.length) }} services a client app needs, and who runs each. Your code calls
      the package, and the package calls the provider. Your accounts, dashboards and prices stay with them.
    </HomeSectionHead>

    <div class="grid gap-x-6 gap-y-14 md:grid-cols-2 lg:grid-cols-4 lg:grid-rows-[auto_repeat(3,auto)] lg:gap-y-7 xl:gap-x-8">
      <section
        v-for="group in groups"
        :key="group.name"
        class="grid content-start gap-5 lg:row-span-4 lg:grid-rows-subgrid"
      >
        <h3 class="rule-carved pb-3 font-display text-xl font-bold [font-stretch:112%]">
          {{ group.name }}
        </h3>
        <ul class="grid gap-5 lg:row-span-3 lg:grid-rows-subgrid lg:gap-y-7">
          <li
            v-for="entry in group.services"
            :key="entry.capability"
            class="grid"
          >
            <NuxtLink
              :to="entry.docs"
              class="plaque grid grid-cols-[minmax(0,min(38vw,9rem))_minmax(0,1fr)] p-3 lg:grid-cols-[minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:p-3.5"
            >
              <span
                class="lcd grid content-between gap-5 p-3.5 [--lcd-r:12px] lg:p-4"
                :class="{ 'lcd-warn': entry.status === 'experimental' }"
              >
                <HomePixels
                  :icon="CAPABILITY_ICONS[entry.capability]!"
                  class="size-11"
                />
                <span class="px text-xl leading-[0.95] sm:text-2xl lg:min-h-[1.9em] lg:content-end">{{ entry.title }}</span>
              </span>
              <span class="grid grid-cols-[minmax(0,1fr)] content-between gap-4 ps-4 lg:ps-0 lg:pt-4">
                <span class="text-sm leading-snug text-(--ink-dim) text-pretty lg:px-1.5">{{ entry.gives }}<template v-if="entry.status === 'experimental'">. Experimental</template></span>
                <span class="slot grid content-center gap-2 px-3 py-2.5 text-sm font-semibold [--slot-r:12px]">
                  <span class="sr-only">Runs on </span>
                  <span
                    v-if="entry.by.length > 2"
                    class="flex flex-wrap items-center gap-x-2.5 gap-y-2 sm:gap-x-3.5"
                  >
                    <template
                      v-for="provider in entry.by"
                      :key="provider.name"
                    >
                      <UIcon
                        :name="provider.icon"
                        class="size-5"
                      /><span class="sr-only">{{ provider.name }}, </span>
                    </template>
                  </span>
                  <template v-else>
                    <span
                      v-for="provider in entry.by"
                      :key="provider.name"
                      class="flex items-center gap-2.5"
                    >
                      <UIcon
                        :name="provider.icon"
                        class="size-5 shrink-0"
                      />{{ provider.name }}
                    </span>
                  </template>
                </span>
              </span>
            </NuxtLink>
          </li>
        </ul>
      </section>
    </div>
  </section>
</template>
