import { type ComputedRef, type MaybeRefOrGetter, toValue } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import { useAdminRead } from '../../core/utils/admin-read'
import type { BackendError } from '../../core/utils/backend-error'
import { diagnostics } from '../../core/utils/diagnostics'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'
import type { AdminReferrals, ReferralsApiRefs } from './use-referrals'

export interface UseAdminReferralsOptions {
  /** Override the injected `api.backend`. */
  api?: ReferralsApiRefs
  /** Show this referrer's history beside the totals. */
  referrerId?: MaybeRefOrGetter<string | undefined>
}

export interface UseAdminReferralsReturn {
  /** The Referrals tab's data, live. `null` for a caller who is no administrator, `undefined` while it is read. */
  console: ComputedRef<AdminReferrals | null | undefined>
  /** `true` while it is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a decision is saved. */
  isPending: ComputedRef<boolean>
  /** Why the last decision failed, else why the read failed (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Release a flagged referral's reward, or void the referral. Takes a recent sign-in (`useReauthentication().withReauthentication` asks for one). Rejects on failure. */
  resolve: (id: string, resolution: 'release' | 'void') => Promise<boolean>
}

/**
 * The admin console's Referrals tab, as data: the program's totals, the top
 * referrers, the flagged queue and one referrer's history, and the decision
 * an administrator makes on a flagged referral. The `referrals` key of
 * `defineBackend` turns the program on.
 */
export function useAdminReferrals(options: UseAdminReferralsOptions = {}): UseAdminReferralsReturn {
  const api = useBackendNamespace<ReferralsApiRefs>('referrals', 'useAdminReferrals', options.api)
  const { data, state, run } = useAdminRead(api.getAdminReferrals, () => (toValue(options.referrerId) ? { referrerId: toValue(options.referrerId)! } : {}))
  if (!api.resolveReferral && diagnostics.enabled) console.warn(missingFunction('resolveReferral', 'useAdminReferrals()', 'referrals').message)
  const resolveCall = api.resolveReferral ? useMutation(api.resolveReferral) : null

  return {
    console: data,
    ...state,
    resolve: (id, resolution) => run(async () => {
      if (!resolveCall) throw missingFunction('resolveReferral', 'useAdminReferrals()', 'referrals')
      return (await resolveCall({ id, resolution })).resolved
    }),
  }
}
