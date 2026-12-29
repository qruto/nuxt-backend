import { computed, type ComputedRef, type MaybeRefOrGetter, readonly, ref, type Ref, shallowRef, toValue } from 'vue'
import { type BackendLabels, type LabelOverrides, useLabels, type UseLabelsReturn } from '../../core/composables/use-labels'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import type { AccountDataSection } from '../components/account/account-data'
import { type AccountDeletion, type AccountExport, useAccount, type UseAccountReturn } from './use-account'
import { useReauthentication } from './use-reauthentication'

export type { AccountDataSection } from '../components/account/account-data'

export interface UseAccountDataOptions {
  /** Copy, over `appConfig.backend.labels.account` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['account']> | undefined>
}

export interface UseAccountDataReturn {
  /** The account itself: its export and its deletion, as `useAccount` reads them. */
  account: UseAccountReturn
  /** The newest export whose link still works, `null` when there is none, `undefined` while it is read. */
  latestExport: ComputedRef<AccountExport | null | undefined>
  /** The deletion waiting out its grace period, `null` when none is, `undefined` while it is read. */
  deletion: ComputedRef<AccountDeletion | null | undefined>
  /** What the person typed to confirm a deletion: the account's address. */
  typed: Ref<string>
  /** Whether `typed` is the account's address, so the deletion may go. */
  isConfirmed: ComputedRef<boolean>
  /** The deletion was asked for with the wrong address. */
  isMismatched: Readonly<Ref<boolean>>
  /** `true` while the account is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once the account has been read. */
  isReady: ComputedRef<boolean>
  /** Whether an action runs. */
  isPending: ComputedRef<boolean>
  /** Which action runs (`export`, `delete`), or `null`. */
  pendingAction: Readonly<Ref<AccountDataSection | null>>
  /** Why the last action failed, else why the account could not be read, or `null`. */
  error: ComputedRef<BackendError | null>
  /** `error` as a sentence in the reader's language, or `null`. */
  errorText: ComputedRef<string | null>
  /** What the last action did, in words: the export is ready, the deletion is scheduled, the account is kept. */
  status: Readonly<Ref<string>>
  /** Make an export. Resolves with it, or with `undefined` while another action runs; rejects when it fails. */
  exportData: () => Promise<AccountExport | undefined>
  /** Schedule the deletion, once `typed` matches, after a recent sign-in. Resolves `false` without a match or while another action runs; rejects when it fails. */
  deleteAccount: () => Promise<boolean>
  /** Keep the account: cancel the scheduled deletion. Resolves `false` while another action runs; rejects when it fails. */
  keepAccount: () => Promise<boolean>
  /** The component's words. */
  labels: UseLabelsReturn<'account'>
}

/**
 * `<AccountData>` without its markup: the account's export and its
 * deletion, with the typed confirmation, one action at a time, and what
 * each did in words. The deletion asks for a recent sign-in through
 * `<ReauthenticateDialog>`, which `<AppShell>` brings. Without either on the
 * page, it rejects at once with `reauthentication_required`.
 *
 * @example
 * ```ts
 * import { useAccountData } from '#backend/headless'
 *
 * const { typed, isConfirmed, deleteAccount } = useAccountData()
 * ```
 */
export function useAccountData(options: UseAccountDataOptions = {}): UseAccountDataReturn {
  const account = useAccount()
  const { withReauthentication } = useReauthentication()
  const labels = useLabels('account', () => toValue(options.labels))
  const typed = ref('')
  const pending = ref<AccountDataSection | null>(null)
  const failure = shallowRef<BackendError | null>(null)
  const status = ref('')
  const mismatched = ref(false)
  const error = computed(() => failure.value ?? account.error.value)
  const isConfirmed = computed(() => account.confirmation.value !== '' && typed.value.trim().toLowerCase() === account.confirmation.value.toLowerCase())

  /** Run one action, once: `undefined` while another runs; its failure kept in `error`, and thrown. */
  async function act<T>(section: AccountDataSection, action: () => Promise<T>): Promise<T | undefined> {
    if (pending.value) return undefined
    pending.value = section
    failure.value = null
    status.value = ''
    try {
      return await action()
    }
    catch (error) {
      failure.value = failureOf(error)
      throw error
    }
    finally {
      pending.value = null
    }
  }

  const exportData = () => act('export', async () => {
    const made = await account.exportData()
    status.value = labels.t('exportReady')
    return made
  })
  async function deleteAccount(): Promise<boolean> {
    mismatched.value = !isConfirmed.value
    if (mismatched.value) return false
    const done = await act('delete', async () => {
      await withReauthentication(() => account.deleteAccount(typed.value.trim()))
      typed.value = ''
      status.value = labels.t('scheduled')
      return true
    })
    return done === true
  }
  async function keepAccount(): Promise<boolean> {
    const done = await act('delete', async () => {
      const canceled = await account.cancelDeletion()
      status.value = labels.t(canceled ? 'kept' : 'nothingToCancel')
      return canceled
    })
    return done === true
  }

  return {
    account,
    latestExport: account.latestExport,
    deletion: account.deletion,
    typed,
    isConfirmed,
    isMismatched: readonly(mismatched),
    isLoading: account.isLoading,
    isReady: account.isReady,
    isPending: computed(() => pending.value !== null),
    pendingAction: readonly(pending),
    error,
    errorText: computed(() => (error.value ? labels.errorMessage(error.value) : null)),
    status: readonly(status),
    exportData,
    deleteAccount,
    keepAccount,
    labels,
  }
}
