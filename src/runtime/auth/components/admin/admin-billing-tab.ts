import type { FunctionReference } from 'convex/server'
import { computed, inject, ref, useId } from 'vue'
import { refDebounced } from '@vueuse/core'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import type { AdminBilling } from '../../../../convex/billing/types/lifecycle'
import { formatMoney, formatDate } from '../../../core/utils/format'
import { type BackendLabels, type LabelKey, useLabels, valueLabel } from '../../../core/composables/use-labels'
import { useLiveQuery } from '../../../core/utils/live-query'
import { useBackendNamespace } from '../../../core/utils/namespace'

// The Billing tab's state, headless: `AdminBilling.vue` renders it. The
// billing lifecycle's records an administrator answers for: the save offers
// the cancel flow made and whether each was taken, the EU withdrawals (a
// plan's refund is the administrator's to send, a credit pack's where it did
// not go out by itself), and the renewal consent proofs
// California's automatic renewal law asks a seller to keep, all of them or
// one billing entity's.

/** The billing function the tab reads, `backend/backend.ts` deploys. */
interface BillingAdminRefs {
  getAdminBilling?: FunctionReference<'query', 'public', { entityId?: string }, AdminBilling>
}

type SaveOfferRow = AdminBilling['saveOffers'][number]
type ConsentRow = AdminBilling['consents'][number]
type WithdrawalRow = AdminBilling['withdrawals'][number]

/**
 * The Billing tab, as state.
 *
 * @internal
 */
export function useBillingTab() {
  const api = useBackendNamespace<BillingAdminRefs>('billing', 'AdminBilling')
  const auth = inject(ConvexAuthStateKey, null)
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
  /** What an offer gave: a pause of some months, a cheaper plan, or a win-back discount. */
  const offerText = (row: SaveOfferRow) => row.kind === 'pause'
    ? t('billing.offers.pause', { count: row.months ?? 1 })
    : row.kind === 'downgrade'
      ? t('billing.offers.downgrade', { plan: row.plan ?? '' })
      : t('billing.offers.discount', { discount: row.discount ?? '' })
  const reasonText = (reason: string) => valueLabel(reasons, 'cancelFlow', 'reasons', reason)
  /** What is left to do for a withdrawal's refund: a plan's is the administrator's to say, with a proposal where its credits make one, and so is a pack's without an amount. */
  const refundState = ({ refund, subscriptionId }: WithdrawalRow): 'manual' | 'proposed' | 'due' | 'sent' | 'none' => {
    if (refund?.sent) return refund.due === 0 && subscriptionId === null ? 'none' : 'sent'
    if (refund?.due == null) return 'manual'
    return subscriptionId === null ? 'due' : 'proposed'
  }
  const refundText = (row: WithdrawalRow) =>
    t(`billing.refunds.${refundState(row)}`, { amount: row.refund?.due != null ? formatMoney(row.refund.due, row.refund.currency, locale.value) : '' })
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
    priceText,
  }
}
