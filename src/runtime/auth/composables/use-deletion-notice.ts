import { computed, type ComputedRef, onScopeDispose, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { useState } from '#imports'
import { useMutation } from 'nuxt-convex-module/client'
import type { AccountDeletion } from '../../../convex/auth/account/index'
import { useActions } from '../../core/utils/actions'
import { useLiveQuery } from '../../core/utils/live-query'
import { useApiNamespace } from '../../core/utils/namespace'
import { useAuthSession } from '../utils/auth-session'
import type { AccountApi } from './use-account'
import { formatDate } from '../../core/utils/format'
import { defineBindings } from '../../core/utils/bindings'
import { useAuthState } from '../../core/utils/session-gate'
import { type LabelGroupOverrides, useLabels } from '../../core/composables/use-labels'

/** What the `deletion` slot of `<BackendNotices>` receives. */
export interface DeletionNoticeSlotContext {
  /** The scheduled deletion: when it was asked for, and when the account is erased (epoch ms). */
  deletion: AccountDeletion
  /** The sentence the notice says, with the date. */
  message: string
  /** Keep the account: cancel the deletion. */
  keep: () => Promise<void>
  /** Whether keeping runs. */
  isPending: boolean
  /** Why keeping failed, in words, or `null`. */
  error: string | null
}

/** What the deletion notice's markup binds to. */
export interface UseDeletionNoticeReturn {
  /** The scheduled deletion, live: `null` for none, when signed out and while the app's api is not generated. */
  deletion: ComputedRef<AccountDeletion | null>
  /** `true` from the moment the account was kept until the page changes: the notice then says so, as a polite status, instead of vanishing. */
  kept: ComputedRef<boolean>
  /** Whether the notice shows: a deletion waits, or the account was just kept. */
  visible: ComputedRef<boolean>
  /** The notice's sentence, with the date the account is deleted on. */
  message: ComputedRef<string>
  /** `true` while the account is being kept. */
  isPending: ComputedRef<boolean>
  /** Why keeping failed, in words, or `null`. */
  error: ComputedRef<string | null>
  /** The outcome of the last keep, for a polite status: `''` until it ran. */
  announcement: ComputedRef<string>
  /** Keep the account: cancel the deletion. */
  keep: () => Promise<void>
  /** The labels of the `deletion` group. */
  labels: ReturnType<typeof useLabels<'deletion'>>
  /** The attributes of each element, to spread with `v-bind`. */
  bind: {
    readonly root: Record<string, unknown>
    readonly message: Record<string, unknown>
    readonly keep: Record<string, unknown>
    readonly error: Record<string, unknown>
    readonly status: Record<string, unknown>
  }
}

/**
 * The deletion notice without its markup: whether the account's deletion
 * waits out its grace period, the sentence with its date, and the action
 * that keeps the account. State, actions and bindings; the notice of
 * `<BackendNotices>` is this with the package's markup. Silent and `null`
 * while the app's api is not generated, so
 * every page's frame may ask.
 *
 * @internal
 */
export function useDeletionNotice(overrides?: MaybeRefOrGetter<LabelGroupOverrides<'deletion'> | undefined>): UseDeletionNoticeReturn {
  const api = useApiNamespace<AccountApi>('account')
  const labels = useLabels('deletion', () => toValue(overrides))
  const state = useAuthState()
  const signedOut = computed(() => state == null || !state.isAuthenticated.value)
  const read = useLiveQuery(api?.getAccountDeletion, () => (signedOut.value ? 'skip' : {}))
  const runKeep = api?.cancelAccountDeletion ? useMutation(api.cancelAccountDeletion) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const failure = actions.error
  // The account kept here, shared by every call: the frame that holds the
  // notice reads it too, so the notice stays up to say so. It goes with the
  // call that kept the account.
  const keptId = useState<string | null>('backend:deletion-kept', () => null)
  const auth = useAuthSession()
  const accountId = () => (auth.user.value as { id?: string } | null | undefined)?.id ?? null
  const kept = computed(() => keptId.value !== null && keptId.value === accountId())
  let keptHere = false
  onScopeDispose(() => {
    if (keptHere) keptId.value = null
  })

  const deletion = computed(() => (signedOut.value ? null : read.data.value ?? null))
  // A deletion scheduled again later is a new notice.
  watch(deletion, (now) => {
    if (now) keptId.value = null
  })
  const visible = computed(() => deletion.value !== null || kept.value)
  const message = computed(() => labels.t('message', { date: deletion.value ? formatDate(deletion.value.deletesAt, { dateStyle: 'long' }, labels.locale.value) : '' }))
  const error = computed(() => (failure.value ? labels.errorMessage(failure.value) : null))
  const announcement = computed(() => (isPending.value ? labels.t('keeping') : kept.value ? labels.t('kept') : ''))

  async function keep(): Promise<void> {
    if (!runKeep || isPending.value) return
    // Silent: the notice shows its own failure.
    const canceled = await run(() => runKeep({}), { silent: true }).catch(() => false)
    if (!canceled) return
    keptHere = true
    keptId.value = accountId()
  }

  const bind: UseDeletionNoticeReturn['bind'] = defineBindings({
    root: () => ({ 'data-deletion': 'notice', 'data-state': kept.value ? 'kept' : isPending.value ? 'pending' : 'scheduled', 'aria-label': labels.t('label') }),
    message: () => ({ 'data-deletion': 'message' }),
    keep: () => ({ 'type': 'button', 'data-deletion': 'keep', 'aria-disabled': isPending.value || undefined, 'onClick': keep }),
    error: () => ({ 'role': 'alert', 'data-deletion': 'error' }),
    status: () => ({ 'role': 'status', 'aria-live': 'polite', 'data-deletion': 'status' }),
  })

  return { deletion, kept, visible, message, isPending, error, announcement, keep, labels, bind }
}
