import { computed, type ComputedRef, type MaybeRefOrGetter, ref, type Ref, shallowRef, toValue, useId, watch, type WritableComputedRef } from 'vue'
import { busyAttributes } from '../../core/a11y'
import { formatDate, formatMoney } from '../../core/utils/format'
import type { Withdrawal } from '../composables/use-billing'
import { usePricing } from '../composables/use-pricing'
import { useLabels, type BackendLabels, type LabelOverrides, type UseLabelsReturn } from '../../core/composables/use-labels'
import { useWithdrawal } from '../composables/use-withdrawal'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { useReaderKey } from '../../core/utils/reader'

export interface UseWithdrawalButtonOptions {
  /** Copy, over `appConfig.backend.labels.withdrawal` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['withdrawal']> | undefined>
  /** Called once the withdrawal was received, with when (epoch ms). */
  onWithdrawn?: (at: number) => void
  /** Called when the withdrawal failed. */
  onError?: (error: BackendError) => void
}

/** A purchase to choose in the confirm step, in the reader's words. */
export interface WithdrawalChoice {
  /** The subscription's or the order's id: the value of `chosen`. */
  id: string
  /** The name of the plan or the pack, and the last day of its period. */
  text: string
}

/** `useWithdrawalButton()`: the EU withdrawal button's state, its actions and what its controls carry. */
export interface UseWithdrawalButtonReturn {
  /** The purchase to withdraw from, inside its withdrawal period, for a billing manager: the chosen one, else the newest. `null` without one, `undefined` while it loads. */
  period: ComputedRef<Withdrawal | null | undefined>
  /** Every purchase inside its period, to choose from in the confirm step when there is more than one. */
  choices: ComputedRef<WithdrawalChoice[]>
  /** The id of the chosen purchase: what a radio group binds. */
  chosen: WritableComputedRef<string>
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
  /** The name of the plan or the pack, the period's end, what confirming does and the receipt's time, in the reader's words. */
  text: ComputedRef<{ plan: string, until: string, confirm: string, at: string }>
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

const idOf = (purchase: Withdrawal) => purchase.kind === 'pack' ? purchase.orderId : purchase.subscriptionId

/**
 * `<WithdrawalButton>` without its markup, over `useWithdrawal()`. It shows
 * for a purchase inside its withdrawal period, to a billing manager, while
 * `billing.lifecycle.withdrawal` is on. In a confirm step, a person with
 * several such purchases chooses one. The server then ends the plan, or
 * takes the pack's unused credits back, and emails the receipt.
 *
 * It works in steps: `confirm` never rejects, and a failed withdrawal stays
 * on the confirm step with the reason in `error`.
 */
export function useWithdrawalButton(options: UseWithdrawalButtonOptions = {}): UseWithdrawalButtonReturn {
  const withdrawal = useWithdrawal()
  const labels = useLabels('withdrawal', () => toValue(options.labels))
  const { t, locale } = labels
  // What the settings call a plan the catalog no longer names.
  const settings = useLabels('settings')
  const base = useId()
  const confirming = ref(false)
  // The thrown value, kept so its words come from the labels with the button's fallback.
  const failure = shallowRef<unknown>(null)
  const picked = ref<string | null>(null)
  // What is being withdrawn from right now: it stays on screen, whatever the read says meanwhile.
  const submitted = shallowRef<Withdrawal | null>(null)
  const period = computed(() => submitted.value ?? withdrawal.periods.value?.find(purchase => idOf(purchase) === picked.value) ?? withdrawal.period.value)
  /** Close the confirm step once the purchase it names is gone (its period ended, or it was withdrawn from elsewhere): confirming must never reach another one. */
  const closeIfGone = () => {
    if (!confirming.value || withdrawal.isPending.value || withdrawal.periods.value?.some(purchase => idOf(purchase) === picked.value)) return
    confirming.value = false
    picked.value = null
  }
  watch(withdrawal.periods, closeIfGone, { flush: 'sync' })
  // Another workspace's purchases: nothing begun on the last one's goes on.
  watch(useReaderKey(), () => {
    confirming.value = false
    picked.value = null
    failure.value = null
  }, { flush: 'sync' })
  // The names of plans and packs, as the catalog has them: read in the browser, only while a withdrawal is open.
  const pricing = usePricing({ server: false, enabled: () => withdrawal.isOpen.value })
  const nameOf = (purchase: Withdrawal) => {
    const [key, sold] = purchase.kind === 'pack' ? [purchase.pack, pricing.packs.value] : [purchase.plan, pricing.plans.value]
    return sold?.find(product => product.key === key)?.name ?? key ?? (purchase.kind === 'pack' ? purchase.orderId : settings.t('unknownPlan'))
  }

  // In the app's language, else English, as the labels around it: never the visitor's runtime default.
  const received = (at: number) => formatDate(at, { dateStyle: 'long', timeStyle: 'short' }, locale.value)
  // The last whole day of the period, which ends where the day ends last (UTC-12): the date to act by, wherever the reader is.
  const lastDay = ({ endsAt }: Withdrawal) => formatDate(endsAt - 1, { dateStyle: 'long', timeZone: 'Etc/GMT+12' }, locale.value)
  /** What confirming does: a plan ends, and so does what a pack sold for good; a credit pack's unused credits go; and so much comes back. */
  const confirmText = (purchase: Withdrawal) => {
    if (purchase.kind === 'plan') return t('confirmText')
    if (purchase.refund === null) return t(purchase.lifetime ? 'confirmLifetimeOpen' : 'confirmPackOpen')
    const amount = formatMoney(purchase.refund, purchase.currency, locale.value)
    return purchase.lifetime ? t('confirmLifetime', { amount }) : t('confirmPack', { ...purchase.credits, amount })
  }

  return {
    period,
    choices: computed(() => (withdrawal.periods.value ?? []).map(purchase => ({ id: idOf(purchase), text: t('choice', { plan: nameOf(purchase), date: lastDay(purchase) }) }))),
    chosen: computed({
      get: () => (period.value ? idOf(period.value) : ''),
      set: (id) => {
        // What is being withdrawn from stays what the person sees.
        if (!withdrawal.isPending.value) picked.value = id
      },
    }),
    confirming,
    isLoading: withdrawal.isLoading,
    isReady: withdrawal.isReady,
    isPending: withdrawal.isPending,
    withdrawnAt: withdrawal.withdrawnAt,
    error: computed(() => (failure.value !== null ? failureOf(failure.value) : withdrawal.error.value)),
    errorText: computed(() => (failure.value === null ? null : labels.errorMessage(failure.value, t('failed')))),
    text: computed(() => ({
      plan: period.value ? nameOf(period.value) : '',
      until: period.value ? lastDay(period.value) : '',
      confirm: period.value ? confirmText(period.value) : '',
      at: withdrawal.withdrawnAt.value === null ? '' : received(withdrawal.withdrawnAt.value),
    })),
    open: () => {
      if (!period.value) return
      failure.value = null
      picked.value = idOf(period.value)
      confirming.value = true
    },
    back: () => {
      if (!withdrawal.isPending.value) confirming.value = false
    },
    confirm: async () => {
      if (withdrawal.isPending.value) return
      failure.value = null
      submitted.value = period.value ?? null
      try {
        const at = await withdrawal.withdraw(submitted.value ?? undefined)
        submitted.value = null
        confirming.value = false
        options.onWithdrawn?.(at)
      }
      catch (thrown) {
        failure.value = thrown
        submitted.value = null
        closeIfGone()
        options.onError?.(failureOf(thrown))
      }
    },
    labels,
    id: part => `${base}-${part}`,
    busy: () => busyAttributes(withdrawal.isPending.value),
  }
}
