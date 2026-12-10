import { checkoutsClientUpdate } from '@polar-sh/sdk/funcs/checkoutsClientUpdate.js'
import { checkoutsCreate } from '@polar-sh/sdk/funcs/checkoutsCreate.js'
import { actionGeneric, type Auth, createFunctionHandle, type GenericActionCtx, type GenericDataModel, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { planPricesByCurrency, providerTrialOf, trialDaysOf } from './catalog.js'
import { adapterCall, type CatalogProduct, catalogProductOf, pricesManyCurrencies } from './adapter.js'
import type { CheckoutInput } from './providers/provider.js'
import { sha256Hex } from './providers/http.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import { type CatalogDiscounts, type KeyedDiscount, refusedDiscount } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import type { BillingLifecycleOps } from './lifecycle.js'
import type { CheckoutAsked } from './ledger-events.js'
import { campaignMetadata, discountCodeOf, EMAIL_OPT_OUT_METADATA, type PurchaseRules, trialPayload } from './purchase.js'
import type { CheckoutCreateInput, RunWriteCtx } from './types/base.js'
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

/** How many held checkouts a click asks the provider about before it gives up: each one paid or expired is settled, so the next ask finds another or none. */
const REUSE_READS = 3

/** The checkout link: the entity's own provider customer, then a checkout session by its external id. */
export function createCheckout(
  { components, config, provider, adapter, reads, billTo, cache, catalogIds, requireEntity, requireLaunched, requireCapability, unwrapProvider, throttle, recordEvent }: BillingContext,
  { requireTrustedUrl, requireCatalogProducts, requireClientMetadata, requireCurrency }: PurchaseRules,
  { ensureCustomer, profileOf, trialAllowed }: BillingCustomers,
  { freeSubscriptionOf, isFreeProduct }: Pick<BillingFreePlan, 'freeSubscriptionOf' | 'isFreeProduct'>,
  discounts: CatalogDiscounts,
  { recordConsent }: Pick<BillingLifecycleOps, 'recordConsent'>,
  askCheckout?: (ctx: RunWriteCtx, checkout: CheckoutAsked, how: { type: string, quiet?: boolean }) => Promise<'open' | 'completed' | 'expired'>,
) {
  // The pause_checkout kill switch, read on every checkout.
  const paused = pauseCheck(components.backend)
  /** The catalog's plans' products, every interval: what may take the free plan's place. */
  const planProductIds = new Set(Object.values(catalogIds?.plans ?? {}).flatMap(prices => Object.values(prices ?? {})))
  /** Product id → the catalog plan and interval it prices: what `checkoutDiscount` is told. */
  const planOfProduct = new Map(Object.entries(catalogIds?.plans ?? {}).flatMap(([plan, prices]) =>
    Object.entries(prices ?? {}).map(([interval, productId]) => [productId!, { plan, interval: interval as 'month' | 'year' }] as const)))

  /**
   * Build the provider checkout payload from checked options. Only fields
   * the installed `CheckoutCreate` actually has are set — `prefill` maps
   * onto the `customer*` fields, `customFields` onto `customFieldData`,
   * and the campaign onto `utm_*` metadata beside the app's own keys. An
   * owner who already had a trial gets none, whatever the product or the
   * server offers.
   */
  const buildCheckoutPayload = (options: ServerCheckoutOptions, entityId: string, hasCode: boolean, trialUsed: boolean, openedBy: string | undefined): CheckoutCreateInput => {
    const prefill = options.prefill ?? {}
    const metadata = checkoutMetadata(options, openedBy)
    return {
      products: options.productIds,
      // By the entity's id, never the email: the customer is the entity's own.
      externalCustomerId: entityId,
      embedOrigin: options.origin,
      // A plan or pack checkout comes back with its id, which the client's
      // checkout-return plugin reads to refresh the entitlements once.
      successUrl: withCheckoutReturn(options.successUrl),
      subscriptionId: options.subscriptionId,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
      // One trial per owner: once one ran on any workspace they own, no checkout starts another.
      ...(trialUsed ? { allowTrial: false } : trialPayload(options.trial)),
      locale: options.locale,
      // The visitor's currency, checked against the catalog's prices: the provider's presentment price in it.
      ...(options.currency ? { currency: options.currency as CheckoutCreateInput['currency'] } : {}),
      // A code applied up front needs codes allowed: the provider refuses one otherwise.
      allowDiscountCodes: hasCode ? true : options.allowDiscountCodes ?? true,
      discountId: options.discountId,
      requireBillingAddress: options.requireBillingAddress,
      customFieldData: options.customFields,
      customerName: prefill.name,
      customerEmail: prefill.email,
      customerBillingName: prefill.billingName,
      // The SDK types `country` as a closed alpha-2 enum; the value is a plain
      // string at this boundary, validated by the provider on submit.
      customerBillingAddress: prefill.billingAddress as CheckoutCreateInput['customerBillingAddress'],
      customerTaxId: prefill.taxId,
      isBusinessCustomer: prefill.business,
      // The visitor's address, for the provider's local pricing; nothing keeps it.
      ...(options.customerIpAddress ? { customerIpAddress: options.customerIpAddress } : {}),
    }
  }

  /**
   * Whether a checkout would start a trial: one the server grants, or the
   * trial a product of the checkout carries (the catalog's `trial`, as the
   * products table synced it), unless the server removed it.
   */
  const offersTrial = async (ctx: RunWriteCtx, options: ServerCheckoutOptions): Promise<boolean> => {
    if (options.trial !== undefined) return options.trial !== false
    for (const productId of options.productIds) {
      const product = await reads.product(ctx, productId)
      if (product?.trialInterval) return true
    }
    return false
  }

  /**
   * Upgrading a free subscription through checkout acts on it, so it must
   * be the entity's own: the same refusal as the lifecycle operations.
   */
  const requireOwnSubscription = async (ctx: RunWriteCtx, userId: string, subscriptionId: string): Promise<void> => {
    const all = await reads.subscriptions(ctx, userId)
    if (all.some(subscription => subscription.id === subscriptionId)) return
    throw backendError('forbidden', { reason: 'not_owner' }, `[nuxt-backend] Subscription ${subscriptionId} is not on this billing account.`)
  }

  /** Whether a checkout sells a plan: one of its products is recurring. */
  const sellsPlan = async (ctx: RunWriteCtx, options: ServerCheckoutOptions): Promise<boolean> => {
    for (const productId of options.productIds) {
      if ((await reads.product(ctx, productId))?.isRecurring) return true
    }
    return false
  }

  /**
   * Whether a checkout takes the free plan's place: it sells a plan. With
   * `multipleSubscriptions`, only a catalog plan does — a recurring add-on
   * sits beside the free plan and leaves it, its credits and features, be.
   */
  const replacesFreePlan = async (ctx: RunWriteCtx, options: ServerCheckoutOptions): Promise<boolean> => {
    if (config.multipleSubscriptions) return options.productIds.some(productId => planProductIds.has(productId))
    return await sellsPlan(ctx, options)
  }

  /**
   * The subscription a plan's checkout acts on: the one the caller named,
   * else the entity's free subscription, which the provider upgrades in
   * place (its credits and features give way to the plan's, and no second
   * subscription starts). A pack's checkout acts on none.
   */
  const upgradedSubscription = async (ctx: RunWriteCtx, userId: string, options: ServerCheckoutOptions): Promise<string | undefined> => {
    if (options.subscriptionId || !await replacesFreePlan(ctx, options)) return options.subscriptionId
    return (await freeSubscriptionOf(ctx, userId))?.id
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
   * Apply a discount code the way the provider's own checkout page does: on
   * the created session, through its client secret. The provider checks the
   * code: `false` when it refuses it (unknown, expired, used up, not for
   * this product), and any other failure refuses the checkout as
   * `unavailable`.
   */
  const applyDiscountCode = async (clientSecret: string, discountCode: string): Promise<boolean> => {
    const applied = await checkoutsClientUpdate(provider.polar, { clientSecret, checkoutUpdatePublic: { discountCode } })
    if (applied.ok) return true
    const status = (applied.error as { statusCode?: unknown } | null)?.statusCode
    if (typeof status === 'number' && status >= 400 && status < 500) return false
    unwrapProvider(applied, 'checkout discount')
    return true
  }

  /**
   * The provider checkout itself, for the entity's own subscription and its
   * own customer, with no trial once its owner had one. `null` when the
   * provider refuses its `discountId` (ended, used up, not for this
   * product): the caller decides whether to go on without it.
   */
  const createCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, requested: ServerCheckoutOptions, hasCode: boolean) => {
    const { userId } = entity
    if (requested.subscriptionId) await requireOwnSubscription(ctx, userId, requested.subscriptionId)
    await requireNoHeldSubscription(ctx, userId, requested)
    const options = { ...requested, subscriptionId: await upgradedSubscription(ctx, userId, requested) }
    const profile = await profileOf(ctx, userId)
    await ensureCustomer(ctx, entity, profile, 'checkout')
    const trialUsed = !(await trialAllowed(ctx, userId, profile, await offersTrial(ctx, options)))
    const openedBy = (await ctx.auth?.getUserIdentity())?.subject
    const created = await checkoutsCreate(provider.polar, buildCheckoutPayload(options, userId, hasCode, trialUsed, openedBy))
    if (!created.ok && options.discountId && refusedDiscount(created.error)) return null
    const checkout = unwrapProvider(created, 'checkout')
    // A renewing checkout's consent proof, kept as it is made.
    await recordConsent(ctx, userId, checkout)
    return checkout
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
   * A checkout with a discount of the catalog, by its id: locked on when it
   * has no code (the customer can't swap a server's discount for a typed
   * one). One the provider refuses is the caller's to hear of, as
   * `invalid_input` (`discount`), or, picked by `checkoutDiscount`, dropped:
   * the checkout opens again at the regular price.
   */
  const checkoutWithDiscount = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions, discount: KeyedDiscount, picked: boolean): Promise<{ url: string }> => {
    const created = await createCheckout(ctx, entity, { ...options, discountId: discount.id, allowDiscountCodes: discount.code ? options.allowDiscountCodes : false }, false)
    if (created) return { url: created.url }
    if (!picked) {
      throw backendError('invalid_input', { field: 'discount' }, `[nuxt-backend] Billing: the provider refused discount '${discount.key}' for this checkout — it has ended, is used up, or this customer redeemed it already.`)
    }
    logBackend('warn', 'billing.checkout_discount_dropped', `The provider refused discount '${discount.key}', which the server picked (checkoutDiscount, or a referral's); the checkout opened at the regular price.`)
    const plain = await createCheckout(ctx, entity, options, false)
    return { url: plain!.url }
  }

  /**
   * A checkout with a discount code. The attempt is reserved before the
   * provider hears of the checkout; a code it refuses keeps it counted and
   * refuses the checkout as `invalid_input`. An accepted code gives the
   * attempt back, and so does a checkout that failed before the code was
   * tried, so an outage spends nothing.
   */
  const checkoutWithCode = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions, discountCode: string): Promise<{ url: string }> => {
    const { userId } = entity
    const windowStart = await reserveDiscountCode(ctx, userId)
    let refused = false
    try {
      const created = (await createCheckout(ctx, entity, options, true))!
      refused = !(await applyDiscountCode(created.clientSecret, discountCode))
      if (!refused) return { url: created.url }
    }
    finally {
      if (!refused) await releaseDiscountCode(ctx, userId, windowStart)
    }
    throw backendError('invalid_input', { field: 'discountCode' }, '[nuxt-backend] Billing: the provider refused the discount code for this checkout.')
  }

  /**
   * The checked checkout's link: with a discount code, with a discount of
   * the catalog it names, with the one `checkoutDiscount` picks, or with
   * none. A `discountId` the provider refuses is the caller's to hear of.
   */
  const openCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, checked: ServerCheckoutOptions, discountCode: string | undefined, named: KeyedDiscount | undefined): Promise<{ url: string }> => {
    if (discountCode) return checkoutWithCode(ctx, entity, checked, discountCode)
    if (named) return checkoutWithDiscount(ctx, entity, checked, named, false)
    const picked = await pickedDiscount(ctx, entity, checked)
    if (picked) return checkoutWithDiscount(ctx, entity, checked, picked, true)
    const created = await createCheckout(ctx, entity, checked, false)
    if (created) return { url: created.url }
    throw backendError('invalid_input', { field: 'discountId' }, '[nuxt-backend] Billing: the provider refused the discount for this checkout — it has ended, is used up, or is not for this product.')
  }

  /**
   * The checkout's discount code, trimmed, after refusing more than one
   * discount, and on an adapter, any the provider's capability does not
   * take: asked before a discount is looked up.
   */
  const requireOneDiscount = (options: ServerCheckoutOptions): string | undefined => {
    const discountCode = discountCodeOf(options.discountCode)
    if ([options.discount, discountCode, options.discountId].filter(Boolean).length > 1) throw backendError('invalid_input', { field: 'discount' }, ONE_DISCOUNT)
    if (adapter && (options.discount !== undefined || options.discountId)) requireCatalogDiscounts()
    if (adapter && discountCode) requireCapability('discounts', 'take a discount code at checkout')
    return discountCode
  }

  /** Refuse a discount of the catalog where the provider's capability does not take one (`discounts: 'catalog'`). */
  const requireCatalogDiscounts = (): void => requireCapability('discounts', 'apply a discount of the catalog at checkout', ['catalog'])

  /**
   * A checkout where the backend keeps the records (adapter.ts): one catalog product,
   * at the provider's hosted checkout, for the entity's own customer there
   * once it has one. The entity's id rides in the metadata, which every
   * delivery of the order and the subscription carries back. A plan change
   * goes through `updateSubscription`, never a checkout; a discount by key
   * or id, and a currency other than the product's own, are Polar's for
   * now, and a code is the provider's to check.
   */
  const adapterCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: ServerCheckoutOptions, discountCode: string | undefined): Promise<{ url: string }> => {
    const mode = adapter!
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
      const session = await adapterCall('checkout', () => mode.client().createCheckout({ ...input, successUrl: withCheckoutReturn(options.successUrl, returnId), idempotencyKey: returnId }))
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
    ...(terms.discountCode ? { discountCode: terms.discountCode } : {}),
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
    const open = () => ctx.runMutation(components.backend.records.openCheckout, { provider: adapter!.name, ...row, fingerprint, ...(openedBy ? { openedBy } : {}) })
    for (let asked = 0; asked < REUSE_READS; asked++) {
      const held = await open()
      if (held.kind === 'open') return null
      if (held.kind === 'busy') throw backendError('rate_limited', { limit: 'checkout', retryAfter: held.retryAfter }, '[nuxt-backend] Billing: this checkout is being opened already — try again in a moment.')
      if (!askCheckout) return { url: held.url }
      const { key, checkoutId, createdAt } = held
      const status = await adapterCall('checkout read', () => askCheckout(ctx, { key, checkoutId, createdAt, entityId: row.entityId, productId: row.productId }, { type: 'checkout.reused', quiet: true }))
      if (status === 'open') return { url: held.url }
      if (status === 'completed') await paid()
    }
    // Each one asked was paid or expired, and another still held: a burst of clicks; the next one finds them settled.
    throw backendError('rate_limited', { limit: 'checkout', retryAfter: 1000 }, '[nuxt-backend] Billing: this checkout is being opened already — try again in a moment.')
  }

  /** A plan checkout's terms as its renewal consent keeps them: the price and interval the catalog sells it at. A pack's is `null`. */
  const consentOf = (checkoutId: string, productId: string, product: NonNullable<CatalogProduct>): Parameters<typeof recordConsent>[2] => {
    if (product.kind !== 'plan') return { id: checkoutId }
    const [currency, prices] = planPricesByCurrency(product.plan, adapter!.catalog.currency)[0] ?? []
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
   * `billing.checkout` from server code, and the `generateCheckoutLink`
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
    if (adapter) {
      const opened = await adapterCheckout(ctx, entity, { ...checked, discount: options.discount }, discountCode)
      const productId = options.productIds[0]
      if (productId) await recordEvent(ctx, userId, { type: 'billing.checkout_started', data: { productId } })
      return opened
    }
    // With none named, the person's referral may have promised one.
    const referral = discountCode || named || options.discountId ? undefined : await referralOffer(ctx, entity, options)
    const opened = referral?.discount
      ? await checkoutWithDiscount(ctx, entity, checked, referral.discount, true)
      : await openCheckout(ctx, entity, referral?.trial ? { ...checked, trial: referral.trial } : checked, discountCode, named)
    // The billing manager who opened it acted; paying for it records the order.
    const productId = options.productIds[0]
    if (productId) await recordEvent(ctx, userId, { type: 'billing.checkout_started', data: { productId } })
    return opened
  }

  /**
   * Replaces the provider api()'s `generateCheckoutLink`: the same
   * arguments plus prefill, custom fields, billing-address control, a
   * discount code, a public promotion of the catalog by key and campaign
   * attribution, every one checked by {@link checkout}. Upstream appends
   * `locale` as a URL query parameter; the payload has a real `locale`
   * field, so it is passed properly here. The trial, a discount by id and a
   * promotion without a code are the server's: a client that sends them is
   * refused with the field named, so an older client fails clearly instead
   * of silently getting the product's defaults.
   */
  const generateCheckoutLink = actionGeneric({
    args: {
      productIds: v.array(v.string()),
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
        billingName: v.optional(v.string()),
        billingAddress: v.optional(v.object({
          country: v.string(),
          line1: v.optional(v.string()),
          line2: v.optional(v.string()),
          postalCode: v.optional(v.string()),
          city: v.optional(v.string()),
          state: v.optional(v.string()),
        })),
        taxId: v.optional(v.string()),
        business: v.optional(v.boolean()),
      })),
      customFields: v.optional(v.record(v.string(), v.union(v.string(), v.number(), v.boolean()))),
      requireBillingAddress: v.optional(v.boolean()),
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
    handler: async (ctx, { trialInterval, trialIntervalCount, discountId, ...options }) => {
      // Who is asking comes first: a signed-out caller is `unauthenticated`,
      // and a member who manages no billing `forbidden`, whatever it sent.
      await requireEntity(ctx, BILLING_ACCESS.checkout)
      const sent = Object.entries({ trialInterval, trialIntervalCount, discountId }).find(([, value]) => value != null)
      if (sent) {
        const field = sent[0] as keyof typeof SERVER_ONLY
        throw backendError('invalid_input', { field }, `[nuxt-backend] generateCheckoutLink: \`${field}\` is refused from a client — ${SERVER_ONLY[field]}.`)
      }
      // A client names only a public promotion: one with a code, which anyone may type anyway.
      if (options.discount !== undefined) {
        if (adapter) requireCatalogDiscounts()
        discounts.requireDiscount(options.discount, options.productIds, { client: true })
      }
      return checkout(ctx, options)
    },
  })

  return { generateCheckoutLink, checkout }
}
