<script setup lang="ts">
import { PACKAGE_MANAGERS } from '~~/shared/pm'

/**
 * The reader's package manager in the header: a quiet key of the header's own
 * metal, smaller than the search, with the mark and the name of what the commands are written for on the
 * homepage and in the docs (usePackageManager). A screen there would compete
 * with the first screen of the page, and a setting has nothing to show. The
 * search beside it is a well, and the release (AppHeaderVersion.vue) leads to
 * pages and is lettering, so no two of the three look alike. The mark and the
 * name are picked by CSS off `html[data-pm]`, so they are right before
 * hydration. It is the one picker of the page, always in this place, and one
 * size whatever is picked; its list has room for every name with the tick of
 * the pick after it.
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
    :ui="{ content: 'min-w-40', item: 'py-2 gap-2.5 text-base leading-none', itemLeadingIcon: 'size-4.5', itemTrailingIcon: 'size-4' }"
  >
    <button
      type="button"
      class="k k-nav w-24 justify-between! ps-2.5! pe-1.5! normal-case! tracking-normal! [--k-fs:12px] [--k-h:30px]"
      :data-early="early"
      :aria-label="`Show commands for: ${pm}`"
    >
      <span
        v-for="name in PACKAGE_MANAGERS"
        :key="name"
        :data-pm-variant="name"
        aria-hidden="true"
      ><span class="flex items-center gap-2"><UIcon
        :name="icons[name]!"
        class="size-3.5"
      />{{ name }}</span></span>
      <UIcon
        name="i-pixelarticons-chevrons-vertical"
        class="size-3.5 opacity-70"
        aria-hidden="true"
      />
      <IconsAhead :names="[ui.icons.check]" />
    </button>
  </UDropdownMenu>
</template>
