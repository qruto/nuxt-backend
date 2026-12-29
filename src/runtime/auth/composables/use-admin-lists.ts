import { computed, type ComputedRef, type MaybeRefOrGetter, ref, type Ref, toValue, watch } from 'vue'
import { reloadNuxtApp } from '#imports'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn, valueLabel } from '../../core/composables/use-labels'
import type { BackendError } from '../../core/utils/backend-error'
import { type ConfirmFn, type Confirmation, useConfirmation } from '../../core/utils/confirmation'
import { formatDate } from '../../core/utils/format'
import { type AdminListState, BAN_DURATIONS, useAdminListState } from '../utils/admin-list'
import { useAuthSession } from '../utils/auth-session'
import { type AdminUser, type AdminWorkspace, useAdminDirectory, type UseAdminDirectoryReturn } from './use-admin-directory'
import { useReauthentication } from './use-reauthentication'

/** How long a ban lasts, as the drawer offers it. */
export type BanLength = keyof typeof BAN_DURATIONS

interface AdminListOptions {
  /** Rows per page, at most 100. Default 20. */
  limit?: MaybeRefOrGetter<number | undefined>
  /** Where an impersonation lands: the app reloads there as the member. Default `/`. */
  landing?: MaybeRefOrGetter<string | undefined>
  /** Copy, over `appConfig.backend.labels.admin` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['admin']> | undefined>
}

/** What both admin lists return. */
interface AdminListReturn<Row> extends Omit<AdminListState, 'failure' | 'running' | 'act'> {
  /** The directory: every account or workspace a page at a time, one in full, and the administrator's writes. */
  admin: UseAdminDirectoryReturn
  /** The rows of the page read. */
  items: ComputedRef<Row[]>
  /** The row the drawer shows: its row in the list until its details load, or `null`. */
  drawn: ComputedRef<Row | null>
  /** `true` while the list is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the list has been read. */
  isReady: ComputedRef<boolean>
  /** Whether an action runs. */
  isPending: ComputedRef<boolean>
  /** The key of the action that runs (`role`, `ban`, `unban`, `passkey-only`, `sessions`, `impersonate`; a member's id while acting as them in a workspace), or `null`. */
  pendingAction: ComputedRef<string | null>
  /** Why the list may not be read (`forbidden` first), else why the last action failed, else why the list could not be read, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** A date in the reader's language. */
  date: (value: number) => string
  /** The component's words. */
  labels: UseLabelsReturn<'admin'>
}

export interface UseAdminUsersOptions extends AdminListOptions {
  /** The roles an administrator may give. Default `['user', 'admin']`. */
  roles?: MaybeRefOrGetter<string[] | undefined>
  /** Open this account in the drawer, and again when it names another. */
  userId?: MaybeRefOrGetter<string | undefined>
  /** Confirm a ban, or turning sign-in codes back on; return `false` to abort. Default: the question waits in `confirmation`, for a dialog to answer. */
  confirm?: ConfirmFn
  /** Called once an impersonation began, with the account acted as, before the app reloads at `landing`. */
  onImpersonated?: (userId: string) => void
}

export interface UseAdminUsersReturn extends AdminListReturn<AdminUser> {
  /** The roles an administrator may give. */
  roles: ComputedRef<string[]>
  /** The role chosen in the drawer: the open account's until changed. */
  role: Ref<string>
  /** Why the account is banned, as typed: the person reads it in the email about the ban. */
  banReason: Ref<string>
  /** Keep the reason from the person. The email then says that it is withheld. */
  withholdReason: Ref<boolean>
  /** How long the ban lasts. */
  banFor: Ref<BanLength>
  /** The question a ban, or turning sign-in codes back on, waits on, for a dialog to answer. */
  confirmation: Confirmation
  /** Give the account `role`, behind a recent sign-in. `false` until `admin.user` has read the account. */
  saveRole: (user: AdminUser) => Promise<boolean>
  /** Ban the account once confirmed, behind a recent sign-in. */
  ban: (user: AdminUser) => Promise<boolean>
  /** Lift the ban, behind a recent sign-in. */
  unban: (user: AdminUser) => Promise<boolean>
  /** Let a passkey-only account that lost every passkey sign in with a code again, once confirmed. */
  allowSignInCodes: (user: AdminUser) => Promise<boolean>
  /** Sign the account out everywhere. */
  revokeSessions: (user: AdminUser) => Promise<boolean>
  /** Act as the account: the app reloads at `landing` as them. */
  impersonate: (user: AdminUser) => Promise<boolean>
  /** A role, or a comma-separated list of them, in words. */
  roleWord: (role: string) => string
  /** The account's state in words: active, banned, or banned until a date. */
  status: (user: AdminUser) => string
  /** Whether the row is the administrator's own account. */
  own: (user: Pick<AdminUser, 'id'>) => boolean
}

export interface UseAdminWorkspacesOptions extends AdminListOptions {
  /** Called once a visit began, with the member acted as and the workspace, before the app reloads at `landing`. */
  onImpersonated?: (userId: string, workspaceId: string) => void
}

export interface UseAdminWorkspacesReturn extends AdminListReturn<AdminWorkspace> {
  /** Act inside a workspace as one of its members: the app reloads at `landing` as them, there. */
  impersonate: (userId: string, workspaceId: string) => Promise<boolean>
}

/** The list both admin components share: the directory, the search, the drawer's row, and its actions. */
function useAdminList<Row extends { id: string }>(options: AdminListOptions, read: (list: AdminListState, labels: UseLabelsReturn<'admin'>) => { admin: UseAdminDirectoryReturn, items: ComputedRef<Row[]>, detail: () => Row | null | undefined }): { view: AdminListReturn<Row>, act: AdminListState['act'], running: AdminListState['running'] } {
  const labels = useLabels('admin', () => toValue(options.labels))
  const { failure, running, act, ...list } = useAdminListState(labels)
  const { admin, items, detail } = read({ failure, running, act, ...list }, labels)
  // The directory's own error puts `forbidden` first: a caller who may not read the list hears that before anything else.
  const error = computed(() => admin.error.value ?? failure.value)
  const view: AdminListReturn<Row> = {
    ...list,
    admin,
    items,
    // While it is read again (a sign-in in between), the row drawn last stays.
    drawn: computed<Row | null>((last) => {
      const row = items.value.find(item => item.id === list.selected.value) ?? detail()
      if (row !== undefined) return row
      return last?.id === list.selected.value ? last : null
    }),
    isLoading: admin.isLoading,
    isReady: admin.isReady,
    isPending: computed(() => running.value !== null),
    pendingAction: computed(() => running.value),
    error,
    errorText: computed(() => (error.value ? labels.errorMessage(error.value) : null)),
    date: value => formatDate(value, { dateStyle: 'medium' }, labels.locale.value),
    labels,
  }
  return { view, act, running }
}

/** Reload the app at `landing` as the account now acted as, once `heard` told whoever listens: nothing read as the administrator stays. */
function reloadAs(options: AdminListOptions, heard: () => void): void {
  heard()
  reloadNuxtApp({ path: toValue(options.landing) ?? '/', force: true })
}

/**
 * `<AdminUsers>` without its markup: every account a page at a time, the
 * search, the account open in the drawer, and what an administrator does
 * to it (its role, a ban, its sessions, acting as it), one at a time,
 * behind a recent sign-in where it needs one. That sign-in is asked for
 * through `<ReauthenticateDialog>`, which `<AppShell>` brings. Without either
 * on the page, an action that needs one rejects at once with
 * `reauthentication_required`.
 *
 * @example
 * ```ts
 * import { useAdminUsers } from '#backend/headless'
 *
 * const { items, query, type, open, drawn, ban } = useAdminUsers()
 * ```
 */
export function useAdminUsers(options: UseAdminUsersOptions = {}): UseAdminUsersReturn {
  const auth = useAuthSession()
  const { withReauthentication } = useReauthentication()
  const { view, act, running } = useAdminList<AdminUser>(options, (list) => {
    const admin = useAdminDirectory({ search: list.search, limit: () => toValue(options.limit), userId: list.selected })
    return { admin, items: computed(() => admin.users.value ?? []), detail: () => admin.user.value?.user }
  })
  const { admin, labels } = view
  const { t } = labels
  const nameOf = (user: Pick<AdminUser, 'name' | 'email'>) => user.name || user.email

  const role = ref('user')
  const banReason = ref('')
  const withholdReason = ref(false)
  const banFor = ref<BanLength>('forever')
  // The account and the role `role` was last filled from: reading them again keeps what was picked since.
  let filled: { id: string, role?: string | null } | null = null
  /** Open an account, its fields fresh. */
  function open(userId: string): void {
    banReason.value = ''
    withholdReason.value = false
    banFor.value = 'forever'
    view.open(userId)
    filled = view.drawn.value
    role.value = filled?.role || 'user'
  }
  // The account the option names opens, and again when it names another.
  watch(() => toValue(options.userId), (userId) => {
    if (userId) open(userId)
  }, { immediate: true })
  // The role chosen follows the account open.
  watch(() => admin.user.value?.user, (current) => {
    if (!current || (filled?.id === current.id && filled.role === current.role)) return
    filled = current
    role.value = current.role || 'user'
  }, { immediate: true })
  // A linked account that is not there to read has no row to draw: it is let go.
  watch(() => admin.user.value, (detail) => {
    if (detail === null && view.selected.value && !view.drawn.value) view.close()
  })

  const confirmation = useConfirmation(() => options.confirm)
  return {
    ...view,
    open,
    roles: computed(() => toValue(options.roles) ?? ['user', 'admin']),
    role,
    banReason,
    withholdReason,
    banFor,
    confirmation,
    // Each action reads its fields once, before a sign-in may come in between.
    saveRole: async (user) => {
      // Until the account is read, `role` may not be its own.
      if (admin.user.value?.user.id !== user.id) return false
      const chosen = role.value
      return act('role', () => withReauthentication(() => admin.setRole(user.id, chosen)), () => t('user.roleSaved'))
    },
    ban: async (user) => {
      if (running.value || !(await confirmation.ask(t('user.banConfirm', { name: nameOf(user) })))) return false
      const expiresIn = BAN_DURATIONS[banFor.value]
      const ban = { reason: banReason.value, withholdReason: withholdReason.value, ...(expiresIn ? { expiresIn } : {}) }
      return act('ban', () => withReauthentication(() => admin.ban(user.id, ban)), () => t('user.bannedDone'))
    },
    unban: user => act('unban', () => withReauthentication(() => admin.unban(user.id)), () => t('user.unbanned')),
    allowSignInCodes: async (user) => {
      if (running.value || !(await confirmation.ask(t('user.passkeyOnlyConfirm', { name: nameOf(user) })))) return false
      return act('passkey-only', () => withReauthentication(() => admin.allowSignInCodes(user.id)), () => t('user.passkeyOnlyOffDone'))
    },
    revokeSessions: user => act('sessions', () => admin.revokeSessions(user.id), () => t('user.signedOut')),
    impersonate: async (user) => {
      const done = await act('impersonate', () => withReauthentication(() => admin.impersonate(user.id)))
      if (done) reloadAs(options, () => options.onImpersonated?.(user.id))
      return done
    },
    roleWord: value => value.split(',').map(part => valueLabel(labels, 'admin', 'roles', part.trim())).join(', '),
    status: user => !user.banned ? t('users.active') : user.banExpires ? t('users.bannedUntil', { date: view.date(user.banExpires) }) : t('users.banned'),
    own: user => user.id === (auth.user.value as { id?: string } | null)?.id,
  }
}

/**
 * `<AdminWorkspaces>` without its markup: every workspace a page at a
 * time, the search, the workspace open in the drawer with its members,
 * and acting inside it as one of them.
 *
 * @example
 * ```ts
 * import { useAdminWorkspaces } from '#backend/headless'
 *
 * const { items, open, drawn, impersonate } = useAdminWorkspaces()
 * ```
 */
export function useAdminWorkspaces(options: UseAdminWorkspacesOptions = {}): UseAdminWorkspacesReturn {
  const { withReauthentication } = useReauthentication()
  const { view, act } = useAdminList<AdminWorkspace>(options, (list) => {
    const admin = useAdminDirectory({ list: 'workspaces', search: list.search, limit: () => toValue(options.limit), workspaceId: list.selected })
    return { admin, items: computed(() => admin.workspaces.value ?? []), detail: () => admin.workspace.value?.workspace }
  })
  return {
    ...view,
    impersonate: async (userId, workspaceId) => {
      // The visit has begun once this resolves, even when the workspace could
      // not be made active (useAdminDirectory keeps that in `error`).
      const done = await act(userId, () => withReauthentication(() => view.admin.impersonate(userId, { workspaceId })))
      if (done) reloadAs(options, () => options.onImpersonated?.(userId, workspaceId))
      return done
    },
  }
}
