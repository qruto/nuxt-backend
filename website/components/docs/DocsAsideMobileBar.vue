<script setup lang="ts">
// @nuxt/content's TocLink, which Nuxt UI's ContentTocLink extends: the site
// reaches @nuxt/ui only through Docus, so it does not import from it.
import type { TocLink as ContentTocLink } from '@nuxt/content'

// Docus 5.15.0's DocsAsideMobileBar (test/docs/docus-copies.test.ts pins the
// source), changed: on a page without headings the "On this page" drawer
// opened empty; it holds the aside's bottom block (related pages, "Was this
// helpful?", the last-updated date) on every page. From `lg` to `xl`, where
// the sidebar shows and the right column does not yet, the bar stays with
// this drawer alone. The contents drawer answers a tap: with `no-body-styles`,
// which keeps the page where a picked heading put it, Nuxt UI leaves out the
// `pointer-events: auto` a drawer needs over a page that takes none, and every
// link in it was dead (`:content`). It closes when a heading is picked, or it
// would lie over the section the reader asked for (`pickHeading`).
defineProps<{
  links?: ContentTocLink[]
}>()

const { sidebarNavigation, currentSection } = useSubNavigation()
const { t } = useDocusI18n()

const contentNavVariants = useUIConfig('contentNavigation')
const contentTocVariants = useUIConfig('contentToc')

const menuDrawerOpen = ref(false)
const tocDrawerOpen = ref(false)

// The heading picked in the contents drawer, until the drawer has closed.
let picked: string | undefined

function pickHeading(id: string) {
  picked = id
  tocDrawerOpen.value = false
}

// A closed drawer gives the focus back to its button, and the browser scrolls
// to what it focuses: a picked heading was on screen for a moment, then the top
// of the page. After a pick the focus goes to the heading's own link, where a
// keyboard goes on from.
function focusPicked(event: Event) {
  if (!picked) return
  event.preventDefault()
  document.getElementById(picked)?.querySelector('a')?.focus({ preventScroll: true })
  picked = undefined
}
</script>

<template>
  <div
    class="xl:hidden sticky top-(--ui-header-height) z-10 bg-default/85 backdrop-blur -mx-(--gutter) lg:mx-0 p-2 rule-carved flex justify-between lg:justify-end"
  >
    <UDrawer
      v-model:open="menuDrawerOpen"
      direction="left"
      :title="currentSection?.title"
      :handle="false"
      inset
      side="left"
      :ui="{ content: 'w-full max-w-2/3' }"
    >
      <UButton
        :label="t('docs.menu')"
        icon="i-pixelarticons-text-align-left"
        color="neutral"
        variant="ghost"
        square
        class="font-display text-base/5 lg:hidden"
        :aria-label="t('docs.menu')"
      />

      <template #body>
        <UContentNavigation
          :navigation="sidebarNavigation"
          :highlight="contentNavVariants.highlight ?? true"
          :highlight-color="contentNavVariants.highlightColor"
          :variant="contentNavVariants.variant ?? 'link'"
          :color="contentNavVariants.color"
          default-open
          trailing-icon="i-pixelarticons-chevron-right"
          :ui="{ linkTrailingIcon: 'group-data-[state=open]:rotate-90' }"
        />
      </template>
    </UDrawer>

    <UDrawer
      v-model:open="tocDrawerOpen"
      direction="right"
      :handle="false"
      inset
      side="right"
      no-body-styles
      :content="{ disableOutsidePointerEvents: true, onCloseAutoFocus: focusPicked }"
      :ui="{ content: 'w-full max-w-2/3 lg:max-w-sm' }"
    >
      <UButton
        :label="t('docs.toc')"
        trailing-icon="i-pixelarticons-chevron-right"
        color="neutral"
        variant="link"
        square
        class="font-display text-base/5"
        :aria-label="t('docs.toc')"
      />

      <template #body>
        <UContentToc
          v-if="links?.length"
          :highlight="contentTocVariants.highlight ?? true"
          :highlight-color="contentTocVariants.highlightColor"
          :highlight-variant="contentTocVariants.highlightVariant ?? 'circuit'"
          :color="contentTocVariants.color"
          :links="links"
          :open="true"
          default-open
          :ui="{
            root: '!mx-0 !px-1 top-0 overflow-visible bg-transparent! backdrop-blur-none!',
            container: '!pt-0 border-b-0',
            trailingIcon: 'hidden',
            bottom: 'flex flex-col',
          }"
          @move="pickHeading"
        >
          <template #bottom>
            <DocsAsideRightBottom />
          </template>
        </UContentToc>

        <div
          v-else
          class="px-1"
        >
          <DocsAsideRightBottom standalone />
        </div>
      </template>
    </UDrawer>
  </div>
</template>
