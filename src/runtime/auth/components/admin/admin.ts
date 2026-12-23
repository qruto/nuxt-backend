import { computed, inject, nextTick, provide, ref, watch, type ComputedRef, type InjectionKey, type Ref } from 'vue'
import type { AdminUser, AdminWorkspace, UseAdminDirectoryReturn } from '../../composables/use-admin-directory'
import type { UseLabelsReturn } from '../../../core/composables/use-labels'
import { focusedIn, returnFocus } from '../../../core/utils/focus-return'
import { usePageTurns } from '../../../core/utils/page-turns'
import type { AdminListState } from '../../utils/admin-list'
import type { SettingsMessage } from '../../utils/settings-message'
import type { PageTurns } from '../../../core/utils/page-turns'
import { type BackendError, failureOf } from '../../../core/utils/backend-error'

export { BAN_DURATIONS } from '../../utils/admin-list'

/** One account in `<AdminUsers>`' list, as `AdminUserDrawer` receives it. */
export type AdminUserRow = AdminUser
/** One workspace in `<AdminWorkspaces>`' list, as `AdminWorkspaceDrawer` receives it. */
export type AdminWorkspaceRow = AdminWorkspace

export interface AdminUsersSlotContext {
  admin: UseAdminDirectoryReturn
  /** The page of accounts in view (empty while loading or when none match). */
  items: AdminUser[]
  isLoading: boolean
  error: string | null
  /** Open one account in the drawer. */
  view: (userId: string) => void
}

/** `<AdminUsers>`' slots, one per region; each receives {@link AdminUsersSlotContext}. */
export interface AdminUsersSlots {
  /** Above the search: replaces the heading. */
  header: (context: AdminUsersSlotContext) => unknown
  /** While the first page loads. */
  loading: (context: AdminUsersSlotContext) => unknown
  /** When no account matches. */
  empty: (context: AdminUsersSlotContext) => unknown
  /** One account's row, inside its `<tr>`: the cells. */
  user: (context: AdminUsersSlotContext & { user: AdminUser }) => unknown
  /** The newer and older buttons. */
  pager: (context: AdminUsersSlotContext) => unknown
  /** Why the accounts could not be read. */
  error: (context: AdminUsersSlotContext) => unknown
  /** Below everything. */
  footer: (context: AdminUsersSlotContext) => unknown
}

export interface AdminWorkspacesSlotContext {
  admin: UseAdminDirectoryReturn
  /** The page of workspaces in view (empty while loading or when none match). */
  items: AdminWorkspace[]
  isLoading: boolean
  error: string | null
  /** Open one workspace in the drawer. */
  view: (workspaceId: string) => void
}

/** `<AdminWorkspaces>`' slots, one per region; each receives {@link AdminWorkspacesSlotContext}. */
export interface AdminWorkspacesSlots {
  /** Above the search: replaces the heading. */
  header: (context: AdminWorkspacesSlotContext) => unknown
  /** While the first page loads. */
  loading: (context: AdminWorkspacesSlotContext) => unknown
  /** When no workspace matches. */
  empty: (context: AdminWorkspacesSlotContext) => unknown
  /** One workspace's row, inside its `<tr>`: the cells. */
  workspace: (context: AdminWorkspacesSlotContext & { workspace: AdminWorkspace }) => unknown
  /** The newer and older buttons. */
  pager: (context: AdminWorkspacesSlotContext) => unknown
  /** Why the workspaces could not be read. */
  error: (context: AdminWorkspacesSlotContext) => unknown
  /** Below everything. */
  footer: (context: AdminWorkspacesSlotContext) => unknown
}

/** What an admin list hands its packaged parts: the search, the pager, the drawer's state. */
export interface AdminListContext<Context, Slots> {
  labels: UseLabelsReturn<'admin'>
  context: ComputedRef<Context>
  /** The list's slots a packaged part renders through when the app fills them. */
  slots: Partial<Slots>
  /** A unique prefix for ids. */
  id: string
  /** What the search field holds, and what to do as it changes. */
  query: Ref<string>
  typed: (value: string) => void
  /** Search for what the field holds now. */
  submit: () => void
  pages: PageTurns
  /** The drawer: the native dialog, the action running in it, its message, and how to close it. */
  dialog: Ref<HTMLDialogElement | null>
  running: Readonly<Ref<string | null>>
  message: ComputedRef<SettingsMessage | null>
  close: () => Promise<void>
  /** A date in the reader's words. */
  date: (value: number) => string
}

/** What `<AdminUsers>` hands its packaged parts. */
export interface AdminUsersContext extends AdminListContext<AdminUsersSlotContext, AdminUsersSlots> {
  /** The roles the drawer offers, an account's own included. */
  roles: () => string[]
  /** The role chosen in the drawer, the ban's reason, whether the person is told it, and its length. */
  role: Ref<string>
  banReason: Ref<string>
  withholdReason: Ref<boolean>
  banFor: Ref<'day' | 'week' | 'month' | 'forever'>
  saveRole: (user: AdminUser) => Promise<boolean>
  ban: (user: AdminUser) => Promise<void>
  unban: (user: AdminUser) => Promise<boolean>
  /** Let a passkey-only account sign in with email codes again, once confirmed, behind a recent sign-in. */
  allowSignInCodes: (user: AdminUser) => Promise<void>
  revokeSessions: (user: AdminUser) => Promise<boolean>
  impersonate: (user: AdminUser) => Promise<void>
  /** An app-wide role, in words. */
  roleWord: (role: string) => string
  /** An account's status, in words: active, banned, banned until. */
  status: (user: AdminUser) => string
  /** Whether this account is the caller's own. */
  own: (user: Pick<AdminUser, 'id'>) => boolean
}

/** What `<AdminWorkspaces>` hands its packaged parts. */
export interface AdminWorkspacesContext extends AdminListContext<AdminWorkspacesSlotContext, AdminWorkspacesSlots> {
  impersonate: (userId: string, workspaceId: string) => Promise<void>
}

const ADMIN_USERS_CONTEXT: InjectionKey<AdminUsersContext> = Symbol('nuxt-backend:admin-users')
const ADMIN_WORKSPACES_CONTEXT: InjectionKey<AdminWorkspacesContext> = Symbol('nuxt-backend:admin-workspaces')

/** @internal */
export function provideAdminUsersContext(view: AdminUsersContext): AdminUsersContext {
  provide(ADMIN_USERS_CONTEXT, view)
  return view
}

/** @internal */
export function injectAdminUsersContext(part: string): AdminUsersContext {
  const view = inject(ADMIN_USERS_CONTEXT, null)
  if (!view) throw new Error(`[nuxt-backend] <${part}> renders inside <AdminUsers>. To build one of your own, use useAdminUsers().`)
  return view
}

/** @internal */
export function provideAdminWorkspacesContext(view: AdminWorkspacesContext): AdminWorkspacesContext {
  provide(ADMIN_WORKSPACES_CONTEXT, view)
  return view
}

/** @internal */
export function injectAdminWorkspacesContext(part: string): AdminWorkspacesContext {
  const view = inject(ADMIN_WORKSPACES_CONTEXT, null)
  if (!view) throw new Error(`[nuxt-backend] <${part}> renders inside <AdminWorkspaces>. To build one of your own, use useAdminWorkspaces().`)
  return view
}

/** The label key of a sign-in method: `email-otp` is `emailOtp`. */
export const methodKey = (method: string): string => method.replace(/-(\w)/g, (_, letter: string) => letter.toUpperCase())

/**
 * What both lists hand their slots, and their pager: the page in view, its
 * read and why it failed, in words, and how to open a row.
 *
 * @internal
 */
export function useAdminSlotContext<Row>(list: { admin: UseAdminDirectoryReturn, items: ComputedRef<Row[]>, labels: UseLabelsReturn<'admin'> }, view: (id: string) => void) {
  const { admin, items, labels } = list
  const context = computed(() => ({
    admin,
    items: items.value,
    isLoading: admin.isLoading.value,
    error: admin.error.value ? labels.errorMessage(admin.error.value) : null,
    view,
  }))
  return { context, pages: usePageTurns(admin, 'admin') }
}

/**
 * The drawer over an admin list's state: the native dialog, opened once its
 * markup is there and closed with focus back on the control that opened
 * it, and the drawer's actions, which settle (`onError` hears a failure)
 * and keep focus in the drawer.
 *
 * @internal
 */
export function useAdminDrawer(list: Pick<AdminListState, 'selected' | 'open' | 'close'>, onError: (error: BackendError) => void) {
  const dialog = ref<HTMLDialogElement | null>(null)
  let opener: HTMLElement | null = null

  // The control focused when the drawer opens, whatever opened it (a row's
  // button, or a `userId` the page names), is where focus goes back.
  watch(list.selected, (now, before) => {
    if (!now || before) return
    const active = typeof document === 'undefined' ? null : document.activeElement
    opener = active instanceof HTMLElement && active !== document.body ? active : null
  }, { flush: 'sync' })
  /** Open one row in the drawer. */
  const open = (id: string): void => list.open(id)
  /** Close the drawer and give focus back to the control that opened it. */
  async function close(): Promise<void> {
    if (!list.selected.value) return
    dialog.value?.close?.()
    list.close()
    const back = opener
    opener = null
    await nextTick()
    if (back?.isConnected) returnFocus(back)
  }
  // Open the native dialog once its markup is there, on its close button:
  // a row opened from a link (`?user=`) shows once its account is read.
  watch([list.selected, dialog], async ([now]) => {
    if (!now) return
    await nextTick()
    const element = dialog.value
    if (!element || element.open) return
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    element.querySelector<HTMLElement>('[data-admin="close"]')?.focus()
  })

  /** Run one of the list's actions from the drawer: `true` once it happened, focus kept in the drawer. */
  async function act(action: () => Promise<boolean>, done?: () => void): Promise<boolean> {
    const pressed = focusedIn(dialog.value)
    try {
      const happened = await action()
      if (happened) done?.()
      return happened
    }
    catch (cause) {
      onError(failureOf(cause))
      return false
    }
    finally {
      await nextTick()
      if (pressed && !pressed.isConnected) returnFocus(dialog.value?.querySelector<HTMLElement>('[data-admin="message"]') ?? dialog.value)
    }
  }

  return { dialog, open, close, act }
}
