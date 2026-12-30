<script setup lang="ts">
import { PACKAGE_MANAGERS } from '~~/shared/pm'

/**
 * The reader's package manager in the header: a small screen that says it in
 * the letters the commands are written in, since that is what it changes, on
 * the homepage and in the docs (usePackageManager). The search beside it is
 * written in and is a well, and the release (AppHeaderVersion.vue) leads to
 * pages and is lettering, so no two of the three look alike. The mark and the
 * name are picked by CSS off `html[data-pm]`, so they are right before
 * hydration. It is the one picker of the page, always in this place, and one
 * size whatever is picked; its list opens as wide as the screen, with the pick
 * checked.
 */
const { pm, choose } = usePackageManager()
const { ui } = useAppConfig()
const icons = ui.prose.codeIcon as Record<string, string>
const items = computed(() => PACKAGE_MANAGERS.map(name => ({
  type: 'checkbox' as const,
  label: name,
  icon: icons[name],
  checked: pm.value === name,
  onUpdateChecked: () => choose(name),
})))

const open = ref(false)
const early = useEarlyPress('package-manager', () => {
  open.value = true
})
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :items="items"
    :content="{ align: 'end', sideOffset: 8 }"
    :ui="{ content: 'min-w-0 w-(--reka-dropdown-menu-trigger-width)', item: 'py-2 gap-2.5 text-base leading-none', itemLeadingIcon: 'size-4.5', itemTrailingIcon: 'size-4' }"
  >
    <button
      type="button"
      class="lcd flex h-8 w-28 cursor-pointer items-center justify-between gap-2 ps-2.5 pe-1.5 [--lcd-cast:0_0_#0000] [--lcd-r:var(--r-sm)] [--lcd-rim:1px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus) pointer-coarse:h-11"
      :data-early="early"
      :aria-label="`Show commands for: ${pm}`"
    >
      <span
        v-for="name in PACKAGE_MANAGERS"
        :key="name"
        :data-pm-variant="name"
        aria-hidden="true"
      ><span class="px flex items-center gap-2 text-xl leading-none"><UIcon
        :name="icons[name]!"
        class="size-3.5"
      />{{ name }}</span></span>
      <UIcon
        name="i-pixelarticons-chevrons-vertical"
        class="size-3 opacity-70"
        aria-hidden="true"
      />
      <IconsAhead :names="[ui.icons.check]" />
    </button>
  </UDropdownMenu>
</template>
