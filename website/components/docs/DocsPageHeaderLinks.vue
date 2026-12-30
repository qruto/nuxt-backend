<script setup lang="ts">
import { joinURL } from 'ufo'
import { docsMcpUrl } from '#shared/docs-mcp'

// Docus 5.15.0's DocsPageHeaderLinks (test/docs/docus-copies.test.ts pins
// the source), changed: the buttons are one key in two parts, down while the page
// is copied, the menu's icons are drawn ahead (IconsAhead.vue), and the two MCP
// items, which
// point at this site's /mcp, give way to one that copies the docs MCP's URL
// (shared/docs-mcp.ts), for the site this deploy names, as the server card
// and llms.txt give it.
const route = useRoute()
const site = useSiteConfig()
const runtimeConfig = useRuntimeConfig()
const appBaseURL = runtimeConfig.app?.baseURL || '/'
const rawPrefix = (runtimeConfig.public.agentDiscovery as { rawPrefix?: string } | undefined)?.rawPrefix || '/raw'

const { t } = useDocusI18n()
const { state, copy } = useCopy(2000)
const copied = computed(() => state.value === 'copied')

const rawPath = computed(() => `${joinURL(rawPrefix, route.path)}.md`)
const markdownLink = computed(() => import.meta.client ? `${window.location.origin}${joinURL(appBaseURL, rawPath.value)}` : rawPath.value)
const prompt = computed(() => encodeURIComponent(`Read ${markdownLink.value} so I can ask questions about it.`))

const items = computed(() => [
  { label: t('docs.copy.link'), icon: 'i-pixelarticons-link', onSelect: () => void copy(markdownLink.value) },
  { label: t('docs.copy.view'), icon: 'i-simple-icons:markdown', target: '_blank' as const, to: markdownLink.value },
  { label: t('docs.copy.gpt'), icon: 'i-simple-icons:openai', target: '_blank' as const, to: `https://chatgpt.com/?hints=search&q=${prompt.value}` },
  { label: t('docs.copy.claude'), icon: 'i-simple-icons:anthropic', target: '_blank' as const, to: `https://claude.ai/new?q=${prompt.value}` },
  { label: 'Copy docs MCP URL', icon: 'i-pixelarticons-plug', onSelect: () => void copy(docsMcpUrl(site.url)) },
])

// Under its tick the key has just done it, and cannot be pressed.
async function copyPage() {
  if (copied.value) return
  await copy(await $fetch<string>(rawPath.value))
}
</script>

<template>
  <span class="flex items-center">
    <button
      type="button"
      class="k k-xs rounded-e-none"
      :class="{ 'k-down pointer-events-none text-(--ok)': copied }"
      :aria-disabled="copied || undefined"
      @click="copyPage"
    >
      <UIcon
        :name="copied ? 'i-pixelarticons-check' : 'i-pixelarticons-copy'"
        class="size-3.5"
      />
      {{ t('docs.copy.page') }}
    </button>
    <UDropdownMenu
      :items="items"
      :content="{ align: 'end', side: 'bottom', sideOffset: 8 }"
    >
      <button
        type="button"
        class="k k-xs -ms-px rounded-s-none px-2"
        aria-label="More ways to read this page"
      >
        <UIcon
          name="i-pixelarticons-chevron-down"
          class="size-3.5"
        />
        <IconsAhead :names="items.map(item => item.icon)" />
      </button>
    </UDropdownMenu>
  </span>
</template>
