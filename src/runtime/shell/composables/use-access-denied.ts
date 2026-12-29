import { computed, type ComputedRef, type MaybeRefOrGetter, readonly, ref, type Ref, shallowRef, toValue } from 'vue'
import { clearError, navigateTo, useError, useNuxtApp, useRoute, useRuntimeConfig } from '#imports'
import { usePagePath } from '../../core/composables/use-page-path'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { ACCESS_DENIED_REASONS, type AccessDeniedReason } from '../../auth/utils/access-rules'
import { useAuthSession } from '../../auth/utils/auth-session'
import { accessDeniedData, sitePath } from '../../auth/utils/page-access'
import { signInPath } from '../../auth/utils/page-rules'
import { shareablePath } from '../../auth/utils/session-end'
import { type BackendError, failureOf } from '../../core/utils/backend-error'

export type { AccessDeniedReason } from '../../auth/utils/access-rules'

export interface UseAccessDeniedOptions {
  /**
   * The error page's `error`: the guard's 403 names the rule and the page
   * in its `data`; another 403 rendered on the server, the page in its `url`.
   */
  error?: MaybeRefOrGetter<{ data?: unknown, url?: string } | null | undefined>
  /** The rule the person failed, over the one `error` names. */
  reason?: MaybeRefOrGetter<AccessDeniedReason | undefined>
  /** Where the home link goes. Default: `redirects.afterSignIn`. */
  home?: MaybeRefOrGetter<string | undefined>
  /** Copy, over `appConfig.backend.labels.access` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['access']> | undefined>
  /** Called once signing out for another account succeeded, before the sign-in page opens. */
  onSignedOut?: () => void
  /** Called when signing out failed. */
  onError?: (error: BackendError) => void
}

export interface UseAccessDeniedReturn {
  /** The rule the person failed, when the page guard refused them; `undefined` for any other 403. */
  reason: ComputedRef<AccessDeniedReason | undefined>
  /** The page they asked for: where signing in with another account returns to. */
  path: ComputedRef<string>
  /** Where the home link goes. */
  home: ComputedRef<string>
  /** The workspace settings page, to switch workspaces; `null` when the app has none. */
  settingsPath: ComputedRef<string | null>
  /** The signed-in person's email, or `null`. */
  email: ComputedRef<string | null>
  /** `true` while the session is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has been: `email` is the signed-in person's. */
  isReady: ComputedRef<boolean>
  /** Whether signing out is on its way. */
  isPending: Readonly<Ref<boolean>>
  /** Why signing out failed; `null` otherwise. */
  error: ComputedRef<BackendError | null>
  /** That failure in the reader's words; `null` otherwise. */
  errorText: ComputedRef<string | null>
  /** Whether it is the error page: Nuxt is showing an error. */
  isErrorPage: ComputedRef<boolean>
  /** Sign out, then go to the sign-in page with `?redirect=` back to `path`. Rejects when the sign-out fails, with the failure in `error`; a second call while one runs does nothing. */
  switchAccount: () => Promise<void>
  /** Go to `to`: off the error page through the router, which clears the error, when one is showing; a plain navigation otherwise. */
  go: (to: string) => Promise<unknown>
  /** The page's words. */
  labels: UseLabelsReturn<'access'>
}

/**
 * `<AccessDenied>` without its markup: why the page was refused, where the
 * person asked to go, and the ways on (home, another workspace, another
 * account).
 *
 * @example
 * ```ts
 * import { useAccessDenied } from '#backend/headless'
 *
 * const { reason, switchAccount } = useAccessDenied({ error: () => props.error })
 * ```
 */
export function useAccessDenied(options: UseAccessDeniedOptions = {}): UseAccessDeniedReturn {
  const given = toValue(options.reason)
  if (import.meta.dev && given !== undefined && !(ACCESS_DENIED_REASONS as readonly string[]).includes(given)) {
    console.warn(`[nuxt-backend] <AccessDenied reason="${given}">: the reason is one of ${ACCESS_DENIED_REASONS.join(', ')}.`)
  }
  const auth = useAuthSession()
  const labels = useLabels('access', () => toValue(options.labels))
  // With the packaged page off, the app's own, where the page guard sends people too.
  const packagedLogin = usePagePath('login')
  const localePath = (useNuxtApp() as { $localePath?: (path: string) => string }).$localePath
  const loginPath = computed(() => packagedLogin.value ?? (localePath?.(signInPath(undefined)) || signInPath(undefined)))
  const settingsPath = usePagePath('settings')
  const afterSignIn = (useRuntimeConfig().public.backend as { redirects?: { afterSignIn?: string } } | undefined)?.redirects?.afterSignIn ?? '/'
  const route = useRoute()
  const shownError = useError()
  const data = computed(() => accessDeniedData(toValue(options.error) ?? null))
  const reason = computed(() => toValue(options.reason) ?? data.value?.reason)
  // The page asked for: the guard's own record of it, else the page a server
  // render failed at (the error's `url`), else the current route.
  const path = computed(() => {
    if (data.value) return data.value.path
    return shareablePath({ fullPath: sitePath(toValue(options.error)?.url) ?? route.fullPath })
  })
  const home = computed(() => toValue(options.home) ?? afterSignIn)
  const email = computed(() => (auth.isAuthenticated.value ? auth.user.value?.email ?? null : null))
  const isPending = ref(false)
  // The thrown value, kept so its words come from the labels with this page's fallback.
  const failure = shallowRef<unknown>(null)

  const go = (to: string): Promise<unknown> => (shownError.value ? clearError({ redirect: to }) : Promise.resolve(navigateTo(to)))

  async function switchAccount(): Promise<void> {
    if (isPending.value) return
    isPending.value = true
    failure.value = null
    try {
      await auth.signOut()
    }
    catch (thrown) {
      failure.value = thrown
      options.onError?.(failureOf(thrown))
      isPending.value = false
      throw thrown
    }
    options.onSignedOut?.()
    try {
      await go(`${loginPath.value}?redirect=${encodeURIComponent(path.value)}`)
    }
    finally {
      isPending.value = false
    }
  }

  return {
    reason,
    path,
    home,
    settingsPath,
    email,
    isLoading: computed(() => auth.isLoading.value),
    isReady: computed(() => !auth.isLoading.value),
    isPending: readonly(isPending),
    error: computed(() => (failure.value === null ? null : failureOf(failure.value))),
    errorText: computed(() => (failure.value === null ? null : labels.errorMessage(failure.value, labels.t('switchAccountFailed')))),
    isErrorPage: computed(() => Boolean(shownError.value)),
    switchAccount,
    go,
    labels,
  }
}
