import { useIntervalFn, useNow } from '@vueuse/core'
import { computed, inject, ref, watch, type ComputedRef, type Ref } from 'vue'
import { ConvexAuthStateKey, useAction } from 'nuxt-convex-module/client'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { useLiveQuery } from '../../core/utils/live-query'
import { useReaderKey } from '../../core/utils/reader'
import { combineState } from '../../core/utils/state'
import { useBackendNamespace } from '../../core/utils/namespace'
import { notConfigured } from './billing-provider'
import type { BillingApi, Withdrawal } from './use-billing'

/** Options for {@link useWithdrawal}. */
export interface UseWithdrawalOptions {
  /** Override the injected `api.backend`. */
  api?: BillingApi
}

/** What {@link useWithdrawal} returns. */
export interface UseWithdrawalReturn {
  /**
   * The purchases inside their withdrawal period, newest first, for a
   * billing manager: a plan (`kind: 'plan'`) or a credit pack (`kind:
   * 'pack'`, with the credits left and what goes back for them). Empty
   * without one (none open, signed out, a member who manages no billing, or
   * `billing.lifecycle.withdrawal` off), `undefined` while they load. Each
   * leaves by itself when its period ends.
   */
  periods: ComputedRef<Withdrawal[] | undefined>
  /** The newest of `periods`: `null` without one, `undefined` while they load. */
  period: ComputedRef<Withdrawal | null | undefined>
  /** `true` while a period is open: what shows a withdrawal section of your own. */
  isOpen: ComputedRef<boolean>
  /** When the newest purchase's period ends, `null` without one. */
  endsAt: ComputedRef<Date | null>
  /** `true` until the period is known (`false` when signed out, and once the read failed). */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while the withdrawal is on its way. */
  isPending: ComputedRef<boolean>
  /** Why the withdrawal failed, else why the period could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** When the withdrawal was received (epoch ms), once `withdraw` went through; `null` before. */
  withdrawnAt: Ref<number | null>
  /**
   * Withdraw from a purchase of `periods`, the newest unless you name
   * another. The server ends a plan at once, and its refund is an
   * administrator's; it takes a pack's unused credits back and refunds them
   * itself, or leaves the refund to an administrator where the provider
   * refunds no part of an order. Either way it emails the receipt with the date and time.
   * Resolves with when it was received (epoch ms), rejects on failure, which
   * `error` also holds.
   */
  withdraw: (purchase?: Withdrawal) => Promise<number>
}

/**
 * Whether a purchase can still be withdrawn from under EU law, until when,
 * and the withdrawal itself. It covers the signed-in billing manager's
 * purchase, inside the withdrawal period of the Consumer Rights Directive's
 * Art. 9 (the 14 days after the purchase day). `<WithdrawalButton>`, the
 * function its Art. 11a asks for, is built on it, and a section of your own
 * can be too. It reads `getWithdrawal`, live, and runs `withdraw`. The read
 * never throws, and the action rejects.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const withdrawal = useWithdrawal()
 * // The app's language, not the visitor's, so the server's HTML and the browser's agree.
 * const { locale } = useLabels('withdrawal')
 * // The last whole day: the period ends where that day ends last, at UTC-12.
 * const day = (date: Date) => new Intl.DateTimeFormat(locale.value ?? 'en', { dateStyle: 'long', timeZone: 'Etc/GMT+12' }).format(date.getTime() - 1)
 * </script>
 * <template>
 *   <section v-if="withdrawal.isOpen.value">
 *     <h2>Changed your mind?</h2>
 *     <p>You can withdraw until {{ withdrawal.endsAt.value && day(withdrawal.endsAt.value) }}.</p>
 *     <WithdrawalButton />
 *   </section>
 * </template>
 * ```
 */
export function useWithdrawal(options: UseWithdrawalOptions = {}): UseWithdrawalReturn {
  const billing = useBackendNamespace<BillingApi>('billing', 'useWithdrawal', options.api)
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth != null && !auth.isAuthenticated.value)
  const read = useLiveQuery(billing.getWithdrawal, () => (signedOut.value ? 'skip' as const : {}))
  const runWithdraw = billing.withdraw ? useAction(billing.withdraw) : null
  const actions = useActions({ signedOut: () => signedOut.value })
  const { isPending, run } = actions
  const withdrawnAt = ref<number | null>(null)
  // What was withdrawn from here, by id: out of the list at once, before the read says so.
  const withdrawn = ref<string[]>([])
  // The receipt is one workspace's: another's section never shows it.
  const reader = useReaderKey()
  watch(reader, () => (withdrawnAt.value = null), { flush: 'sync' })
  // The read can't watch the clock, so this does: a period is open until its end.
  const now = useNow({ scheduler: tick => useIntervalFn(tick, 60_000) })
  const periods = computed<Withdrawal[] | undefined>(() => {
    if (!billing.getWithdrawal || read.error.value) return []
    if (signedOut.value) return auth?.isLoading.value ? undefined : []
    if (read.data.value === undefined) return undefined
    return (read.data.value?.periods ?? []).filter(purchase => purchase.endsAt > now.value.getTime() && !withdrawn.value.includes(purchase.kind === 'pack' ? purchase.orderId : purchase.subscriptionId))
  })
  const period = computed(() => periods.value && (periods.value[0] ?? null))

  const state = combineState({ reads: [read], actions: actions, ...(auth ? { session: auth } : {}) })
  return {
    periods,
    period,
    isOpen: computed(() => period.value != null),
    endsAt: computed(() => (period.value ? new Date(period.value.endsAt) : null)),
    isLoading: state.isLoading,
    isReady: state.isReady,
    isPending,
    error: state.error,
    withdrawnAt,
    withdraw: (purchase = period.value ?? undefined) => run(async () => {
      if (!runWithdraw) notConfigured('withdraw')
      const asked = reader.value
      const { withdrawnAt: at } = await runWithdraw(purchase?.kind === 'pack' ? { orderId: purchase.orderId } : { subscriptionId: purchase?.subscriptionId })
      if (asked === reader.value) withdrawnAt.value = at
      if (purchase) withdrawn.value = [...withdrawn.value, purchase.kind === 'pack' ? purchase.orderId : purchase.subscriptionId]
      return at
    }),
  }
}
