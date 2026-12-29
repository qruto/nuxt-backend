import type { FunctionReference } from 'convex/server'
import { computed, inject, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import type { AdminUser, AdminUserDetail, AdminUserPage, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspacePage } from '../../../convex/auth/admin/index'
import { useActions } from '../../core/utils/actions'
import { unwrapAuth } from '../utils/auth-result'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { backendError } from '../../../convex/core/errors.js'
import { useCursorPages } from '../../core/utils/cursor-pages'
import { type LiveQuery, useLiveQuery } from '../../core/utils/live-query'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useAuthSession } from '../utils/auth-session'

export type { AdminSession, AdminUser, AdminUserDetail, AdminWorkspace, AdminWorkspaceDetail, AdminWorkspaceMember } from '../../../convex/auth/admin/index'

/** Which list `useAdminDirectory` pages through: every account, or every workspace. */
export type AdminList = 'users' | 'workspaces'

/** A page request, as the list reads take it: the search, how many rows, and the cursor the page before ended at. */
export type AdminPageArgs = { search?: string, paginationOpts: { numItems: number, cursor: string | null } }

/** The reads `backend/backend.ts` deploys. */
export interface AdminApiRefs {
  listAdminUsers?: FunctionReference<'query', 'public', AdminPageArgs, AdminUserPage>
  getAdminUser?: FunctionReference<'query', 'public', { userId: string }, AdminUserDetail | null>
  listAdminWorkspaces?: FunctionReference<'query', 'public', AdminPageArgs, AdminWorkspacePage>
  getAdminWorkspace?: FunctionReference<'query', 'public', { workspaceId: string }, AdminWorkspaceDetail | null>
}

/** How long a ban lasts, and why. */
export interface AdminBanOptions {
  /** Why, in words for the person: the `accountBanned` email quotes it. Kept on the account, never on the activity trail. */
  reason?: string
  /** Keep the reason from the person, only when they must not learn it, as in a fraud investigation. The email then says that it is withheld. */
  withholdReason?: boolean
  /** How long until the ban lifts by itself, in milliseconds. Left out, it lasts until lifted. */
  expiresIn?: number
}

export interface UseAdminDirectoryOptions {
  /** Which list (reactive): `users`, the default, or `workspaces`. Changing it goes back to the first page. */
  list?: MaybeRefOrGetter<AdminList | undefined>
  /**
   * Keep the rows that match (reactive): accounts whose address contains it,
   * in lower case; workspaces whose name contains it, as typed. A whole word
   * finds a row of any age, and so does the start of the last one. A part from
   * the middle of a word is looked for a few hundred rows at a time, so a page
   * may be empty while `hasMore` is `true`. Changing it goes back to the
   * first page.
   */
  search?: MaybeRefOrGetter<string | undefined>
  /** Rows per page (reactive), at most 100. Default 20. Changing it goes back to the first page. */
  limit?: MaybeRefOrGetter<number | undefined>
  /** The account `user` reads in full (reactive); nothing while `null`. */
  userId?: MaybeRefOrGetter<string | null | undefined>
  /** The workspace `workspace` reads in full (reactive); nothing while `null`. */
  workspaceId?: MaybeRefOrGetter<string | null | undefined>
  /** Override the injected `api.backend`. */
  api?: AdminApiRefs
}

export interface UseAdminDirectoryReturn {
  /** The page of accounts in view, newest first, live; `[]` for a caller who is no administrator, `undefined` while it is read or while the list is `workspaces`. */
  users: ComputedRef<AdminUser[] | undefined>
  /** The page of workspaces in view, newest first, live; `[]` for a caller who is no administrator, `undefined` while it is read or while the list is `users`. */
  workspaces: ComputedRef<AdminWorkspace[] | undefined>
  /** The page in view, from 1. */
  page: ComputedRef<number>
  /** Whether a later page exists. */
  hasMore: ComputedRef<boolean>
  /** Whether an earlier page exists. */
  hasPrevious: ComputedRef<boolean>
  /** The account `userId` names, with its workspaces and sessions, live; `null` when there is none (or the caller may not read it), `undefined` while it is read. */
  user: ComputedRef<AdminUserDetail | null | undefined>
  /** The workspace `workspaceId` names, with its members and open invitations, live; `null` when there is none, `undefined` while it is read. */
  workspace: ComputedRef<AdminWorkspaceDetail | null | undefined>
  /** `true` while the page in view, or a detail asked for, is being read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the page in view, and each detail asked for, has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why a read failed (`forbidden` for a caller who is no administrator), else `null`. Reads never reject. */
  error: ComputedRef<BackendError | null>
  /** Show the next page once it is read (no-op on the last). */
  next: () => Promise<void>
  /** Show the previous page once it is read (no-op on the first). */
  previous: () => Promise<void>
  /** Back to the first page. */
  reset: () => void
  /** Set an account's app-wide role. Takes a recent sign-in. Rejects on failure. */
  setRole: (userId: string, role: string) => Promise<void>
  /** Ban an account: it cannot sign in, and every session it has is signed out. Takes a recent sign-in. Rejects on failure. */
  ban: (userId: string, options?: AdminBanOptions) => Promise<void>
  /** Lift an account's ban. Takes a recent sign-in. Rejects on failure. */
  unban: (userId: string) => Promise<void>
  /**
   * Turn a passkey-only account's sign-in codes back on, for a person who
   * lost every passkey and the recovery code: check who asks first, out of
   * band. Takes a recent sign-in. Rejects on failure.
   */
  allowSignInCodes: (userId: string) => Promise<void>
  /** Sign every session of an account out. Rejects on failure. */
  revokeSessions: (userId: string) => Promise<void>
  /**
   * Act as an account: the browser's session becomes a visit of theirs,
   * thirty minutes at most, refused anything sensitive, until
   * {@link UseAdminDirectoryReturn.stopImpersonating}. With `workspaceId`, the visit opens in
   * that workspace, where they are a member. An administrator's account is
   * never visited (`invalid_input` on `userId`, reason
   * `admin_target`). Takes a recent
   * sign-in. Resolves once the session is theirs, even when the workspace
   * could not be made active (why stays in `error`): reload or navigate
   * after it, so every live query reads as them. Rejects only when no visit
   * began.
   */
  impersonate: (userId: string, options?: { workspaceId?: string }) => Promise<void>
  /**
   * End a visit and go back to the administrator's own session: what the
   * `impersonation` notice of `<BackendNotices>` calls, on the visited
   * account's pages. Resolves once the session is the administrator's
   * again; rejects on failure, which `error` keeps. Reload or navigate
   * after it: every live query re-reads as the administrator.
   */
  stopImpersonating: () => Promise<void>
}

/** The default page size, and the most the server returns. */
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

/**
 * The admin console's data and actions: a paged, searchable list of every
 * account or every workspace, one account or workspace in full, and the
 * administrator's actions on an account. The reads are live queries over
 * `backend/backend.ts`, each answering only an administrator
 * whose role is read fresh; the actions are Better Auth's admin routes,
 * which the server holds to the sensitive-action table: setting a role,
 * banning, lifting a ban and impersonating take a recent sign-in
 * (`useReauthentication().withReauthentication` asks for one), and each
 * spends the per-caller `admin` limit.
 *
 * Workspaces are read-only: an administrator acts inside one by
 * impersonating a member. Reads never reject; a caller who is no
 * administrator gets empty lists and `forbidden` in `error`.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const search = ref('')
 * const admin = useAdminDirectory({ search })
 * const { withReauthentication } = useReauthentication()
 * const ban = (id: string) => withReauthentication(() => admin.ban(id, { reason: 'Spam' }))
 * </script>
 * <template>
 *   <input v-model="search" type="search">
 *   <p v-for="user in admin.users.value" :key="user.id">
 *     {{ user.email }} <button @click="ban(user.id)">Ban</button>
 *   </p>
 * </template>
 * ```
 */
export function useAdminDirectory(options: UseAdminDirectoryOptions = {}): UseAdminDirectoryReturn {
  const api = useBackendNamespace<AdminApiRefs>('admin', 'useAdminDirectory', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  const { client, session } = useAuthSession()
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const failure = actions.error
  // An action refused for its target, an administrator's account, is the
  // input's fault, not the caller's: `forbidden` on this composable says only
  // that the caller may not read the page.
  const onAccount = (task: () => Promise<void>) => run(async () => {
    try {
      await task()
    }
    catch (cause) {
      const refusal = failureOf(cause)
      if (refusal.code === 'forbidden' && (refusal.data as { reason?: string }).reason === 'admin_target') {
        // The refusal's own sentence goes with it: the catalog has none for this reason under `invalid_input` yet.
        throw backendError('invalid_input', { field: 'userId', reason: 'admin_target', message: refusal.message })
      }
      throw cause
    }
  })

  const list = computed<AdminList>(() => toValue(options.list) ?? 'users')
  const search = computed(() => toValue(options.search)?.trim() ?? '')
  const limit = computed(() => Math.max(1, Math.min(Math.floor(toValue(options.limit) ?? DEFAULT_LIMIT), MAX_LIMIT)))
  const reader = computed(() => (session?.value?.data as { user?: { id?: string } } | null | undefined)?.user?.id ?? '')

  // A cursor is a place in one listing: the list, the search, the page size and the reader.
  const pages = useCursorPages(
    () => JSON.stringify([list.value, search.value, limit.value, reader.value]),
    () => data.value,
    () => listLoading.value,
  )

  const pageArgs = (which: AdminList) => () => signedOut.value || list.value !== which
    ? 'skip' as const
    : { ...(search.value ? { search: search.value } : {}), paginationOpts: { numItems: limit.value, cursor: pages.cursor.value } }
  const users = useLiveQuery(api.listAdminUsers, pageArgs('users'))
  const workspaces = useLiveQuery(api.listAdminWorkspaces, pageArgs('workspaces'))
  const read: ComputedRef<LiveQuery<AdminUserPage | AdminWorkspacePage>> = computed(() => (list.value === 'users' ? users : workspaces))
  const data = computed(() => read.value.data.value)

  const userId = computed(() => toValue(options.userId) ?? null)
  const workspaceId = computed(() => toValue(options.workspaceId) ?? null)
  const user = useLiveQuery(api.getAdminUser, () => (signedOut.value || !userId.value ? 'skip' as const : { userId: userId.value }))
  const workspace = useLiveQuery(api.getAdminWorkspace, () => (signedOut.value || !workspaceId.value ? 'skip' as const : { workspaceId: workspaceId.value }))

  const listLoading = computed(() => authLoading.value || (!signedOut.value && read.value.isLoading.value))
  const isLoading = computed(() => listLoading.value || user.isLoading.value || workspace.isLoading.value)

  /** A list's rows: `undefined` while read, `[]` signed out or refused. */
  const rowsOf = <T>(which: AdminList, query: LiveQuery<{ page: T[] }>) => computed<T[] | undefined>(() => {
    if (list.value !== which || authLoading.value) return undefined
    if (signedOut.value || query.error.value?.code === 'forbidden') return []
    return query.data.value?.page
  })

  /** A detail: `null` signed out, refused (`forbidden` in `error`) or when nothing is asked for, `undefined` while read. */
  const detailOf = <T>(asked: ComputedRef<string | null>, query: LiveQuery<T | null>) => computed<T | null | undefined>(() => {
    if (!asked.value) return null
    // A new session is on its way (signing in again, for one): the account is not gone.
    if (authLoading.value) return undefined
    if (signedOut.value || query.error.value?.code === 'forbidden') return null
    return query.data.value
  })

  // The client types a role with the admin plugin's defaults; an app names its own.
  type AppRole = Parameters<typeof client.admin.setRole>[0]['role']

  return {
    users: rowsOf<AdminUser>('users', users),
    workspaces: rowsOf<AdminWorkspace>('workspaces', workspaces),
    page: pages.page,
    hasMore: pages.hasMore,
    hasPrevious: pages.hasPrevious,
    user: detailOf(userId, user),
    workspace: detailOf(workspaceId, workspace),
    isLoading,
    isReady: computed(() => !authLoading.value && read.value.isReady.value && user.isReady.value && workspace.isReady.value),
    isPending,
    error: computed(() => {
      if (signedOut.value) return failure.value
      // The page's refusal first: `forbidden` says only that this caller may not read it.
      const refusal = read.value.error.value?.code === 'forbidden' ? read.value.error.value : null
      return refusal ?? failure.value ?? read.value.error.value ?? user.error.value ?? workspace.error.value
    }),
    next: pages.next,
    previous: pages.previous,
    reset: pages.reset,
    setRole: (id, role) => onAccount(async () => {
      unwrapAuth(await client.admin.setRole({ userId: id, role: role as AppRole }))
    }),
    ban: (id, ban = {}) => onAccount(async () => {
      unwrapAuth(await client.admin.banUser({
        userId: id,
        ...(ban.reason?.trim() ? { banReason: ban.reason.trim() } : {}),
        ...(ban.withholdReason ? { withholdReason: true } : {}),
        ...(ban.expiresIn && ban.expiresIn > 0 ? { banExpiresIn: Math.ceil(ban.expiresIn / 1000) } : {}),
      }))
    }),
    unban: id => onAccount(async () => {
      unwrapAuth(await client.admin.unbanUser({ userId: id }))
    }),
    allowSignInCodes: id => onAccount(async () => {
      unwrapAuth(await client.$fetch('/admin/disable-passkey-only', { method: 'POST', body: { userId: id } }))
    }),
    revokeSessions: id => onAccount(async () => {
      unwrapAuth(await client.admin.revokeUserSessions({ userId: id }))
    }),
    impersonate: (id, visit = {}) => onAccount(async () => {
      unwrapAuth(await client.admin.impersonateUser({ userId: id }))
      if (!visit.workspaceId) return
      // The visit has begun: the browser's session is the account's now.
      // Opening it where the administrator looked is a step on top, which a
      // visit may take; when it fails, the visit still stands and the call
      // still resolves, so the caller reloads as the account. Why it failed
      // stays in `error`.
      await run(async () => {
        unwrapAuth(await client.organization.setActive({ organizationId: visit.workspaceId }))
      }, { background: true, silent: true }).catch(() => undefined)
    }),
    stopImpersonating: () => run(async () => {
      unwrapAuth(await client.admin.stopImpersonating())
    }),
  }
}
