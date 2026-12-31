<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useLabels } from '../core/composables/use-labels'

/**
 * The ready-made list of the AI assistants a person connected, registered by
 * the module at `/connected-apps` (module option `pages.connectedApps`)
 * behind the page guard, in an app whose backend has `agents`. The security
 * page links to it. An app page at the same path replaces it. The heading
 * and document title are the `connectedApps.title` label.
 */
defineOptions({ name: 'ConnectedAppsPage' })
const { t } = useLabels('connectedApps')
</script>

<template>
  <PageFrame
    page="connectedApps"
    family="connected-apps"
    :title="t('title')"
  >
    <ConnectedApps />
  </PageFrame>
</template>
