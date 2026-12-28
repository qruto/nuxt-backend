<script setup lang="ts">
// Docus 5.15.0's AppHeader (test/docs/docus-copies.test.ts pins the
// source), changed: every control looks like what it does, and what does the
// same looks the same. A place to go is lettering (Docs, Playground, GitHub),
// what opens a list to choose from is a key (the package manager, the
// release), and where a reader writes is a well (the search). From lg up the
// places stand beside the logo, the search in the middle and the keys at the
// right; below lg a drawer carries them. There is no
// light/dark toggle: the scheme is the operating system's. The menu toggle
// is the site's IconMenuToggle, which says whether the menu is open
// (`aria-expanded`) and moves with the site's motion. A status region says
// when the reader picks another package manager (usePackageManager).
const { isEnabled: isAssistantEnabled } = useAssistant()
const { isEnabled, locales } = useDocusI18n()
const { subNavigationMode } = useSubNavigation()
const { announcement } = usePackageManager()
</script>

<template>
  <UHeader
    mode="drawer"
    :ui="{ left: 'gap-5 lg:flex-none [&>a]:flex', center: 'flex-1 max-w-md mx-auto', right: 'lg:flex-none' }"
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

      <SearchField
        compact
        class="lg:hidden"
      />
    </template>

    <template #toggle="{ open, toggle }">
      <IconMenuToggle
        :open="open"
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
