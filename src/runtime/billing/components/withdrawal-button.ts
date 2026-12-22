import { computed, type ComputedRef, type MaybeRefOrGetter, ref, type Ref, shallowRef, toValue, useId } from 'vue'
import { busyAttributes } from '../../core/a11y'
import { formatDate } from '../../core/utils/format'
import type { Withdrawal } from '../composables/use-billing'
import { usePricing } from '../composables/use-pricing'
import { useLabels, type BackendLabels, type LabelOverrides, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useWithdrawal } from '../composables/use-withdrawal'
import { type BackendError, failureOf } from '../../core/utils/backend-error'

export interface UseWithdrawalButtonOptions {
  /** Copy, over `appConfig.backend.labels.withdrawal` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['withdrawal']> | undefined>
  /** Called once the withdrawal was received, with when (epoch ms). */
  onWithdrawn?: (at: number) => void
  /** Called when the withdrawal failed. */
  onError?: (error: BackendError) => void
}

/** `useWithdrawalButton()`: the EU withdrawal button's state, its actions and what its controls carry. */
export interface UseWithdrawalButtonReturn {
  /** The purchase inside its withdrawal period, for a billing manager; `null` without one, `undefined` while it loads. */
  period: ComputedRef<Withdrawal | null | undefined>
  /** Whether the confirm step is open. */
  confirming: Ref<boolean>
  /** `true` while the period is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has been read. */
  isReady: ComputedRef<boolean>
  /** `true` while the withdrawal is on its way. */
  isPending: ComputedRef<boolean>
  /** When the withdrawal was received, epoch ms, once it was. */
  withdrawnAt: Ref<number | null>
  /** Why the withdrawal failed, or `null`; when it has not, why the period could not be read. */
  error: ComputedRef<BackendError | null>
  /** Why the withdrawal failed, in the reader's words, or `null`. */
  errorText: ComputedRef<string | null>
  /** The plan's name, the period's end and the receipt's time, in the reader's words. */
  text: ComputedRef<{ plan: string, until: string, at: string }>
  /** Open the confirm step: "Withdraw from contract here". */
  open: () => void
  /** Close it again. */
  back: () => void
  /** "Confirm withdrawal". */
  confirm: () => Promise<void>
  labels: UseLabelsReturn<'withdrawal'>
  /** Ids unique to this button, by part. */
  id: (part: string) => string
  /** What the confirm button carries: busy, keeping focus. */
  busy: () => Record<string, string | undefined>
}

/**
 * The headless EU withdrawal button `<WithdrawalButton>` renders, over
 * `useWithdrawal()`:
 * shown for a purchase inside its withdrawal period, to a billing manager, while
 * `billing.lifecycle.withdrawal` is on. A confirm step,
 * then the server ends the plan and emails the receipt. A step machine:
 * `confirm` never rejects, and a failed withdrawal stays on the confirm
 * step with the reason in `error`.
 */
export function useWithdrawalButton(options: UseWithdrawalButtonOptions = {}): UseWithdrawalButtonReturn {
  const withdrawal = useWithdrawal()
  const labels = useLabels('withdrawal', () => toValue(options.labels))
  const { t, locale } = labels
  const base = useId()
  const confirming = ref(false)
  // The thrown value, kept so its words come from the labels with the button's fallback.
  const failure = shallowRef<unknown>(null)
  const period = withdrawal.period
  // The plan's name, as the catalog has it: read in the browser, only while a withdrawal is open.
  const pricing = usePricing({ server: false, enabled: () => period.value?.plan != null })

  // In the app's language, else English, as the labels around it: never the visitor's runtime default.
  const received = (at: number) => formatDate(at, { dateStyle: 'long', timeStyle: 'short' }, locale.value)

  return {
    period,
    confirming,
    isLoading: withdrawal.isLoading,
    isReady: withdrawal.isReady,
    isPending: withdrawal.isPending,
    withdrawnAt: withdrawal.withdrawnAt,
    error: computed(() => (failure.value !== null ? failureOf(failure.value) : withdrawal.error.value)),
    errorText: computed(() => (failure.value === null ? null : labels.errorMessage(failure.value, t('failed')))),
    text: computed(() => ({
      plan: (period.value?.plan ? pricing.plans.value?.find(plan => plan.key === period.value!.plan)?.name : undefined) ?? period.value?.plan ?? '',
      // The last whole day of the period, which ends where the day ends last (UTC-12): the date to act by, wherever the reader is.
      until: period.value ? formatDate(period.value.endsAt - 1, { dateStyle: 'long', timeZone: 'Etc/GMT+12' }, locale.value) : '',
      at: withdrawal.withdrawnAt.value === null ? '' : received(withdrawal.withdrawnAt.value),
    })),
    open: () => {
      failure.value = null
      confirming.value = true
    },
    back: () => {
      if (!withdrawal.isPending.value) confirming.value = false
    },
    confirm: async () => {
      if (withdrawal.isPending.value) return
      failure.value = null
      try {
        const at = await withdrawal.withdraw()
        confirming.value = false
        options.onWithdrawn?.(at)
      }
      catch (thrown) {
        failure.value = thrown
        options.onError?.(failureOf(thrown))
      }
    },
    labels,
    id: part => `${base}-${part}`,
    busy: () => busyAttributes(withdrawal.isPending.value),
  }
}
