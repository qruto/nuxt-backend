import type { FunctionReference } from 'convex/server'
import { computed, ref, useId } from 'vue'
import { refDebounced } from '@vueuse/core'
import type { AdminBilling } from '../../../../convex/billing/types/lifecycle'
import { formatMoney, formatDate } from '../../../core/utils/format'
import { type BackendLabels, type LabelKey, useLabels, valueLabel } from '../../../core/composables/use-labels'
import { useLiveQuery } from '../../../core/utils/live-query'
import { useBackendNamespace } from '../../../core/utils/namespace'
import { useAuthState } from '../../../core/utils/session-gate'

// The Billing tab's state, headless: `AdminBilling.vue` renders it. The
// billing lifecycle's records an administrator answers for: the save offers
// the cancel flow made and whether each was taken, the EU withdrawals (with
// the refunds that did not go out by themselves, the administrator's to
// send), the cancellations from the cancel page with what is left to do for
// each, and the renewal consent proofs California's automatic renewal law
// asks a seller to keep, all of them or one billing entity's.

/** The billing function the tab reads, `backend/backend.ts` deploys. */
interface BillingAdminRefs {
  getAdminBilling?: FunctionReference<'query', 'public', { entityId?: string }, AdminBilling>
}

type SaveOfferRow = AdminBilling['saveOffers'][number]
type ConsentRow = AdminBilling['consents'][number]
type WithdrawalRow = AdminBilling['withdrawals'][number]
type CancellationRow = AdminBilling['cancellations'][number]

/**
 * The Billing tab, as state.
 *
 * @internal
 */
export function useBillingTab() {
  const api = useBackendNamespace<BillingAdminRefs>('billing', 'AdminBilling')
  const auth = useAuthState()
  const signedOut = computed(() => auth == null || !auth.isAuthenticated.value)
  /** The billing entity to narrow to, as typed: a workspace's id, or an account's with `billTo: 'user'`. */
  const entity = ref('')
  const entityId = refDebounced(computed(() => entity.value.trim()), 300)
  const read = useLiveQuery(api.getAdminBilling, () => (signedOut.value ? 'skip' : (entityId.value ? { entityId: entityId.value } : {})))
  const { t, errorMessage, locale } = useLabels('admin')
  // The cancellation reasons in the cancel flow's own words.
  const reasons = useLabels('cancelFlow')
  const id = useId()

  const date = (at: number) => formatDate(at, { dateStyle: 'medium', timeStyle: 'short' }, locale.value)
  const day = (at: number | string) => formatDate(at, { dateStyle: 'medium', timeZone: 'UTC' }, locale.value)
  /** What an offer gave: a pause of some months, a cheaper plan, or a win-back discount. */
  const offerText = (row: SaveOfferRow) => row.kind === 'pause'
    ? t('billing.offers.pause', { count: row.months ?? 1 })
    : row.kind === 'downgrade'
      ? t('billing.offers.downgrade', { plan: row.plan ?? '' })
      : t('billing.offers.discount', { discount: row.discount ?? '' })
  const reasonText = (reason: string) => valueLabel(reasons, 'cancelFlow', 'reasons', reason)
  /** What is left to do for a withdrawal's refund: an open one is the administrator's to send, `due` where its amount is known. */
  const refundState = ({ refund }: WithdrawalRow): 'manual' | 'due' | 'pending' | 'sent' | 'none' => {
    if (refund && refund.status !== 'open') return refund.status
    return refund?.amount == null ? 'manual' : 'due'
  }
  const refundText = (row: WithdrawalRow) =>
    t(`billing.refunds.${refundState(row)}`, { amount: row.refund?.amount != null ? formatMoney(row.refund.amount, row.refund.currency, locale.value) : '' })
  /** The plan a cancellation was matched to, and when it ends. */
  const matchedText = ({ plan, scheduled, endsAt }: CancellationRow) => {
    if (plan === null) return t('billing.cancellations.unmatched')
    if (!scheduled) return t('billing.cancellations.running', { plan })
    return endsAt === null ? t('billing.cancellations.period', { plan }) : t('billing.cancellations.ends', { plan, date: day(endsAt) })
  }
  /** What is left to do for a cancellation: `open` while the package is still at it. */
  const leftOf = ({ left, scheduled }: CancellationRow) => left ?? (scheduled ? 'none' : 'open')
  /** A consent's price as the checkout showed it: "€9.00 every month". */
  const priceText = (row: ConsentRow) => {
    const interval = ['day', 'week', 'month', 'year'].includes(row.interval) ? row.interval : 'month'
    return t('billing.price', {
      amount: formatMoney(row.amount, row.currency, locale.value),
      every: t(`billing.every.${interval}` as LabelKey<BackendLabels['admin']>, { count: row.intervalCount }),
    })
  }

  return {
    id,
    t,
    errorMessage,
    entity,
    filtered: computed(() => entityId.value !== ''),
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
    data: computed(() => read.data.value ?? null),
    date,
    offerText,
    reasonText,
    refundState,
    refundText,
    askedText: ({ endsOn }: CancellationRow) => (endsOn === null ? t('billing.cancellations.earliest') : day(endsOn)),
    matchedText,
    leftOf,
    priceText,
  }
}
