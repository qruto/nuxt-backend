import { computed, ref, toValue, useId, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { navigateTo, useRoute } from '#imports'
import type { CreditPack, PricingContact, PricingPlan } from '../../config'
import { useAuthSession } from '../../auth/utils/auth-session'
import { useBackendConfig } from '../../core/composables/use-backend-config'
import { useLabels, type BackendLabels, type LabelKey, type LabelOverrides, type UseLabelsReturn } from '../../core/composables/use-labels'
import { usePagePath } from '../../core/composables/use-page-path'
import { asWritten } from '../../core/utils/as-written'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { capitalized, formatDate, formatMoney, formatNumber, formatPercent, formatUnitPrice } from '../../core/utils/format'
import type { PlanAction, PlanTrial, ResolvedPack, ResolvedPlan } from '../components/pricing-table'
import { type CancelConfirm, createCancelConfirm } from '../utils/cancel-confirm'
import { createPlanChangeConfirm, type PlanChangeConfirm } from '../utils/plan-change-confirm'
import { useDigitalConsent } from '../utils/digital-consent'
import { isLifetimePack } from '../utils/lifetime-pack'
import { usePlanSwitch } from '../utils/plan-switch'
import { onSite, pricingBindings, shownInterval, type PricingBindings } from '../utils/pricing-bindings'
import { pageDiscounts, pricingCheckout } from '../utils/pricing-checkout'
import { shownSubscription } from '../utils/shown-subscription'
import { useBilling, type UseBillingReturn } from './use-billing'
import { useCampaign } from './use-campaign'
import { useCredits, type UseCreditsReturn } from './use-credits'
import { usePricing, type PricedOffer, type Pack, type Plan, type PricedPromotion, type PricingInterval, type UsePricingReturn } from './use-pricing'

export type { PricingBindings } from '../utils/pricing-bindings'

/**
 * Where a checkout returns once paid: a path on the site (`/settings`) or a
 * full URL on its own origin, or a function of what was bought that answers
 * one (`plan => '/welcome?plan=' + plan.key`).
 */
export type PricingSuccessUrl<Item> = string | ((item: Item) => string)

/** Where each kind of checkout returns to ({@link UsePricingTableOptions.successUrl}). */
export interface PricingSuccessUrls {
  /** A plan's checkout. Default: back to the page it started on. */
  plan?: PricingSuccessUrl<Plan>
  /** A pack's checkout. Default: back to the page it started on. */
  pack?: PricingSuccessUrl<Pack>
}

/** Options for {@link usePricingTable}. */
export interface UsePricingTableOptions {
  /** The plan cards, in order, with their copy. Default: `appConfig.backend.billing.plans`, else every plan on sale. */
  plans?: MaybeRefOrGetter<PricingPlan[] | undefined>
  /** The packs, in order, of credits and of what is owned for good. Default: `appConfig.backend.billing.packs`, else every pack on sale. */
  packs?: MaybeRefOrGetter<CreditPack[] | undefined>
  /** A contact card after the plans; `null` hides the configured one. Default: `appConfig.backend.billing.contact`. */
  contact?: MaybeRefOrGetter<PricingContact | null | undefined>
  /** The interval the plans show, when the caller holds it. Default: the one picked, else the address's, else monthly. */
  interval?: MaybeRefOrGetter<PricingInterval | undefined>
  /**
   * A public promotion of the catalog to offer, by its key (`'launch'`).
   * Not shown to a paying subscriber, whose plan change takes no discount.
   * Default: the campaign link's code (`?discount=`), when it is a promotion's.
   */
  discount?: MaybeRefOrGetter<string | undefined>
  /** Where a checkout returns once paid, per kind. A path is on the site. Default: back to this page. */
  successUrl?: MaybeRefOrGetter<PricingSuccessUrls | undefined>
  /** Open a checkout in the same tab (default `true`); `false` hands its URL to `onCheckoutOpened`. */
  redirect?: MaybeRefOrGetter<boolean | undefined>
  /** Copy for this table, over `appConfig.backend.labels.pricing` and the translations. */
  labels?: MaybeRefOrGetter<LabelOverrides<BackendLabels['pricing']> | undefined>
  /** The prefix of the ids the confirmations' parts carry. Default: one of its own (`useId`). */
  id?: string
  /** The interval shown changed (`setInterval`). */
  onIntervalChanged?: (interval: PricingInterval) => void
  /** A checkout opened in a new tab, with `redirect: false`: its URL. */
  onCheckoutOpened?: (url: string) => void
  /** The subscription switched, or was set to switch at the period's end, to this plan. */
  onPlanChanged?: (plan: string) => void
  /** The plan was set to end at the period's end. */
  onCanceled?: () => void
  /** The cancellation set for the period's end was undone. */
  onUncanceled?: () => void
  /** A pack's checkout started. */
  onToppedUp?: (pack: string) => void
  /** An action failed: what it threw, as `error` holds it. */
  onError?: (error: BackendError) => void
}

/** What {@link usePricingTable} returns. */
export interface UsePricingTableReturn {
  /** The live catalog the cards are built from (`usePricing`). */
  pricing: UsePricingReturn
  /** The caller's billing (`useBilling`). */
  billing: UseBillingReturn
  /** The caller's credits (`useCredits`). */
  credits: UseCreditsReturn
  /** The table's labels. */
  labels: UseLabelsReturn<'pricing'>
  /** The plan cards: the app's copy joined with the live prices at the interval shown, current and requested marked. */
  plans: ComputedRef<ResolvedPlan[]>
  /** The cards of the credit packs. */
  packs: ComputedRef<ResolvedPack[]>
  /** The cards of the packs that sell a feature or a plan for good, bought once. */
  lifetime: ComputedRef<ResolvedPack[]>
  /** The card of the current plan, the free plan's included; `null` for a gifted plan, or with no plan. */
  currentPlan: ComputedRef<ResolvedPlan | null>
  /** The contact card's content, or `null` for none. */
  contact: ComputedRef<PricingContact | null>
  /** The interval the plans show. */
  interval: ComputedRef<PricingInterval>
  /** The intervals a plan is priced at: two make the monthly / yearly switch. */
  intervals: ComputedRef<PricingInterval[]>
  /** Show the plans at another interval. */
  setInterval: (interval: PricingInterval) => void
  /** The currency the prices are in, and the one a checkout pays in. */
  currency: ComputedRef<string | undefined>
  /** The currencies every product on sale is priced in, the catalog's own first. When they share none, every currency the catalog prices in. */
  currencies: ComputedRef<string[]>
  /** Show the prices, and check out, in another currency. */
  setCurrency: (currency: string) => void
  /** The promotion running now, with its real end; `undefined` without one. */
  promotion: ComputedRef<PricedPromotion | undefined>
  /** Whether billing sells on this deployment: `false` before it launches, where nothing is on sale. */
  onSale: ComputedRef<boolean>
  /** Whether the interval switch shows: on sale, with two intervals. */
  switchesInterval: ComputedRef<boolean>
  /** Whether the currency switch shows: on sale, with two currencies. */
  switchesCurrency: ComputedRef<boolean>
  /** Whether the caller is signed in. */
  isAuthenticated: ComputedRef<boolean>
  /** The sign-in page, returning here, query and all, so a campaign link survives. */
  loginPath: ComputedRef<string>
  /** Whether the caller may use billing actions: a visitor (who signs in first) or a member who manages billing. */
  manages: () => boolean
  /** The key of the plan or pack whose action runs, else `null`. */
  pending: Ref<string | null>
  /** `true` while the pricing or the plan loads, while an action runs, and while a return from checkout is being finished. */
  isLoading: ComputedRef<boolean>
  /** `true` once the pricing and the plan have been read. */
  isReady: ComputedRef<boolean>
  /** `true` while an action runs. */
  isPending: ComputedRef<boolean>
  /** Why the last action failed, else why the pricing or the plan could not be read, else `null`. */
  error: ComputedRef<BackendError | null>
  /** That failure in the reader's words, else `null`. */
  errorText: ComputedRef<string | null>
  /** What the running action waits for, else that a purchase is being finished or its payment failed, else `''`. */
  statusText: ComputedRef<string>
  /**
   * Check a plan out, at the price its card shows, with the address's
   * campaign and the table's promotion; never rejects: a failure is in `error`.
   */
  subscribe: (plan: string) => Promise<void>
  /** Switch a subscriber to the plan's price on its card at once, past the confirmation. */
  switchTo: (plan: string) => Promise<void>
  /** Cancel the plan at the period's end at once, past the confirmation. */
  cancelPlan: (plan: string) => Promise<void>
  /** Undo a pending cancellation and stay on the plan. */
  uncancelPlan: (plan: string) => Promise<void>
  /** Check a pack out, once the consent box is ticked where it shows for it. */
  buyPack: (pack: string) => Promise<void>
  /** Open the billing portal. */
  openPortal: () => Promise<void>
  /** What a plan card's action area shows: a sign-in link, a note, a button, a switch to confirm or a cancellation. */
  planAction: (plan: ResolvedPlan) => PlanAction
  /** The sign-in page for a visitor who picked a pack, coming back to this address with it marked. */
  packSignIn: (pack: ResolvedPack) => string
  /** The current plan's one-step cancellation. */
  confirm: CancelConfirm
  /** A subscriber's one-step switch to another price. */
  change: PlanChangeConfirm
  /** The consent box (`<PricingDigitalConsent>`) above the packs, unticked at first: while it shows, a pack it is about (`asksConsent`) is sold only once it is ticked. */
  digitalConsent: Ref<boolean>
  /** Whether the box is about a pack: every credit pack, and with `digitalConsent: 'content'` a feature sold for good too. A plan sold for good never asks. */
  asksConsent: (pack: ResolvedPack) => boolean
  /** Whether that box shows: there is a pack the caller may buy, and `appConfig.backend.billing.digitalConsent` is on. */
  showsDigitalConsent: ComputedRef<boolean>
  /** The consent box of a plan (`<PricingDigitalConsent plan>`) above the plans, unticked at first: while it shows, a plan is sold only once it is ticked. */
  planConsent: Ref<boolean>
  /** Whether that box shows: the caller would buy a plan here, not switch one, and `appConfig.backend.billing.planConsent` is on. */
  showsPlanConsent: ComputedRef<boolean>
  /** The EU soft opt-in's "Don't email me" box, under the checkout buttons while a topic takes it. */
  emailOptOut: Ref<boolean>
  /** Whether that box shows. */
  showsEmailOptOut: ComputedRef<boolean>
  /** Whether a plan card offers its trial: only to someone who could still start one (`useBilling().canTrial`). */
  offersTrial: (plan: ResolvedPlan) => boolean
  /** `'7-day free trial'`: the length from the live product, the words from the labels. */
  trialText: (trial: PlanTrial) => string
  /** A plan price's promotion, in words: its terms and the regular price after it. */
  planPromotion: (plan: ResolvedPlan) => string | null
  /** A pack's promotion, in words. */
  packPromotion: (pack: ResolvedPack) => string | null
  /** The promotion's end, as a date; `null` without one. */
  promotionEnds: () => string | null
  /** Attribute and handler bags for markup of your own: `periodSwitch`, `planCard(plan)`, `planAction(plan)` and `packCard(pack)`. */
  bind: PricingBindings
}

/**
 * `<PricingTable>` without its markup: the plan cards, the packs, and
 * what each card's button does. A card joins the app's copy with the live
 * price (`usePricing`) at the interval shown. It is marked current,
 * requested, an upgrade or a downgrade against the subscription
 * (`useBilling`), by its plan and interval.
 *
 * A card's button opens a checkout with the address's campaign, confirms a
 * subscriber's switch in one step, or cancels. For a visitor it is a sign-in
 * link that comes back to the plan they picked. Actions run one at a time,
 * and a failure is kept in `error` instead of thrown.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * import { usePricingTable } from '#backend/headless'
 *
 * const table = usePricingTable()
 * </script>
 * <template>
 *   <article v-for="plan in table.plans.value" :key="plan.key" v-bind="table.bind.planCard(plan)">
 *     <h3>{{ plan.name }} <small v-if="plan.isCurrent">Current</small></h3>
 *     <p>{{ plan.price }}</p>
 *     <button v-if="!plan.isCurrentPrice" v-bind="table.bind.planAction(plan)">Choose {{ plan.name }}</button>
 *   </article>
 *   <p v-if="table.errorText.value" role="alert">{{ table.errorText.value }}</p>
 * </template>
 * ```
 */
export function usePricingTable(options: UsePricingTableOptions = {}): UsePricingTableReturn {
  const billing = useBilling()
  const credits = useCredits()
  const campaign = useCampaign()
  // The promotion the table shows: the option's, else the campaign link's code.
  const discounts = pageDiscounts(campaign, () => toValue(options.discount))
  const pricing = usePricing({ discount: discounts.asked })
  // A subscriber's switch keeps the subscription's currency (the provider's
  // rule), so its confirmation states the price in it: the page's where it is
  // in it, else read apart, in the browser, only while the page shows another.
  const planSwitch = usePlanSwitch({ labels: () => toValue(options.labels), pricing })
  const route = useRoute()
  const { isAuthenticated } = useAuthSession()
  const config = useBackendConfig()
  const labels = useLabels('pricing', () => toValue(options.labels))
  const { t, locale } = labels
  const login = usePagePath('login')
  const uid = options.id ?? useId()
  const redirect = () => toValue(options.redirect) !== false

  const pending: Ref<string | null> = ref(null)
  // What the running action waits for, announced by the status region.
  const progress: Ref<(() => string) | null> = ref(null)
  const failure = ref<BackendError | null>(null)
  // How to word the last action's failure: read when it renders, so a locale switch rewords it.
  const failureText: Ref<(() => string) | null> = ref(null)

  // The interval shown: the caller's, else the one picked here, else the
  // address's (`?interval=year`) when a plan sells at it, else monthly.
  const picked = ref<PricingInterval | null>(null)
  const interval = computed<PricingInterval>(() => toValue(options.interval) ?? picked.value ?? pricing.interval.value)
  const setInterval = (next: PricingInterval) => {
    picked.value = next
    options.onIntervalChanged?.(next)
  }

  // The app's copy decides which cards and in which order; without any,
  // every plan and pack on sale, in catalog order.
  const planCards = computed<PricingPlan[]>(() => toValue(options.plans) ?? (config.billing.plans.length > 0 ? asWritten<PricingPlan[]>(config.billing.plans) : (pricing.plans.value ?? []).map(plan => ({ key: plan.key }))))
  const packCards = computed<CreditPack[]>(() => toValue(options.packs) ?? (config.billing.packs.length > 0 ? asWritten<CreditPack[]>(config.billing.packs) : (pricing.packs.value ?? []).map(pack => ({ key: pack.key }))))
  const contact = computed<PricingContact | null>(() => {
    const given = toValue(options.contact)
    return given === undefined ? (config.billing.contact ? asWritten<PricingContact>(config.billing.contact) : null) : given
  })

  // The promotion that runs now, by the page's clock: none from the moment the server refuses it.
  const promotion = computed(() => (discounts.offers() ? pricing.activePromotion.value : undefined))

  // The plan and interval the subscription is on: a price the catalog no
  // longer sells still reads as its plan's key, so its card stays current.
  // A gifted plan is no subscription to cancel or switch: its holder's cards
  // are offers, its own plan's included, whose checkout replaces the pass.
  // Nor is a plan held for good: another plan's holder-to-be checks it out.
  const owned = computed(() => billing.subscription.value?.owned !== undefined)
  const held = computed(() => (billing.pass.value || owned.value ? null : billing.subscription.value ?? null))
  const paying = computed(() => billing.isSubscribed.value && !owned.value)
  // The plan or pack a link asked for (`?plan=<key>`, as `<UpgradePrompt>` sends it): its card is marked.
  const asked = (kind: 'plan' | 'pack') => (typeof route.query[kind] === 'string' ? route.query[kind] : undefined)

  // What the customer pays per month today, so a plan card can say whether
  // switching to it is a step up or down rather than an unlabelled "switch".
  const currentMonthly = computed(() => {
    const now = held.value
    if (!now?.interval) return undefined
    return pricing.plans.value?.find(plan => plan.key === now.plan)?.prices[now.interval]?.monthly
  })

  /** Whether a plan costs more or less per month than today's: neither while today's price is unknown. */
  const directionOf = (now: number | undefined, then: number) => ({ isUpgrade: now !== undefined && then > now, isDowngrade: now !== undefined && then < now })

  /** The currency a plan's price reads in. The free plan is free in every one: in the page's, whatever its product's. */
  const currencyOf = (offer: Plan, own: string) => (offer.free ? pricing.currency.value ?? own : own)

  /** The plan's limits in words, in catalog order: "Projects: 3". One it allows none of is left out. */
  const limitsOf = ({ quotas }: Plan) => pricing.quotas.value.flatMap(({ key, description }) => {
    const limit = quotas && Object.hasOwn(quotas, key) ? quotas[key] : undefined
    if (!limit) return []
    const quota = capitalized(description, locale.value)
    return [limit === 'unlimited' ? t('unlimited', { quota }) : t('limit', { quota, limit: formatNumber(limit, undefined, locale.value) })]
  })

  /** A card's line of copy: the app's own, else the catalog's description. */
  const blurbOf = (card: { blurb?: string }, offer: { description: string | null }) => {
    const blurb = card.blurb ?? offer.description
    return blurb ? { blurb } : {}
  }

  function resolvePlan(card: PricingPlan, offer: Plan): ResolvedPlan | null {
    // The interval the card shows: an archived price only to its subscriber.
    const at = shownInterval(offer, interval.value, held.value?.plan === offer.key ? held.value.interval ?? undefined : undefined)
    if (!at) return null
    const priceAt = offer.prices[at]!
    // The free plan is no subscription, and the one held without one.
    const isCurrent = billing.pass.value === null && billing.plan.value === offer.key
    const scheduledFor = planSwitch.scheduledFor(offer.key, at) ?? undefined
    return {
      ...card,
      ...blurbOf(card, offer),
      offer,
      name: offer.name,
      interval: at,
      priceAt,
      price: formatMoney(priceAt.amount, currencyOf(offer, priceAt.currency), locale.value),
      ...(priceAt.credits ? { credits: priceAt.credits } : {}),
      ...(priceAt.savings === undefined ? {} : { savings: priceAt.savings }),
      ...(priceAt.trial ? { trial: priceAt.trial } : {}),
      features: card.features ?? [...limitsOf(offer), ...offer.features],
      isCurrent,
      isCurrentPrice: isCurrent && held.value?.interval === at,
      ...(scheduledFor ? { scheduledFor } : {}),
      isRetired: offer.retired,
      isFree: offer.free === true,
      isOwned: billing.owns({ plan: offer.key }),
      isRequested: asked('plan') === card.key,
      ...directionOf(isCurrent ? undefined : currentMonthly.value, priceAt.monthly),
      // Offered only where a checkout would take it: never on a paying
      // subscriber's cards, whose plan change goes through without one.
      ...(promotion.value && priceAt.promotion && !isCurrent && !paying.value ? { promotion: priceAt.promotion } : {}),
    }
  }

  const plans = computed<ResolvedPlan[]>(() => {
    const offers = new Map((pricing.plans.value ?? []).map(plan => [plan.key, plan]))
    return planCards.value.flatMap((card) => {
      const offer = offers.get(card.key)
      const plan = offer ? resolvePlan(card, offer) : null
      // A retired plan is its subscribers' alone.
      return plan && (!plan.isRetired || plan.isCurrent) ? [plan] : []
    })
  })
  // While billing is not launched on the deployment, nothing is on sale.
  const onSale = computed(() => pricing.launched.value !== false)
  /** What a pack that sells a plan for good says of it: its name, and that the subscription to it, or to one it covers, ends. */
  function planOf({ plan, covers }: Pack): Pick<ResolvedPack, 'planName' | 'endsSubscription'> {
    const name = pricing.plans.value?.find(entry => entry.key === plan)?.name
    const now = held.value
    return {
      ...(name === undefined ? {} : { planName: name }),
      endsSubscription: now !== null && !now.free && !now.cancelAtPeriodEnd && covers?.includes(now.plan) === true,
    }
  }
  const allPacks = computed<ResolvedPack[]>(() => {
    const offers = new Map((pricing.packs.value ?? []).map(pack => [pack.key, pack]))
    return packCards.value.flatMap((card) => {
      const offer = offers.get(card.key)
      if (!offer) return []
      return [{
        ...card,
        ...blurbOf(card, offer),
        offer,
        name: offer.name,
        price: formatMoney(offer.amount, offer.currency, locale.value),
        ...(offer.credits ? { credits: offer.credits.units } : {}),
        ...(offer.perCredit === undefined ? {} : { perCredit: formatUnitPrice(offer.perCredit, offer.currency, locale.value) }),
        ...(offer.lessPerCredit === undefined ? {} : { lessPerCredit: offer.lessPerCredit }),
        ...planOf(offer),
        features: card.features ?? offer.features ?? [],
        isOwned: billing.owns({ pack: offer.key }),
        isRequested: asked('pack') === card.key,
        isBestValue: offer.isBestValue,
        ...(promotion.value && offer.promotion ? { promotion: offer.promotion } : {}),
      }]
    })
  })
  const packs = computed(() => allPacks.value.filter(pack => !isLifetimePack(pack.offer)))
  const lifetime = computed(() => allPacks.value.filter(pack => isLifetimePack(pack.offer)))
  const currentPlan = computed(() => plans.value.find(plan => plan.isCurrent) ?? null)
  // Whether the entity has a plan is not known yet (loading), or could not be
  // read: nothing may offer a first subscription or a trial until it is, or a
  // subscriber could start a second one.
  const unknownPlan = computed(() => billing.subscription.value === undefined)
  // Why the pricing could not be read, else why the subscription could not.
  const readError = computed(() => {
    if (pricing.error.value) return pricing.error.value
    return unknownPlan.value && !billing.isLoading.value ? billing.error.value : null
  })

  /**
   * Run one action, one at a time. A second press of a busy button does
   * nothing: the button stays focusable (`aria-disabled`) rather than
   * `disabled`, which would drop focus to the page. Nor does any other press
   * while an action runs: `pending` holds one key, and the first action's end
   * would clear the second's.
   */
  async function run(key: string, busy: () => string, action: () => Promise<unknown>) {
    if (pending.value !== null) return
    failure.value = null
    failureText.value = null
    pending.value = key
    progress.value = busy
    try {
      await action()
    }
    catch (e) {
      failure.value = failureOf(e)
      failureText.value = () => labels.errorMessage(e)
      options.onError?.(failure.value)
    }
    finally {
      pending.value = null
      progress.value = null
    }
  }

  const planByKey = (key: string) => plans.value.find(plan => plan.key === key)

  /**
   * A checkout with the address's campaign, its discount code and UTM, in the
   * currency the card's price shows in: the table's own promotion goes in
   * the code's place on a price it is offered on, one discount per
   * checkout. One the server refuses leaves the cards, and the next press
   * buys at the regular price.
   */
  const { payIn, withCampaign } = pricingCheckout({
    campaign,
    discounts,
    active: () => pricing.activePromotion.value,
    currencies: () => pricing.currencies.value,
  })

  // The EU soft opt-in's box, under the checkout buttons while a topic takes it: ticked, the paid order joins no topic.
  const emailOptOut = ref(false)
  const showsEmailOptOut = computed(() => billing.softOptIn?.value === true && isAuthenticated.value && billing.canManage.value)
  /** What a checkout says of the box: only where it showed. */
  const optOut = () => (showsEmailOptOut.value ? { emailOptOut: emailOptOut.value } : {})

  const consent = useDigitalConsent(() => (isAuthenticated.value && billing.canManage.value ? allPacks.value.filter(pack => !pack.isOwned).map(pack => pack.offer) : false))
  // A subscriber switches plans, which agreed to this already; a gifted plan's holder buys one.
  const planConsent = useDigitalConsent(() => plans.value.some(plan => !plan.isFree && !plan.isOwned) && isAuthenticated.value && billing.canManage.value && (!paying.value || billing.pass.value !== null), 'plan')

  /** Where a checkout of this kind returns, when the `successUrl` option names it. */
  function returnTo(kind: 'plan' | 'pack', key: string): { successUrl?: string } {
    const wanted = toValue(options.successUrl)?.[kind]
    if (wanted === undefined) return {}
    const item = kind === 'plan' ? pricing.plans.value?.find(entry => entry.key === key) : pricing.packs.value?.find(entry => entry.key === key)
    if (!item) return {}
    const url = typeof wanted === 'string' ? wanted : (wanted as (item: Plan | Pack) => string)(item)
    return { successUrl: onSite(url) }
  }
  const opened = (url: string | undefined) => {
    if (!redirect() && url) options.onCheckoutOpened?.(url)
  }

  const subscribeAt = (key: string, at?: PricingInterval) => run(key, () => t('checkingOut'), async () => {
    const plan = planByKey(key)
    if (!plan) return
    const agreed = planConsent.option()
    opened(await withCampaign(Boolean(plan.promotion), campaignOptions => billing.checkout({ plan: plan.key, interval: at ?? plan.interval }, { redirect: redirect(), ...payIn(plan.priceAt.currency), ...agreed, ...optOut(), ...returnTo('plan', key), ...campaignOptions })))
  })
  const subscribe = (key: string) => subscribeAt(key)
  const switchAt = (key: string, at?: PricingInterval) => run(key, () => t('changing'), async () => {
    const plan = planByKey(key)
    if (!plan) return
    await planSwitch.switchTo(plan.key, at ?? plan.interval)
    change.settle()
    options.onPlanChanged?.(key)
  })
  const switchTo = (key: string) => switchAt(key)
  /** A gifted plan's holder moves to another plan by checking it out: the checkout replaces the pass in place. */
  async function checkOutFromPass(key: string, at?: PricingInterval): Promise<void> {
    await subscribeAt(key, at)
    if (failure.value === null) change.settle()
  }

  /** Move to a plan's price at once, at the interval `at` or else the one shown: a subscriber's switch, or a gifted plan's holder's checkout. */
  const move = (key: string, at?: PricingInterval) => (billing.pass.value === null ? switchAt(key, at) : checkOutFromPass(key, at))

  const confirm = createCancelConfirm({
    family: 'pricing',
    titleTag: 'p',
    partId: part => `${uid}-cancel-${part}`,
    isBusy: () => pending.value !== null && pending.value === currentPlan.value?.key,
    confirm: () => currentPlan.value && cancelPlan(currentPlan.value.key),
    t,
    endsOn: () => formatDate(billing.subscription.value?.currentPeriodEnd, { dateStyle: 'medium' }, locale.value) || null,
  })
  const change = createPlanChangeConfirm({
    family: 'pricing',
    titleTag: 'p',
    partId: part => `${uid}-change-${part}`,
    isBusy: () => pending.value !== null && pending.value === change.target.value?.plan,
    change: planSwitch,
    // The price the group named, whatever interval the table shows by now.
    confirm: target => move(target.plan, target.interval),
    t,
    date: value => formatDate(value, { dateStyle: 'medium' }, locale.value) || null,
    gifted: target => t('changeGifted', { price: target.price }),
  })
  function cancelPlan(key: string): Promise<void> {
    return run(key, () => t('canceling'), async () => {
      await billing.cancel(shownSubscription(billing))
      confirm.settle()
      options.onCanceled?.()
    })
  }
  const uncancelPlan = (key: string) => run(key, () => t('uncanceling'), async () => {
    await billing.uncancel(shownSubscription(billing))
    options.onUncanceled?.()
  })
  const buyPack = (key: string) => run(key, () => t('checkingOut'), async () => {
    const pack = allPacks.value.find(item => item.key === key)
    if (!pack || pack.isOwned) return
    const agreed = consent.option(pack.offer)
    opened(await withCampaign(Boolean(pack.promotion), campaignOptions => credits.topUp(pack.key, { redirect: redirect(), ...payIn(pack.offer.currency), ...agreed, ...optOut(), ...returnTo('pack', key), ...campaignOptions })))
    options.onToppedUp?.(key)
  })
  const openPortal = () => run('portal', () => t('openingPortal'), async () => {
    await billing.portal({ redirect: true })
  })

  // Back to this very address after signing in: a campaign's discount and
  // UTM, and a deep link's `?plan=`, ride along in the query.
  const loginPath = computed(() => `${login.value ?? ''}?redirect=${encodeURIComponent(route.fullPath)}`)
  /** The sign-in page, coming back to this address with what was picked in it, so its card is marked and shown. */
  function signInPath(picked: { plan: string, interval: PricingInterval } | { pack: string }): string {
    const query = new URLSearchParams(Object.entries(route.query).flatMap(([key, value]) => (typeof value === 'string' && !['plan', 'pack', 'interval'].includes(key) ? [[key, value]] : [])))
    for (const [key, value] of Object.entries(picked)) query.set(key, value)
    return `${login.value ?? ''}?redirect=${encodeURIComponent(`${route.path}?${query}${route.hash ?? ''}`)}`
  }

  // A member who manages none of the workspace's billing gets no button the
  // server would refuse: one note instead.
  const manages = () => !isAuthenticated.value || billing.canManage.value

  /** `'7-day free trial'` — the length comes from the live product, the words from `pricing.trial.<interval>`. */
  const trialText = (trial: PlanTrial): string =>
    t(`trial.${trial.interval}` as LabelKey<BackendLabels['pricing']>, { count: trial.count })

  // A session is known before the billing answers: until it does, the server's render and the browser's first one offer no trial alike.
  const offersTrial = (plan: ResolvedPlan): boolean => plan.trial != null && !plan.isCurrent && billing.canTrial.value && (billing.isReady.value || !isAuthenticated.value)

  /**
   * What a subscriber's card of another plan, or of their own at the other
   * interval, shows. A switch asks first: a subscriber's what `changeOf`
   * previews, a gifted plan's holder's that it is a checkout; one the preview
   * cannot describe goes at once. One to a plan with no price in the
   * subscription's currency is none the provider makes; one whose price in it
   * is still being read waits, and a retired plan is never switched to.
   * While a trial holds the plan, the card says so instead.
   */
  function switchAction(plan: ResolvedPlan): PlanAction {
    if (planSwitch.holdReason.value && !plan.isRetired) return { kind: 'note', hook: 'plan-held', text: planSwitch.holdReason.value }
    const target = planSwitch.targetFor(plan.key, plan.interval)
    if (target === undefined || (plan.isCurrent && plan.isRetired)) return { kind: 'none' }
    // Name the direction when the prices say which way it goes; fall back
    // to a neutral "switch" when the current price is unknown.
    const intent = plan.isUpgrade ? 'upgrade' : plan.isDowngrade ? 'downgrade' : 'switch'
    const idle = plan.isCurrent ? t(`switchInterval.${plan.interval}` as LabelKey<BackendLabels['pricing']>) : t(intent, { plan: plan.name })
    const button = { intent, idle, busy: t('changing') }
    if (target === null) return { kind: 'button', ...button, run: () => {}, unavailable: true }
    const asks = billing.pass.value !== null || billing.changeOf({ plan: plan.key, interval: plan.interval }) !== null
    return asks ? { kind: 'change', ...button, target } : { kind: 'button', ...button, run: () => switchTo(plan.key) }
  }

  // The free plan's card has no button: the workspace is on it until it
  // buys a plan, and back on it when that one ends, which a paid
  // subscriber's card says. Whoever holds a plan for good never comes back to it.
  function freeAction(plan: ResolvedPlan): PlanAction {
    const returns = paying.value && !plan.isCurrent && !billing.owned.value.some(pack => pack.plan)
    return returns ? { kind: 'note', hook: 'plan-returns', text: t('returnsToFree') } : { kind: 'none' }
  }

  /** What a plan card's action area shows: a sign-in link, a note, or the plan's own button. */
  function planAction(plan: ResolvedPlan): PlanAction {
    if (!isAuthenticated.value) return { kind: 'sign-in', href: signInPath({ plan: plan.key, interval: plan.interval }), text: t(plan.isFree ? 'signInFree' : 'signIn') }
    if (!manages()) return { kind: 'none' }
    if (plan.isFree) return freeAction(plan)
    if (plan.isOwned) return { kind: 'note', hook: 'plan-owned', text: t('owned') }
    if (plan.isCurrentPrice) {
      return billing.cancelAtPeriodEnd.value
        ? { kind: 'button', intent: 'uncancel', idle: t('uncancel'), busy: t('uncanceling'), run: () => uncancelPlan(plan.key) }
        : { kind: 'cancel' }
    }
    // The subscription moves here when its period ends: say when, rather than
    // offer the same change again.
    if (plan.scheduledFor) return { kind: 'note', hook: 'plan-scheduled', text: t('scheduled', { date: formatDate(plan.scheduledFor, { dateStyle: 'medium' }, locale.value) }) }
    if (paying.value) return switchAction(plan)
    const trial = offersTrial(plan) ? plan.trial : null
    // Unavailable, not busy, while the plan is unknown: nothing may start a plan until the current one is known.
    return { kind: 'button', intent: 'subscribe', idle: trial ? trialText(trial) : t('subscribe'), busy: t('checkingOut'), run: () => subscribe(plan.key), trial: Boolean(trial), unavailable: unknownPlan.value }
  }

  /** What a press of the plan's button does, from what its card offers: `null` for nothing, a cancellation included, which asks first. */
  function pressOf(key: string): (() => unknown) | null {
    const plan = planByKey(key)
    if (!plan) return null
    const action = planAction(plan)
    if (action.kind === 'sign-in') return () => navigateTo(action.href)
    if (action.kind === 'change') return () => move(key)
    return action.kind === 'button' && !action.unavailable ? action.run : null
  }

  /** What a promotion takes off one payment: its percentage, else its amount in the price's currency. */
  function promotionOff(offer: PricedOffer, currency: string): string {
    const percent = promotion.value?.percentOff
    if (percent === undefined) return formatMoney(offer.off, currency, locale.value)
    return formatPercent(percent / 100, 2, locale.value)
  }

  const isPending = computed(() => pending.value !== null)
  const error = computed(() => failure.value ?? readError.value)

  return {
    pricing,
    billing,
    credits,
    labels,
    plans,
    packs,
    lifetime,
    currentPlan,
    contact,
    interval,
    intervals: pricing.intervals,
    setInterval,
    currency: pricing.currency,
    currencies: pricing.currencies,
    setCurrency: pricing.setCurrency,
    promotion,
    onSale,
    switchesInterval: computed(() => onSale.value && pricing.intervals.value.length >= 2),
    switchesCurrency: computed(() => onSale.value && pricing.currencies.value.length >= 2),
    isAuthenticated: computed(() => isAuthenticated.value),
    loginPath,
    manages,
    pending,
    // Busy while the pricing loads, while an action (checkout, switch, cancel,
    // portal) is in flight, and while a return from checkout reads the new plan.
    isLoading: computed(() => (isAuthenticated.value && billing.isLoading.value) || pricing.isLoading.value || pending.value !== null || billing.isFinishingCheckout.value),
    isReady: computed(() => pricing.isReady.value && (billing.isReady.value || !isAuthenticated.value)),
    isPending,
    error,
    errorText: computed(() => failureText.value?.() ?? (readError.value ? labels.errorMessage(readError.value) : null)),
    statusText: computed(() => progress.value?.() ?? (billing.isFinishingCheckout.value ? t('finishingPurchase') : billing.hasFailedCheckout.value ? t('paymentFailed') : '')),
    subscribe,
    switchTo,
    cancelPlan,
    uncancelPlan,
    buyPack,
    openPortal,
    planAction,
    packSignIn: pack => signInPath({ pack: pack.key }),
    confirm,
    change,
    digitalConsent: consent.agreed,
    asksConsent: pack => consent.asks(pack.offer),
    showsDigitalConsent: consent.shows,
    planConsent: planConsent.agreed,
    showsPlanConsent: planConsent.shows,
    emailOptOut,
    showsEmailOptOut,
    offersTrial,
    trialText,
    // A plan price's promotion: its terms and then the regular price ("20% off
    // for 3 months, then $10 /mo"). No struck-through price and no countdown.
    planPromotion: (plan) => {
      const offer = plan.promotion
      const terms = promotion.value
      if (!offer || !terms) return null
      const off = promotionOff(offer, plan.priceAt.currency)
      const price = `${plan.price}${t(`period.${plan.interval}` as LabelKey<BackendLabels['pricing']>)}`
      return terms.duration === 'forever'
        ? t('promotion.forever', { off })
        : terms.duration === 'repeating' && terms.months !== undefined
          ? t('promotion.months', { off, count: terms.months, price })
          : t('promotion.once', { off, price })
    },
    packPromotion: (pack) => {
      const offer = pack.promotion
      if (!offer || !promotion.value) return null
      return t('promotion.pack', { off: promotionOff(offer, pack.offer.currency), price: formatMoney(offer.amount, pack.offer.currency, locale.value) })
    },
    promotionEnds: () => {
      const ends = promotion.value?.endsAt
      return ends ? t('promotion.ends', { date: formatDate(ends, { dateStyle: 'medium' }, locale.value) }) : null
    },
    bind: pricingBindings({
      interval,
      setInterval,
      pending,
      manages,
      press: plan => pressOf(plan.key),
      planLabel: plan => planByKey(plan.key)?.name ?? plan.name,
    }),
  }
}
