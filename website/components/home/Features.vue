<script setup lang="ts">
import { GROUP_HUES, HOME_CAPABILITIES, HOME_FEATURES, isExperimental } from '~~/shared/home'
import { PLAYGROUND_PAGE } from '~~/shared/page-keys'

/**
 * The features at work. Each stands free on the ground, and only distance
 * parts them: its screen and the keys that work it, level in one socket
 * (components/home/instrument), are one device, the words about it stand
 * close by and lead to its docs (Words.vue), and the next feature is twice as
 * far away. Every one is
 * built the same way, so two of a row share every line. A screen is lit in
 * the colour of its group, as its icon is on the first screen and its
 * service in the next section (Capabilities.vue), and so are its title and
 * the key that opens its docs.
 */
const ORDER = ['auth', 'billing', 'ai', 'flags', 'email', 'data'] as const
const panels = ORDER.map(capability => ({
  ...HOME_FEATURES.find(entry => entry.capability === capability)!,
  hue: GROUP_HUES[HOME_CAPABILITIES.find(entry => entry.capability === capability)!.group],
}))
</script>

<template>
  <section class="bay">
    <HomeSectionHead title="Press a key, it&nbsp;already works">
      Sign in with a code, spend credits on a picture, open a feature to a few people. All of it is ready on
      day one, and the <DocsLink
        :to="PLAYGROUND_PAGE"
        words="playground"
      /> runs it for real on your machine.
    </HomeSectionHead>

    <div class="grid gap-x-(--space-part) gap-y-(--space-item) lg:grid-cols-2">
      <article
        v-for="panel in panels"
        :key="panel.capability"
        class="rise grid min-w-0 grid-cols-[minmax(0,1fr)] gap-(--space-part) lg:row-span-2 lg:grid-rows-subgrid"
        :class="panel.hue"
      >
        <HomeInstrument
          :capability="panel.capability"
          class="stand"
        />
        <HomeWords
          :to="panel.docs"
          :title="panel.title"
          :way="panel.key"
          class="text-2xl"
        >
          <template
            v-if="isExperimental(panel.capability)"
            #beside
          >
            <span class="flex items-center gap-2"><Led tone="warn" /><span class="stamp">Experimental</span></span>
          </template>
          {{ panel.body }}
        </HomeWords>
      </article>
    </div>
  </section>
</template>
