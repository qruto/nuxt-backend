import { computed, type ComputedRef, inject, type MaybeRefOrGetter, nextTick, ref, type Ref, shallowRef, toValue, useId, watch } from 'vue'
import { ConvexAuthStateKey } from 'nuxt-convex-module/client'
import { toMajorUnits } from '../../../convex/core/money.js'
import { busyAttributes } from '../../core/a11y'
import type { CancellationReason } from '../../../convex/billing/types/base.js'
import { type BillingApi, type SaveOffer, useBilling } from '../composables/use-billing'
import { usePricing } from '../composables/use-pricing'
import { useLabels, type BackendLabels, type LabelOverrides, type UseLabelsReturn } from '../../core/composables/use-labels'
import { formatDate, formatNumber } from '../../core/utils/format'
import { useLiveQuery } from '../../core/utils/live-query'
import { useReaderKey } from '../../core/utils/reader'
import { useBackendNamespace } from '../../core/utils/namespace'
import { type BackendError, failureOf } from '../../core/utils/backend-error'

/**
 * The provider's eight cancellation reasons, in the order `<CancelFlow>`
 * asks them: the ones a save offer most often answers first.
 */
const CANCELLATION_REASONS: readonly CancellationReason[] = ['too_expensive', 'unused', 'missing_features', 'switched_service', 'too_complex', 'low_quality', 'customer_service', 'other']

/**
 * Where `<CancelFlow>` stands: the optional question, the one offer, the
 * confirmation (when no offer can stand, so "Cancel my plan" ends the plan),
 * the end, or the plan kept.
 */
export type CancelFlowStep = 'question' | 'offer' | 'confirm' | 'ended' | 'kept'

/** What `<CancelFlow>` is told by its owner. */
export interface UseCancelFlowOptions {
  /** Copy for this flow, over `appConfig.backend.labels.cancelFlow`. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['cancelFlow']> | undefined>
  /** Which subscription, with `multipleSubscriptions`. */
  subscriptionId?: MaybeRefOrGetter<string | undefined>
  /** The plan ended its way: canceled, with when it ends (epoch ms). */
  onCanceled?: (endsAt: number | null) => void
  /** The person kept the plan: an offer accepted, or the cancellation undone. */
  onKept?: () => void
  /** A step failed: the words the flow shows. */
  onError?: (error: BackendError) => void
}

/** `<CancelFlow>`'s slots: each step, handed the flow. */
export interface CancelFlowSlots {
  /** The optional question: the reasons, the comment and "Continue" (or "Cancel my plan", when no offer can stand). */
  question: (flow: UseCancelFlowReturn) => unknown
  /** The one offer and the button that accepts it. */
  offer: (flow: UseCancelFlowReturn) => unknown
  /** What cancelling ends, the button that confirms it and "Back". */
  confirm: (flow: UseCancelFlowReturn) => unknown
  /** The end: when the plan ends and "Keep my plan", or that it stays. */
  end: (flow: UseCancelFlowReturn) => unknown
}

/** An action of the flow, as `busy` and `action` name it. */
export type CancelFlowAction = 'continue' | 'cancel' | 'accept' | 'keep'

/** `useCancelFlow()`: the cancel flow's state, its actions and what its controls carry. Every part of `<CancelFlow>` receives it. */
export interface UseCancelFlowReturn {
  /** Where the flow stands. */
  step: Ref<CancelFlowStep>
  /** The reason picked, if any: the question is optional. */
  reason: Ref<CancellationReason | undefined>
  /** The person's own words, at most 500 characters. */
  comment: Ref<string>
  /** The offer the server made for the reason, once it made one. */
  offer: Ref<SaveOffer | null>
  /**
   * Whether a save offer can stand for the reason picked (`getCancelFlow`),
   * so the question's button reads "Continue". `false` inside the
   * withdrawal period, on a past-due plan or a trial, after an offer in the
   * last 12 months, with none configured for the reason, or with no reason
   * picked: the button then
   * reads "Cancel my plan", carries `data-intent="cancel"`, and `submit`
   * asks to confirm first. `true` until the read lands, and with a backend
   * that does not export `getCancelFlow`.
   */
  offers: ComputedRef<boolean>
  /** When the plan ends, epoch ms, once it is canceled (`null` when the server did not say). */
  endsAt: Ref<number | null>
  /** `true` while `getCancelFlow` is read. */
  isLoading: ComputedRef<boolean>
  /** `true` once it has been read, at once on a backend without it. */
  isReady: ComputedRef<boolean>
  /** `true` while one of its actions runs. */
  isPending: ComputedRef<boolean>
  /** Which action runs: `continue`, `cancel`, `accept` or `keep`, or `null`. */
  action: ComputedRef<CancelFlowAction | null>
  /** Why the last step failed, or `null`; when no step has, why `getCancelFlow` could not be read (the flow then still offers "Continue"). */
  error: ComputedRef<BackendError | null>
  /** Why the last step failed, in the reader's words, or `null`. */
  errorText: ComputedRef<string | null>
  /** The eight reasons, each with its words. */
  reasons: ComputedRef<Array<{ value: CancellationReason, label: string }>>
  /** The offer's real terms, in the reader's words. */
  offerText: ComputedRef<string>
  /** What the button that accepts the offer says. */
  acceptText: ComputedRef<string>
  /** When the plan ends, in the reader's words. */
  endText: ComputedRef<string>
  /** Answer the question (or skip it): the server answers with an offer, or cancels; with `offers` false, the confirmation first. */
  submit: () => Promise<void>
  /** "Cancel my plan", beside the question and the offer, and the confirmation's own button: cancels at once, past any offer. */
  cancelNow: () => Promise<void>
  /** Back from the confirmation to the question. */
  back: () => void
  /** Accept the offer the server made. */
  accept: () => Promise<void>
  /** Undo the cancellation before the plan ends: "Keep my plan". */
  keep: () => Promise<void>
  /** The flow's labels. */
  labels: UseLabelsReturn<'cancelFlow'>
  /** Ids unique to this flow, by part. */
  id: (part: string) => string
  /** What a button of an action carries: busy while its own action runs, keeping focus (`aria-disabled`). */
  busy: (action: CancelFlowAction) => Record<string, string | undefined>
}

/** A money amount in the reader's words, from the currency's smallest unit. */
function money(amount: number, currency: string, locale: string | undefined): string {
  return formatNumber(toMajorUnits(amount, currency), { style: 'currency', currency: currency.toUpperCase() }, locale)
}

/**
 * The headless cancel flow `<CancelFlow>` renders: one optional question,
 * then at most one offer, then the end, with "Cancel my plan" on every
 * screen. When no offer can stand, the question's button is "Cancel my
 * plan" itself, and a confirmation comes before the plan ends. Every rule
 * that keeps an offer lawful is the server's (`useBilling().cancel`, read
 * ahead by `getCancelFlow`): this only shows what it answered. It drives
 * a form through steps, so its actions never reject: a failed step stays
 * where it is, with the reason in `error`.
 */
export function useCancelFlow(options: UseCancelFlowOptions = {}): UseCancelFlowReturn {
  const billing = useBilling()
  const api = useBackendNamespace<BillingApi>('billing', 'CancelFlow')
  const auth = inject(ConvexAuthStateKey, null)
  const signedOut = computed(() => auth != null && !auth.isAuthenticated.value)
  const read = api.getCancelFlow ? useLiveQuery(api.getCancelFlow, () => (signedOut.value ? 'skip' as const : { subscriptionId: toValue(options.subscriptionId) })) : null
  const labels = useLabels('cancelFlow', () => toValue(options.labels))
  const { t, locale } = labels
  const base = useId()
  const step = ref<CancelFlowStep>('question')
  const reason = ref<CancellationReason>()
  const comment = ref('')
  const offer = ref<SaveOffer | null>(null)
  const endsAt = ref<number | null>(null)
  const running = ref<CancelFlowAction | null>(null)
  // The thrown value, kept so its words come from the labels with the flow's fallback.
  const failure = shallowRef<unknown>(null)

  const date = (value: number | null) => value === null ? '' : formatDate(value, { dateStyle: 'long' }, locale.value)
  // The plan an offer names, as the catalog names it: read in the browser, once an offer names one.
  const pricing = usePricing({ server: false, enabled: () => offer.value !== null && 'plan' in offer.value && offer.value.plan != null })
  const settings = useLabels('settings')
  const planName = (key: string | null) => (key ? pricing.plans.value?.find(plan => plan.key === key)?.name : undefined) ?? key ?? settings.t('unknownPlan')

  // The flow is about one plan: another workspace's, or another subscription, starts it again.
  let asked = 0
  watch([useReaderKey(), () => toValue(options.subscriptionId)], () => {
    asked++
    step.value = 'question'
    reason.value = undefined
    comment.value = ''
    offer.value = null
    endsAt.value = null
    failure.value = null
  }, { flush: 'sync' })

  /** Run one action of the flow: one at a time, its failure in `error`. `work` answers what to show, for the plan it was asked for. */
  const run = async (action: CancelFlowAction, work: () => Promise<() => void | Promise<void>>) => {
    if (running.value) return
    running.value = action
    failure.value = null
    const plan = asked
    try {
      const show = await work()
      if (plan === asked) await show()
    }
    catch (thrown) {
      if (plan === asked) failure.value = thrown
      options.onError?.(failureOf(thrown))
    }
    finally {
      running.value = null
    }
  }

  /** Cancel, or hear the offer; `offer: false` past it. */
  const send = async (past: boolean) => {
    const outcome = await billing.cancel({
      subscriptionId: toValue(options.subscriptionId),
      reason: reason.value,
      comment: comment.value.trim() || undefined,
      ...(past ? { offer: false as const } : {}),
    })
    return async () => {
      if ('offer' in outcome) {
        offer.value = outcome.offer
        step.value = 'offer'
        return
      }
      endsAt.value = outcome.endsAt
      step.value = 'ended'
      await nextTick()
      options.onCanceled?.(outcome.endsAt)
    }
  }
  const kept = () => {
    step.value = 'kept'
    options.onKept?.()
  }

  // Unknown (loading, failed, or a backend without the read) keeps "Continue": the server still decides.
  const offers = computed(() => {
    const state = read?.data.value
    if (!state || read?.error.value) return true
    return reason.value === undefined ? false : state.reasons.includes(reason.value)
  })

  /** What a fixed discount takes off, in the currency the plan is billed in; else the one currency it has. */
  const amountOff = (amounts: Record<string, number>) => {
    const id = toValue(options.subscriptionId)
    const held = id === undefined ? billing.subscription.value : billing.subscriptions.value?.find(entry => entry.id === id) ?? billing.subscription.value
    const billed = held?.currency?.toLowerCase()
    const currency = billed !== undefined && billed in amounts ? billed : Object.keys(amounts)[0]
    return currency ? money(amounts[currency]!, currency, locale.value) : ''
  }

  const offerText = computed(() => {
    const current = offer.value
    if (!current) return ''
    if (current.kind === 'pause') return t('offerPause', { plan: planName(current.plan), count: current.months, date: date(current.resumesAt) })
    if (current.kind === 'downgrade') return t('offerDowngrade', { plan: planName(current.plan), date: date(current.appliesAt) })
    const off = current.percentOff !== undefined ? `${current.percentOff}%` : amountOff(current.amountOff ?? {})
    if (current.duration === 'repeating') return t('offerDiscountRepeating', { off, count: current.months ?? 1 })
    return t(current.duration === 'once' ? 'offerDiscountOnce' : 'offerDiscountForever', { off })
  })

  const acceptText = computed(() => {
    const current = offer.value
    if (current?.kind === 'pause') return t('acceptPause')
    if (current?.kind === 'downgrade') return t('acceptDowngrade', { plan: planName(current.plan) })
    return t('acceptDiscount')
  })

  return {
    step,
    reason,
    comment,
    offer,
    offers,
    endsAt,
    isLoading: computed(() => read?.isLoading.value ?? false),
    isReady: computed(() => read?.isReady.value ?? true),
    isPending: computed(() => running.value !== null),
    action: computed(() => running.value),
    error: computed(() => (failure.value !== null ? failureOf(failure.value) : read?.error.value ?? null)),
    errorText: computed(() => (failure.value === null ? null : labels.errorMessage(failure.value, t('failed')))),
    reasons: computed(() => CANCELLATION_REASONS.map(value => ({ value, label: t(`reasons.${value}`) }))),
    offerText,
    acceptText,
    endText: computed(() => endsAt.value === null ? t('endsPeriod') : t('endsOn', { date: date(endsAt.value) })),
    submit: async () => {
      if (offers.value) return run('continue', () => send(false))
      if (running.value) return
      failure.value = null
      step.value = 'confirm'
    },
    cancelNow: () => run('cancel', () => send(true)),
    back: () => {
      if (running.value) return
      failure.value = null
      step.value = 'question'
    },
    accept: () => run('accept', async () => {
      await billing.acceptOffer(offer.value!)
      return kept
    }),
    keep: () => run('keep', async () => {
      await billing.uncancel({ subscriptionId: toValue(options.subscriptionId) })
      return kept
    }),
    labels,
    id: part => `${base}-${part}`,
    busy: action => busyAttributes(running.value === action),
  }
}
