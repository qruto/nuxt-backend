import { until } from '@vueuse/core'
import { computed, nextTick, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { addMonths } from '../../../convex/billing/catalog.js'
import type { EntitlementBenefit } from '../../../convex/billing/types/records.js'
import { useActions } from '../../core/utils/actions'
import type { BackendError } from '../../core/utils/backend-error'
import { formatDate, toDate } from '../../core/utils/format'
import { returnFocus } from '../../core/utils/focus-return'
import { useReaderKey } from '../../core/utils/reader'
import type { LabelGroupOverrides, UseLabelsReturn } from '../../core/composables/use-labels'
import type { CancellationReason } from '../../../convex/billing/types/base.js'
import { useBilling, type CheckoutOptions, type UseBillingReturn } from '../composables/use-billing'
import type { UseFeaturesReturn } from '../composables/use-features'
import type { PricingInterval } from '../composables/use-pricing'
import { type CancelConfirm, createCancelConfirm } from '../utils/cancel-confirm'
import { createPlanChangeConfirm, samePrice, type PlanChangeConfirm, type PlanChangeTarget } from '../utils/plan-change-confirm'
import { usePlanSwitch, type PlanSwitch } from '../utils/plan-switch'
import { shownSubscription } from '../utils/shown-subscription'

export type { PlanChangeTarget } from '../utils/plan-change-confirm'
export type { PlanSwitch } from '../utils/plan-switch'

/**
 * The states a running plan can be in, in the order they are tried: the
 * first that holds is the one shown. A plan pass gifted until its end date,
 * a plan held for good, a failed payment, a pause, a cancellation set for the period's end, a
 * pause or a plan change scheduled for it, a trial, else active. The Subscriptions
 * page lists them in this order (test/docs pins it).
 */
export const PLAN_STATES = ['gifted', 'owned', 'past_due', 'paused', 'canceling', 'pausing', 'changing', 'trialing', 'active'] as const

/** The state a running plan is in: the first of {@link PLAN_STATES} that holds. */
export type PlanState = typeof PLAN_STATES[number]

/**
 * The state the billing section shows: `'loading'` until the plan is known,
 * `'error'` when it could not be read (never a plan it might not be),
 * `'free'` on the free plan or none (an app without the `billing` key has
 * none), else the running plan's {@link PlanState}.
 */
export type WorkspaceBillingState = 'loading' | 'error' | 'free' | PlanState

/** The lengths of a pause the section offers, in months from the period's end. */
const PAUSE_MONTHS = [1, 2, 3] as const

/** How long a switch made at once waits for the new plan to read back: past it, the provider has yet to charge for it. */
const SWITCH_READS_BACK_MS = 2000

/**
 * One thing a billing manager can do with the plan, as the billing section
 * offers it: keep a gifted plan by checking it out, open the portal (to
 * update the payment method first when one failed), resume a pause (or take
 * back one that has not started), keep a
 * plan set to end, cancel a scheduled change, switch the plan or its
 * billing period, pause it, cancel it.
 */
export type WorkspaceBillingAction = 'keep-gifted' | 'portal' | 'resume' | 'uncancel' | 'cancel-change' | 'change-plan' | 'pause' | 'cancel'

/** Options for {@link useWorkspaceBilling}. */
export interface UseWorkspaceBillingOptions {
  /** Copy for the switch's confirmation (`change`), over `appConfig.backend.labels.pricing` and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'pricing'> | undefined>
  /** While this is `false` no pricing is read for a switch, and none is offered (default `true`). */
  enabled?: MaybeRefOrGetter<boolean>
}

/** What {@link useWorkspaceBilling} returns. */
export interface UseWorkspaceBillingReturn {
  /** The state the section shows (see {@link WorkspaceBillingState}). */
  state: ComputedRef<WorkspaceBillingState>
  /** `true` until the plan is known, unless its read failed, and while a return from checkout is being finished (`useBilling().isFinishingCheckout`): mark the section busy. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** `true` while a pause or a gifted plan's checkout is on its way. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the plan could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /**
   * What the state calls for, in the order the section offers it: on a
   * failed payment the portal first, then the plan's ways back (resume,
   * keep, cancel the scheduled change), the portal, then a switch, a pause
   * and a cancellation where each is open. A gifted plan's one offer is to
   * keep it, and one held for good offers the portal alone. Empty for anyone who does not manage the billing
   * (`useBilling().canManage`), on the free plan, while loading and after a
   * failed read.
   */
  actions: ComputedRef<WorkspaceBillingAction[]>
  /** Whether a switch is offered: a running plan, not gifted, held for good, set to end, paused or already changing, with a price to switch to (`change.targets`). */
  switchable: ComputedRef<boolean>
  /**
   * Whether a pause is offered: a running plan, not gifted, held for good, set to end,
   * paused, past due or in its trial (the provider pauses only an active
   * subscription), with no pause scheduled (`resumesAt` is `null`), on a
   * provider that pauses until a date (`useBilling().canPause`).
   */
  pausable: ComputedRef<boolean>
  /** Whether a cancellation is offered: a running plan, not gifted, held for good, set to end already or paused, which the provider would refuse a second one for. */
  cancellable: ComputedRef<boolean>
  /** The lengths a pause is offered for, in months: {@link PAUSE_MONTHS}. */
  pauseLengths: readonly number[]
  /**
   * When a pause of `months` from the period's end resumes: the period's
   * end moved on by whole months in UTC the way the provider counts them,
   * the same day of the month, or its last when the month is shorter (a
   * period ending January 31 paused for a month resumes February 28).
   * `null` while the period's end is not known.
   */
  resumesAfter: (months: number) => Date | null
  /** Pause the plan from the period's end for `months`, resuming by itself on `resumesAfter(months)`. Rejects as `useBilling().pause` does. */
  pause: (months: number) => Promise<void>
  /** Keep a gifted plan: an ordinary checkout of its plan (`options` go with it, `{ redirect: true }` by default), which moves the pass to the paid plan in place. */
  keepGifted: (options?: CheckoutOptions) => Promise<void>
  /** The switch to another plan or billing period, and its confirmation. */
  change: PlanSwitch
}

/**
 * The billing section of `/settings` without its markup: the state the plan
 * is in, and what that state calls for. It tries the states in this order:
 * gifted, held for good, a failed payment, a pause, a cancellation, a pause or plan change
 * set for the period's end, a trial, else active. A read that failed is a
 * failure, never a plan. A return from checkout that is still finishing
 * reads as busy.
 *
 * Each offer follows its rule. A switch is offered only while no plan change
 * or cancellation is scheduled, and a pause only while no pause is. The
 * pause's resume date is counted the way the provider counts months.
 * `<WorkspaceSettings>`'s billing section is this with the package's markup.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { useWorkspaceBilling } from '#backend/headless'
 *
 * const section = useWorkspaceBilling()
 * // The app's language, not the visitor's, so the server's HTML and the browser's agree.
 * const { locale } = useLabels('settings')
 * const day = (date: Date | null) => (date ? new Intl.DateTimeFormat(locale.value ?? 'en', { dateStyle: 'medium' }).format(date) : '')
 * </script>
 * <template>
 *   <section :aria-busy="section.isLoading.value || undefined">
 *     <p v-if="section.state.value === 'error'" role="alert">The plan could not be read.</p>
 *     <button v-for="months in section.pausable.value ? section.pauseLengths : []" :key="months" @click="section.pause(months)">
 *       Pause until {{ day(section.resumesAfter(months)) }}
 *     </button>
 *   </section>
 * </template>
 * ```
 */
export function useWorkspaceBilling(options: UseWorkspaceBillingOptions = {}): UseWorkspaceBillingReturn {
  const billing = useBilling()
  const change = usePlanSwitch({ labels: () => toValue(options.labels), enabled: () => toValue(options.enabled) !== false })
  const gifted = computed(() => billing.pass.value !== null)
  // Bought with one payment: a subscription to it, if one still runs, only runs out.
  const owned = computed(() => !gifted.value && billing.plan.value != null && billing.owns({ plan: billing.plan.value }))
  const holds: Record<PlanState, () => boolean> = {
    gifted: () => gifted.value,
    owned: () => owned.value,
    past_due: () => billing.isPastDue.value,
    paused: () => billing.isPaused.value,
    canceling: () => billing.cancelAtPeriodEnd.value,
    // Set to pause at the period's end: running until then.
    pausing: () => billing.resumesAt.value !== null && !billing.isPaused.value,
    changing: () => billing.pendingChange.value !== null,
    trialing: () => billing.isTrialing.value,
    active: () => true,
  }
  // Not known yet, or not readable: never a plan it might not be.
  const unknown = computed(() => billing.subscription.value === undefined)
  const state = computed<WorkspaceBillingState>(() => {
    if (unknown.value && billing.error.value) return 'error'
    if (billing.isLoading.value) return 'loading'
    if (!billing.isSubscribed.value) return 'free'
    return PLAN_STATES.find(key => holds[key]()) ?? 'active'
  })
  // A running plan the person changes themselves: not gifted, not held for good, not set to end, not paused.
  const running = computed(() => billing.isSubscribed.value && !gifted.value && !owned.value && !billing.cancelAtPeriodEnd.value && !billing.isPaused.value)
  const switchable = computed(() => running.value && billing.pendingChange.value === null && (change.targets.value?.length ?? 0) > 0)
  // The provider pauses only an active subscription, never one in its trial, and only one that pauses until a date.
  const pausable = computed(() => billing.canPause.value && running.value && !billing.isPastDue.value && !billing.isTrialing.value && billing.resumesAt.value === null)
  const actions = computed<WorkspaceBillingAction[]>(() => {
    const now = state.value
    if (!(PLAN_STATES as readonly string[]).includes(now) || !billing.canManage.value) return []
    // Nothing of it renews, so there is nothing to keep, change or cancel.
    if (now === 'owned') return ['portal']
    const offered: Array<WorkspaceBillingAction | false> = [
      gifted.value && 'keep-gifted',
      // A failed payment's first way back is the payment method.
      now === 'past_due' && 'portal',
      (billing.isPaused.value || holds.pausing()) && 'resume',
      billing.cancelAtPeriodEnd.value && 'uncancel',
      billing.pendingChange.value !== null && !billing.cancelAtPeriodEnd.value && 'cancel-change',
      // A gifted plan has no card to manage.
      now !== 'past_due' && !gifted.value && 'portal',
      switchable.value && 'change-plan',
      pausable.value && 'pause',
      running.value && 'cancel',
    ]
    return offered.filter((action): action is WorkspaceBillingAction => action !== false)
  })
  const resumesAfter = (months: number): Date | null => {
    const end = toDate(billing.subscription.value?.currentPeriodEnd)
    return end ? new Date(addMonths(end.getTime(), months)) : null
  }
  const engine = useActions()
  const { isPending, run } = engine
  const failure = engine.error

  return {
    state,
    isLoading: computed(() => billing.isLoading.value || billing.isFinishingCheckout.value),
    isReady: computed(() => billing.isReady.value && !billing.isFinishingCheckout.value),
    isPending,
    error: computed(() => failure.value ?? (unknown.value ? billing.error.value : null)),
    actions,
    switchable,
    pausable,
    cancellable: running,
    pauseLengths: PAUSE_MONTHS,
    resumesAfter,
    pause: (months) => {
      const resumesAt = resumesAfter(months)
      return run(() => billing.pause({ ...shownSubscription(billing), ...(resumesAt ? { resumesAt } : {}) }), { silent: true })
    },
    keepGifted: async (checkout = {}) => {
      const plan = billing.pass.value?.plan
      if (plan) await run(() => billing.checkout({ plan }, { redirect: true, ...checkout }), { silent: true })
    },
    change,
  }
}

/** One price the plan can switch to: another plan, or the same plan at its other billing period. */
export type PlanSwitchOption = PlanChangeTarget

// The plan section of <WorkspaceSettings> (`WorkspaceBilling`): the plan, in
// every state its subscription can be in, with the one action each state
// calls for, the benefits it includes, a switch to another plan or billing
// period and a cancellation that each take one confirmation, and a pause of
// one to three months. The state and its rules are `useWorkspaceBilling`'s;
// this adds the section's groups, its focus and its words. Built by
// `useWorkspaceSettings`, so it shares its pending action, its status and its
// message region.

/** What the section needs from `<WorkspaceSettings>`. */
export interface BillingSectionContext {
  billing: UseBillingReturn
  /** The section's state and its rules, as an app's own reads them. */
  plan: UseWorkspaceBillingReturn
  features: UseFeaturesReturn
  labels: UseLabelsReturn<'settings'>
  /** The key of the action in flight, or `null`. */
  pending: Ref<string | null>
  /** Run one action under a key, announcing what it waits for and, when it went through, `okText`. */
  run: (key: string, busy: () => string, action: () => Promise<unknown>, okText?: () => string) => Promise<void>
  /** The id of one part of the section, unique to this instance. */
  partId: (key: string, part: string) => string
  /** A plan's name, by its catalog key. */
  planName: (plan: string) => string | undefined
  /** The prices the plan can switch to (`plan.change.targets`), in the section's words. */
  switchOptions: () => PlanSwitchOption[]
  /** What a gifted plan's checkout says of the consent box above it; throws while the box is unticked. */
  agreed: () => CheckoutOptions
  /** Tell the component's own listener: the matching event, with its argument. */
  notify: (event: 'plan-canceled' | 'plan-uncanceled' | 'plan-resumed' | 'change-canceled' | 'plan-changed' | 'plan-paused', ...args: unknown[]) => void
  /** Say in the status region how a step taken outside `run` went: `<CancelFlow>`'s. */
  announce: (text: () => string) => void
}

/**
 * What a cancellation may carry: the customer's own reason and words, both
 * optional, which the provider keeps with it. The section's own group sends
 * neither, since a cancellation's confirmation asks nothing more; a flow of
 * your own may pass them, with the cancellation itself, as the provider
 * takes one cancellation per period.
 */
export interface CancelPlanOptions {
  reason?: CancellationReason
  comment?: string
}

/** The section's state and actions. */
export interface BillingSection {
  /** The headless state and rules the section is built on. */
  plan: UseWorkspaceBillingReturn
  /** The running plan's state, `null` on the free plan, while it loads and once its read failed. */
  state: ComputedRef<PlanState | null>
  /** What the state calls for, in the order the section offers it (`plan.actions`). */
  actions: ComputedRef<WorkspaceBillingAction[]>
  /** The plan's benefits: what it includes, each in neutral words. */
  benefits: ComputedRef<EntitlementBenefit[]>
  /** The one-step cancellation. */
  confirm: CancelConfirm
  /** The state line, where focus lands once a cancellation went through. */
  stateLine: Ref<HTMLElement | null>
  /** A date in the reader's words, or `null`. */
  date: (value: unknown) => string | null
  /** Cancel at the period's end, with the reason and words a flow of your own gathered: in one step, past any save offer. */
  cancelPlan: (options?: CancelPlanOptions) => Promise<void>
  /** `<CancelFlow>` (save offers on) cancelled the plan: what a one-step cancellation does once it went through. */
  flowCanceled: () => void
  /** `<CancelFlow>` kept the plan, its offer accepted: the flow closes, focus moves to the plan's state. */
  flowKept: () => void
  /** Undo the cancellation set for the period's end. */
  keepPlan: () => Promise<void>
  /** Resume the paused plan now, or take back a pause that has not started. */
  resumePlan: () => Promise<void>
  /** Undo the plan change scheduled for the period's end. */
  cancelChange: () => Promise<void>
  /** Open the billing portal: the payment method, invoices, keys and files. */
  openPortal: () => Promise<void>
  /** Keep the gifted plan: an ordinary checkout of it, which moves the pass to the paid plan in place. */
  keepGifted: () => Promise<void>
  /** The prices the plan can switch to: what the switch's picker lists. */
  switchOptions: ComputedRef<PlanSwitchOption[]>
  /** Whether the plan offers a switch now: a running plan, not set to end, paused, gifted or already changing. */
  switchable: ComputedRef<boolean>
  /** Whether the switch's picker is open. */
  switchOpen: Ref<boolean>
  /** What the button that opens and closes the picker carries. */
  switchToggleProps: () => Record<string, unknown>
  /** Close the picker, focus back on its button. */
  closeSwitch: () => void
  /** The switch's one-step confirmation, for the price picked. */
  change: PlanChangeConfirm
  /** Pick a price in the picker: its confirmation shows what switching to it does; `null` picks none. */
  pick: (price: { plan: string, interval: PricingInterval } | null) => void
  /** Switch to a plan's price at once (`useBilling().changeOf` says when it applies). */
  switchPlan: (price: { plan: string, interval: PricingInterval }) => Promise<void>
  /** Whether the plan offers a pause now: running, not set to end, paused already or with a pause scheduled. */
  pausable: ComputedRef<boolean>
  /** Whether the pause's group is open. */
  pauseOpen: Ref<boolean>
  /** What the button that opens and closes the pause's group carries. */
  pauseToggleProps: () => Record<string, unknown>
  /** The pause's length in months, one of `plan.pauseLengths`. */
  pauseMonths: Ref<number>
  /** Close the pause's group, focus back on its button. */
  closePause: () => void
  /** Pause from the period's end for `months`, resuming by itself after them. */
  pausePlan: (months: number) => Promise<void>
  /** When a pause of `months` from the period's end resumes, `null` while the period's end is not known. */
  resumesAfter: (months: number) => Date | null
}

/** Build the plan section of one `<WorkspaceSettings>`. */
export function createBillingSection(context: BillingSectionContext): BillingSection {
  const { billing, plan, features, labels, pending, run, partId, notify, announce } = context
  const { t, locale } = labels
  const state = computed<PlanState | null>(() => {
    const now = plan.state.value
    return (PLAN_STATES as readonly string[]).includes(now) ? now as PlanState : null
  })
  const benefits = computed(() => features.benefits.value ?? [])
  const stateLine = ref<HTMLElement | null>(null)
  const date = (value: unknown): string | null => formatDate(value, { dateStyle: 'medium' }, locale.value) || null

  // The one-step cancellation: what ends when and the one button, nothing else.
  const confirm = createCancelConfirm({
    family: 'settings',
    titleTag: 'h4',
    partId: part => partId('cancel', part),
    isBusy: () => pending.value === 'cancel',
    confirm: () => cancelPlan(),
    t,
    endsOn: () => date(billing.subscription.value?.currentPeriodEnd),
  })

  // Switching: a picker of the prices on sale, then one confirmation.
  const switchOptions = computed(() => context.switchOptions())
  const switchOpen = ref(false)
  const switchToggle = ref<HTMLElement | null>(null)
  const change = createPlanChangeConfirm({
    family: 'settings',
    titleTag: 'h4',
    partId: part => partId('change', part),
    isBusy: () => pending.value === 'switch',
    change: plan.change,
    confirm: target => switchPlan(target),
    t,
    date: value => date(value),
  })
  const closeSwitch = () => {
    if (pending.value === 'switch') return
    switchOpen.value = false
    change.settle()
    void nextTick(() => returnFocus(switchToggle.value))
  }
  const pick = (price: { plan: string, interval: PricingInterval } | null) => {
    const option = switchOptions.value.find(entry => samePrice(entry, price))
    if (option) change.open(option, switchToggle.value)
    else change.settle()
  }
  function switchPlan(price: { plan: string, interval: PricingInterval }): Promise<void> {
    const option = switchOptions.value.find(entry => samePrice(entry, price))
    const preview = plan.change.previewFor(price.plan, price.interval)
    const name = option?.name ?? context.planName(price.plan) ?? t('unknownPlan')
    const isHeld = () => samePrice(context.billing.subscription.value, price)
    return run('switch', () => t('switchingPlan'), async () => {
      await plan.change.switchTo(price.plan, price.interval)
      // The new plan reads back a moment after the answer, or once it is paid where the provider charges later (Dodo).
      if (preview?.applies !== 'period_end') await until(isHeld).toBe(true, { timeout: SWITCH_READS_BACK_MS })
      switchOpen.value = false
      change.settle()
      void nextTick(() => returnFocus(stateLine.value))
      notify('plan-changed', price.plan, price.interval)
    }, () => {
      // A trial that carries over charges nothing: there is no payment to wait for.
      if (preview?.applies !== 'period_end') return t(isHeld() || preview?.proration === 'none' ? 'switched' : 'switchPaying', { plan: name })
      const when = preview.appliesAt ? date(preview.appliesAt) : null
      return when ? t('switchScheduled', { plan: name, date: when }) : t('switchScheduledPeriod', { plan: name })
    })
  }

  // Pausing: from the period's end, for one to three months.
  const pauseOpen = ref(false)
  const pauseToggle = ref<HTMLElement | null>(null)
  const pauseMonths = ref<number>(plan.pauseLengths[0]!)
  const closePause = () => {
    if (pending.value === 'pause') return
    pauseOpen.value = false
    void nextTick(() => returnFocus(pauseToggle.value))
  }
  const pausePlan = (months: number) => {
    const resumesAt = plan.resumesAfter(months)
    return run('pause', () => t('pausing'), async () => {
      await plan.pause(months)
      pauseOpen.value = false
      void nextTick(() => returnFocus(stateLine.value))
      notify('plan-paused', resumesAt?.getTime() ?? null)
    }, () => {
      const when = resumesAt ? date(resumesAt) : null
      return when ? t('pauseScheduled', { date: when }) : t('pauseScheduledPeriod')
    })
  }
  const toggle = (element: Ref<HTMLElement | null>, isOpen: Ref<boolean>, close: () => void, controls: string, busy: string) => ({
    'ref': element,
    'aria-expanded': isOpen.value ? 'true' : 'false',
    'data-state': isOpen.value ? 'open' : 'closed',
    'aria-controls': controls,
    'aria-disabled': pending.value === busy ? 'true' : undefined,
    'onClick': () => (isOpen.value ? close() : (isOpen.value = true)),
  })

  // Another workspace's plan: no group opened for the last one stays open over it.
  watch(useReaderKey(), () => {
    confirm.settle()
    change.settle()
    switchOpen.value = false
    pauseOpen.value = false
  }, { flush: 'sync' })

  /** The cancellation step is over: it closes, and the button pressed went with it, so focus moves to the plan's state. */
  function settle(): void {
    confirm.settle()
    void nextTick(() => returnFocus(stateLine.value))
  }

  /**
   * Cancel at the period's end; from the group, with no reason: the group
   * asks nothing. One step whatever the reason: `offer: false`, since a
   * save offer answered here would cancel nothing and read as done.
   */
  function cancelPlan(options: CancelPlanOptions = {}): Promise<void> {
    return run('cancel', () => t('canceling'), async () => {
      await billing.cancel({ ...shownSubscription(billing), reason: options.reason, comment: options.comment?.trim() || undefined, offer: false })
      settle()
      notify('plan-canceled')
    }, () => t('canceled'))
  }

  return {
    plan,
    state,
    actions: plan.actions,
    benefits,
    confirm,
    stateLine,
    date,
    cancelPlan,
    flowCanceled: () => {
      settle()
      notify('plan-canceled')
      announce(() => t('canceled'))
    },
    flowKept: settle,
    keepPlan: () => run('uncancel', () => t('keeping'), async () => {
      await billing.uncancel(shownSubscription(billing))
      notify('plan-uncanceled')
    }, () => t('kept')),
    resumePlan: () => {
      const paused = billing.isPaused.value
      return run('resume', () => t(paused ? 'resuming' : 'cancelingPause'), async () => {
        await billing.resume(shownSubscription(billing))
        notify('plan-resumed')
      }, () => t(paused ? 'resumed' : 'pauseCanceled'))
    },
    cancelChange: () => run('cancel-change', () => t('cancelingChange'), async () => {
      await billing.cancelPlanChange(shownSubscription(billing))
      notify('change-canceled')
    }, () => t('changeCanceled')),
    openPortal: () => run('portal', () => t('openingPortal'), () => billing.portal({ redirect: true })),
    keepGifted: () => run('keep-gifted', () => t('keepingGiftedPlan'), async () => plan.keepGifted(context.agreed())),
    switchOptions,
    switchable: plan.switchable,
    switchOpen,
    switchToggleProps: () => toggle(switchToggle, switchOpen, closeSwitch, partId('switch', 'picker'), 'switch'),
    closeSwitch,
    change,
    pick,
    switchPlan,
    pausable: plan.pausable,
    pauseOpen,
    pauseToggleProps: () => toggle(pauseToggle, pauseOpen, closePause, partId('pause', 'confirm'), 'pause'),
    pauseMonths,
    closePause,
    pausePlan,
    resumesAfter: plan.resumesAfter,
  }
}
