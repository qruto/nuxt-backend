import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef, inject } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import type { SignInAlert } from '../../../../convex/auth/types.js'
import type { BackendError } from '../../../core/utils/backend-error'
import { useLiveQuery } from '../../../core/utils/live-query'
import { combineState } from '../../../core/utils/state'
import { useApiNamespace } from '../../../core/utils/namespace'

export type { SignInAlert } from '../../../../convex/auth/types.js'

/** The Alerts section's data: the account's latest sign-ins from a new device, and with its recovery code. */
export interface SignInAlertsState {
  /** Newest first, live: `[]` signed out or without `listSignInAlerts`, `undefined` until the first read lands. */
  alerts: ComputedRef<SignInAlert[] | undefined>
  /** `true` until the first read lands. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** Why the list could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
}

/** The function of `auth.api` the alerts read. */
export interface SignInAlertsApi {
  listSignInAlerts?: FunctionReference<'query', 'public', Record<string, never>, SignInAlert[] | null>
}

/** The device an alert names, in the `security` labels' words: `Firefox · macOS`, `Browser · iOS`, or "Unknown device". */
export function alertDevice(alert: Pick<SignInAlert, 'browser' | 'os'>, t: (key: 'device' | 'browser' | 'unknownDevice', params?: Record<string, string>) => string): string {
  if (alert.os) return t('device', { browser: alert.browser ?? t('browser'), os: alert.os })
  return alert.browser ?? t('unknownDevice')
}

/**
 * The Alerts section, as state: `listSignInAlerts` from `backend/auth.ts`,
 * live. An app whose auth.ts does not re-export it reads an empty list.
 *
 * @internal
 */
export function useSignInAlertsState(own?: SignInAlertsApi): SignInAlertsState {
  const api = own ?? useApiNamespace<SignInAlertsApi>('auth')
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const authLoading = computed(() => auth != null && auth.isLoading.value)
  const read = useLiveQuery(api?.listSignInAlerts, () => (signedOut.value ? 'skip' : {}))
  const combined = combineState({ reads: [read], session: { isLoading: authLoading } })
  return {
    alerts: computed(() => {
      if (authLoading.value) return undefined
      if (signedOut.value || !api?.listSignInAlerts) return []
      return read.data.value === null ? [] : read.data.value
    }),
    isLoading: combined.isLoading,
    isReady: combined.isReady,
    error: combined.error,
  }
}
