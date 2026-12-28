<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_GROUPS, inWordsCapitalized } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { promiseTimeout, useIntersectionObserver } from '@vueuse/core'

/**
 * What an app gets, by what it is for: a column per group, and a screen of
 * its own for each service, in the colour of its group. A screen holds three
 * things, set well apart: what the service is, what an app gets from it, and
 * at its foot who can run it, each by its own mark. Each icon moves in its
 * own way (shared/pixel-motion.ts), once as its screen comes in and again
 * under the pointer. Every screen links to its docs; an experimental one says
 * so.
 */
const groups = HOME_GROUPS.map(name => ({ name, services: HOME_CAPABILITIES.filter(entry => entry.group === name) }))

/** The docs page whose title flies here or from here (plugins/title-flight.client.ts). */
const flying = useState<string | undefined>('title-flight')

/** The frame each moving icon is at. */
const frames = reactive<Record<string, readonly string[] | undefined>>({})
async function play(capability: string) {
  if (frames[capability] || prefersStill()) return
  frames[capability] = CAPABILITY_ICONS[capability]!
  const { CAPABILITY_MOTION } = await import('~~/shared/pixel-motion')
  for (const frame of CAPABILITY_MOTION[capability]!) {
    frames[capability] = frame
    await promiseTimeout(110)
  }
  frames[capability] = undefined
}

const modules = useTemplateRef<HTMLElement[]>('modules')
const seen = new Set<Element>()
useIntersectionObserver(modules, (entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting || seen.has(target)) continue
    seen.add(target)
    play((target as HTMLElement).dataset.capability!)
  }
}, { threshold: 0.8 })
</script>

<template>
  <section class="groove mx-auto grid w-full max-w-(--ui-container) gap-12 px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
    <HomeSectionHead :title="`${inWordsCapitalized(HOME_CAPABILITIES.length)} services, one API.`">
      Your code calls the package, and the package calls the provider. The accounts, the dashboards and the
      prices stay yours.
    </HomeSectionHead>

    <div class="grid gap-x-5 gap-y-12 sm:grid-cols-2 xl:grid-cols-4 xl:grid-rows-[auto_repeat(3,auto)] xl:gap-y-5">
      <section
        v-for="group in groups"
        :key="group.name"
        class="grid gap-5 xl:row-span-4 xl:grid-rows-subgrid"
        :class="GROUP_HUES[group.name]"
      >
        <h3 class="px px-1 text-4xl leading-none [--glyph:var(--c)]">
          {{ group.name }}
        </h3>
        <NuxtLink
          v-for="entry in group.services"
          :key="entry.capability"
          ref="modules"
          :to="entry.docs"
          :data-capability="entry.capability"
          class="rise lcd lcd-hue grid grid-rows-[auto_1fr_auto] p-6 text-(--lcd-ink) focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-(--c)"
          @pointerenter="play(entry.capability)"
          @focus="play(entry.capability)"
        >
          <span class="flex items-center gap-4">
            <HomePixels
              :icon="frames[entry.capability] ?? CAPABILITY_ICONS[entry.capability]!"
              class="size-12"
            />
            <span
              class="px w-fit text-[1.7rem] leading-[0.9]"
              :style="{ viewTransitionName: flying === entry.docs ? 'page-title' : undefined }"
            >{{ entry.title }}</span>
          </span>
          <span class="mt-5 text-sm leading-relaxed text-pretty">{{ entry.gives }}<template v-if="entry.status === 'experimental'">. Experimental</template></span>
          <span class="mt-8 flex flex-wrap gap-x-5 gap-y-3 text-xs font-semibold">
            <span class="sr-only">Runs on </span>
            <span
              v-for="provider in entry.by"
              :key="provider.name"
              class="flex items-center gap-2"
            >
              <UIcon
                :name="provider.icon"
                class="size-4.5 shrink-0"
              />{{ provider.name }}
            </span>
          </span>
        </NuxtLink>
      </section>
    </div>
  </section>
</template>
