import type { FunctionArgs, FunctionReference, FunctionReference_future, FunctionReturnType } from 'convex/server'
import { computed, type MaybeRefOrGetter } from 'vue'
import { backendError } from '../../../convex/core/errors.js'
import { type BackendError, failureOf } from './backend-error'
import { awaitable, type LiveQuery, type LiveQueryOptions, useLiveQuery } from './live-query'

// DELETE WITH B2c. Billing's administrator reads (`getBillingConsole`,
// `getReferralConsole`) still answer `null` to a caller who is no
// administrator, so the client turns that `null` into the refusal here. Every
// other administrator's read throws `forbidden` itself and is read with
// `useLiveQuery`. Once billing's do too, delete this file and call
// `useLiveQuery` in admin-billing-tab.ts and use-admin-referrals.ts.

type AnyQuery = FunctionReference<'query'> | FunctionReference_future<'query'>

/** What a refused administrator's read holds in `error`: `forbidden`, reason `admin_only`. */
export function adminRefusal(): BackendError {
  return failureOf(backendError('forbidden', { reason: 'admin_only' }))
}

/**
 * An administrator's read as it reads once the server refuses in words: a
 * `null` answer is `forbidden` (reason `admin_only`) in `error`, with
 * nothing in `data`, and the read is not ready. Everything else is
 * `useLiveQuery`'s.
 *
 * @internal
 */
export function useAdminQuery<Query extends AnyQuery>(
  query: Query | undefined,
  args: MaybeRefOrGetter<FunctionArgs<Query> | 'skip'>,
  options: LiveQueryOptions = {},
): LiveQuery<Exclude<FunctionReturnType<Query>, null>> & PromiseLike<LiveQuery<Exclude<FunctionReturnType<Query>, null>>> {
  const read = useLiveQuery(query, args, options)
  const refused = computed(() => read.data.value === null)
  let refusal: BackendError | undefined
  const result: LiveQuery<Exclude<FunctionReturnType<Query>, null>> = {
    data: computed(() => (refused.value ? undefined : read.data.value) as Exclude<FunctionReturnType<Query>, null> | undefined),
    isLoading: read.isLoading,
    isReady: computed(() => read.isReady.value && !refused.value),
    error: computed(() => read.error.value ?? (refused.value ? (refusal ??= adminRefusal()) : null)),
    refresh: read.refresh,
  }
  return awaitable(result, read)
}
