import { computed, getCurrentInstance, onMounted, ref, toValue, watch, type Ref } from 'vue'
import { useAction } from 'nuxt-convex-module/client'
import { VISITOR_IP_ROUTE } from '../../../convex/core/constants.js'
import { openUrl } from '../../core/utils/open-url'
import { usePageOrigin } from '../../core/utils/page-origin'
import { type BackendError, failureOf } from '../../core/utils/backend-error'
import { failedCheckout } from '../utils/checkout-return'
import { onSite } from '../utils/pricing-bindings'
import type { BillingApi, BillingPage, CheckoutItem, CheckoutOptions, GiftOptions, PageFetcher, ProviderPager, ProviderPagerOptions } from './use-billing'

// The round trips to the billing provider that more than one composable
// makes through the billing actions — a checkout, paged history, a
// gift checkout — and the error a billing action throws when its function
// is not deployed.

/** The error a billing action throws when its function is not deployed: it names the action. */
export function notConfigured(action: string): never {
  throw new Error(
    `[nuxt-backend] Billing ${action} is unavailable: turn billing on in \`backend.ts\` (\`npx nuxt-backend doctor\` `
    + `says what it still needs), or pass \`{ api }\` to useBilling().`,
  )
}

/**
 * The visitor's IP address as the app's server sees it
 * (`/api/backend/visitor-ip`), which a checkout forwards to Polar as a
 * location hint (country and currency, which the buyer can change): the
 * checkout is created on the deployment, whose address Polar would read.
 * It sets no price, entitlement or identity; other providers never get it. Nothing when the route does not
 * answer within two seconds, or answers none: the checkout goes on without.
 */
async function visitorIp(): Promise<string | undefined> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return undefined
  try {
    // fallow-ignore-next-line security-sinks -- VISITOR_IP_ROUTE is the module's own same-origin path, a constant; verified 2026-10-28
    const response = await fetch(VISITOR_IP_ROUTE, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(2000) })
    if (!response.ok) return undefined
    const { ip } = await response.json() as { ip?: unknown }
    return typeof ip === 'string' && ip !== '' ? ip : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Build a `checkout(item, options)` action over a billing namespace —
 * shared by {@link useBilling} (subscriptions) and
 * {@link "runtime/billing/composables/use-credits"!useCredits} (top-ups),
 * since a credit-pack top-up is just a checkout for a pack of the catalog. Must be
 * called during component setup (it sets up the underlying action).
 */
export function createCheckout(billing: BillingApi) {
  const runCheckout = billing.createCheckout ? useAction(billing.createCheckout) : null
  const origin = usePageOrigin()
  return async (item: CheckoutItem, opts: CheckoutOptions = {}): Promise<string> => {
    if (!runCheckout) notConfigured('checkout')
    // Trying again: the last payment's failure is said no more.
    failedCheckout.value = false
    const successUrl = opts.successUrl === undefined ? (typeof window !== 'undefined' ? window.location.href : '') : onSite(opts.successUrl)
    const customerIpAddress = await visitorIp()
    const { url } = await runCheckout({
      ...(item.pack === undefined ? { plan: item.plan, ...(item.interval ? { interval: item.interval } : {}) } : { pack: item.pack }),
      origin,
      successUrl,
      metadata: opts.metadata,
      locale: opts.locale,
      currency: opts.currency,
      prefill: opts.prefill,
      allowDiscountCodes: opts.allowDiscountCodes,
      discountCode: opts.discountCode,
      discount: opts.discount,
      utm: opts.utm,
      ...(opts.emailOptOut === undefined ? {} : { emailOptOut: opts.emailOptOut }),
      ...(opts.digitalConsent === undefined ? {} : { digitalConsent: opts.digitalConsent }),
      ...(customerIpAddress ? { customerIpAddress } : {}),
    })
    openUrl(url, { redirect: opts.redirect })
    return url
  }
}

/**
 * One page of provider history, however the deployed function spells it: a
 * bare array (a backend that dropped the envelope) reads as a single page with
 * unknown totals.
 */
function normalizePage<Item>(result: BillingPage<Item> | Item[] | null | undefined): BillingPage<Item> {
  if (!result) return { items: [] }
  if (Array.isArray(result)) return { items: result }
  return { items: result.items ?? [], pagination: result.pagination, nextCursor: result.nextCursor }
}

/**
 * The reactive paging both provider-history composables need — `useOrders`
 * and `useUsage` differ only in what they fetch. The packaged functions page
 * by cursor, so it keeps where each page read so far starts; a function that
 * answers no cursor is asked by page number, and its totals are taken as said.
 *
 * Loads run in the browser only (they need a Convex client and the signed-in
 * identity), never reject — a failure lands in `error` as `failureOf` reads
 * it, so a permanently mounted history panel cannot break a page — and stay
 * put when `fetchPage` is `null`, which is how an undeployed backend
 * function degrades. Must be called during component setup.
 */
export function createProviderPager<Item>(
  fetchPage: PageFetcher<Item> | null,
  options: ProviderPagerOptions = {},
): ProviderPager<Item> {
  const items = ref<Item[] | undefined>() as Ref<Item[] | undefined>
  const page = ref(1)
  const total = ref<number | undefined>()
  const pageCount = ref<number | undefined>()
  const error = ref<BackendError | null>(null)
  // Where each page read so far starts, and the one after them; one entry for a history that pages by number.
  const starts = ref<Array<string | undefined>>([undefined])
  // Whether the history pages by cursor: known once a page has answered one.
  const byCursor = ref(false)
  /** How many records each page read by cursor held: any may be shorter than the limit. */
  let lengths: number[] = []

  /** Take a page's place in the history: where the next one starts, or the totals where they are known. */
  function place(target: number, { items: { length }, nextCursor, pagination }: BillingPage<Item>): void {
    byCursor.value ||= nextCursor !== undefined
    page.value = target
    lengths = [...lengths.slice(0, target - 1), length]
    if (!byCursor.value) {
      total.value = pagination?.totalCount
      pageCount.value = pagination?.maxPage
      return
    }
    starts.value = [...starts.value.slice(0, target), ...nextCursor === undefined ? [] : [nextCursor]]
    // A cursor says nothing of what follows it: the last page alone settles how many there are.
    const last = nextCursor === undefined
    pageCount.value = last ? target : undefined
    total.value = last ? lengths.reduce((sum, each) => sum + each, 0) : undefined
  }

  /** Forget the pages read: a cursor is a place in one history. */
  function restart(): Promise<void> {
    starts.value = [undefined]
    byCursor.value = false
    return load(1)
  }

  const instance = getCurrentInstance()
  const immediate = (options.immediate ?? true) && instance != null
  // A mount-time load starts the state as loading, so the first paint is the
  // loading state rather than a flash of "nothing here" that immediately fills
  // in — and so a server render matches the client's first frame.
  const loading = ref(Boolean(fetchPage) && immediate)

  const enabled = () => (options.enabled ? options.enabled() : true)
  /** Whether it is not known yet who reads: a session still loading is no visitor's empty history. */
  const settling = () => !enabled() && options.settling?.() === true

  // Loads overlap: a filter or a sign-out reloads page 1 while a `next()`
  // is still on its way, and either may answer last. Only the latest load
  // writes, so an older answer can never put the previous filter's page, or
  // the previous account's history, back on screen, and only it ends the
  // loading state.
  let latest = 0

  async function load(wanted: number): Promise<void> {
    const run = ++latest
    const target = byCursor.value ? Math.min(wanted, starts.value.length) : wanted
    if (fetchPage && settling()) {
      loading.value = true
      return
    }
    if (!fetchPage || !enabled()) {
      items.value = []
      total.value = undefined
      pageCount.value = undefined
      loading.value = false
      return
    }
    loading.value = true
    error.value = null
    try {
      const cursor = starts.value[target - 1]
      const result = normalizePage(await fetchPage({ page: target, limit: toValue(options.limit), ...(cursor === undefined ? {} : { cursor }) }))
      if (run !== latest) return
      items.value = result.items
      place(target, result)
    }
    catch (failure) {
      if (run !== latest) return
      error.value = failureOf(failure)
      items.value ??= []
    }
    finally {
      if (run === latest) loading.value = false
    }
  }

  if (instance) {
    if (immediate) onMounted(() => load(page.value))
    // A page size or filter change invalidates the position, not just the data.
    watch(
      () => [toValue(options.limit), options.watchSources?.(), enabled(), settling()],
      restart,
      { flush: 'post' },
    )
    // Another reader's history is not theirs to see, nor to act on, while theirs loads.
    if (options.reader) {
      watch(options.reader, () => {
        items.value = undefined
        total.value = undefined
        pageCount.value = undefined
        void restart()
      }, { flush: 'post' })
    }
  }

  return {
    items,
    page,
    total: computed(() => total.value),
    pageCount: computed(() => pageCount.value),
    // Without a cursor or totals, a full page is the only "there may be more"
    // signal there is; a short page is certainly the last one.
    hasMore: computed(() => {
      if (byCursor.value) return page.value < starts.value.length
      if (pageCount.value != null) return page.value < pageCount.value
      const limit = toValue(options.limit)
      return limit != null && (items.value?.length ?? 0) >= limit
    }),
    hasPrevious: computed(() => page.value > 1),
    isLoading: computed(() => loading.value),
    isReady: computed(() => !fetchPage || (!enabled() && !settling()) || (items.value !== undefined && !loading.value && error.value === null)),
    error: computed(() => error.value),
    refresh: () => load(page.value),
    next: async () => {
      if (pageCount.value != null && page.value >= pageCount.value) return
      await load(page.value + 1)
    },
    previous: async () => {
      if (page.value <= 1) return
      await load(page.value - 1)
    },
    goTo: target => load(Math.max(1, Math.trunc(target))),
  }
}

/**
 * Build the `send(item, { recipientEmail, ... })` action of
 * {@link "runtime/billing/composables/use-gifts"!useGifts} over a billing
 * namespace. A gift is a credit pack, named by its catalog key
 * (`credits500`), or a plan as a pass: its key with a length in `months`
 * the plan offers. The server refuses anything outside the catalog. The
 * purchaser pays on their own billing account and gets the receipt; the
 * recipient (by email) signs in and claims it (`useGifts().claim`). Must be
 * called during component setup.
 */
export function createGiftCheckout(billing: BillingApi) {
  const runGiftCheckout = billing.createGiftCheckout ? useAction(billing.createGiftCheckout) : null
  const origin = usePageOrigin()
  return async (item: string, opts: GiftOptions & { recipientEmail: string, months?: number, deliverAt?: Date | number }): Promise<string> => {
    if (!runGiftCheckout) notConfigured('gift')
    const successUrl = opts.successUrl === undefined ? (typeof window !== 'undefined' ? window.location.href : '') : onSite(opts.successUrl)
    const { url } = await runGiftCheckout({
      ...(opts.months === undefined ? { pack: item } : { plan: item, months: opts.months }),
      ...(opts.deliverAt === undefined ? {} : { deliverAt: new Date(opts.deliverAt).getTime() }),
      recipientEmail: opts.recipientEmail,
      message: opts.message,
      origin,
      successUrl,
      metadata: opts.metadata,
      currency: opts.currency,
    })
    openUrl(url, { redirect: opts.redirect })
    return url
  }
}
