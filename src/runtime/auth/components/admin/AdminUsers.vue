<script setup lang="ts">
import { computed, useId } from 'vue'
import { useAdminUsers } from '../../composables/use-admin-lists'
import type { BackendLabels, LabelOverrides } from '../../../core/composables/use-labels'
import ConfirmDialog from '../../../core/components/ConfirmDialog.vue'
import ListTail from '../../../core/components/ListTail.vue'
import { type AdminUsersSlots, provideAdminUsersContext, useAdminDrawer, useAdminSlotContext } from './admin'
import type { BackendError } from '../../../core/utils/backend-error'

/**
 * Every account of the app, for its administrators: a search by address, a
 * page at a time (`AdminUsersTable`), and a drawer with one account in full
 * (`AdminUserDrawer`): its role, its ban, its device sessions and
 * workspaces, and "Impersonate". Setting a role, banning, lifting a ban and
 * impersonating take a recent sign-in, which the component's own
 * `<ReauthenticateDialog>` asks for; signing an account's sessions out does
 * not. An administrator's own account offers none of these, and another
 * administrator's offers no impersonation. The logic is `useAdminUsers`, so
 * markup of your own can do the same, beside a `<ReauthenticateDialog>` of
 * its own for the actions that ask for a recent sign-in.
 *
 * `data-admin` attributes for styling, a slot for every region, and its copy
 * from the `admin` labels. Renders nothing for a caller who is no
 * administrator.
 *
 * @example
 * ```vue
 * <AdminUsers :limit="25" landing="/dashboard" />
 * ```
 */
defineOptions({ name: 'AdminUsers' })

const props = withDefaults(defineProps<{
  /** Accounts per page, at most 100. Default 20. */
  limit?: number
  /** The app-wide roles the drawer offers, by key (an account's own role is offered too). Default: `user` and `admin`. */
  roles?: string[]
  /** Where an impersonation lands: the app reloads there as the account. Default `/`. */
  landing?: string
  /** Confirm a ban; return `false` to abort. Default: the component's own confirmation dialog. */
  confirm?: (message: string) => boolean | Promise<boolean>
  /** Copy for this component, over `appConfig.backend.labels.admin` and the translations. */
  labels?: LabelOverrides<BackendLabels['admin']>
  /** An account to open in the drawer, by id, whatever page of the list shows: the console's `?tab=users&user=<id>`, which the Reports tab links an author to. */
  userId?: string
}>(), { limit: undefined, roles: () => ['user', 'admin'], landing: '/', confirm: undefined, labels: undefined, userId: undefined })

const emit = defineEmits({
  'role-changed': (_userId: string, _role: string) => true,
  'banned': (_userId: string) => true,
  'unbanned': (_userId: string) => true,
  'sessions-revoked': (_userId: string) => true,
  'impersonated': (_userId: string) => true,
  'error': (_error: BackendError) => true,
})
const slots = defineSlots<AdminUsersSlots>()

const users = useAdminUsers({
  limit: () => props.limit,
  roles: () => props.roles,
  landing: () => props.landing,
  // A getter, so the prop the app passes later is the one asked.
  get confirm() {
    return props.confirm
  },
  labels: () => props.labels,
  userId: () => props.userId,
  // Before the app reloads as them.
  onImpersonated: userId => emit('impersonated', userId),
})
const { admin, selected, drawn, confirmation, role } = users
const { t, errorMessage } = users.labels
const id = useId()
const drawer = useAdminDrawer(users, failure => emit('error', failure))
const { act } = drawer
/** A drawer action whose part reads no outcome. */
const run = async (...args: Parameters<typeof act>): Promise<void> => {
  await act(...args)
}

const { context, pages } = useAdminSlotContext(users, drawer.open)

provideAdminUsersContext({
  labels: users.labels,
  context,
  slots,
  id,
  pages,
  query: users.query,
  typed: users.type,
  submit: users.submit,
  dialog: drawer.dialog,
  running: users.pendingAction,
  message: users.message,
  close: drawer.close,
  date: users.date,
  roles: () => users.roles.value,
  role,
  banReason: users.banReason,
  withholdReason: users.withholdReason,
  banFor: users.banFor,
  saveRole: (user) => {
    const chosen = role.value
    return act(() => users.saveRole(user), () => emit('role-changed', user.id, chosen))
  },
  ban: user => run(() => users.ban(user), () => emit('banned', user.id)),
  unban: user => act(() => users.unban(user), () => emit('unbanned', user.id)),
  // A passkey-only account whose person lost every passkey and the recovery code.
  allowSignInCodes: user => run(() => users.allowSignInCodes(user)),
  revokeSessions: user => act(() => users.revokeSessions(user), () => emit('sessions-revoked', user.id)),
  // The app reloads there as them, so nothing read as the administrator stays.
  impersonate: user => run(() => users.impersonate(user)),
  roleWord: users.roleWord,
  status: users.status,
  own: users.own,
})

const busyList = computed(() => admin.isLoading.value || pages.turning.value !== null)
</script>

<template>
  <section
    v-if="admin.error.value?.code !== 'forbidden'"
    data-backend
    data-admin="users"
    :aria-busy="busyList ? 'true' : undefined"
  >
    <slot
      name="header"
      v-bind="context"
    >
      <h2 data-admin="title">
        {{ t('users.title') }}
      </h2>
    </slot>
    <AdminUsersTable :admin="admin" />
    <ListTail
      family="admin"
      :slots="slots"
      :context="context"
      :error="admin.error.value && !(selected && drawn) ? errorMessage(admin.error.value) : null"
      :status="pages.turning.value ? t('pageLoading') : ''"
    />
    <AdminUserDrawer
      v-if="selected && drawn"
      :admin="admin"
      :user="drawn"
    />
    <ReauthenticateDialog />
    <ConfirmDialog
      :confirmation="confirmation"
      :accept-label="t('confirmAccept')"
      :cancel-label="t('confirmCancel')"
    />
  </section>
</template>

<style src="./admin.css"></style>
