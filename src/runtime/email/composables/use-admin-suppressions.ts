import type { FunctionReference } from 'convex/server'
import { computed, type ComputedRef } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import type { Suppression, SuppressionPage } from '../../../convex/email/suppressions.js'
import { useAdminRead } from '../../core/utils/admin-read'
import type { BackendError } from '../../core/utils/backend-error'
import { missingFunction } from '../../core/utils/missing-function'
import { useBackendNamespace } from '../../core/utils/namespace'

export type { Suppression } from '../../../convex/email/suppressions.js'

/** The addresses the Suppressions tab lists: the newest page. */
const PAGE_SIZE = 100

type PaginationArgs = { numItems: number, cursor: string | null }

/** The functions the Suppressions tab calls. */
export interface SuppressionsApiRefs {
  listAdminSuppressions?: FunctionReference<'query', 'public', { paginationOpts: PaginationArgs }, SuppressionPage>
  liftSuppression?: FunctionReference<'action', 'public', { email: string }, { lifted: boolean }>
}

export interface UseAdminSuppressionsOptions {
  /** Override the injected `api.backend`. */
  api?: SuppressionsApiRefs
}

export interface UseAdminSuppressionsReturn {
  /** The newest suppressed addresses, live. `null` for a caller who is no administrator, `undefined` until it is read. */
  suppressions: ComputedRef<Suppression[] | null | undefined>
  /** `true` when more addresses are suppressed than the tab lists. */
  hasMore: ComputedRef<boolean>
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  isPending: ComputedRef<boolean>
  /** Why the last lift failed, else why the list could not be read (`forbidden` for a caller who is no administrator), else `null`. */
  error: ComputedRef<BackendError | null>
  /** Lift an address's suppression through the provider. Rejects with the failure, which `error` holds too. */
  lift: (email: string) => Promise<{ lifted: boolean }>
}

/**
 * The admin console's Suppressions tab, as data: the addresses the email
 * provider stopped delivering to, mirrored from its webhook through
 * `backend/backend.ts`, and a lift through the provider's suppressions API.
 * A lift is an administrator's in person and takes a recent sign-in.
 *
 * @internal
 */
export function useAdminSuppressions(options: UseAdminSuppressionsOptions = {}): UseAdminSuppressionsReturn {
  const api = useBackendNamespace<SuppressionsApiRefs>('email', 'useAdminSuppressions', options.api)
  const { data, state, run } = useAdminRead(api?.listAdminSuppressions, () => ({ paginationOpts: { numItems: PAGE_SIZE, cursor: null } }))
  const send = api?.liftSuppression ? useAction(api.liftSuppression) : null

  return {
    suppressions: computed(() => data.value && data.value.page),
    hasMore: computed(() => data.value?.isDone === false),
    ...state,
    lift: email => run(async () => {
      if (!send) throw missingFunction('liftSuppression', 'useAdminSuppressions()')
      return await send({ email })
    }),
  }
}
