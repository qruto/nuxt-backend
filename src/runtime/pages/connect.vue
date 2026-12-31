<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useLabels } from '../core/composables/use-labels'

/**
 * The ready-made page where a person allows an AI assistant to use the app
 * for them, registered by the module at `/connect` (module option
 * `pages.connect`) behind the page guard, in an app whose backend has
 * `agents`. The assistant sends the person here, so someone signed out signs
 * in first and lands back on it. An app page at the same path replaces it.
 * The heading and document title are the `connect.title` label.
 */
defineOptions({ name: 'ConnectPage' })
const { t } = useLabels('connect')
</script>

<template>
  <PageFrame
    page="connect"
    family="connect"
    :title="t('title')"
  >
    <ConnectApp />
  </PageFrame>
</template>
