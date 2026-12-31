<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useLabels } from '../core/composables/use-labels'

/**
 * The ready-made page a workspace's invite link opens, registered by the
 * module at `/join` (module option `pages.join`), public: it reads the token
 * from the link's fragment, strips it from the address, says which workspace
 * it leads to, sends a signed-out person to sign in and back, and joins on a
 * press. An app page at the same path replaces it: render `<JoinWorkspace>`
 * there, or build one with `useJoinWorkspace`.
 */
defineOptions({ name: 'JoinPage' })
const { t } = useLabels('invitation')
</script>

<template>
  <PageFrame
    page="join"
    family="invitation"
    :title="t('title')"
    noindex
  >
    <JoinWorkspace />
  </PageFrame>
</template>
