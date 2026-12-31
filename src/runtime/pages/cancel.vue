<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import CancelContract from '../billing/components/CancelContract.vue'
import { useLabels } from '../core/composables/use-labels'

/**
 * The ready-made cancel page, registered by the module at `/cancel` (module
 * option `pages.cancel`) once `billing.lifecycle.cancelPage` is on, public:
 * the confirmation page of Germany's cancellation button (§ 312k BGB), where
 * a person cancels without signing in. It holds what the law lists and
 * nothing else, so it makes no offer to stay. Link it from every page, as
 * "Verträge hier kündigen". An app page at the same path replaces it; build
 * one on `requestCancellation` from `backend/backend.ts`.
 */
defineOptions({ name: 'CancelPage' })
const { t } = useLabels('cancelPage')
</script>

<template>
  <PageFrame
    page="cancel"
    family="cancel"
    :title="t('title')"
  >
    <CancelContract />
  </PageFrame>
</template>
