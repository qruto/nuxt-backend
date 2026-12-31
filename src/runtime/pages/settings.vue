<script setup lang="ts">
import PageFrame from '../shell/components/PageFrame.vue'
import { useBilling } from '../billing/composables/use-billing'
import { useCredits } from '../billing/composables/use-credits'
import { usePermissions } from '../auth/composables/use-permissions'
import { useLabels } from '../core/composables/use-labels'
import { useApiNamespace } from '../core/utils/namespace'

/**
 * The ready-made settings page, registered by the module at `/settings`
 * (module option `pages.settings`) behind the page guard. Workspaces, the
 * plan in whatever state its subscription is in, and credits in one place —
 * the billing entity is the active workspace — then the history: past
 * charges with their invoices for whoever manages the billing, the metered
 * usage for every member, and the workspace's API keys, its webhooks and its
 * activity for whoever may manage or read them. An app without billing, API
 * keys or webhooks shows no section for them, and one whose catalog has no
 * credits shows neither them nor the usage. The heading and document title are the
 * `settings.title` label.
 */
defineOptions({ name: 'BackendSettingsPage' })

const { t } = useLabels('settings')
const sells = useApiNamespace('billing') !== undefined
const issuesKeys = useApiNamespace('apiKeys') !== undefined
const sendsWebhooks = useApiNamespace('outgoing') !== undefined
const billing = sells ? useBilling() : null
const credits = sells ? useCredits() : null
const { can } = usePermissions()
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
    <!-- So for the webhooks. -->
    <WebhookSettings v-if="sendsWebhooks" />
    <!-- For whoever may not read the workspace's activity, it is not asked for. -->
    <AuditLog
      v-if="can('workspace:activity')"
      scope="workspace"
      :limit="10"
    />
  </PageFrame>
</template>
