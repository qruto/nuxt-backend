<script setup lang="ts">
import { DOCS_VERSION } from '~~/shared/docs-version'

/**
 * The release line these docs describe: lettering with an arrow, like the
 * places at the left, because its menu leads somewhere, to the release pages,
 * npm and GitHub. It sets nothing, which is what the screen beside it is for
 * (PmMenu.vue). An amber light stands before a line that is not on npm yet
 * (`DOCS_VERSION.released`).
 */
const { github, ui } = useAppConfig()
const repository = github ? github.url : undefined

const status = DOCS_VERSION.released ? 'on npm' : 'not on npm yet'
interface Item { label: string, icon?: string, type?: 'label', to?: string, target?: '_blank' }
const items: Item[][] = [
  [{ type: 'label' as const, label: `${DOCS_VERSION.line} · ${status}` }],
  [
    { label: 'Changelog', icon: 'i-pixelarticons-script-text', to: '/docs/operate/releases/changelog' },
    { label: 'Stability', icon: 'i-pixelarticons-shield', to: '/docs/operate/releases/stability' },
    { label: 'Upgrade', icon: 'i-pixelarticons-arrow-up-box', to: '/docs/operate/releases/upgrade' },
  ],
  [
    { label: 'npm', icon: 'i-simple-icons-npm', to: 'https://www.npmjs.com/package/nuxt-backend', target: '_blank' as const },
    ...(repository ? [{ label: 'Releases on GitHub', icon: 'i-simple-icons-github', to: `${repository}/releases`, target: '_blank' as const }] : []),
  ],
]

const open = ref(false)
const early = useEarlyPress('release', () => {
  open.value = true
})
</script>

<template>
  <UDropdownMenu
    v-model:open="open"
    :items="items"
    :content="{ align: 'end', sideOffset: 8 }"
  >
    <button
      type="button"
      class="k k-nav k-flat gap-1.5! normal-case! tracking-normal! [--k-fs:13px]"
      :data-early="early"
    >
      <Led
        v-if="!DOCS_VERSION.released"
        tone="warn"
      />
      <span>v{{ DOCS_VERSION.line }}</span><span class="sr-only">, {{ status }}</span>
      <UIcon
        name="i-pixelarticons-chevron-down"
        class="size-3.5"
        aria-hidden="true"
      />
      <IconsAhead :names="[...items.flat().map(item => item.icon), ui.icons.external]" />
    </button>
  </UDropdownMenu>
</template>
