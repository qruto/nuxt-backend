<script setup lang="ts">
import { computed, useId } from 'vue'
import { reloadNuxtApp } from '#imports'
import { formatDate } from '../../../core/utils/format'
import { useAdminDirectory } from '../../composables/use-admin-directory'
import { useLabels, type BackendLabels, type LabelOverrides } from '../../../core/composables/use-labels'
import { useReauthentication } from '../../composables/use-reauthentication'
import { usePageTurns } from '../../../core/utils/page-turns'
import ListTail from '../../../core/components/ListTail.vue'
import { type AdminWorkspacesSlotContext, type AdminWorkspacesSlots, provideAdminWorkspacesContext, useAdminList } from './admin'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * Every workspace of the app, read-only, for its administrators: a search
 * by name, a page at a time (`AdminWorkspacesTable`), and a drawer with one
 * workspace's members and open invitations (`AdminWorkspaceDrawer`). An
 * administrator acts inside a workspace only by impersonating a member
 * ("Impersonate" on their row), which opens the visit in that workspace and
 * takes a recent sign-in; a member who is an administrator offers none.
 *
 * `data-admin` attributes, a slot for every region, and its copy from the
 * `admin` labels. Renders nothing for a caller who is no administrator.
 * Built on `useAdminDirectory({ list: 'workspaces' })`.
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

const labels = useLabels('admin', () => props.labels)
const { t, errorMessage, locale } = labels
const { withReauthentication } = useReauthentication()
const id = useId()
const list = useAdminList({ labels, onError: failure => emit('error', failure) })
const { selected } = list
const admin = useAdminDirectory({ list: 'workspaces', search: list.search, limit: () => props.limit, workspaceId: selected })
const items = computed(() => admin.workspaces.value ?? [])

/** Act inside a workspace by impersonating a member: the visit opens there, then the app reloads as them. */
async function impersonate(userId: string, workspaceId: string): Promise<void> {
  // The visit has begun once this resolves, even when the workspace could
  // not be made active (useAdminDirectory keeps that in `error`).
  const done = await list.act(userId, async () => {
    await withReauthentication(() => admin.impersonate(userId, { workspaceId }))
  })
  if (!done) return
  emit('impersonated', userId, workspaceId)
  reloadNuxtApp({ path: props.landing, force: true })
}

const context = computed<AdminWorkspacesSlotContext>(() => ({
  admin,
  items: items.value,
  isLoading: admin.isLoading.value,
  error: admin.error.value ? errorMessage(admin.error.value) : null,
  view: list.open,
}))
const pages = usePageTurns(admin, 'admin')

provideAdminWorkspacesContext({
  ...list,
  labels,
  context,
  slots,
  id,
  pages,
  date: value => formatDate(value, { dateStyle: 'medium' }, locale.value),
  impersonate,
})

const drawn = computed(() => items.value.find(workspace => workspace.id === selected.value) ?? admin.workspace.value?.workspace ?? null)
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
