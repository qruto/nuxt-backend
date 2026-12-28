<script setup lang="ts">
import { PACKAGE_MANAGERS } from '~~/shared/pm'

/**
 * The reader's package manager in the header, on a key like the release's
 * beside it: both open a list to choose from. It changes every command on the site, the
 * homepage's and the docs' (usePackageManager). The mark and the name are
 * picked by CSS off `html[data-pm]`, so they are right before hydration. It
 * is the one picker of the page, always in this place. Its menu is as wide
 * as its names, so the check stands beside the one it marks.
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
    :ui="{ content: 'min-w-0 w-36', item: 'py-2 gap-2.5 text-base leading-none', itemLeadingIcon: 'size-4.5', itemTrailingIcon: 'size-4' }"
  >
    <button
      type="button"
      class="k k-nav gap-2! normal-case! tracking-normal! [--k-fs:12.5px] [--k-px:12px]"
      :aria-label="`Show commands for: ${pm}`"
    >
      <span
        v-for="name in PACKAGE_MANAGERS"
        :key="name"
        :data-pm-variant="name"
        aria-hidden="true"
      ><span class="flex items-center gap-2"><UIcon
        :name="icons[name]!"
        class="size-4"
      />{{ name }}</span></span>
      <UIcon
        name="i-lucide-chevron-down"
        class="size-3 opacity-70"
        aria-hidden="true"
      />
    </button>
  </UDropdownMenu>
</template>
