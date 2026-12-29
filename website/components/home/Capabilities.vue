<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_GROUPS, inWordsCapitalized } from '~~/shared/home'
import { CAPABILITY_ICONS } from '~~/shared/pixels'
import { promiseTimeout, useIntersectionObserver } from '@vueuse/core'

/**
 * What an app gets, by what it is for: a row per group, its name beside its
 * three services. The rows stand as close as the screens in one, so the twelve
 * read as one panel, and the colour parts the groups; where a group's name
 * stands over its services, the next group is further away. Each service is a
 * screen of its own, in the colour of its group. A screen holds three things:
 * what the service is, what an app gets from it, and at its foot who can run
 * it, each by its own mark. Each icon moves in its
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
  <section class="groove bay">
    <HomeSectionHead :title="`${inWordsCapitalized(HOME_CAPABILITIES.length)} services, one API`">
      Your code calls one package, and it talks to the providers. The accounts, the dashboards and the
      prices stay yours.
    </HomeSectionHead>

    <div class="grid gap-10 xl:gap-5">
      <section
        v-for="group in groups"
        :key="group.name"
        class="grid gap-3 sm:gap-5 md:grid-cols-3 xl:grid-cols-[minmax(0,0.6fr)_repeat(3,minmax(0,1fr))]"
        :class="GROUP_HUES[group.name]"
      >
        <h3 class="px px-1 max-sm:mb-2 text-4xl leading-none [--glyph:var(--c)] md:max-xl:col-span-3 xl:pt-7">
          {{ group.name }}
        </h3>
        <NuxtLink
          v-for="entry in group.services"
          :key="entry.capability"
          ref="modules"
          :to="entry.docs"
          :data-capability="entry.capability"
          class="rise lcd lcd-hue grid grid-rows-[auto_1fr_auto] p-5 sm:p-6 text-(--lcd-ink) focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-(--c)"
          @pointerenter="play(entry.capability)"
          @focus="play(entry.capability)"
        >
          <span class="flex items-center gap-4">
            <HomePixels
              :icon="frames[entry.capability] ?? CAPABILITY_ICONS[entry.capability]!"
              class="size-8 sm:size-10"
            />
            <span
              class="px w-fit text-2xl leading-[0.95]"
              :style="{ viewTransitionName: flying === entry.docs ? 'page-title' : undefined }"
            >{{ entry.title }}</span>
          </span>
          <span class="mt-3.5 text-sm sm:mt-4 leading-relaxed text-pretty">{{ entry.gives }}<template v-if="entry.status === 'experimental'">. Experimental</template></span>
          <span class="mt-4 flex flex-wrap sm:mt-6 gap-x-5 gap-y-2.5 text-xs font-semibold">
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
