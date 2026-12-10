import type { FunctionReference } from 'convex/server'
import { computed, ref, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { navigateTo, useRequestHeaders, useRoute, useState } from '#imports'
import { CATALOG_INTERVALS, type CatalogInterval } from '../../../convex/billing/catalog.js'
import { backendError } from '../../../convex/core/errors.js'
import type { PricedPack, PricedPlan, PricedPromotion, Pricing } from '../../../convex/billing/types/records.js'
import type { BackendError } from '../../core/utils/backend-error'
import { awaitable, useLiveQuery } from '../../core/utils/live-query'
import { useActiveLocale } from '../../core/utils/active-locale'
import { currencyCode, visitorCurrency } from '../utils/currency'
import { diagnostics } from '../../core/utils/diagnostics'
import { useBackendNamespace } from '../../core/utils/namespace'
import { askedInterval, onSite, pricingBindings, promotionRuns, shownInterval, usePageClock, type PricingBindings } from '../utils/pricing-bindings'
import { useAuthSession } from '../../auth/utils/auth-session'
import { CONFIRMED_PRORATION } from '../utils/plan-change-confirm'
import { type CampaignCheckoutOptions, pricingCheckout } from '../utils/pricing-checkout'
import { pricingStructuredData } from '../utils/pricing-seo'
import { useBilling, type CheckoutOptions } from './use-billing'
import { useCampaign } from './use-campaign'
import { useBackendPagePath } from '../../core/composables/use-backend-page-path'

export type { PricingBindings } from '../utils/pricing-bindings'

export type { PricedCredits, PricedOffer, PricedPack, PricedPlan, PricedPlanPrice, PricedPromotion, PricedTrial, Pricing } from '../../../convex/billing/types/records.js'

/** A billing interval a plan is priced at. */
export type PricingInterval = CatalogInterval

/**
 * Where a checkout returns once paid: a path on the site (`/settings`) or a
 * full URL on its own origin, or a function of what was bought that answers
 * one (`plan => '/welcome?plan=' + plan.key`).
 */
export type PricingSuccessUrl<Item> = string | ((item: Item) => string)

/** Where each kind of checkout returns to ({@link UsePricingOptions.successUrl}). */
export interface PricingSuccessUrls {
  /** A plan's checkout. Default: back to the page it started on. */
  plan?: PricingSuccessUrl<PricedPlan>
  /** A credit pack's checkout. Default: back to the page it started on. */
  pack?: PricingSuccessUrl<PricedPack>
}

/** Options for {@link usePricing}. */
export interface UsePricingOptions {
  /** Override the injected `api.billing.getPricing` reference. */
  api?: { getPricing?: FunctionReference<'query', 'public', { currency?: string, discount?: string }, Pricing> }
  /**
   * The currency to show prices in, lower-case ISO 4217, over the
   * visitor's: what a page that knows it passes (`'eur'`). One the
   * catalog does not price shows the catalog's own.
   */
  currency?: MaybeRefOrGetter<string | undefined>
  /**
   * A public promotion to show (`'launch'`): its key, or its code as a
   * campaign link carries it. Its terms come back as `promotion`, and each
   * price and pack it applies to carries its `promotion` offer. A name that
   * is no public promotion of the catalog shows none.
   */
  discount?: MaybeRefOrGetter<string | undefined>
  /**
   * Read the pricing on the server too, so the page's HTML carries it
   * (default `true`). `false` reads it in the browser only, without
   * holding up the page: for something that only sometimes needs it, like
   * a banner that sits in a layout — and for a pricing page served from a
   * cache or prerendered, whose HTML would carry the currency guessed for
   * the request that rendered it to every visitor.
   */
  server?: boolean
  /**
   * While this is `false` the pricing is not read, nor kept live (default
   * `true`): for something that needs it only some of the time, like a
   * banner that shows only while the balance is low.
   */
  enabled?: MaybeRefOrGetter<boolean>
  /**
   * Where a checkout returns once paid, per kind: a plan's to a welcome
   * page, a pack's to the credits, say. A path is on the site. Read by
   * `bind.planAction`'s checkout and answered by `successUrlFor` for a
   * checkout of your own. Default: back to the page it started on.
   */
  successUrl?: PricingSuccessUrls
  /**
   * Build the actions `bind.planAction` runs (default `true`): a view
   * that runs its own, as `<PricingTable>` does, turns them off.
   *
   * @internal
   */
  actions?: boolean
}

/** What {@link usePricing} returns. */
export interface UsePricingReturn {
  /**
   * The plans, in catalog order, retired ones included and marked (their
   * subscribers still see their card): `undefined` until the pricing loads.
   */
  plans: ComputedRef<PricedPlan[] | undefined>
  /** The credit packs on sale, in catalog order: `undefined` until the pricing loads. */
  packs: ComputedRef<PricedPack[] | undefined>
  /**
   * The intervals a plan on sale is priced at by a price that still sells,
   * monthly first: what a monthly / yearly switch offers.
   */
  intervals: ComputedRef<PricingInterval[]>
  /**
   * The currency the prices are in: the one chosen (`setCurrency`, a
   * `?currency=` in the address, the `currency` option), else the
   * visitor's — from the country their request comes from, else their
   * language's region — when the catalog prices it, else the catalog's own.
   * `undefined` until the pricing loads.
   */
  currency: ComputedRef<string | undefined>
  /** Every currency the catalog prices in, its own first: what a currency switch offers. */
  currencies: ComputedRef<string[]>
  /**
   * The promotion asked for (`discount`) with its real terms and dates;
   * `undefined` without one, whether it runs now or not: `activePromotion`
   * is the one that does.
   */
  promotion: ComputedRef<PricedPromotion | undefined>
  /**
   * The promotion asked for, while it runs: from its `startsAt` to its
   * `endsAt`, by the page's clock — the moment the page rendered on the
   * server while the browser hydrates it, so the server's HTML and the
   * hydration agree on it, then the browser's own time once the page is on
   * screen, and the time a client-side visit enters the page at. `undefined`
   * before it starts, after it ends, and without one.
   */
  activePromotion: ComputedRef<PricedPromotion | undefined>
  /**
   * The plan the address asks for (`?plan=<key>`, as `<UpgradePrompt>`
   * links to it), when the pricing has a plan by that key: the card to mark
   * and bring into view. `undefined` without one.
   */
  requested: ComputedRef<string | undefined>
  /**
   * Where a checkout of this kind returns, as an absolute URL on the site:
   * the `successUrl` option's for it, else `undefined` (the checkout's
   * own default, the current page). Pass it as `checkout`'s `successUrl`.
   */
  successUrlFor: (kind: 'plan' | 'pack', key: string) => string | undefined
  /**
   * Whether billing sells on this deployment yet: `false` on a production
   * deployment whose billing is not launched (no provider token, or no
   * production catalog), where `<PricingTable>` reads "Plans open soon"
   * and every checkout is refused (`unavailable`, reason `not_launched`).
   * Hide your own pricing and gift links on it. `undefined` until the
   * pricing loads; a backend older than 0.3 reads as launched.
   */
  launched: ComputedRef<boolean | undefined>
  /**
   * The free plan's welcome credits: what each person gets once
   * (`credits: { once: true }` in the catalog), with the meter's unit.
   * `undefined` while the pricing loads, or when the catalog grants none.
   */
  welcome: ComputedRef<PricedPlan['welcome']>
  /** Show the prices in another currency, for this visit; a checkout from the pricing table pays in it. */
  setCurrency: (currency: string) => void
  /** `true` until the pricing has loaded (`false` once the read failed, and while it is not enabled). */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** Why the pricing could not be read, else `null`. The read never throws. */
  error: ComputedRef<BackendError | null>
  /**
   * The pack to offer someone short of `units` credits: the smallest that
   * covers them, else the largest there is — on `meter` when one is named.
   * `undefined` while the pricing loads, or with no pack on that meter.
   * What an `insufficient_credits` refusal's call to action preselects
   * (`need - balance`), and the low-credits notice too.
   */
  packFor: (units: number, meter?: string) => PricedPack | undefined
  /** Read the pricing again. It is live already; this is for a retry after a failure. */
  refresh: () => Promise<void>
  /**
   * Check a plan out, at the price its card shows (the `interval` shown,
   * else the one it sells at), or a credit pack, the way `<PricingTable>`
   * does: with the address's campaign (`useCampaign`), the promotion this
   * pricing shows (`discount`) in the place of the campaign link's code on
   * a price it is offered on, one discount per checkout, and, when the
   * server refuses that discount, once more without it, so a dead code never
   * blocks the purchase; in the currency the price shows in where the
   * catalog prices more than one; back where `successUrl` says. A plan's
   * promotion is not offered to a paying subscriber, whose plan changes
   * rather than checks out (`usePlanChange`). `options` go with it, over
   * what it picks; a discount of their own goes in the campaign's place.
   * Resolves the checkout's URL, opened in this tab unless `options` say
   * `redirect: false`. Rejects with what the call threw, and as
   * `invalid_input` (`field` `plan` or `pack`) for a key nothing on
   * sale has. A visitor signs in first: `bind.planAction` takes them there.
   */
  checkout: (kind: 'plan' | 'pack', key: string, options?: CheckoutOptions) => Promise<string>
  /**
   * The plans and packs on sale as schema.org `Product`s with an `Offer`
   * per price, for a `<script type="application/ld+json">` of a pricing
   * page of your own: each price in the currency's main unit with its own
   * digits (19.99 USD, 1999 JPY), a plan's with its billing period. A
   * retired plan and an archived price are left out, since nobody new can
   * buy them. What the packaged `/pricing` page carries with an SEO module
   * installed. `undefined` until the pricing loads.
   */
  structuredData: ComputedRef<Record<string, unknown> | undefined>
  /**
   * The interval the plans show: the address's `?interval=` when a plan
   * sells at it, else monthly when a plan is priced by the month, until
   * `setInterval` picks another.
   */
  interval: Ref<PricingInterval>
  /** Show the plans at another interval. */
  setInterval: (interval: PricingInterval) => void
  /** The key of the plan whose action runs (checkout or a plan change), else `null`. */
  pending: Ref<string | null>
  /**
   * Attribute and handler bags for markup of your own: `periodSwitch`,
   * `planCard(plan)`, `planAction(plan)` and `packCard(pack)`. Spread
   * each with `v-bind`; they carry the accessibility attributes and the
   * actions the packaged table has. `planAction` asks nothing first: a
   * subscriber's press switches at once with `proration: 'invoice'`,
   * the switch `useBilling().changeOf` describes and the packaged
   * confirmations make, so a step of your own before it can say what it
   * does; a gifted plan's holder checks the plan out, which ends the gift.
   */
  bind: PricingBindings
}

/** The smallest pack whose credits cover `units`, else the largest; packs without credits never. */
function smallestCovering(packs: PricedPack[], units: number, meter?: string): PricedPack | undefined {
  const candidates = packs
    .filter(pack => pack.credits && (meter === undefined || pack.credits.meter === meter))
    .sort((a, b) => a.credits!.units - b.credits!.units || a.amount - b.amount)
  return candidates.find(pack => pack.credits!.units >= units) ?? candidates.at(-1)
}

/**
 * The currency a visitor's request suggests — the country it comes from,
 * else the region of the app's language, else of their browser's — read
 * once on the server and carried to the browser in the page's payload. A
 * page served from a cache or prerendered carries the guess of the request
 * that rendered it: read such a page with `server: false`, or pass
 * `currency`.
 */
function useDetectedCurrency() {
  const activeLocale = useActiveLocale()
  return useState<string | null>('backend:pricing:detected-currency', () => {
    if (import.meta.server) {
      return visitorCurrency(useRequestHeaders(['x-vercel-ip-country', 'cf-ipcountry', 'accept-language']), activeLocale()) ?? null
    }
    return visitorCurrency({ 'accept-language': typeof navigator === 'undefined' ? undefined : navigator.languages?.join(',') }, activeLocale()) ?? null
  })
}

/**
 * The app's plans and credit packs as a pricing page shows them — every
 * plan with its monthly and yearly price, what a year saves, its trial and
 * the credits it grants per cycle; every pack with its price per credit and
 * which is the best value — read through the scaffolded `getPricing`, in
 * the visitor's currency where the catalog prices it. The figures are the
 * live products' (`billing sync` loads them), never a copy in the page.
 *
 * Rendered on the server: the first read rides in the page's payload, so
 * `/pricing` arrives with its prices for a visitor and a crawler alike, and
 * the read then stays live. It is public — the same for everyone, signed in
 * or not.
 *
 * @example
 * ```vue
 * <script setup lang="ts">
 * const { plans, intervals } = usePricing()
 * const interval = ref<'month' | 'year'>('month')
 * </script>
 * <template>
 *   <article v-for="plan in plans?.filter(plan => !plan.retired)" :key="plan.key">
 *     <h3>{{ plan.name }}</h3>
 *     <p v-if="plan.prices[interval]">{{ formatMoney(plan.prices[interval].amount, plan.prices[interval].currency) }}</p>
 *   </article>
 * </template>
 * ```
 */
export function usePricing(options: UsePricingOptions = {}): UsePricingReturn & PromiseLike<UsePricingReturn> {
  const billing = useBackendNamespace<NonNullable<UsePricingOptions['api']>>('billing', 'usePricing', options.api)
  if (!billing?.getPricing) {
    if (diagnostics.enabled) {
      console.warn('[nuxt-backend] usePricing(): the backend exports no `getPricing`, so there is no pricing to show. Export it from backend/billing.ts with the rest of `billing.api` (npx nuxt-backend doctor checks the billing exports).')
    }
    return awaitable({
      plans: computed(() => []),
      packs: computed(() => []),
      intervals: computed(() => []),
      currency: computed(() => undefined),
      currencies: computed(() => []),
      promotion: computed(() => undefined),
      activePromotion: computed(() => undefined),
      requested: computed(() => undefined),
      successUrlFor: () => undefined,
      launched: computed(() => undefined),
      welcome: computed(() => undefined),
      setCurrency: () => {},
      isLoading: computed(() => false),
      isReady: computed(() => false),
      error: computed(() => null),
      packFor: () => undefined,
      refresh: async () => {},
      checkout: async (kind, key) => offSale(kind, key),
      structuredData: computed(() => undefined),
      ...intervalState(computed(() => []), () => undefined),
      bind: pricingBindings({ interval: ref('month'), setInterval: () => {}, pending: ref(null), manages: () => false, act: () => {} }),
    }, Promise.resolve())
  }
  const enabled = () => toValue(options.enabled) !== false
  const route = useRoute()
  const detected = useDetectedCurrency()
  // The visitor's pick, for this visit, shared by every pricing read.
  const picked = useState<string | null>('backend:pricing:currency', () => null)
  // The explicit choice first: the option, the visitor's pick, the address; then the guess.
  const wanted = () => currencyCode(toValue(options.currency)) ?? picked.value ?? currencyCode(route.query.currency) ?? detected.value ?? undefined
  const args = () => {
    if (!enabled()) return 'skip' as const
    const currency = wanted()
    const discount = toValue(options.discount)?.trim() || undefined
    return { ...(currency ? { currency } : {}), ...(discount ? { discount } : {}) }
  }
  // A browser-only read keeps a key of its own: one payload entry per way of reading.
  const read = useLiveQuery(billing.getPricing, args, { server: options.server === false ? { server: false, lazy: true, key: 'backend:pricing:client' } : true })
  const plans = computed(() => read.data.value?.plans)
  const intervals = computed(() => CATALOG_INTERVALS.filter(interval => (plans.value ?? []).some(plan => !plan.retired && plan.prices[interval] && !plan.prices[interval].archived)))
  const state = intervalState(intervals, () => route.query.interval)
  // The page's clock: the server's while hydrating, then the browser's.
  const now = usePageClock()
  const promotion = computed(() => read.data.value?.promotion)
  const activePromotion = computed(() => (promotion.value && promotionRuns(promotion.value, now.value) ? promotion.value : undefined))
  const successUrlFor = (kind: 'plan' | 'pack', key: string): string | undefined => {
    const wanted = options.successUrl?.[kind]
    if (wanted === undefined) return undefined
    const item = kind === 'plan' ? plans.value?.find(entry => entry.key === key) : read.data.value?.packs.find(entry => entry.key === key)
    if (!item) return undefined
    const url = typeof wanted === 'string' ? wanted : (wanted as (item: PricedPlan | PricedPack) => string)(item)
    return onSite(url)
  }
  const packs = computed(() => read.data.value?.packs)
  const actions = options.actions === false
    ? null
    : planActions(state, plans, packs, {
        asked: () => toValue(options.discount)?.trim() || undefined,
        active: () => activePromotion.value,
        currencies: () => read.data.value?.currencies ?? [],
        successUrl: successUrlFor,
      })
  return awaitable({
    plans,
    packs,
    currency: computed(() => read.data.value?.currency),
    currencies: computed(() => read.data.value?.currencies ?? []),
    promotion,
    activePromotion,
    requested: computed(() => {
      const key = route.query.plan
      return typeof key === 'string' && (plans.value ?? []).some(plan => plan.key === key) ? key : undefined
    }),
    successUrlFor,
    launched: computed(() => (read.data.value ? read.data.value.launched !== false : undefined)),
    welcome: computed(() => plans.value?.find(plan => plan.free)?.welcome),
    setCurrency: (currency) => {
      const code = currencyCode(currency)
      if (code) picked.value = code
    },
    intervals,
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
    packFor: (units, meter) => smallestCovering(read.data.value?.packs ?? [], units, meter),
    refresh: () => read.refresh(),
    checkout: actions?.checkout ?? (async () => {
      throw new Error('[nuxt-backend] usePricing({ actions: false }): this pricing builds no checkout.')
    }),
    structuredData: computed(() => (read.data.value ? pricingStructuredData(read.data.value) : undefined)),
    ...state,
    bind: actions?.bind ?? pricingBindings({ ...state, manages: () => false, act: () => {} }),
  }, read)
}

/** The refusal of a checkout of something not on sale. */
function offSale(kind: 'plan' | 'pack', key: string): never {
  throw backendError('invalid_input', { field: kind }, `[nuxt-backend] usePricing().checkout: the pricing has no ${kind} '${key}' on sale.`)
}

/** The interval a pricing view shows, and how to change it: the one picked, else the address's when a plan sells at it, else monthly. */
function intervalState(intervals: ComputedRef<PricingInterval[]>, query: () => unknown): Pick<UsePricingReturn, 'interval' | 'setInterval' | 'pending'> {
  const picked = ref<PricingInterval | null>(null)
  const asked = () => {
    const wanted = askedInterval(query())
    return wanted && intervals.value.includes(wanted) ? wanted : undefined
  }
  const interval = computed<PricingInterval>({
    get: () => picked.value ?? asked() ?? (intervals.value.includes('month') ? 'month' : intervals.value[0] ?? 'month'),
    set: (next) => {
      picked.value = next
    },
  })
  const setInterval = (next: PricingInterval) => {
    picked.value = next
  }
  return { interval, setInterval, pending: ref(null) }
}

/** What a pricing's checkouts read: its promotion, its currencies and where each returns. */
interface PlanSale {
  /** The promotion asked for, now. */
  asked: () => string | undefined
  /** The promotion that runs now. */
  active: () => PricedPromotion | undefined
  currencies: () => string[]
  successUrl: (kind: 'plan' | 'pack', key: string) => string | undefined
}

/**
 * The bindings with the actions behind `planAction`: a visitor goes to the
 * sign-in page and back, a subscriber changes plan as the packaged
 * confirmations do (`proration: 'invoice'`), anyone else checks out, with
 * the address's campaign: a gifted plan's holder too, since the provider
 * switches no pass, and its checkout replaces the pass in place. One
 * action at a time.
 */
function planActions(
  state: Pick<UsePricingReturn, 'interval' | 'setInterval' | 'pending'>,
  plans: ComputedRef<PricedPlan[] | undefined>,
  packs: ComputedRef<PricedPack[] | undefined>,
  sale: PlanSale,
): Pick<UsePricingReturn, 'bind' | 'checkout'> {
  const billing = useBilling()
  const campaign = useCampaign()
  const auth = useAuthSession()
  const login = useBackendPagePath('login')
  const route = useRoute()
  // The price the plan's card shows, as `<PricingTable>` picks it: an archived one is sold to nobody new.
  const priceOf = (key: string) => {
    const plan = plans.value?.find(entry => entry.key === key)
    if (!plan) return undefined
    const at = shownInterval(plan, state.interval.value, billing.subscription.value?.productId)
    return at && plan.prices[at]
  }
  const { payIn, withCampaign } = pricingCheckout({ campaign, asked: sale.asked, active: sale.active, currencies: sale.currencies })
  /**
   * One checkout of `productId`, shown in `currency`: the campaign's
   * discount, unless `options` name one of their own. That one goes with
   * the campaign's attribution alone, and a refusal of it is the caller's:
   * the campaign's retry without a discount would send it again.
   */
  const start = (kind: 'plan' | 'pack', key: string, price: { productId: string, currency: string, promotion?: unknown }, offered: boolean, options: CheckoutOptions) => {
    const back = sale.successUrl(kind, key)
    const open = (campaignOptions: CampaignCheckoutOptions) => billing.checkout(price.productId, { redirect: true, ...payIn(price.currency), ...(back ? { successUrl: back } : {}), ...campaignOptions, ...options })
    if (options.discount === undefined && options.discountCode === undefined) return withCampaign(offered, open)
    const { discountCode: _code, ...attribution } = campaign.checkoutOptions.value
    return open(attribution)
  }
  /**
   * Whether a price's promotion is offered: the promotion runs and the
   * price carries it, and, for a plan, nobody already holds one, a gifted
   * plan's holder included, as `<PricingTable>` shows a subscriber none.
   */
  const offered = (kind: 'plan' | 'pack', price: { promotion?: unknown }) =>
    price.promotion !== undefined && sale.active() !== undefined && (kind === 'pack' || !billing.isSubscribed.value)
  const act = async ({ key }: { key: string }) => {
    if (!auth.isAuthenticated.value) {
      if (login.value) await navigateTo(`${login.value}?redirect=${encodeURIComponent(route.fullPath)}`)
      return
    }
    const price = priceOf(key)
    if (!price || state.pending.value !== null) return
    state.pending.value = key
    try {
      if (billing.isSubscribed.value && billing.pass.value === null) await billing.changePlan(price.productId, { proration: CONFIRMED_PRORATION })
      // A gifted plan's holder checks out with the address's campaign too, by the same rules as `checkout`.
      else await checkout('plan', key)
    }
    catch {
      // The failure is in `useBilling().error`; the button is free again.
    }
    finally {
      state.pending.value = null
    }
  }
  const checkout = async (kind: 'plan' | 'pack', key: string, options: CheckoutOptions = {}): Promise<string> => {
    if (kind === 'pack') {
      const pack = packs.value?.find(entry => entry.key === key)
      if (!pack) offSale(kind, key)
      return start(kind, key, pack, offered(kind, pack), options)
    }
    const price = priceOf(key)
    if (!price) offSale(kind, key)
    return start(kind, key, price, offered(kind, price), options)
  }
  return {
    checkout,
    bind: pricingBindings({
      ...state,
      manages: () => !auth.isAuthenticated.value || billing.canManage.value,
      act,
    }),
  }
}
