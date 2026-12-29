<script setup lang="ts">
import { PACKAGE_MANAGERS } from '~~/shared/pm'

/**
 * The reader's package manager in the header: a value they set, so it is a
 * field, the same well as the search, with the pair of arrows a select has.
 * The release beside it (AppHeaderVersion.vue) leads to pages, and is
 * lettering. It changes every command on the site, the homepage's and the
 * docs' (usePackageManager). The mark and the name are picked by CSS off
 * `html[data-pm]`, so they are right before hydration. It is the one picker
 * of the page, always in this place, and one size whatever is picked; its
 * list opens as wide as the field, with the pick checked.
 */
const { pm, choose } = usePackageManager()
const icons = useAppConfig().ui.prose.codeIcon as Record<string, string>
const items = computed(() => PACKAGE_MANAGERS.map(name => ({
  type: 'checkbox' as const,
  label: name,
  icon: icons[name],
  checked: pm.value === name,
  onUpdateChecked: () => choose(name),
})))
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'end', sideOffset: 8 }"
    :ui="{ content: 'min-w-0 w-(--reka-dropdown-menu-trigger-width)', item: 'py-2 gap-2.5 text-base leading-none', itemLeadingIcon: 'size-4.5', itemTrailingIcon: 'size-4' }"
  >
    <button
      type="button"
      class="slot relative flex h-8 w-30 cursor-pointer items-center justify-between gap-2 ps-2.5 pe-2 font-mono text-xs font-semibold text-(--ink) [--slot-r:var(--r-sm)] after:absolute after:inset-x-0 after:-inset-y-1.5 hover:text-(--ok) data-[state=open]:outline-2 data-[state=open]:outline-offset-2 data-[state=open]:outline-(--focus)"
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
        name="i-lucide-chevrons-up-down"
        class="size-3 text-(--ink-dim)"
        aria-hidden="true"
      />
    </button>
  </UDropdownMenu>
</template>
