import type { FunctionReference } from 'convex/server'
import { computed, ref, toValue, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue'
import { useRequestHeaders, useRoute, useState } from '#imports'
import { CATALOG_INTERVALS, type CatalogInterval } from '../../../convex/billing/catalog.js'
import type { Pack, Plan, PricedPromotion, Pricing } from '../../../convex/billing/types/records.js'
import type { BillingCapabilities } from '../../../convex/billing/providers/provider.js'
import type { BackendError } from '../../core/utils/backend-error'
import { awaitable, useLiveQuery } from '../../core/utils/live-query'
import { missingFunction } from '../../core/utils/missing-function'
import { useActiveLocale } from '../../core/utils/active-locale'
import { currencyCode, visitorCurrency } from '../utils/currency'
import { diagnostics } from '../../core/utils/diagnostics'
import { useBackendNamespace } from '../../core/utils/namespace'
import { askedInterval, promotionRuns, usePageClock } from '../utils/pricing-bindings'
import { pricingStructuredData } from '../utils/pricing-seo'
import { isLifetimePack } from '../utils/lifetime-pack'

export type { PricedCredits, PricedOffer, Pack, Plan, Price, PricedPromotion, PricedTrial, Pricing } from '../../../convex/billing/types/records.js'

/** A billing interval a plan is priced at. */
export type PricingInterval = CatalogInterval

/** Options for {@link usePricing}. */
export interface UsePricingOptions {
  /** Override the injected `api.backend`. */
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
}

/** What {@link usePricing} returns. */
export interface UsePricingReturn {
  /**
   * The plans, in catalog order, retired ones included and marked (their
   * subscribers still see their card): `undefined` until the pricing loads.
   */
  plans: ComputedRef<Plan[] | undefined>
  /** The packs on sale, in catalog order: `undefined` until the pricing loads. */
  packs: ComputedRef<Pack[] | undefined>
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
  /** The currencies every product on sale is priced in, the catalog's own first: what a currency switch offers. When they share none, every currency the catalog prices in. */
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
   * What the catalog's quotas count, in catalog order: the names of the
   * limits in a plan's `quotas`. Empty until the pricing loads.
   *
   * @experimental
   */
  quotas: ComputedRef<NonNullable<Pricing['quotas']>>
  /**
   * The plan the address asks for (`?plan=<key>`, as `<UpgradePrompt>`
   * links to it), when the pricing has a plan by that key: the card to mark
   * and bring into view. `undefined` without one.
   */
  requested: ComputedRef<string | undefined>
  /**
   * Whether billing sells on this deployment yet: `false` on a production
   * deployment whose billing is not launched (no provider token, or no
   * production catalog), where `<PricingTable>` reads "Plans open soon"
   * and every checkout is refused (`unavailable`, reason `not_launched`).
   * Hide your own pricing and gift links on it. `undefined` until the
   * pricing loads; an answer without it reads as launched.
   */
  launched: ComputedRef<boolean | undefined>
  /**
   * The free plan's welcome credits: what each person gets once
   * (`credits: { once: true }` in the catalog), with the meter's unit.
   * `undefined` while the pricing loads, or when the catalog grants none.
   */
  welcome: ComputedRef<Plan['welcome']>
  /**
   * What the provider can do, for anyone, signed in or not: a pricing page
   * hides what it cannot (`pause`, `trials`). `undefined` until the
   * pricing loads, and for an answer without it.
   */
  capabilities: ComputedRef<BillingCapabilities | undefined>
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
   * covers them, else the largest there is — on `meter` when one is named,
   * and never one bought once for a feature or a plan.
   * `undefined` while the pricing loads, or with no pack on that meter.
   * What an `insufficient_credits` refusal's call to action preselects
   * (`need - balance`), and the low-credits notice too.
   */
  packFor: (units: number, meter?: string) => Pack | undefined
  /** Read the pricing again. It is live already; this is for a retry after a failure. */
  refresh: () => Promise<void>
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
}

/** The smallest pack whose credits cover `units`, else the largest; never one without credits, or one bought once for what it gives for good. */
function smallestCovering(packs: Pack[], units: number, meter?: string): Pack | undefined {
  const candidates = packs
    .filter(pack => pack.credits && !isLifetimePack(pack) && (meter === undefined || pack.credits.meter === meter))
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
 * The app's plans and packs, with their live prices, as a pricing
 * page shows them. A plan has its monthly and yearly price, what a year
 * saves, its trial and the credits it grants per cycle. A pack has its price
 * per credit, and which one is the best value. They are read through
 * `backend:getPricing`, in the visitor's currency where the catalog prices
 * it. The figures are the billing catalog's, as your deployment sells it,
 * never a copy in the page.
 *
 * It sells nothing: `useBilling().checkout` sells, and `usePricingTable` is
 * the table that does both.
 *
 * It renders on the server. The first read is part of the page's payload, so
 * `/pricing` arrives with its prices for a visitor and a crawler alike, and
 * the read then stays live. It is public, and the same for everyone, signed
 * in or not.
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
    // Switched off (`enabled: false`), it reads nothing, so nothing is missing.
    if (diagnostics.enabled && toValue(options.enabled) !== false) {
      console.warn(missingFunction('getPricing', 'usePricing()', 'billing').message)
    }
    return awaitable({
      plans: computed(() => []),
      packs: computed(() => []),
      intervals: computed(() => []),
      currency: computed(() => undefined),
      currencies: computed(() => []),
      quotas: computed(() => []),
      promotion: computed(() => undefined),
      activePromotion: computed(() => undefined),
      requested: computed(() => undefined),
      launched: computed(() => undefined),
      welcome: computed(() => undefined),
      capabilities: computed(() => undefined),
      setCurrency: () => {},
      isLoading: computed(() => false),
      isReady: computed(() => true),
      error: computed(() => null),
      packFor: () => undefined,
      refresh: async () => {},
      structuredData: computed(() => undefined),
      ...intervalState(computed(() => []), () => undefined),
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
  // New arguments empty the read until their prices land. The last ones stay meanwhile, so a
  // currency switch keeps the switch itself on the page, and the focus in it.
  const pricing = computed<Pricing | undefined>(last => read.data.value ?? (read.isLoading.value ? last : undefined))
  const plans = computed(() => pricing.value?.plans)
  const intervals = computed(() => CATALOG_INTERVALS.filter(interval => (plans.value ?? []).some(plan => !plan.retired && plan.prices[interval] && !plan.prices[interval].archived)))
  const state = intervalState(intervals, () => route.query.interval)
  // The page's clock: the server's while hydrating, then the browser's.
  const now = usePageClock()
  const promotion = computed(() => pricing.value?.promotion)
  const activePromotion = computed(() => (promotion.value && promotionRuns(promotion.value, now.value) ? promotion.value : undefined))
  const packs = computed(() => pricing.value?.packs)
  return awaitable({
    plans,
    packs,
    currency: computed(() => pricing.value?.currency),
    currencies: computed(() => pricing.value?.currencies ?? []),
    quotas: computed(() => pricing.value?.quotas ?? []),
    promotion,
    activePromotion,
    requested: computed(() => {
      const key = route.query.plan
      return typeof key === 'string' && (plans.value ?? []).some(plan => plan.key === key) ? key : undefined
    }),
    launched: computed(() => (pricing.value ? pricing.value.launched !== false : undefined)),
    welcome: computed(() => plans.value?.find(plan => plan.free)?.welcome),
    capabilities: computed(() => pricing.value?.capabilities),
    setCurrency: (currency) => {
      const code = currencyCode(currency)
      if (code) picked.value = code
    },
    intervals,
    isLoading: read.isLoading,
    isReady: read.isReady,
    error: read.error,
    packFor: (units, meter) => smallestCovering(packs.value ?? [], units, meter),
    refresh: () => read.refresh(),
    structuredData: computed(() => (pricing.value ? pricingStructuredData(pricing.value) : undefined)),
    ...state,
  }, read)
}

/** The interval a pricing view shows, and how to change it: the one picked, else the address's when a plan sells at it, else monthly. */
function intervalState(intervals: ComputedRef<PricingInterval[]>, query: () => unknown): Pick<UsePricingReturn, 'interval' | 'setInterval'> {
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
  return { interval, setInterval }
}
