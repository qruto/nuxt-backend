import { computed, ref, toValue, triggerRef, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { CATALOG_INTERVALS } from '../../../convex/billing/catalog.js'
import type { Plan, Price } from '../../../convex/billing/types/records.js'
import { useActions } from '../../core/utils/actions'
import { backendError } from '../../../convex/core/errors.js'
import type { BackendError } from '../../core/utils/backend-error'
import { formatMoney, formatDate } from '../../core/utils/format'
import { useLabels, type BackendLabels, type LabelGroupOverrides, type LabelKey } from '../../core/composables/use-labels'
import { useBilling, type CheckoutOptions, type PlanChangePreview } from '../composables/use-billing'
import { useCampaign } from '../composables/use-campaign'
import { usePricing, type PricingInterval, type UsePricingReturn } from '../composables/use-pricing'
import { planChangeWhen, samePrice, type PlanChangeApplies, type PlanChangeTarget } from './plan-change-confirm'
import { previewPlanChange, trialHoldsPlan } from './plan-change-preview'
import { pageDiscounts, pricingCheckout } from './pricing-checkout'
import { shownSubscription } from './shown-subscription'

/** One price the subscription can switch to, in its own currency. */
export interface PlanSwitchTarget extends PlanChangeTarget {
  /** What one interval costs, in the currency's smallest unit. */
  amount: number
  /** Lower-case ISO 4217 code: the subscription's own, where it is known. */
  currency: string
}

/** Options for {@link usePlanSwitch}. */
export interface PlanSwitchOptions {
  /** Copy for the confirmation, over `appConfig.backend.labels.pricing` and the translations. */
  labels?: MaybeRefOrGetter<LabelGroupOverrides<'pricing'> | undefined>
  /**
   * The pricing the page reads already: its prices stand for the switch's
   * wherever they are in the subscription's currency, so no second pricing
   * is read for a page in it. A page in another currency still reads the
   * subscription's. Its `currencies` and `error` count too where it has
   * them: a gifted plan's checkout pays in the currency its card shows
   * where the catalog prices more than one, and a failed read ends the wait.
   */
  pricing?: Pick<UsePricingReturn, 'plans' | 'currency'> & Partial<Pick<UsePricingReturn, 'currencies' | 'error'>>
  /** While this is `false` no pricing is read for the switch, and nothing is a target (default `true`). */
  enabled?: MaybeRefOrGetter<boolean>
}

/** A subscriber's switch to another plan or billing period, and its one confirmation. */
export interface PlanSwitch {
  /**
   * Every price the subscription can switch to: each plan on sale at each
   * interval in the subscription's own currency, which the provider keeps
   * on a switch, the plan's own other period included. Never the price it
   * is on, the free plan, a retired plan, an archived price, the price a
   * scheduled change moves to (`scheduledFor`), nor one with no price in
   * that currency, which the provider would refuse. For a gifted plan's
   * holder, whose switch is a checkout, every paid plan's price as the
   * pricing shows it. `[]` without a plan to switch from (none, the free
   * plan, one whose trial the provider lets no change into, still loading); `undefined` while the prices are read.
   */
  targets: ComputedRef<PlanSwitchTarget[] | undefined>
  /**
   * The target for one plan's card: the price of the plan `plan` at
   * `interval`, as `targets` lists it. `null` while its price in the
   * subscription's currency is read; `undefined` when there is no switch
   * to it, which a card shows no switch button for.
   */
  targetFor: (plan: string, interval: PricingInterval) => PlanSwitchTarget | null | undefined
  /** Why no switch can be made yet, in the reader's words, for the switch's place: the provider changes no plan while a trial runs (Creem). `null` when one can, or there is no plan to switch from. */
  holdReason: ComputedRef<string | null>
  /** When a change scheduled for the period's end moves the subscription to `plan` at `interval`, else `null`. */
  scheduledFor: (plan: string, interval: PricingInterval) => Date | null
  /** What a switch to `plan` at `interval` would do, as `preview` says it for the one that is open. */
  previewFor: (plan: string, interval: PricingInterval) => PlanChangePreview | null
  /** The switch waiting on the person's confirmation, `null` while none is open. */
  target: Ref<PlanChangeTarget | null>
  /** What that switch would do (`useBilling().changeOf`); `null` while none is open, for a gifted plan's, and for one there is nothing to preview. */
  preview: ComputedRef<PlanChangePreview | null>
  /** How that switch goes; `null` while none is open, or for one there is nothing to say about. */
  applies: ComputedRef<PlanChangeApplies | null>
  /** Whether that switch charges the person at once: an immediate one to a dearer price, or one that ends a trial. Its button then says so. */
  paysNow: ComputedRef<boolean>
  /** The confirmation's question, "Switch to Team?"; `''` while none is open. */
  title: ComputedRef<string>
  /** When the switch happens and how the period's difference is settled, in the reader's words; `''` while none is open. */
  when: ComputedRef<string>
  /** Ask about a switch: `target`, `preview` and the words follow it. */
  open: (target: PlanChangeTarget) => void
  /** Close the confirmation without switching. */
  close: () => void
  /**
   * Make the switch the confirmation is open for, then close it: a
   * subscriber's `changePlan`, which goes as `when` says; a gifted plan's
   * holder's checkout of the plan, which ends the gift, with the address's
   * campaign and in the currency its price shows. Rejects with what the
   * call threw, `error` holds it too, and the confirmation stays open.
   */
  confirm: (options?: CheckoutOptions) => Promise<void>
  /** Switch to `plan` at `interval`. Where the open confirmation is about that price and a trial that covered it ran out meanwhile, it is refused as `trial_ended`, and `when` says what it does now. */
  switchTo: (plan: string, interval: PricingInterval) => Promise<void>
  /** `true` until the switch's prices are known (`false` without a plan to switch from, and once the read failed). */
  isLoading: ComputedRef<boolean>
  /** `true` while a switch or a gifted plan's checkout is on its way. */
  isPending: ComputedRef<boolean>
  /** Why the last switch failed, else why the prices could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
}

/**
 * A subscriber's switch to another plan or billing period: the prices it
 * can move to, in the subscription's own currency, and one confirmation
 * that says what the switch does before it does it, then the switch
 * itself. The server settles it, so the words stay true whatever the
 * organization's default. A gifted plan's holder is asked too: their
 * switch is a checkout of the new plan, which ends the gift. What
 * `usePricingTable` and `useWorkspaceBilling` confirm.
 *
 * @internal
 */
export function usePlanSwitch(options: PlanSwitchOptions = {}): PlanSwitch {
  const billing = useBilling()
  const { t, locale } = useLabels('pricing', () => toValue(options.labels))
  const enabled = () => toValue(options.enabled) !== false
  const shown = options.pricing
  const gifted = computed(() => billing.pass.value !== null)
  const held = computed(() => billing.subscription.value)
  // The provider keeps a subscription's currency on a switch; a gifted plan's holder checks out in the page's.
  // One that takes a single price per product converts it itself (Dodo's Adaptive Currency): the catalog's price stands.
  const currency = computed(() => {
    const code = held.value?.currency
    return !gifted.value && billing.capabilities.value?.currencies !== false && typeof code === 'string' && code !== '' ? code.toLowerCase() : undefined
  })
  // The page's pricing stands for the switch's while it is in that currency: read apart, in the browser, only otherwise.
  const own = usePricing({
    server: false,
    currency: () => currency.value,
    enabled: () => enabled() && billing.isSubscribed.value && !held.value?.owned
      && (shown === undefined || (currency.value !== undefined && shown.currency.value !== undefined && shown.currency.value !== currency.value)),
  })
  const plans = computed(() => (shown ?? own).plans.value)

  /** The price of plan `key` at `interval` a switch moves to: `null` while it is read, `undefined` when there is none in the subscription's currency. */
  function priceAt(key: string, interval: PricingInterval): Price | null | undefined {
    const page = shown?.plans.value
    if (shown && page === undefined) return null
    const offered = page?.find(plan => plan.key === key)?.prices[interval]
    if (shown) {
      if (!offered) return undefined
      if (currency.value === undefined || offered.currency === currency.value) return offered
      // The page is in the subscription's currency, and this price came back in the catalog's.
      if (shown.currency.value === currency.value) return undefined
    }
    const read = own.plans.value
    if (read === undefined) return null
    const at = read.find(plan => plan.key === key)?.prices[interval]
    // A product with no price in that currency comes back in the catalog's.
    return at && (currency.value === undefined || at.currency === currency.value) ? at : undefined
  }

  /** What a renewal costs now, in `code`: billed in a currency the catalog doesn't price (Dodo converts it), the catalog's price of its plan. */
  function amountIn(code: string): number | null | undefined {
    const subscription = held.value
    if (!subscription || (subscription.currency === code && subscription.amount !== null)) return subscription?.amount
    const price = plans.value?.find(plan => plan.key === subscription.plan)?.prices[subscription.interval ?? 'month']
    return price?.currency === code ? price.amount : null
  }
  function previewOf(at: { plan: string, interval: PricingInterval }, price: Pick<Price, 'amount' | 'currency'> | undefined): PlanChangePreview | null {
    const listed = plans.value?.find(entry => entry.key === at.plan)?.prices[at.interval]
    // The price's own trial decides whether a running one carries over; a price not listed leaves it open.
    return previewPlanChange(held.value, { ...at, ...(price ? { amount: price.amount, currency: price.currency } : {}), ...(listed ? { trial: listed.trial ?? null } : {}) }, billing.capabilities.value, price && { amount: amountIn(price.currency), currency: price.currency })
  }

  const pending = computed(() => billing.pendingChange.value)
  /** The target for `plan`'s price at `interval`, `undefined` for one no switch moves to. */
  function targetOf(plan: Plan, interval: PricingInterval, price: Price): PlanSwitchTarget | undefined {
    if (price.archived) return undefined
    const at = { plan: plan.key, interval }
    if ((!gifted.value && samePrice(at, held.value ?? null)) || samePrice(at, pending.value)) return undefined
    return {
      ...at,
      // Its own plan at the other period is named with it: "Pro, billed yearly".
      name: plan.key === held.value?.plan && !gifted.value ? t(`billedAt.${interval}` as LabelKey<BackendLabels['pricing']>, { plan: plan.name }) : plan.name,
      price: `${formatMoney(price.amount, price.currency, locale.value)}${t(`period.${interval}` as LabelKey<BackendLabels['pricing']>)}`,
      amount: price.amount,
      currency: price.currency,
    }
  }
  // A plan held for good is no subscription to switch: another plan is a checkout of its own.
  const subscribed = () => billing.isSubscribed.value && !held.value?.owned
  const heldByTrial = () => subscribed() && !gifted.value && trialHoldsPlan(held.value, billing.capabilities.value)
  const switches = () => enabled() && subscribed() && !heldByTrial()

  function targetFor(key: string, interval: PricingInterval): PlanSwitchTarget | null | undefined {
    if (!switches()) return undefined
    const plan = plans.value?.find(entry => entry.key === key)
    if (!plan?.prices[interval]) return plans.value === undefined ? null : undefined
    if (plan.free || plan.retired || billing.owns({ plan: key })) return undefined
    const price = priceAt(key, interval)
    return price === null ? null : price && targetOf(plan, interval, price)
  }

  const targets = computed<PlanSwitchTarget[] | undefined>(() => {
    if (!switches()) return []
    const found = plans.value?.flatMap(plan => CATALOG_INTERVALS.map(interval => targetFor(plan.key, interval)))
    // One price still being read leaves the whole list unknown.
    return found?.includes(null) ? undefined : found?.filter(target => target != null)
  })

  const target = ref<PlanChangeTarget | null>(null)
  const pricedAt = (at: { plan: string, interval: PricingInterval } | null) => targets.value?.find(entry => samePrice(entry, at))
  const previewFor = (plan: string, interval: PricingInterval) => previewOf({ plan, interval }, pricedAt({ plan, interval }))
  const preview = computed(() => target.value && previewFor(target.value.plan, target.value.interval))
  const applies = computed<PlanChangeApplies | null>(() => (target.value === null ? null : gifted.value ? 'checkout' : preview.value?.applies ?? null))
  const paysNow = computed(() => {
    if (preview.value?.proration !== 'now') return false
    const to = pricedAt(target.value)
    const from = to && amountIn(to.currency)
    // A cheaper price taken at once credits the difference; one that can't be compared counts as a charge.
    return preview.value.trial || from == null || to === undefined || to.amount > from
  })
  const actions = useActions()
  const { isPending, run } = actions
  const failure = actions.error
  // A gifted plan's checkout carries the campaign as the table's does: a held plan is offered no promotion.
  const campaign = useCampaign()
  const { payIn, withCampaign } = pricingCheckout({
    campaign,
    discounts: pageDiscounts(campaign),
    active: () => undefined,
    currencies: () => shown?.currencies?.value ?? own.currencies.value,
  })
  /** The currency the pricing shows a plan's price in. */
  const currencyOf = (key: string, interval: PricingInterval) => plans.value?.find(entry => entry.key === key)?.prices[interval]?.currency

  /** Refuse the switch the open confirmation is about where its words, as old as the confirmation, no longer hold: a trial that covered it ran out meanwhile. They are said again then. */
  function requireSaid(at: { plan: string, interval: PricingInterval }): void {
    if (!samePrice(target.value, at)) return
    const said = preview.value
    triggerRef(target)
    if (said?.trial && preview.value?.proration !== said.proration) throw backendError('invalid_input', { field: 'subscriptionId', reason: 'trial_ended' })
  }
  const switchTo = (plan: string, interval: PricingInterval) => run(async () => {
    requireSaid({ plan, interval })
    await billing.changePlan({ plan, interval }, shownSubscription(billing))
  }, { silent: true })

  return {
    targets,
    targetFor,
    previewFor,
    holdReason: computed(() => (heldByTrial() ? t('afterTrial') : null)),
    scheduledFor: (plan, interval) => (samePrice(pending.value, { plan, interval }) ? pending.value!.appliesAt : null),
    target,
    preview,
    applies,
    paysNow,
    title: computed(() => (target.value ? t('changeTitle', { plan: target.value.name }) : '')),
    when: computed(() => target.value
      ? planChangeWhen({
          applies: applies.value,
          preview: preview.value,
          price: target.value.price,
          gifted: t('changeGifted', { price: target.value.price }),
          t,
          date: value => formatDate(value, { dateStyle: 'medium' }, locale.value) || null,
        })
      : ''),
    open: (next) => {
      target.value = next
    },
    close: () => {
      target.value = null
    },
    confirm: async (checkout = {}) => {
      const chosen = target.value
      if (!chosen) return
      // The provider switches no pass: a gifted plan's holder checks the plan out, which replaces the pass in place.
      if (gifted.value) await run(() => withCampaign(false, campaign => billing.checkout({ plan: chosen.plan, interval: chosen.interval }, { redirect: true, ...payIn(currencyOf(chosen.plan, chosen.interval)), ...campaign, ...checkout })), { silent: true })
      else await switchTo(chosen.plan, chosen.interval)
      if (target.value === chosen) target.value = null
    },
    switchTo,
    isLoading: computed(() => switches() && targets.value === undefined && own.error.value === null && (shown?.error?.value ?? null) === null),
    isPending,
    error: computed(() => failure.value ?? own.error.value ?? shown?.error?.value ?? null),
  }
}
