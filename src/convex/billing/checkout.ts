import { type Auth, createFunctionHandle, type GenericActionCtx, type GenericDataModel, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { identityOf } from '../core/caller.js'
import { type CatalogPack, isOwnedPack, planPricesByCurrency, providerTrialOf, trialDaysOf } from './catalog.js'
import { adapterCall, adapterFailure, type CatalogProduct, catalogProductOf, pricesManyCurrencies } from './adapter.js'
import type { CheckoutInput } from './providers/provider.js'
import type { ProviderEntity } from './providers/records.js'
import { sha256Hex } from './providers/http.js'
import { consentGiven, consentMetadata, consentVersion, EMAIL_OPT_OUT_METADATA } from './consent.js'
import { BillingHttpError } from './providers/types.js'
import { outsideCatalog, productOfItem } from './catalog-keys.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import { type BillingCustomers, TRIAL_HOLD_MS } from './customers.js'
import type { CatalogDiscounts, KeyedDiscount } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import type { BillingLifecycleOps } from './lifecycle.js'
import type { CheckoutAsked } from './ledger-events.js'
import { requireUnheldPlan, requireUnownedPack } from './owned.js'
import { isHeld } from './reads.js'
import { campaignMetadata, discountCodeOf, type PurchaseRules, trialPayload } from './purchase.js'
import type { RunWriteCtx } from './types/base.js'
import type { CheckoutOptions, CheckoutTrial } from './types/options.js'
import type { BillingEntity, EntityProfile } from './types/setup.js'
import { backendError } from '../core/errors.js'
import { CHECKOUT_RETURN_PARAM, RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { isIpAddress } from '../core/ip.js'
import { logBackend } from '../core/log.js'
import { pauseCheck, refusePaused } from '../flags/pauses.js'

/**
 * Refused discount codes a billing entity may try per window, whether or not
 * the app configured a rate limiter. Without this cap, a checkout would answer
 * "valid or not" for any code anyone types, one after another. A code in flight counts
 * too, so parallel checkouts can't try more between them.
 */
const DISCOUNT_CODE_REFUSALS = { max: 10, windowMs: 60 * 60 * 1000 } as const

/**
 * Statuses of a subscription the entity still holds: a checkout for a
 * second plan beside one of these would bill it twice.
 */

/** What a person reads when they try to subscribe again (see {@link createCheckout}). */
const ALREADY_SUBSCRIBED = 'This account already has a plan. Switch plans instead of subscribing again.'

/** A checkout's options with the provider's ids found: the product its catalog item sells, and the discount the server applies. */
type Asked = CheckoutOptions & { productId: string, discountId?: string, ownerEmail?: string }

/** What a checkout reads when more than one discount is named: the provider takes one. */
const ONE_DISCOUNT = '[nuxt-backend] Billing: a checkout takes one discount — name `discount` or `discountCode`.'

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

/** What a checkout carries beside the app's own metadata: the campaign, who opened it, the soft opt-in's box. */
function checkoutMetadata(options: CheckoutOptions, openedBy: string | undefined): Record<string, string> {
  return {
    ...options.metadata,
    ...campaignMetadata(options.utm),
    // Who opened it, for an abandoned checkout's lifecycle email (`billing.checkout_abandoned`).
    ...(openedBy ? { openedBy } : {}),
    // The soft opt-in's box, read back on the paid order (`order.paid`).
    ...(options.emailOptOut === undefined ? {} : { [EMAIL_OPT_OUT_METADATA]: String(options.emailOptOut) }),
  }
}

/**
 * Refuse a checkout whose buyer left the consent box unticked, and a consent
 * whose wording is not the purchase's: digital content's for a plan, held
 * for good or not, which is a service and keeps its withdrawal period, and
 * the credits' for a pack that sells something for good, whose buyer gets
 * the whole price back within the 14 days.
 */
function requireConsent({ digitalConsent, pack }: CheckoutOptions, packs: Record<string, CatalogPack> | undefined): void {
  if (digitalConsent === undefined) return
  if (digitalConsent === false) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Billing: the buyer left the consent unticked, so nothing may be delivered within their 14 days. Keep the buy button off until they tick it, and leave `digitalConsent` out where no box shows.')
  const sold = pack === undefined ? undefined : packs?.[pack]
  if (digitalConsent === 'content' && (pack === undefined || sold?.plan !== undefined)) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Billing: `digitalConsent: \'content\'` is for a pack that is digital content. A plan keeps its withdrawal period: pass `true` for a subscription, for a box labelled `PLAN_CONSENT.text`, and nothing for a plan sold for good.')
  if (digitalConsent === true && sold && isOwnedPack(sold)) throw backendError('invalid_input', { field: 'digitalConsent' }, '[nuxt-backend] Billing: `digitalConsent: true` is for a pack that sells credits alone, whose buyer pays for the ones they use. Whoever withdraws from a feature or a plan bought for good within 14 days gets the whole price back: leave `digitalConsent` out.')
}

/** A provider's refusal of the discount or the code a checkout asked it to apply. */
class RefusedOffer extends Error {}

/** How many held checkouts a click asks the provider about before it gives up: each one paid or expired is settled, so the next ask finds another or none. */
const REUSE_READS = 3

/** The checkout link: the entity's own provider customer, then a checkout session by its external id. */
export function createCheckoutFunctions(
  { components, config, adapter, capabilities, reads, cache, catalogIds, requireEntity, requireLaunched, requireCapability, throttle, recordEvent, fn }: BillingContext,
  { requireTrustedUrl, requireClientMetadata, requireCurrency }: PurchaseRules,
  { buyerOf, profileOf, trialAllowed }: BillingCustomers,
  { isFreeProduct }: Pick<BillingFreePlan, 'isFreeProduct'>,
  discounts: CatalogDiscounts,
  { recordConsent }: Pick<BillingLifecycleOps, 'recordConsent'>,
  askCheckout: (ctx: RunWriteCtx, checkout: CheckoutAsked, how: { type: string, quiet?: boolean }) => Promise<'open' | 'completed' | 'expired' | 'processing'>,
) {
  /** What the reads of the plans and packs held for good need. */
  const owning = { components, adapter, catalogIds }
  // The pause_checkout kill switch, read on every checkout.
  const paused = pauseCheck(components.backend)
  /** Product id → the catalog plan and interval it prices: what `checkoutDiscount` is told. */
  const planOfProduct = new Map(Object.entries(catalogIds?.plans ?? {}).flatMap(([plan, prices]) =>
    Object.entries(prices ?? {}).map(([interval, productId]) => [productId!, { plan, interval: interval as 'month' | 'year' }] as const)))

  /** Whether a checkout sells a plan: its product is recurring. */
  const sellsPlan = async (ctx: RunWriteCtx, productId: string): Promise<boolean> => Boolean((await reads.product(ctx, productId))?.interval)

  /**
   * One plan per entity: a checkout of a plan is refused while the entity
   * holds one, so a stale or failed read in the browser can never bill a
   * subscriber twice. `changePlan` switches a plan. The free plan is no
   * plan held: it has no subscription at the provider, so a checkout starts
   * one, and neither is one at a former provider, which this one can't
   * switch. Packs stay on sale, and `multipleSubscriptions` lifts the rule.
   */
  const requireNoHeldSubscription = async (ctx: RunWriteCtx, userId: string, productId: string): Promise<void> => {
    if (config.multipleSubscriptions || !await sellsPlan(ctx, productId)) return
    const held = (await reads.ownSubscriptions(ctx, userId)).filter(isHeld)
    let paid = false
    for (const subscription of held) paid ||= !await isFreeProduct(ctx, subscription.productId)
    if (!paid) return
    throw backendError(
      'forbidden',
      { reason: 'already_subscribed', message: ALREADY_SUBSCRIBED },
      '[nuxt-backend] checkout: this billing account already holds a subscription — switch it with changePlan, or turn on multipleSubscriptions.',
    )
  }

  /**
   * Refuse to sell what the entity has: a plan beside a paid one
   * ({@link requireNoHeldSubscription}), a plan it holds for good, or a pack
   * that sells for good what it owns.
   */
  const requireNotHeld = async (ctx: RunWriteCtx, userId: string, { productId, pack }: Asked): Promise<void> => {
    if (pack !== undefined) return requireUnownedPack(ctx, owning, userId, pack, 'checkout')
    await requireNoHeldSubscription(ctx, userId, productId)
    const plan = planOfProduct.get(productId)
    if (plan) await requireUnheldPlan(ctx, owning, userId, plan.plan, 'checkout')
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
   * The discount `billing.checkoutDiscount` picks for a checkout
   * of a catalog plan that names none of its own; `undefined` without one,
   * or for one that does not apply to the checkout's product. A key the
   * catalog does not have is the app's mistake, and throws.
   */
  const pickedDiscount = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, { productId }: Asked): Promise<KeyedDiscount | undefined> => {
    const pick = config.checkoutDiscount
    const plan = planOfProduct.get(productId)
    if (!pick || !plan) return undefined
    const identity = await identityOf(ctx)
    const key = await pick(ctx as unknown as GenericActionCtx<GenericDataModel>, { userId: identity?.subject ?? entity.id, entityId: entity.id, productId, ...plan })
    if (key == null) return undefined
    const found = discounts.discountOf(key)
    if (!found) throw new Error(`[nuxt-backend] \`billing.checkoutDiscount\` picked '${key}', which is no discount of the catalog: declare it in billing.catalog.ts and run \`npx nuxt-backend billing sync\`.`)
    return found.productIds.includes(productId) ? found : undefined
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
  const offeredCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: Asked, discountCode: string | undefined, discount: KeyedDiscount | undefined, picked: boolean): Promise<{ url: string }> => {
    const windowStart = discountCode ? await reserveDiscountCode(ctx, entity.id) : undefined
    let refused = false
    try {
      return await adapterCheckout(ctx, entity, discount ? { ...options, discountId: discount.id, allowDiscountCodes: discount.code ? options.allowDiscountCodes : false } : options, discountCode)
    }
    catch (error) {
      if (!(error instanceof RefusedOffer)) throw error
      refused = true
      if (discountCode) throw backendError('invalid_input', { field: 'discountCode', reason: 'discount_refused' }, '[nuxt-backend] Billing: the provider refused the discount code for this checkout.')
      if (!discount) throw error
      if (!picked) throw backendError('invalid_input', { field: 'discount', reason: 'discount_refused' }, `[nuxt-backend] Billing: the provider refused discount '${discount.key}' for this checkout — it has ended, is used up, or this customer redeemed it already.`)
      logBackend('warn', 'billing.checkout_discount_dropped', `The provider refused discount '${discount.key}', which the server picked (checkoutDiscount, or a referral's); the checkout opened at the regular price.`)
      return await adapterCheckout(ctx, entity, options, undefined)
    }
    finally {
      if (windowStart !== undefined && !refused) await releaseDiscountCode(ctx, entity.id, windowStart)
    }
  }

  /**
   * The checkout's discount code, trimmed, after refusing more than one
   * discount, and on an adapter, any the provider's capability does not
   * take: asked before a discount is looked up.
   */
  const requireOneDiscount = (options: CheckoutOptions): string | undefined => {
    const discountCode = discountCodeOf(options.discountCode)
    if (options.discount && discountCode) throw backendError('invalid_input', { field: 'discount' }, ONE_DISCOUNT)
    if (options.discount !== undefined) requireCatalogDiscounts()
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
      if (offered && error instanceof BillingHttpError && !error.retryable && error.statusCode >= 400 && error.statusCode < 500) throw new RefusedOffer()
      throw adapterFailure(error, 'checkout')
    }
  }

  /** The trial days a checkout of `product` opens with: the ones asked for, else the plan's own, and none for an owner who had theirs. */
  const trialFor = async (ctx: RunWriteCtx & { auth?: Auth }, entityId: string, profile: EntityProfile | null, product: NonNullable<CatalogProduct>, asked: Asked['trial']): Promise<number | undefined> => {
    if (product.kind !== 'plan' || asked === false) return undefined
    const days = trialDaysOf(asked ?? providerTrialOf(product.plan.trial))
    if (!days) return undefined
    // Refused before `trialAllowed` claims the owner's one trial: a provider that runs none leaves it unspent.
    requireCapability('trials', 'start a plan with a trial')
    return await trialAllowed(ctx, entityId, profile, true) ? days : undefined
  }

  /**
   * A checkout of one catalog product at the provider's hosted checkout,
   * for the entity's own customer there once it has one. The entity's id
   * rides in the metadata, which every delivery of the order and the
   * subscription carries back. `changePlan` switches a plan, never a
   * checkout; a code is the provider's to check.
   */
  const adapterCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: Asked, discountCode: string | undefined): Promise<{ url: string }> => {
    const mode = adapter
    const { id: userId } = entity
    const { productId } = options
    // Where a product sells in one currency, a second one can't be picked.
    if (options.currency && pricesManyCurrencies(mode.catalog)) requireCapability('currencies', 'choose the currency at checkout')
    const product = catalogProductOf(mode.catalog, mode.ids, productId)
    if (!product) throw outsideCatalog(options.pack === undefined ? 'plan' : 'pack')
    await requireNotHeld(ctx, userId, options)
    const profile = await profileOf(ctx, userId)
    const trialDays = await trialFor(ctx, userId, profile, product, options.trial)
    const openedBy = (await identityOf(ctx))?.subject
    const input = checkoutInputOf(entity, options, { productId, product, profile, buyer: await buyerOf(ctx, entity, options.prefill?.email), discountCode, trialDays, openedBy })
    const returnId = crypto.randomUUID()
    const consent = consentGiven(product.kind, options.digitalConsent)
    // A plan, or a pack that sells for good, paid meanwhile (another tab's, its delivery not here yet) is held once the reuse applies it: no second checkout of it opens.
    // One open with the consent holds its proof already: the first tick's time stands.
    const held = await heldCheckout(ctx, { entityId: userId, productId, key: returnId, openedBy }, { ...input, successUrl: options.successUrl, ...(consent ? { digitalConsent: consentVersion(consent) } : {}) }, () => requireNotHeld(ctx, userId, options))
    if (held) return held
    try {
      // A plan or pack checkout comes back with an id, which the client's checkout-return plugin reads to refresh the entitlements once.
      const session = await createSession({ ...input, metadata: { ...input.metadata, ...(consent ? consentMetadata(Date.now(), consent) : {}) }, successUrl: withCheckoutReturn(options.successUrl, returnId), idempotencyKey: returnId })
      const runEffects = await createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)
      await ctx.runMutation(components.backend.records.recordCheckout, { provider: mode.name, entityId: userId, productId, key: returnId, checkoutId: session.id, url: session.url, expiresAt: session.expiresAt, ...(openedBy ? { openedBy } : {}), ...(runEffects ? { runEffects } : {}) })
      await recordConsent(ctx, userId, { ...consentOf(session.id, productId, product, options.currency), ...(consent ? { startConsent: consentVersion(consent) } : {}) })
      return { url: session.url }
    }
    catch (error) {
      await ctx.runMutation(components.backend.records.dropCheckout, { key: returnId })
      throw error
    }
  }

  /**
   * A workspace's name and the owner its customer is made with, or a person
   * at their account's own address. A workspace's owner's is the address
   * the app names (its server code's `ownerEmail`, or its own resolver's),
   * else its owner's. Not the buyer's, nor one a client sent: a manager may
   * open the first checkout and leave it, and the customer stays.
   */
  const payerOf = (entity: BillingEntity, profile: EntityProfile | null, { prefill, ownerEmail }: Asked): Pick<ProviderEntity, 'name' | 'owner'> => {
    if (entity.kind === 'user' && entity.email) return { owner: { email: entity.email, ...(prefill?.name ? { name: prefill.name } : {}) } }
    if (!profile) return {}
    const named = ownerEmail || (config.resolveEntity ? entity.email : '')
    const owner = named ? { email: named, name: prefill?.name } : profile.owner && { email: profile.owner.email, name: prefill?.name || profile.owner.name }
    return { name: profile.name, ...(owner ? { owner } : {}) }
  }

  /** What an adapter's checkout is asked for, but its return address and its key: the terms a reused one must match. */
  const checkoutInputOf = (entity: BillingEntity, options: Asked, terms: { productId: string, product: NonNullable<CatalogProduct>, profile: EntityProfile | null, buyer: { customerId: string | null, email: string }, discountCode: string | undefined, trialDays: number | undefined, openedBy: string | undefined }): Omit<CheckoutInput, 'successUrl' | 'idempotencyKey'> => ({
    productId: terms.productId,
    kind: terms.product.kind === 'plan' ? 'subscription' : 'one_time',
    entity: { id: entity.id, kind: entity.kind, email: terms.buyer.email, ...payerOf(entity, terms.profile, options) },
    ...(terms.buyer.customerId ? { customerId: terms.buyer.customerId } : {}),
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
   * and `paid` checks again what may be sold (what it sold is held now), one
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

  /** A plan checkout's terms as its renewal consent keeps them: the price, in the currency chosen, and the interval the catalog sells it at. A pack's is `null`. */
  const consentOf = (checkoutId: string, productId: string, product: NonNullable<CatalogProduct>, chosen: string | undefined): Parameters<typeof recordConsent>[2] => {
    if (product.kind !== 'plan') return { id: checkoutId }
    const priced = planPricesByCurrency(product.plan, adapter.catalog.currency)
    const [currency, prices] = priced.find(([code]) => code === (chosen ?? adapter.catalog.currency?.toLowerCase())) ?? priced[0] ?? []
    return { id: checkoutId, productId, amount: prices?.[product.interval] ?? null, currency: currency ?? null, interval: product.interval }
  }

  /**
   * What a referral promised the person it brought, on their first paid
   * checkout: the discount the program named, locked on, or its trial
   * days, kept on the referral as it was claimed. Only for the entity the
   * person pays for (their own, not a workspace someone else owns), and
   * only while the referral waits for their first payment. A discount is held
   * for the entity's checkout, so no other workspace of theirs gets it too;
   * one that
   * does not apply to the checkout's product, and a trial on a checkout
   * that sells no plan, are left for another checkout.
   */
  const referralOffer = async (ctx: RunWriteCtx & { auth?: Auth }, entity: BillingEntity, options: Asked): Promise<{ discount?: KeyedDiscount, trial?: CheckoutTrial } | undefined> => {
    const userId = (await identityOf(ctx))?.subject
    if (!userId) return undefined
    const profile = await profileOf(ctx, entity.id)
    if (!(profile ? profile.owner?.userId === userId : entity.id === userId)) return undefined
    const offer = await ctx.runQuery(components.backend.referrals.offerFor, { userId })
    if (!offer) return undefined
    if (offer.trialDays !== undefined) {
      return options.trial === undefined && await sellsPlan(ctx, options.productId) ? { trial: { interval: 'day', count: offer.trialDays } } : undefined
    }
    const found = offer.discount === undefined ? undefined : discounts.discountOf(offer.discount)
    if (!found) {
      logBackend('warn', 'referrals.reward_unavailable', 'A referral promised a discount the catalog does not have, so the checkout opened at the regular price.')
      return undefined
    }
    if (!found.productIds.includes(options.productId)) return undefined
    // Held as long as the checkout can be paid: only Polar takes the catalog's discounts, and its page lives an hour.
    return await ctx.runMutation(components.backend.referrals.holdOffer, { userId, entityId: entity.id, holdMs: TRIAL_HOLD_MS }) ? { discount: found } : undefined
  }

  /**
   * One checkout for the caller's billing entity, by one of its billing
   * managers and never an impersonating administrator, every input checked
   * before the provider is asked: one plan or pack of the catalog, the
   * site's own URLs, no reserved metadata, a trial of at most 30 days, one
   * discount at most (a catalog one for a product it applies to). With none
   * named, `checkoutDiscount` may pick one. {@link checkout} from server
   * code, which may name the address a workspace's customer is made with
   * (`ownerEmail`), and the `createCheckout` action without that or the trial.
   */
  const startCheckout = async (ctx: RunWriteCtx & { auth?: Auth }, options: CheckoutOptions, ownerEmail?: string): Promise<{ url: string }> => {
    const entity = await requireEntity(ctx, BILLING_ACCESS.checkout)
    const { id: userId } = entity
    // Who is asking first, then whether checkout is paused, before anything is checked or asked of the provider.
    await refusePaused(paused, ctx, 'checkout')
    requireLaunched('checkout')
    const productId = productOfItem(catalogIds, options)
    if (options.pack !== undefined && adapter.catalog.packs?.[options.pack]?.retired) throw backendError('invalid_input', { field: 'pack', reason: 'retired' }, '[nuxt-backend] Billing: `pack` names a retired pack, which sells to nobody new.')
    requireTrustedUrl(options.origin, 'origin')
    requireTrustedUrl(options.successUrl, 'successUrl')
    requireClientMetadata(options.metadata)
    requireConsent(options, adapter.catalog.packs)
    if (options.customerIpAddress !== undefined && !isIpAddress(options.customerIpAddress)) {
      throw backendError('invalid_input', { field: 'customerIpAddress' }, '[nuxt-backend] Billing: `customerIpAddress` is no IP address.')
    }
    const currency = await requireCurrency(ctx, options.currency, productId)
    const discountCode = requireOneDiscount(options)
    const named = options.discount === undefined ? undefined : discounts.requireDiscount(options.discount, [productId], { client: false })
    // Checked here, before anything reaches the provider.
    trialPayload(options.trial)
    await throttle(ctx, userId, 'checkouts')
    const { discount: _key, ...checked } = { ...options, currency, productId, ownerEmail }
    // With none named, where the provider takes the catalog's discounts: the person's referral may have promised one, else `checkoutDiscount` picks one.
    const offers = capabilities.discounts === 'catalog' && !discountCode && !named
    const referral = offers ? await referralOffer(ctx, entity, checked) : undefined
    const offered = referral?.trial ? { ...checked, trial: referral.trial } : checked
    const picked = offers && !referral?.discount ? await pickedDiscount(ctx, entity, offered) : undefined
    const opened = await offeredCheckout(ctx, entity, offered, discountCode, named ?? referral?.discount ?? picked, !named)
    // The billing manager who opened it acted; paying for it records the order.
    await recordEvent(ctx, userId, { type: 'billing.checkout_started', data: { productId } })
    return opened
  }

  /** `billing.checkout`: server code names a workspace's billing address with `prefill.email`. */
  const checkout = (ctx: RunWriteCtx & { auth?: Auth }, options: CheckoutOptions): Promise<{ url: string }> => startCheckout(ctx, options, options.prefill?.email)

  /**
   * The client's checkout, of one catalog item: a plan by its key and
   * interval, or a pack by its key. The server finds the provider's
   * product. It takes the buyer's name and email to prefill, a discount
   * code, a public promotion of the catalog by key and campaign
   * attribution, every one checked by {@link startCheckout}. The trial and a
   * promotion without a code are the server's: a client that sends one is
   * refused. A second call for the same item gets the open checkout back.
   */
  const createCheckout = fn.action('createCheckout', {
    policy: { access: 'user', entity: 'manage', sensitive: true },
    args: {
      plan: v.optional(v.string()),
      interval: v.optional(v.union(v.literal('month'), v.literal('year'))),
      pack: v.optional(v.string()),
      origin: v.string(),
      successUrl: v.string(),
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
      digitalConsent: v.optional(v.union(v.boolean(), v.literal('content'))),
      utm: v.optional(v.object({
        source: v.optional(v.string()),
        medium: v.optional(v.string()),
        campaign: v.optional(v.string()),
        term: v.optional(v.string()),
        content: v.optional(v.string()),
      })),
    },
    returns: v.object({ url: v.string() }),
    handler: async (ctx, options) => {
      // Who is asking comes first: a signed-out caller is `unauthenticated`,
      // and a member who manages no billing `forbidden`, whatever it sent.
      await requireEntity(ctx, BILLING_ACCESS.checkout)
      // A client names only a public promotion: one with a code, which anyone may type anyway.
      if (options.discount !== undefined) {
        requireCatalogDiscounts()
        discounts.requireDiscount(options.discount, [productOfItem(catalogIds, options)], { client: true })
      }
      return startCheckout(ctx, options)
    },
  })

  return { createCheckout, checkout }
}
