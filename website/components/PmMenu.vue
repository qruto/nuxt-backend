<script setup lang="ts">
import { PACKAGE_MANAGERS } from '~~/shared/pm'

/**
 * The reader's package manager in the header: a well that holds the choice,
 * like a field, not a key. It changes every command on the site, the
 * homepage's and the docs' (usePackageManager). The mark and the name are
 * picked by CSS off `html[data-pm]`, so they are right before hydration.
 */
const { pm, choose } = usePackageManager()
const icons = useAppConfig().ui.prose.codeIcon as Record<string, string>
const items = computed(() => [
  [{ type: 'label' as const, label: 'Show commands for' }],
  PACKAGE_MANAGERS.map(name => ({
    type: 'checkbox' as const,
    label: name,
    icon: icons[name],
    checked: pm.value === name,
    onUpdateChecked: () => choose(name),
  })),
])
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'end', sideOffset: 8 }"
  >
    <button
      type="button"
      class="slot slot-pill flex h-[34px] cursor-pointer items-center gap-2 ps-3 pe-2.5 font-mono text-xs text-(--ink-dim) hover:text-(--ink)"
      :aria-label="`Commands for ${pm}`"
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
        class="size-3 opacity-70"
        aria-hidden="true"
      />
    </button>
  </UDropdownMenu>
</template>
