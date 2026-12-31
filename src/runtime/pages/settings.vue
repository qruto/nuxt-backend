<script setup lang="ts">
import { computed } from 'vue'
import PageFrame from '../shell/components/PageFrame.vue'
import { useBilling } from '../billing/composables/use-billing'
import { useCredits } from '../billing/composables/use-credits'
import { useWorkspace } from '../auth/composables/use-workspace'
import { hasAnyRole } from '../auth/utils/roles'
import { useLabels } from '../core/composables/use-labels'
import { useApiNamespace } from '../core/utils/namespace'

/**
 * The ready-made settings page, registered by the module at `/settings`
 * (module option `pages.settings`) behind the page guard. Workspaces, the
 * plan in whatever state its subscription is in, and credits in one place —
 * the billing entity is the active workspace — then the history: past
 * charges with their invoices for whoever manages the billing, and the
 * metered usage for every member, and the workspace's API keys and activity
 * for its owners and admins. An app without billing or API keys shows no
 * section for them, and one whose catalog has no credits shows neither them
 * nor the usage. The heading and document title are the `settings.title`
 * label.
 */
defineOptions({ name: 'BackendSettingsPage' })

const { t } = useLabels('settings')
const sells = useApiNamespace('billing') !== undefined
const issuesKeys = useApiNamespace('apiKeys') !== undefined
const billing = sells ? useBilling() : null
const credits = sells ? useCredits() : null
const workspace = useWorkspace()
const readsActivity = computed(() => hasAnyRole(workspace.role.value, ['owner', 'admin']))
</script>

<template>
  <PageFrame
    page="settings"
    family="settings"
    :title="t('title')"
  >
    <WorkspaceSettings />
    <!-- Charges and invoices are the billing managers' to read: the server refuses anyone else. -->
    <BillingHistory v-if="billing?.canManage.value" />
    <UsageHistory v-if="credits && credits.hasMeter.value !== false" />
    <!-- Renders nothing for a member who may not manage the keys. -->
    <ApiKeySettings v-if="issuesKeys" />
    <!-- The workspace's activity is its owners' and admins' to read: for anyone else it is not asked for. -->
    <AuditLog
      v-if="readsActivity"
      scope="workspace"
      :limit="10"
    />
  </PageFrame>
</template>
