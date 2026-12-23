<script setup lang="ts">
import { computed, useId } from 'vue'
import { useAdminWorkspaces } from '../../composables/use-admin-lists'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import ListTail from '../../../core/components/ListTail.vue'
import { type AdminWorkspacesSlots, provideAdminWorkspacesContext, useAdminDrawer, useAdminSlotContext } from './admin'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * Every workspace of the app, read-only, for its administrators: a search
 * by name, a page at a time (`AdminWorkspacesTable`), and a drawer with one
 * workspace's members and open invitations (`AdminWorkspaceDrawer`). An
 * administrator acts inside a workspace only by impersonating a member
 * ("Impersonate" on their row), which opens the visit in that workspace and
 * takes a recent sign-in; a member who is an administrator offers none.
 * The logic is `useAdminWorkspaces`, so markup of your own can do the same.
 *
 * `data-admin` attributes, a slot for every region, and its copy from the
 * `admin` labels. Renders nothing for a caller who is no administrator.
 *
 * @example
 * ```vue
 * <AdminWorkspaces landing="/dashboard" />
 * ```
 */
defineOptions({ name: 'AdminWorkspaces' })

const props = withDefaults(defineProps<{
  /** Workspaces per page, at most 100. Default 20. */
  limit?: number
  /** Where an impersonation lands: the app reloads there as the member. Default `/`. */
  landing?: string
  /** Copy for this component, over `appConfig.backend.labels.admin` and the translations. */
  labels?: LabelOverrides<BackendLabels['admin']>
}>(), { limit: undefined, landing: '/', labels: undefined })

const emit = defineEmits({
  impersonated: (_userId: string, _workspaceId: string) => true,
  error: (_error: BackendError) => true,
})
const slots = defineSlots<AdminWorkspacesSlots>()

const workspaces = useAdminWorkspaces({
  limit: () => props.limit,
  landing: () => props.landing,
  labels: () => props.labels,
  // Before the app reloads as them.
  onImpersonated: (userId, workspaceId) => emit('impersonated', userId, workspaceId),
})
const { admin, selected, drawn } = workspaces
const { t, errorMessage } = workspaces.labels
const id = useId()
const drawer = useAdminDrawer(workspaces, failure => emit('error', failure))

/** Act inside a workspace by impersonating a member: the visit opens there, then the app reloads as them. */
async function impersonate(userId: string, workspaceId: string): Promise<void> {
  await drawer.act(() => workspaces.impersonate(userId, workspaceId))
}

const { context, pages } = useAdminSlotContext(workspaces, drawer.open)

provideAdminWorkspacesContext({
  labels: workspaces.labels,
  context,
  slots,
  id,
  pages,
  query: workspaces.query,
  typed: workspaces.type,
  submit: workspaces.submit,
  dialog: drawer.dialog,
  running: workspaces.pendingAction,
  message: workspaces.message,
  close: drawer.close,
  date: workspaces.date,
  impersonate,
})

const busyList = computed(() => admin.isLoading.value || pages.turning.value !== null)
</script>

<template>
  <section
    v-if="admin.error.value?.code !== 'forbidden'"
    data-backend
    data-admin="workspaces"
    :aria-busy="busyList ? 'true' : undefined"
  >
    <slot
      name="header"
      v-bind="context"
    >
      <h2 data-admin="title">
        {{ t('workspaces.title') }}
      </h2>
    </slot>
    <p data-admin="read-only-note">
      {{ t('workspaces.readOnly') }}
    </p>
    <AdminWorkspacesTable :admin="admin" />
    <ListTail
      family="admin"
      :slots="slots"
      :context="context"
      :error="admin.error.value && !(selected && drawn) ? errorMessage(admin.error.value) : null"
      :status="pages.turning.value ? t('pageLoading') : ''"
    />
    <AdminWorkspaceDrawer
      v-if="selected && drawn"
      :admin="admin"
      :workspace="drawn"
    />
    <ReauthenticateDialog />
  </section>
</template>

<style src="./admin.css"></style>
