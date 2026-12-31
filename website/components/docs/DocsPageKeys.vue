<script setup lang="ts">
import { pageKeys, type PageKeyFields } from '~~/shared/page-keys'

/**
 * A docs page's keys, from its frontmatter: API and Source. The page's
 * Markdown for agents opens with the same keys (`openTwin`,
 * server/plugins/agent-surfaces.ts). They prefetch on intent.
 */
const props = defineProps<{
  page: PageKeyFields
}>()

const keys = computed(() => pageKeys(props.page))

const ICON = { api: 'i-pixelarticons-book-open', source: 'i-simple-icons-github' } as const
</script>

<template>
  <Key
    v-for="key in keys"
    :key="key.name"
    :to="key.to"
    size="xs"
    prefetch-on="interaction"
    v-bind="key.external ? { target: '_blank' } : {}"
  >
    <UIcon
      :name="ICON[key.name]"
      class="size-3.5"
    />
    {{ key.label }}
  </Key>
</template>
