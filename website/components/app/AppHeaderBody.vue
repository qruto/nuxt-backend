<script setup lang="ts">
import type { ContentNavigationItem } from '@nuxt/content'

// Docus 5.15.0's AppHeaderBody (test/docs/docus-copies.test.ts pins the
// source), changed: the drawer below lg carries what the header holds above
// it: the places, the release and GitHub, then what the reader sets, the
// sounds of the keys (components/SoundSwitch.vue) and the package manager
// (components/PmChoice.vue), above the six tabs, and lists the tabs on
// every page, each linking to its first page, with the badge of a tab
// whose every page carries it (Experimental or Planned, utils/nav-badges.ts).
const navigation = inject<Ref<ContentNavigationItem[]>>('navigation')

const contentNavVariants = useUIConfig('contentNavigation')

const tabs = computed<ContentNavigationItem[]>(() => hoistBadges(navigation?.value || []).map(({ children, ...item }) => ({
  ...item,
  path: children?.length ? getFirstPagePath({ ...item, children }) : item.path,
})))
</script>

<template>
  <div class="flex flex-col gap-6">
    <div class="flex flex-wrap items-center gap-2">
      <AppHeaderKeys class="-ms-3 me-auto" />
      <div class="-me-2 flex items-center gap-1">
        <LazyAppHeaderVersion />
        <AppHeaderGithub />
      </div>
    </div>

    <div>
      <div class="mb-3 flex items-center justify-between">
        <p
          id="drawer-pm"
          class="stamp"
        >
          Commands
        </p>
        <SoundSwitch class="-me-3" />
      </div>
      <PmChoice labelledby="drawer-pm" />
    </div>

    <nav aria-labelledby="drawer-tabs">
      <p
        id="drawer-tabs"
        class="stamp mb-3"
      >
        Docs
      </p>
      <UContentNavigation
        :collapsible="false"
        :highlight="contentNavVariants.highlight ?? true"
        :highlight-color="contentNavVariants.highlightColor"
        :variant="contentNavVariants.variant ?? 'link'"
        :color="contentNavVariants.color"
        :navigation="tabs"
      />
    </nav>
  </div>
</template>
