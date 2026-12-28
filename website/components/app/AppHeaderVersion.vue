<script setup lang="ts">
import { DOCS_VERSION } from '~~/shared/docs-version'

/**
 * The release line these docs describe, on a key with its light: green once it is on npm (`DOCS_VERSION.released`), amber until
 * then. Its menu leads to the release pages and the package.
 */
const { github } = useAppConfig()
const repository = github ? github.url : undefined

const status = DOCS_VERSION.released ? 'on npm' : 'not on npm yet'
const items = [
  [{ type: 'label' as const, label: `${DOCS_VERSION.line} · ${status}` }],
  [
    { label: 'Changelog', icon: 'i-lucide-scroll-text', to: '/docs/operate/releases/changelog' },
    { label: 'Stability', icon: 'i-lucide-shield-check', to: '/docs/operate/releases/stability' },
    { label: 'Upgrade from 0.1', icon: 'i-lucide-arrow-up-circle', to: '/docs/operate/releases/upgrade' },
  ],
  [
    { label: 'npm', icon: 'i-simple-icons-npm', to: 'https://www.npmjs.com/package/nuxt-backend', target: '_blank' as const },
    ...(repository ? [{ label: 'Releases on GitHub', icon: 'i-simple-icons-github', to: `${repository}/releases`, target: '_blank' as const }] : []),
  ],
]
</script>

<template>
  <UDropdownMenu
    :items="items"
    :content="{ align: 'end', sideOffset: 8 }"
  >
    <button
      type="button"
      class="k k-nav gap-2! normal-case! tracking-normal! [--k-fs:12.5px] [--k-px:12px]"
    >
      <Led :tone="DOCS_VERSION.released ? 'ok' : 'warn'" />
      <span>v{{ DOCS_VERSION.line }}</span><span class="sr-only">, {{ status }}</span>
      <UIcon
        name="i-lucide-chevron-down"
        class="size-3 opacity-70"
        aria-hidden="true"
      />
    </button>
  </UDropdownMenu>
</template>
