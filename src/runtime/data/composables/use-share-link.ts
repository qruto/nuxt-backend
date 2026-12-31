import type { FunctionReference } from 'convex/server'
import { computed, shallowRef, toValue, watch, type ComputedRef, type MaybeRefOrGetter } from 'vue'
import { useMutation } from 'nuxt-convex-module/client'
import type { MintedShareLink, ShareLink } from '../../../convex/data/storage'
import { useAuthSession } from '../../auth/utils/auth-session'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { combineState } from '../../core/utils/state'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useAuthState } from '../../core/utils/session-gate'

export type { MintedShareLink, ShareLink } from '../../../convex/data/storage'

/** The share-link functions `backend/backend.ts` deploys. */
export interface ShareLinkApiRefs {
  getShareLink?: FunctionReference<'query', 'public', { table: string, id: string }, ShareLink | null>
  enableShareLink?: FunctionReference<'mutation', 'public', { table: string, id: string }, MintedShareLink>
  revokeShareLink?: FunctionReference<'mutation', 'public', { table: string, id: string }, null>
}

export interface UseShareLinkOptions {
  /** Override the injected `api.backend`. */
  api?: ShareLinkApiRefs
}

export interface UseShareLinkReturn {
  /** Whether the row has a live link, in every open tab. `false` while it is read, and for a caller who may not share it. */
  shared: ComputedRef<boolean>
  /** When the link was turned on, epoch ms; `null` without one. */
  sharedAt: ComputedRef<number | null>
  /** The link, right after `enable()` in this tab; `null` before, once it is revoked or replaced (here or anywhere), for another row or another account, and after a reload. The token is shown once. */
  url: ComputedRef<string | null>
  /** `true` while the link is first read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while `enable()` or `revoke()` runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the link could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** Mint a link, replacing any earlier one. Resolves with `{ token, url }`; rejects on failure (`forbidden` `cannot_share`). */
  enable: () => Promise<MintedShareLink>
  /** Turn the link off: a page that holds it reads `null` from then on. Rejects on failure. */
  revoke: () => Promise<void>
}

/**
 * One row's share link: whether it is on, since when, and the actions that
 * turn it on and off. The state is read live, and turning the link on again
 * replaces the earlier one. It calls `getShareLink`, `enableShareLink` and
 * `revokeShareLink` of `backend/backend.ts`. The table must be marked with
 * `storage.shareable(table, { path, canShare })`. The link itself is shown
 * once, in the tab that made it, because only its hash is stored.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const props = defineProps<{ stripId: string }>()
 * const { shared, url, enable, revoke, isPending } = useShareLink('strips', () => props.stripId)
 * </script>
 * ```
 */
export function useShareLink(table: MaybeRefOrGetter<string>, id: MaybeRefOrGetter<string | null | undefined>, options: UseShareLinkOptions = {}): UseShareLinkReturn {
  const api = useBackendNamespace<ShareLinkApiRefs>('storage', 'useShareLink', options.api)
  const auth = useAuthState()
  const { user } = useAuthSession()
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  const target = computed(() => {
    const row = toValue(id)
    return row ? { table: toValue(table), id: row } : null
  })
  const read = useLiveQuery(api.getShareLink, () => (signedOut.value || !target.value ? 'skip' : target.value))
  const runEnable = api.enableShareLink ? useMutation(api.enableShareLink) : null
  const runRevoke = api.revokeShareLink ? useMutation(api.revokeShareLink) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const sharedAt = computed(() => (signedOut.value ? null : read.data.value?.sharedAt ?? null))
  // The link this tab minted, and when the row says it was turned on (`null` until
  // the row does). It is one account's, of one row: either one changing forgets it,
  // and so does the link being turned off or replaced, in this tab or any other.
  const minted = shallowRef<{ url: string, sharedAt: number | null } | null>(null)
  const owner = () => JSON.stringify([user.value?.id, target.value?.table, target.value?.id])
  watch(owner, () => {
    minted.value = null
  }, { flush: 'sync' })
  watch(() => read.data.value, (link) => {
    if (!minted.value || link === undefined) return
    if (link && minted.value.sharedAt === null) minted.value = { ...minted.value, sharedAt: link.sharedAt }
    else if (link?.sharedAt !== minted.value.sharedAt) minted.value = null
  }, { flush: 'sync' })

  const mutationOrThrow = <T>(fn: T | null, name: string): T => {
    if (fn) return fn
    throw missingFunction(name, 'useShareLink()')
  }
  const current = () => {
    if (!target.value) throw new Error('[nuxt-backend] useShareLink(): no row id yet.')
    return target.value
  }

  const state = combineState({ reads: [read], actions })
  return {
    shared: computed(() => sharedAt.value !== null),
    sharedAt,
    url: computed(() => minted.value?.url ?? null),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending,
    error: state.error,
    enable: () => run(async () => {
      const mintedFor = owner()
      const before = sharedAt.value
      const link = await mutationOrThrow(runEnable, 'enableShareLink')(current())
      // An answer for a row or an account no longer on screen goes to the caller alone.
      if (owner() === mintedFor) minted.value = { url: link.url, sharedAt: sharedAt.value === before ? null : sharedAt.value }
      return link
    }),
    revoke: () => run(async () => {
      await mutationOrThrow(runRevoke, 'revokeShareLink')(current())
      minted.value = null
    }),
  }
}
