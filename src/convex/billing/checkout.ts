import { type Auth, createFunctionHandle, type GenericActionCtx, type GenericDataModel, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { planPricesByCurrency, providerTrialOf, trialDaysOf } from './catalog.js'
import { adapterCall, adapterFailure, type CatalogProduct, catalogProductOf, pricesManyCurrencies } from './adapter.js'
import type { CheckoutInput } from './providers/provider.js'
import { sha256Hex } from './providers/http.js'
import { ProviderHttpError } from './providers/types.js'
import { productOfItem } from './catalog-keys.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { CatalogDiscounts, KeyedDiscount } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import type { BillingLifecycleOps } from './lifecycle.js'
import type { CheckoutAsked } from './ledger-events.js'
import { campaignMetadata, discountCodeOf, EMAIL_OPT_OUT_METADATA, type PurchaseRules, trialPayload } from './purchase.js'
import type { RunWriteCtx } from './types/base.js'
import type { CheckoutTrial, ServerCheckoutOptions } from './types/options.js'
import type { BillingEntity } from './types/setup.js'
import { backendError } from '../core/errors.js'
import { CHECKOUT_RETURN_PARAM, RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { logBackend } from '../core/log.js'
import { pauseCheck, refusePaused } from '../flags/pauses.js'

/**
 * Refused discount codes a billing entity may try per window, whether or not
 * the app configured a rate limiter: a checkout would otherwise answer
 * "valid or not" for any code anyone types, one after another. A code in
 * flight counts too, so parallel checkouts can't try more between them.
 */
const DISCOUNT_CODE_REFUSALS = { max: 10, windowMs: 60 * 60 * 1000 } as const

const TRIAL_IS_THE_SERVERS = 'a trial is the product\'s own (the catalog\'s `trial`); a different one is the server\'s, through billing.checkout(ctx, { trial })'

/**
 * Statuses of a subscription the entity still holds: a checkout for a
 * second plan beside one of these would bill it twice.
 */
const HELD_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due', 'paused'])

/** What a person reads when they try to subscribe again (see {@link createCheckout}). */
const ALREADY_SUBSCRIBED = 'This account already has a plan. Switch plans instead of subscribing again.'

/** What a client may not choose at checkout: the server's, through `billing.checkout`. */
const SERVER_ONLY = {
  trialInterval: TRIAL_IS_THE_SERVERS,
  trialIntervalCount: TRIAL_IS_THE_SERVERS,
  discountId: 'a discount by id is the server\'s, through billing.checkout(ctx, { discountId }); a client sends `discountCode`',
} as const

/** What a checkout reads when more than one discount is named: the provider takes one. */
const ONE_DISCOUNT = '[nuxt-backend] Billing: a checkout takes one discount — name one of `discount`, `discountCode` and `discountId`.'

/** The provider's placeholder for a checkout's id, which it fills in when it sends the customer back. */
const CHECKOUT_ID_PLACEHOLDER = '{CHECKOUT_ID}'

/**
 * A success URL that brings the checkout's id back to the module's
 * checkout-return plugin: `checkout_return` with the provider's
 * placeholder, before any fragment. Written by hand, not through
 * `URLSearchParams`, which would escape the braces the provider looks for.
 * The parameter is the package's own, so an app's own `checkout_id`
 * (the name the provider suggests) stays as the app wrote it, placeholder
 * and all: the provider fills in every placeholder. The parameter goes
 * last, so what a provider appends comes after it and an app's own
 * parameters before, which the client keeps: a URL that already carries
 * it keeps its value, moved to the end.
 */
export function withCheckoutReturn(successUrl: string, returnId: string = CHECKOUT_ID_PLACEHOLDER): string {
  const hash = successUrl.indexOf('#')
  const base = hash === -1 ? successUrl : successUrl.slice(0, hash)
  const fragment = hash === -1 ? '' : successUrl.slice(hash)
  const query = base.indexOf('?')
  const params = query === -1 ? [] : base.slice(query + 1).split('&').filter(Boolean)
  // Its name as the URL reads it, encoded or not (`%63heckout_return`).
  const at = params.findIndex(param => decodedName(param.split('=')[0]!) === CHECKOUT_RETURN_PARAM)
  const own = at === -1 ? `${CHECKOUT_RETURN_PARAM}=${returnId}` : params[at]!
  const rest = params.filter((_, index) => index !== at)
  return `${query === -1 ? base : base.slice(0, query)}?${[...rest, own].join('&')}${fragment}`
}

/** A query parameter's name decoded, or as written when it does not decode. */
function decodedName(name: string): string {
  try {
    return decodeURIComponent(name.replace(/\+/g, ' '))
  }
  catch {
    return name
  }
}

/**
 * An IP address as a request names it: IPv4 dotted, or IPv6 in hex groups
 * (an embedded IPv4 tail included). Anything else is refused rather than
 * sent to the provider.
 */
export function isIpAddress(value: string): boolean {
  return IPV4.test(value) || isIpv6(value)
}

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/
const HEX_GROUP = /^[\da-f]{1,4}$/i

/**
 * An IPv6 address: eight groups of one to four hex digits, or fewer around
 * one `::`, the last two of them an IPv4 address where it ends in one.
 */
function isIpv6(value: string): boolean {
  if (value.length > 45) return false
  const halves = value.split('::')
  if (halves.length > 2) return false
  const groups = halves.map(half => (half === '' ? [] : half.split(':')))
  const last = groups.at(-1)!
  // An embedded IPv4 tail counts as two groups, and only at the very end.
  const tail = last.at(-1)?.includes('.') ? last.pop()! : null
  if (tail !== null && !IPV4.test(tail)) return false
  if (!groups.flat().every(group => HEX_GROUP.test(group))) return false
  const count = groups.flat().length + (tail === null ? 0 : 2)
  return halves.length === 2 ? count <= 7 : count === 8
}

/** What a checkout carries beside the app's own metadata: the campaign, who opened it, the soft opt-in's box. */
function checkoutMetadata(options: ServerCheckoutOptions, openedBy: string | undefined): Record<string, string> {
  return {
    ...options.metadata,
    ...campaignMetadata(options.utm),
    // Who opened it, for an abandoned checkout's lifecycle email (`billing.checkout_abandoned`).
    ...(openedBy ? { openedBy } : {}),
    // The soft opt-in's box, read back on the paid order (`order.paid`).
    ...(options.emailOptOut === undefined ? {} : { [EMAIL_OPT_OUT_METADATA]: String(options.emailOptOut) }),
  }
}

/** A provider's refusal of the discount or the code a checkout asked it to apply. */
class RefusedOffer extends Error {}

/** How many held checkouts a click asks the provider about before it gives up: each one paid or expired is settled, so the next ask finds another or none. */
const REUSE_READS = 3

/** The checkout link: the entity's own provider customer, then a checkout session by its external id. */
export function createCheckoutFunctions(
  { components, config, adapter, capabilities, reads, billTo, cache, catalogIds, requireEntity, requireLaunched, requireCapability, throttle, recordEvent, fn }: BillingContext,
  { requireTrustedUrl, requireCatalogProducts, requireClientMetadata, requireCurrency }: PurchaseRules,
  { profileOf, trialAllowed }: BillingCustomers,
  { isFreeProduct }: Pick<BillingFreePlan, 'isFreeProduct'>,
  discounts: CatalogDiscounts,
  { recordConsent }: Pick<BillingLifecycleOps, 'recordConsent'>,
  askCheckout: (ctx: RunWriteCtx, checkout: CheckoutAsked, how: { type: string, quiet?: boolean }) => Promise<'open' | 'completed' | 'expired' | 'processing'>,
) {
  // The pause_checkout kill switch, read on every checkout.
  const paused = pauseCheck(components.backend)
  /** Product id → the catalog plan and interval it prices: what `checkoutDiscount` is told. */
  const planOfProduct = new Map(Object.entries(catalogIds?.plans ?? {}).flatMap(([plan, prices]) =>
    Object.entries(prices ?? {}).map(([interval, productId]) => [productId!, { plan, interval: interval as 'month' | 'year' }] as const)))

  /** Whether a checkout sells a plan: one of its products is recurring. */
  const sellsPlan = async (ctx: RunWriteCtx, options: ServerCheckoutOptions): Promise<boolean> => {
    for (const productId of options.productIds) {
      if ((await reads.product(ctx, productId))?.isRecurring) return true
    }
    return false
  }

  /**
   * One plan per entity: a checkout that would start a new subscription (a
   * recurring product, no `subscriptionId` to act on) is refused while the
   * entity holds one, so a stale or failed read in the browser can never
   * bill a subscriber twice. A plan change goes through
   * `updateSubscription`. The free plan is no plan held: its checkout
   * upgrades it — but only while no other plan is held beside it, so a
   * free plan that started late never lets a second paid plan in. Checked
   * on what the caller asked, before the free subscription is filled in.
   * Packs stay on sale, and `multipleSubscriptions` lifts the rule.
   */
  const requireNoHeldSubscription = async (ctx: RunWriteCtx, userId: string, options: ServerCheckoutOptions): Promise<void> => {
    if (config.multipleSubscriptions || options.subscriptionId) return
    if (!await sellsPlan(ctx, options)) return
    const all = await reads.subscriptions(ctx, userId)
    const held = all.filter(subscription => subscription.endedAt == null && HELD_SUBSCRIPTION_STATUSES.has(subscription.status))
    let paid = false
    for (const subscription of held) paid ||= !await isFreeProduct(ctx, subscription.productId)
    if (!paid) return
    throw backendError(
      'forbidden',
      { reason: 'already_subscribed', message: ALREADY_SUBSCRIBED },
      '[nuxt-backend] checkout: this billing account already holds a subscription — switch it with updateSubscription (useBilling().changePlan), or turn on multipleSubscriptions.',
    )
  }

  /**
   * Count a discount-code attempt against the entity before a checkout is
   * created for it, check and count in one transaction, or refuse the code
   * while the entity has spent its refused codes for the window. Answers
   * the window the attempt counts in, for {@link releaseDiscountCode}.
   */
  const reserveDiscountCode = async (ctx: RunWriteCtx, userId: string): Promise<number> => {
    const reservation = await ctx.runMutation(cache.reserveDiscountCode, { userId, ...DISCOUNT_CODE_REFUSALS })
    if (reservation.reserved) return reservation.windowStart
    throw backendError(
      'rate_limited',
      { limit: 'discountCode', retryAfter: reservation.retryAfter },
      `[nuxt-backend] Billing: ${DISCOUNT_CODE_REFUSALS.max} discount codes were refused for this account within the hour — try again later.`,
    )
  }

  /** Give back a reserved attempt the provider did not refuse. */
  const releaseDiscountCode = async (ctx: RunWriteCtx, userId: string, windowStart: number): Promise<void> => {
    await ctx.runMutation(cache.releaseDiscountCode, { userId, windowStart })
  }

  /**
   * The discount `setupBilling`'s `checkoutDiscount` picks for a checkout
   * of a catalog plan that names none of its own; `undefined` without one,
   * or for one that applies to none of the checkout's products. A key the
   * catalog does not have is the app's mistake, and throws.
   */
  const pickedDiscount = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions): Promise<KeyedDiscount | undefined> => {
    const pick = config.checkoutDiscount
    const priced = options.productIds.flatMap(productId => planOfProduct.has(productId) ? [{ productId, ...planOfProduct.get(productId)! }] : [])[0]
    if (!pick || !priced || options.discountId) return undefined
    const identity = await ctx.auth?.getUserIdentity()
    const key = await pick(ctx as unknown as GenericActionCtx<GenericDataModel>, { userId: identity?.subject ?? entity.userId, entityId: entity.userId, ...priced })
    if (key == null) return undefined
    const found = discounts.discountOf(key)
    if (!found) throw new Error(`[nuxt-backend] setupBilling's checkoutDiscount picked '${key}', which is no discount of the catalog: declare it in billing.catalog.ts and run \`npx nuxt-backend billing sync\`.`)
    return options.productIds.some(productId => found.productIds.includes(productId)) ? found : undefined
  }

  /**
   * A checkout with what it offers: a discount code, counted against the
   * entity before the provider hears of it (one refused keeps it counted
   * and refuses the checkout as `invalid_input`; anything else gives it
   * back, so an outage spends nothing), or a discount of the catalog, locked
   * on when it has no code. A discount the provider refuses is the
   * caller's to hear of, as `invalid_input`, or, one the server picked
   * (`checkoutDiscount`, a referral's), dropped: the checkout opens at the
   * regular price.
   */
  const offeredCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions, discountCode: string | undefined, discount: KeyedDiscount | undefined, picked: boolean): Promise<{ url: string }> => {
    const windowStart = discountCode ? await reserveDiscountCode(ctx, entity.userId) : undefined
    let refused = false
    try {
      return await adapterCheckout(ctx, entity, discount ? { ...options, discountId: discount.id, allowDiscountCodes: discount.code ? options.allowDiscountCodes : false } : options, discountCode)
    }
    catch (error) {
      if (!(error instanceof RefusedOffer)) throw error
      refused = true
      if (discountCode) throw backendError('invalid_input', { field: 'discountCode' }, '[nuxt-backend] Billing: the provider refused the discount code for this checkout.')
      if (!discount) throw backendError('invalid_input', { field: 'discountId' }, '[nuxt-backend] Billing: the provider refused the discount for this checkout — it has ended, is used up, or is not for this product.')
      if (!picked) throw backendError('invalid_input', { field: 'discount' }, `[nuxt-backend] Billing: the provider refused discount '${discount.key}' for this checkout — it has ended, is used up, or this customer redeemed it already.`)
      logBackend('warn', 'billing.checkout_discount_dropped', `The provider refused discount '${discount.key}', which the server picked (checkoutDiscount, or a referral's); the checkout opened at the regular price.`)
      return await adapterCheckout(ctx, entity, options, undefined)
    }
    finally {
      if (windowStart !== undefined && !refused) await releaseDiscountCode(ctx, entity.userId, windowStart)
    }
  }

  /**
   * The checkout's discount code, trimmed, after refusing more than one
   * discount, and on an adapter, any the provider's capability does not
   * take: asked before a discount is looked up.
   */
  const requireOneDiscount = (options: ServerCheckoutOptions): string | undefined => {
    const discountCode = discountCodeOf(options.discountCode)
    if ([options.discount, discountCode, options.discountId].filter(Boolean).length > 1) throw backendError('invalid_input', { field: 'discount' }, ONE_DISCOUNT)
    if (options.discount !== undefined || options.discountId) requireCatalogDiscounts()
    if (discountCode) requireCapability('discounts', 'take a discount code at checkout')
    return discountCode
  }

  /** Refuse a discount of the catalog where the provider's capability does not take one (`discounts: 'catalog'`). */
  const requireCatalogDiscounts = (): void => requireCapability('discounts', 'apply a discount of the catalog at checkout', ['catalog'])

  /**
   * The provider's checkout session, or {@link RefusedOffer} when it
   * refuses the discount or the code it was asked to apply (a final 4xx).
   */
  const createSession = async (input: CheckoutInput) => {
    try {
      return await adapter.client().createCheckout(input)
    }
    catch (error) {
      const offered = input.discountCode !== undefined || input.discountId !== undefined
      if (offered && error instanceof ProviderHttpError && !error.retryable && error.statusCode >= 400 && error.statusCode < 500) throw new RefusedOffer()
      throw adapterFailure(error, 'checkout')
    }
  }

  /**
   * A checkout of one catalog product at the provider's hosted checkout,
   * for the entity's own customer there once it has one. The entity's id
   * rides in the metadata, which every delivery of the order and the
   * subscription carries back. A plan change goes through
   * `updateSubscription`, never a checkout; a code is the provider's to check.
   */
  const adapterCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions, discountCode: string | undefined): Promise<{ url: string }> => {
    const mode = adapter
    const { userId } = entity
    // One provider product per catalog product, priced in one currency there: a second one can't be picked here.
    if (options.currency && pricesManyCurrencies(mode.catalog)) requireCapability('currencies', 'choose the currency at checkout')
    if (options.subscriptionId) throw backendError('invalid_input', { field: 'subscriptionId' }, '[nuxt-backend] Billing: a checkout starts a subscription — switch a plan with updateSubscription (useBilling().changePlan).')
    const [productId, ...more] = options.productIds
    const product = catalogProductOf(mode.catalog, mode.ids, productId)
    if (!productId || more.length > 0 || !product) throw backendError('invalid_input', { field: 'productIds' }, `[nuxt-backend] Billing: a ${mode.name} checkout sells one product of the catalog.`)
    await requireNoHeldSubscription(ctx, userId, options)
    const profile = await profileOf(ctx, userId)
    const trial = product.kind !== 'plan' || options.trial === false ? undefined : trialDaysOf(options.trial ?? providerTrialOf(product.plan.trial))
    // Refused before `trialAllowed` claims the owner's one trial: a provider that runs none leaves it unspent.
    if (trial) requireCapability('trials', 'start a plan with a trial')
    const trialDays = trial && await trialAllowed(ctx, userId, profile, true) ? trial : undefined
    const openedBy = (await ctx.auth?.getUserIdentity())?.subject
    const input = checkoutInputOf(entity, options, { productId, product, customerId: await reads.customerId(ctx, userId), discountCode, trialDays, openedBy })
    const returnId = crypto.randomUUID()
    // A plan paid meanwhile (another tab's, its delivery not here yet) is held once the reuse applies it: no second plan checkout opens.
    const held = await heldCheckout(ctx, { entityId: userId, productId, key: returnId, openedBy }, { ...input, successUrl: options.successUrl }, () => requireNoHeldSubscription(ctx, userId, options))
    if (held) return held
    try {
      // A plan or pack checkout comes back with an id, which the client's checkout-return plugin reads to refresh the entitlements once.
      const session = await createSession({ ...input, successUrl: withCheckoutReturn(options.successUrl, returnId), idempotencyKey: returnId })
      const runEffects = await createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)
      await ctx.runMutation(components.backend.records.recordCheckout, { provider: mode.name, entityId: userId, productId, key: returnId, checkoutId: session.id, url: session.url, expiresAt: session.expiresAt, ...(openedBy ? { openedBy } : {}), ...(runEffects ? { runEffects } : {}) })
      await recordConsent(ctx, userId, consentOf(session.id, productId, product))
      return { url: session.url }
    }
    catch (error) {
      await ctx.runMutation(components.backend.records.dropCheckout, { key: returnId })
      throw error
    }
  }

  /** What an adapter's checkout is asked for, but its return address and its key: the terms a reused one must match. */
  const checkoutInputOf = (entity: BillingEntity, options: ServerCheckoutOptions, terms: { productId: string, product: NonNullable<CatalogProduct>, customerId: string | null, discountCode: string | undefined, trialDays: number | undefined, openedBy: string | undefined }): Omit<CheckoutInput, 'successUrl' | 'idempotencyKey'> => ({
    productId: terms.productId,
    kind: terms.product.kind === 'plan' ? 'subscription' : 'one_time',
    entity: { id: entity.userId, kind: billTo === 'user' ? 'user' : 'workspace', email: options.prefill?.email || entity.email || '' },
    ...(terms.customerId ? { customerId: terms.customerId } : {}),
    ...(options.prefill?.name && capabilities.prefillName ? { name: options.prefill.name } : {}),
    ...(terms.discountCode ? { discountCode: terms.discountCode } : {}),
    ...(options.discountId ? { discountId: options.discountId } : {}),
    ...(options.currency && capabilities.currencies ? { currency: options.currency } : {}),
    ...(options.customerIpAddress ? { customerIpAddress: options.customerIpAddress } : {}),
    ...(options.locale ? { locale: options.locale } : {}),
    ...(terms.trialDays ? { trialDays: terms.trialDays } : {}),
    ...(options.allowDiscountCodes === false ? { allowDiscountCodes: false } : {}),
    metadata: checkoutMetadata(options, terms.openedBy),
  })

  /**
   * The open checkout of the entity's for the same product on the same
   * terms, handed out again rather than a second one opened (a second
   * click, a second tab, a page come back to), once the provider says it
   * is still open. One paid already has its order applied and is completed,
   * and `paid` checks again what may be sold (a plan's is held now), one
   * expired is marked so (quietly: the buyer is here), and the next held
   * one is asked about, or a new one's place held. `rate_limited`
   * while the same one is still being opened; else `null`, the new one's
   * place held by an `opening` row.
   */
  const heldCheckout = async (ctx: RunWriteCtx, checkout: { entityId: string, productId: string, key: string, openedBy: string | undefined }, terms: Record<string, unknown>, paid: () => Promise<void>): Promise<{ url: string } | null> => {
    const { openedBy, ...row } = checkout
    const fingerprint = await sha256Hex(JSON.stringify(terms))
    const open = () => ctx.runMutation(components.backend.records.openCheckout, { provider: adapter.name, ...row, fingerprint, ...(openedBy ? { openedBy } : {}) })
    for (let asked = 0; asked < REUSE_READS; asked++) {
      const held = await open()
      if (held.kind === 'open') return null
      if (held.kind === 'busy') throw backendError('rate_limited', { limit: 'checkout', retryAfter: held.retryAfter }, '[nuxt-backend] Billing: this checkout is being opened already — try again in a moment.')
      const { key, checkoutId, createdAt } = held
      const status = await adapterCall('checkout read', () => askCheckout(ctx, { key, checkoutId, createdAt, entityId: row.entityId, productId: row.productId }, { type: 'checkout.reused', quiet: true }))
      if (status === 'open') return { url: held.url }
      // Paid at the provider, its payment still processing: never handed out again, and no second one opened beside it.
      if (status === 'processing') throw backendError('not_ready', { reason: 'not_paid' }, '[nuxt-backend] Billing: the last checkout for this was paid, and its payment is still processing. Try again once it clears.')
      if (status === 'completed') await paid()
    }
    // Each one asked was paid or expired, and another still held: a burst of clicks; the next one finds them settled.
    throw backendError('rate_limited', { limit: 'checkout', retryAfter: 1000 }, '[nuxt-backend] Billing: this checkout is being opened already — try again in a moment.')
  }

  /** A plan checkout's terms as its renewal consent keeps them: the price and interval the catalog sells it at. A pack's is `null`. */
  const consentOf = (checkoutId: string, productId: string, product: NonNullable<CatalogProduct>): Parameters<typeof recordConsent>[2] => {
    if (product.kind !== 'plan') return { id: checkoutId }
    const [currency, prices] = planPricesByCurrency(product.plan, adapter.catalog.currency)[0] ?? []
    return { id: checkoutId, productId, amount: prices?.[product.interval] ?? null, currency: currency ?? null, product: { recurringInterval: product.interval, recurringIntervalCount: 1 } }
  }

  /**
   * What a referral promised the person it brought, on their first paid
   * checkout: the discount the program named, locked on, or its trial
   * days, kept on the referral as it was claimed. Only for the entity the
   * person pays for (their own, not a workspace someone else owns), and
   * only while the referral waits for their first payment; a discount that
   * applies to none of the checkout's products, and a trial on a checkout
   * that sells no plan, are left for another checkout.
   */
  const referralOffer = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions): Promise<{ discount?: KeyedDiscount, trial?: CheckoutTrial } | undefined> => {
    const userId = (await ctx.auth?.getUserIdentity())?.subject
    if (!userId) return undefined
    const profile = await profileOf(ctx, entity.userId)
    if (!(profile ? profile.owner?.userId === userId : entity.userId === userId)) return undefined
    const offer = await ctx.runQuery(components.backend.referrals.offerFor, { userId })
    if (!offer) return undefined
    if (offer.trialDays !== undefined) {
      return options.trial === undefined && await sellsPlan(ctx, options) ? { trial: { interval: 'day', count: offer.trialDays } } : undefined
    }
    const found = offer.discount === undefined ? undefined : discounts.discountOf(offer.discount)
    if (!found) {
      logBackend('warn', 'referrals.reward_unavailable', 'A referral promised a discount the catalog does not have, so the checkout opened at the regular price.')
      return undefined
    }
    return options.productIds.some(productId => found.productIds.includes(productId)) ? { discount: found } : undefined
  }

  /**
   * One checkout for the caller's billing entity, by one of its billing
   * managers and never an impersonating administrator, every input checked
   * before the provider is asked: catalog products, the site's own URLs,
   * no reserved metadata, a trial of at most 30 days, the entity's own
   * subscription, one discount at most (a catalog one for a product it
   * applies to). With none named, `checkoutDiscount` may pick one.
   * `billing.checkout` from server code, and the `createCheckout`
   * action without the server-only fields.
   */
  const checkout = async (ctx: RunWriteCtx & { auth?: Auth }, options: ServerCheckoutOptions): Promise<{ url: string }> => {
    const entity = await requireEntity(ctx, BILLING_ACCESS.checkout)
    const { userId } = entity
    // Who is asking first, then whether checkout is paused, before anything is checked or asked of the provider.
    await refusePaused(paused, ctx, 'checkout')
    requireLaunched('checkout')
    requireCatalogProducts(options.productIds, 'productIds')
    requireTrustedUrl(options.origin, 'origin')
    requireTrustedUrl(options.successUrl, 'successUrl')
    requireClientMetadata(options.metadata)
    if (options.customerIpAddress !== undefined && !isIpAddress(options.customerIpAddress)) {
      throw backendError('invalid_input', { field: 'customerIpAddress' }, '[nuxt-backend] Billing: `customerIpAddress` is no IP address.')
    }
    const currency = await requireCurrency(ctx, options.currency, options.productIds)
    const discountCode = requireOneDiscount(options)
    const named = options.discount === undefined ? undefined : discounts.requireDiscount(options.discount, options.productIds, { client: false })
    // Checked here, before anything reaches the provider.
    trialPayload(options.trial)
    await throttle(ctx, userId, 'checkouts')
    const { discount: _key, ...checked } = { ...options, currency }
    // With none named, where the provider takes the catalog's discounts: the person's referral may have promised one, else `checkoutDiscount` picks one.
    const offers = capabilities.discounts === 'catalog' && !discountCode && !named && !options.discountId
    const referral = offers ? await referralOffer(ctx, entity, options) : undefined
    const offered = referral?.trial ? { ...checked, trial: referral.trial } : checked
    const picked = offers && !referral?.discount ? await pickedDiscount(ctx, entity, offered) : undefined
    const opened = await offeredCheckout(ctx, entity, offered, discountCode, named ?? referral?.discount ?? picked, !named)
    // The billing manager who opened it acted; paying for it records the order.
    const productId = options.productIds[0]
    if (productId) await recordEvent(ctx, userId, { type: 'billing.checkout_started', data: { productId } })
    return opened
  }

  /**
   * The client's checkout, of one catalog item: a plan by its key and
   * interval, or a credit pack by its key. The server finds the provider's
   * product. It takes the buyer's name and email to prefill, a discount
   * code, a public promotion of the catalog by key and campaign
   * attribution, every one checked by {@link checkout}. The trial, a
   * discount by id and a promotion without a code are the server's: a
   * client that sends them is refused with the field named, so an older
   * client fails clearly instead of silently getting the product's
   * defaults. A second call for the same item gets the open checkout back.
   */
  const createCheckout = fn.action('createCheckout', {
    policy: { access: 'user', entity: 'manage', sensitive: true },
    args: {
      plan: v.optional(v.string()),
      interval: v.optional(v.union(v.literal('month'), v.literal('year'))),
      pack: v.optional(v.string()),
      origin: v.string(),
      successUrl: v.string(),
      subscriptionId: v.optional(v.string()),
      metadata: v.optional(v.record(v.string(), v.string())),
      locale: v.optional(v.string()),
      currency: v.optional(v.string()),
      customerIpAddress: v.optional(v.string()),
      prefill: v.optional(v.object({
        name: v.optional(v.string()),
        email: v.optional(v.string()),
      })),
      allowDiscountCodes: v.optional(v.boolean()),
      discountCode: v.optional(v.string()),
      discount: v.optional(v.string()),
      emailOptOut: v.optional(v.boolean()),
      utm: v.optional(v.object({
        source: v.optional(v.string()),
        medium: v.optional(v.string()),
        campaign: v.optional(v.string()),
        term: v.optional(v.string()),
        content: v.optional(v.string()),
      })),
      // Refused: the server's to choose (see SERVER_ONLY).
      trialInterval: v.optional(v.union(v.string(), v.null())),
      trialIntervalCount: v.optional(v.union(v.number(), v.null())),
      discountId: v.optional(v.string()),
    },
    returns: v.object({ url: v.string() }),
    handler: async (ctx, { trialInterval, trialIntervalCount, discountId, plan, interval, pack, ...sent }) => {
      // Who is asking comes first: a signed-out caller is `unauthenticated`,
      // and a member who manages no billing `forbidden`, whatever it sent.
      await requireEntity(ctx, BILLING_ACCESS.checkout)
      const refused = Object.entries({ trialInterval, trialIntervalCount, discountId }).find(([, value]) => value != null)
      if (refused) {
        const field = refused[0] as keyof typeof SERVER_ONLY
        throw backendError('invalid_input', { field }, `[nuxt-backend] createCheckout: \`${field}\` is refused from a client — ${SERVER_ONLY[field]}.`)
      }
      const options = { ...sent, productIds: [productOfItem(catalogIds, { plan, interval, pack })] }
      // A client names only a public promotion: one with a code, which anyone may type anyway.
      if (options.discount !== undefined) {
        requireCatalogDiscounts()
        discounts.requireDiscount(options.discount, options.productIds, { client: true })
      }
      return checkout(ctx, options)
    },
  })

  return { createCheckout, checkout }
}
