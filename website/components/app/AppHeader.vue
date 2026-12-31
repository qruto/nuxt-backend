<script setup lang="ts">
import type { ContentNavigationItem } from '@nuxt/content'

// Docus 5.15.0's AppHeader (test/docs/docus-copies.test.ts pins the
// source), changed: every control looks like what it does, and what does the
// same looks the same. What leads somewhere is lettering (Docs, Playground,
// the release's menu, GitHub's mark), what is written in is a well (the
// search), and a setting is a key (the package manager). From lg up the
// places stand beside the logo, the search in the middle and the rest at the
// right; below lg a drawer carries them. There is no
// light/dark toggle: the scheme is the operating system's. The menu toggle
// is the site's IconMenuToggle, which says whether the menu is open
// (`aria-expanded`) and moves with the site's motion; pressed before the page
// is alive, it opens the menu as soon as it is. The narrowest phones set the
// keys closer, for the name is some 3px wider where a system rounds each
// letter to a whole pixel (Linux). The icons of the search and
// of the drawer are drawn ahead (IconsAhead.vue). A status region says
// when the reader picks another package manager (usePackageManager).
const { isEnabled: isAssistantEnabled } = useAssistant()
const { isEnabled, locales } = useDocusI18n()
const { subNavigationMode } = useSubNavigation()
const { announcement } = usePackageManager()

const { icons } = useAppConfig().ui
const navigation = inject<Ref<ContentNavigationItem[]>>('navigation')
const ahead = computed(() => [
  icons.close,
  ...(navigation?.value ?? []).map(item => item.icon as string | undefined),
  ...SEARCH_TOPICS.map(topic => topic.icon),
])

const menuOpen = ref(false)
const early = useEarlyPress('menu', () => {
  menuOpen.value = true
})
</script>

<template>
  <UHeader
    v-model:open="menuOpen"
    mode="drawer"
    :menu="{ inset: true }"
    :ui="{ container: 'gap-1.5 sm:gap-3', left: 'gap-5 lg:flex-none [&>a]:flex', center: 'flex-1 max-w-md mx-auto', right: 'max-[22.5rem]:gap-0.5 lg:flex-none' }"
    :class="{ 'flex flex-col': subNavigationMode === 'header' }"
  >
    <AppHeaderCenter />

    <template #left>
      <AppHeaderLeft />
      <AppHeaderKeys class="max-lg:hidden" />
    </template>

    <template #right>
      <span
        role="status"
        class="sr-only"
      >{{ announcement }}</span>

      <AppHeaderCTA />

      <template v-if="isAssistantEnabled">
        <LazyAssistantChat hydrate-on-idle />
      </template>

      <template v-if="isEnabled && locales.length > 1">
        <ClientOnly>
          <LazyLanguageSelect />

          <template #fallback>
            <div class="h-8 w-8 animate-pulse rounded-md bg-neutral-200 dark:bg-neutral-800" />
          </template>
        </ClientOnly>

        <USeparator
          orientation="vertical"
          class="h-8"
        />
      </template>

      <!-- On a phone, what the name and the two keys beside it leave: down to the lens alone. -->
      <SearchField class="w-[clamp(2.75rem,100vw-17.75rem,6.75rem)] shrink-0 sm:w-56 lg:hidden" />
      <IconsAhead :names="ahead" />
    </template>

    <template #toggle="{ open, toggle }">
      <IconMenuToggle
        :open="open"
        :data-early="early"
        class="lg:hidden"
        @click="toggle"
      />
    </template>

    <template #body>
      <AppHeaderBody />
    </template>

    <template
      v-if="subNavigationMode === 'header'"
      #bottom
    >
      <LazyAppHeaderBottom />
    </template>
  </UHeader>
</template>
