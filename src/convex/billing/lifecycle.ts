import type { Auth, FunctionReference } from 'convex/server'
import { identityOf } from '../core/caller.js'
import { resolveBackendPaths } from '../core/paths.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import { readEnv } from '../core/delivery.js'
import type { CatalogDiscounts } from './discounts.js'
import { addMonths, type CatalogInterval } from './catalog.js'
import { planOfProduct } from './catalog-keys.js'
import { createCancellations } from './cancellation.js'
import type { BillingPasses } from './passes.js'
import { consentOfOrder, EMAIL_OPT_OUT_METADATA } from './consent.js'
import { type BillingSubscriptions, CANCELLATION_COMMENT_MAX } from './subscriptions.js'
import type { ProviderOrder } from './providers/records.js'
import type { BillingSubscription } from './reads.js'
import type { CancellationReason, RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingLifecycle, CancelFlow, CancelOutcome, AdminBilling, SaveOffer, SaveOfferRule } from './types/lifecycle.js'
import type { CancelSubscriptionOptions, SubscriptionTarget } from './types/options.js'
import { createWithdrawals, withdrawalEnds, type WithdrawalKit } from './withdrawal.js'

// The billing lifecycle: what the package does around a subscription's life
// beyond the provider's own. The cancel flow's save offers, the renewal
// consent proof, the annual renewal reminder for short cycles, an abandoned
// checkout's hand-off to the lifecycle emails; the EU withdrawal button is
// `withdrawal.ts`'s, the cancel page `cancellation.ts`'s. Every rule that keeps a save offer lawful is the
// server's: the browser only names one.

const DAY_MS = 24 * 60 * 60 * 1000

/** One save offer per billing entity in this window: someone who cancels again within the year cancels in one step. */
const SAVE_OFFER_WINDOW_MS = 365 * DAY_MS

/**
 * How long after the last renewal reminder (and the subscription's start)
 * the next is due: about eleven months, so each lands once a year at a
 * monthly renewal close to the anniversary.
 */
const RENEWAL_REMINDER_EVERY_MS = 330 * DAY_MS

/** The provider's eight cancellation reasons: the keys `saveOffers` takes. */
const CANCELLATION_REASONS: readonly CancellationReason[] = ['customer_service', 'low_quality', 'missing_features', 'switched_service', 'too_complex', 'too_expensive', 'unused', 'other']

/**
 * Whether the provider's own renewal reminder leaves this cycle out: it
 * covers cycles of six months or more, however they are counted (a year,
 * 6 months, 25 weeks, 180 days).
 */
export function remindsItself(interval: string | null | undefined, count = 1): boolean {
  if (interval === 'year') return true
  if (interval === 'month') return count >= 6
  if (interval === 'week') return count >= 25
  if (interval === 'day') return count >= 180
  return true
}

/**
 * Refuse a `lifecycle` the package could not keep, as `defineBackend` runs:
 * a reason that is none of the provider's eight, a pause outside 1 to 3
 * months, an offer that names nothing.
 */
export function refuseInvalidLifecycle(lifecycle: BillingLifecycle | undefined): void {
  for (const [reason, rule] of Object.entries(lifecycle?.saveOffers ?? {}) as Array<[string, SaveOfferRule | undefined]>) {
    const problem = CANCELLATION_REASONS.includes(reason as CancellationReason)
      ? rule && offerRuleProblem(rule)
      : `'${reason}' is none of the provider's cancellation reasons (${CANCELLATION_REASONS.join(', ')})`
    if (problem) throw new TypeError(`[nuxt-backend] billing.lifecycle.saveOffers.${reason}: ${problem}.`)
  }
}

/** What is wrong with one save offer, if anything. */
function offerRuleProblem(rule: SaveOfferRule): string | undefined {
  const named = (value: unknown) => typeof value === 'string' && value !== ''
  if ('pause' in rule) return [1, 2, 3].includes(rule.pause?.months) ? undefined : 'a pause lasts 1 to 3 months — write `{ pause: { months: 2 } }`'
  if ('downgrade' in rule) return named(rule.downgrade) ? undefined : '`downgrade` names a plan of the catalog by its key'
  return named(rule.discount) ? undefined : '`discount` names a discount of the catalog without a code, by its key'
}

/** The billing lifecycle of one billing instance. */
export function createLifecycle(
  context: BillingContext,
  subscriptions: BillingSubscriptions,
  discounts: CatalogDiscounts,
  passes: Pick<BillingPasses, 'managersOf' | 'planName'>,
  freePlan: WithdrawalKit['freePlan'],
  refunds: WithdrawalKit['refunds'],
) {
  const { components, config, catalogIds, requireEntity, allowedEntity, recordEvent, cache, adapter, capabilities, reads } = context
  const lifecycle = config.lifecycle ?? {}
  refuseInvalidLifecycle(lifecycle)
  const settingsPath = resolveBackendPaths(config.paths, 'defineBackend').settings
  const records = components.backend.subscriptions

  /** A product's catalog plan and the interval it prices, or `null` for one the catalog does not name. */
  const planOf = (productId: string) => planOfProduct(catalogIds, productId)

  /** A product's name as the app sells it: its plan's, else its own, else the provider's id of one the catalog doesn't name. */
  const nameOf = async (ctx: RunQueryCtx, productId: string): Promise<string> => {
    const plan = planOf(productId)?.plan
    if (plan) return await passes.planName(ctx, plan)
    return (await reads.product(ctx, productId))?.name ?? productId
  }

  /**
   * When a subscription's plan was bought, epoch ms: its renewing checkout's
   * confirmed consent proof, else its start. A plan bought from the free
   * plan is an upgrade of the free plan's subscription in place, which keeps
   * the free plan's start; the withdrawal period and a renewal reminder's age
   * run from the purchase.
   */
  const purchaseOf = async (ctx: RunQueryCtx, subscription: BillingSubscription): Promise<number | null> =>
    await ctx.runQuery(records.purchasedAt, { subscriptionId: subscription.id }) ?? subscription.createdAt

  /** Whether a subscription is inside its withdrawal period at `now`, while the withdrawal button is on. */
  const inWithdrawalPeriod = async (ctx: RunQueryCtx, subscription: BillingSubscription, now: number): Promise<boolean> => {
    const purchase = lifecycle.withdrawal ? await purchaseOf(ctx, subscription) : null
    return purchase !== null && now < withdrawalEnds(purchase)
  }

  // ── Save offers ────────────────────────────────────────────────────────

  /** The terms of a downgrade to a plan, at the subscription's interval or else by the month: `null` for one not sold, or not cheaper. */
  const downgradeTo = async (ctx: RunQueryCtx, subscription: BillingSubscription, plan: string) => {
    if (catalogIds?.retired?.includes(plan)) return null
    const prices = catalogIds?.plans?.[plan]
    const productId = prices?.[(planOf(subscription.productId)?.interval ?? 'month') as 'month'] ?? prices?.month
    if (!productId || productId === subscription.productId || await freePlan.isFreeProduct(ctx, productId)) return null
    const target = await reads.product(ctx, productId)
    if (!target || !await subscriptions.waitsForPeriod(ctx, subscription, target)) return null
    return { kind: 'downgrade' as const, plan, productId }
  }

  /**
   * The terms of the offer a rule makes for this subscription, or `null`
   * when it can make none: a pause needs a running period to follow, a
   * downgrade a cheaper plan of the catalog at the same interval, and a
   * discount one of the catalog without a code that applies to the plan.
   */
  const termsOf = async (ctx: RunQueryCtx, subscription: BillingSubscription, rule: SaveOfferRule) => {
    const periodEnd = subscription.currentPeriodEnd
    if ('pause' in rule) {
      // A provider that pauses with no resume date makes no pause offer.
      if (capabilities.pause !== 'until-date' || periodEnd === null || subscription.status !== 'active') return null
      return { kind: 'pause' as const, months: rule.pause.months, resumesAt: addMonths(periodEnd, rule.pause.months) }
    }
    if ('downgrade' in rule) return await downgradeTo(ctx, subscription, rule.downgrade)
    // A provider that takes codes alone makes no discount offer.
    if (capabilities.discounts !== 'subscription') return null
    const discount = discounts.discountOf(rule.discount)
    if (!discount || discount.code || !discount.productIds.includes(subscription.productId)) return null
    return { kind: 'discount' as const, discount: discount.key }
  }

  /** An offer as the browser reads it, from what the server made. */
  const toOffer = (id: string, reason: CancellationReason, subscription: Pick<BillingSubscription, 'productId' | 'currentPeriodEnd'>, terms: { kind: 'pause' | 'downgrade' | 'discount', months?: number, resumesAt?: number, plan?: string, discount?: string }): SaveOffer => {
    if (terms.kind === 'pause') return { id, reason, kind: 'pause', months: terms.months!, resumesAt: terms.resumesAt!, plan: planOf(subscription.productId)?.plan ?? null }
    if (terms.kind === 'downgrade') return { id, reason, kind: 'downgrade', plan: terms.plan!, appliesAt: subscription.currentPeriodEnd }
    const discount = discounts.discountOf(terms.discount!)!
    return {
      id,
      reason,
      kind: 'discount',
      discount: discount.key,
      name: discount.name,
      ...(discount.percentOff === undefined ? {} : { percentOff: discount.percentOff }),
      ...(discount.amountOff === undefined ? {} : { amountOff: discount.amountOff }),
      duration: discount.duration,
      ...(discount.months === undefined ? {} : { months: discount.months }),
    }
  }

  /**
   * Whether no save offer may stand before this cancellation: on a plan
   * already set to end (the provider refuses the cancellation itself), a
   * trial, a past-due plan, inside the withdrawal period, or when the entity
   * had one in the last 12 months.
   */
  const offerBarred = async (ctx: RunQueryCtx, entityId: string, subscription: BillingSubscription): Promise<boolean> => {
    if (subscription.cancelAtPeriodEnd || subscription.status !== 'active' || await inWithdrawalPeriod(ctx, subscription, Date.now())) return true
    return await ctx.runQuery(records.lastOffer, { entityId, since: Date.now() - SAVE_OFFER_WINDOW_MS }) !== null
  }

  /**
   * What the cancel flow reads before it asks, for a billing manager: the
   * reasons whose offer `cancel` would make now, by the same rules
   * (`offerBarred`, `termsOf`). None without a running paid subscription to
   * cancel. `null` for anyone who may not manage the billing.
   */
  const getCancelFlow = async (ctx: RunQueryCtx & { auth?: Auth }, options: SubscriptionTarget = {}): Promise<CancelFlow | null> => {
    const entity = await allowedEntity(ctx, BILLING_ACCESS.change)
    if (!entity) return null
    const none: CancelFlow = { offers: false, reasons: [] }
    const rules = Object.entries(lifecycle.saveOffers ?? {}).filter((entry): entry is [CancellationReason, SaveOfferRule] => Boolean(entry[1]))
    if (rules.length === 0) return none
    let subscription: BillingSubscription
    try {
      subscription = await subscriptions.resolveSubscription(ctx, entity.id, options.subscriptionId)
    }
    catch {
      // None running, or several and none named: the cancellation itself refuses.
      return none
    }
    if (await freePlan.isFreeProduct(ctx, subscription.productId) || await offerBarred(ctx, entity.id, subscription)) return none
    const reasons: CancellationReason[] = []
    for (const [reason, rule] of rules) if (await termsOf(ctx, subscription, rule)) reasons.push(reason)
    return { offers: reasons.length > 0, reasons }
  }

  /**
   * Cancel, or answer with the save offer for the reason first. Cancelling
   * takes one step: an offer comes only where `saveOffers` names one for the
   * reason, nothing bars it, and `offer` is not `false`; the next call, or
   * one with `offer: false`, cancels. Revoking at once never offers.
   */
  const cancel = async (ctx: RunWriteCtx & { auth?: Auth }, options: CancelSubscriptionOptions & { offer?: false }): Promise<CancelOutcome> => {
    const { offer: wanted, ...cancellation } = options
    const rule = cancellation.reason ? lifecycle.saveOffers?.[cancellation.reason] : undefined
    if (rule && wanted !== false && cancellation.atPeriodEnd !== false && (cancellation.comment?.trim().length ?? 0) <= CANCELLATION_COMMENT_MAX) {
      const { userId, subscription } = await subscriptions.subscriptionToChange(ctx, 'cancellation', cancellation)
      const terms = await offerBarred(ctx, userId, subscription) ? null : await termsOf(ctx, subscription, rule)
      // Kept only when no other offer was made in the window meanwhile: a second cancellation at once cancels.
      const id = terms ? await ctx.runMutation(records.recordOffer, { entityId: userId, subscriptionId: subscription.id, reason: cancellation.reason!, offer: terms, since: Date.now() - SAVE_OFFER_WINDOW_MS }) : null
      if (terms && id) {
        await recordEvent(ctx, userId, { type: 'billing.save_offer_made', targetId: subscription.id, data: { reason: cancellation.reason!, offer: terms.kind } })
        return { offer: toOffer(id, cancellation.reason!, subscription, terms) }
      }
    }
    const updated = await subscriptions.cancelSubscription(ctx, cancellation)
    return { canceled: true, endsAt: updated.endsAt ?? updated.currentPeriodEnd }
  }

  /**
   * Apply a save offer the server made: the caller's entity's own, still
   * open, taken once. A pause and a downgrade go through the lifecycle
   * operations (the same checks, the same activity), a discount through
   * `applyDiscount`. An offer the provider then refuses is given back.
   */
  const acceptOffer = async (ctx: RunWriteCtx & { auth?: Auth }, { offerId }: { offerId: string }): Promise<void> => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.change)
    const taken = await ctx.runMutation(records.takeOffer, { offerId, entityId: userId })
    if (!taken) throw backendError('invalid_input', { field: 'offer' }, '[nuxt-backend] acceptSaveOffer: this offer was not made to this billing account, was taken already, or is no longer open.')
    const { subscriptionId, offer } = taken
    try {
      if (offer.kind === 'pause') await subscriptions.pauseSubscription(ctx, { subscriptionId, resumesAt: new Date(offer.resumesAt!) })
      else if (offer.kind === 'downgrade') await subscriptions.changePlan(ctx, { subscriptionId, ...planOf(offer.productId!)!, atPeriodEnd: true })
      else await subscriptions.applyDiscount(ctx, { entityId: userId, discount: offer.discount!, subscriptionId })
    }
    catch (error) {
      await ctx.runMutation(records.releaseOffer, { offerId })
      throw error
    }
    await recordEvent(ctx, userId, { type: 'billing.save_offer_accepted', targetId: subscriptionId, data: { reason: taken.reason, offer: offer.kind } })
  }

  const { getWithdrawal, withdraw } = createWithdrawals(context, { subscriptions, freePlan, refunds, nameOf, purchaseOf })

  // ── Consent proof, reminders and abandoned checkouts ───────────────────

  /**
   * Keep what a renewing checkout showed, as it is made: the plan, the price
   * and its interval, the terms version the person agreed to, whether they
   * asked for the plan to start at once (`startConsent`) and who. The
   * subscription it starts, or the free plan's it upgrades, confirms it.
   * Never fails the checkout: a lost proof is logged.
   */
  const recordConsent = async (ctx: RunWriteCtx & { auth?: Auth }, entityId: string, checkout: { id: string, amount?: number | null, currency?: string | null, productId?: string | null, interval?: CatalogInterval | null, startConsent?: string }): Promise<void> => {
    const { interval, startConsent } = checkout
    if (!interval || !checkout.productId) return
    try {
      const userId = (await identityOf(ctx))?.subject
      const terms = userId ? await ctx.runQuery(components.backend.consents.latest, { userId, kind: 'terms' }) : null
      await ctx.runMutation(records.recordConsent, {
        checkoutId: checkout.id,
        entityId,
        ...(userId ? { userId } : {}),
        productId: checkout.productId,
        amount: checkout.amount ?? 0,
        currency: checkout.currency ?? '',
        interval,
        intervalCount: 1,
        ...(terms?.granted ? { termsVersion: terms.version } : {}),
        ...(startConsent ? { startConsent } : {}),
      })
    }
    catch (error) {
      logBackend('error', 'billing.consent_unrecorded', 'A renewing checkout was created, but the proof of its renewal consent could not be kept.', error)
    }
  }

  /**
   * The subscription a checkout started or upgraded, or the order it paid,
   * arrived: the checkout's consent proof is confirmed, once, with when it
   * was given. A plan bought from the free plan upgrades the free plan's
   * subscription in place, which no `subscription.created` announces.
   */
  const confirmConsent = async (ctx: RunWriteCtx, { subscriptionId, checkoutId, at }: { subscriptionId?: unknown, checkoutId?: unknown, at: number }): Promise<void> => {
    if (typeof subscriptionId !== 'string' || typeof checkoutId !== 'string') return
    await ctx.runMutation(records.confirmConsent, { checkoutId, subscriptionId, at, provider: adapter.name })
  }

  /**
   * A subscription changed (each renewal updates it): once a year, on a cycle the
   * provider's reminder leaves out, its billing managers get the reminder of
   * its terms California's automatic renewal law asks for. Nothing for a
   * free plan, one set to end, or a purchase younger than eleven months.
   * Marked sent only once every email is on its way: a run that fails
   * before that leaves the reminder due, and the next one emails nobody
   * twice, by each email's key.
   */
  const remindRenewal = async (ctx: RunWriteCtx, entityId: string, subscription: BillingSubscription): Promise<void> => {
    if (!lifecycle.renewalReminders || subscription.status !== 'active' || subscription.cancelAtPeriodEnd || !subscription.amount) return
    const interval = subscription.product?.interval ?? null
    if (remindsItself(interval, 1)) return
    const start = await purchaseOf(ctx, subscription)
    const site = readEnv('SITE_URL')
    if (start === null || Date.now() - start < RENEWAL_REMINDER_EVERY_MS || !site) return
    const mark = { key: `renewal:${subscription.id}`, every: RENEWAL_REMINDER_EVERY_MS }
    if (await ctx.runQuery(records.isMarked, mark)) return
    const name = await nameOf(ctx, subscription.productId)
    for (const manager of await passes.managersOf(ctx, entityId)) {
      await config.email.sendTemplate(ctx, 'renewalReminder', {
        email: manager.email,
        plan: name,
        amount: subscription.amount,
        currency: subscription.currency ?? '',
        interval: interval ?? 'month',
        intervalCount: 1,
        renewsAt: subscription.currentPeriodEnd ?? Date.now(),
        manageUrl: `${site}${settingsPath}`,
      }, { senderId: manager.userId, idempotencyKey: `nuxt-backend:renewal-reminder:${subscription.id}:${subscription.currentPeriodStart}:${manager.userId}` })
    }
    await ctx.runMutation(records.markOnce, mark)
  }

  /**
   * A checkout expired unpaid: `billing.checkout_abandoned` once, for the
   * billing entity, with the person who opened it as its actor — what the
   * `checkoutAbandoned` lifecycle email starts from, for someone who
   * agreed to hear from the app. A free checkout records nothing. Marked
   * first: recording has no key of its own, and a second event would email
   * its person twice.
   */
  const abandonCheckout = async (ctx: RunWriteCtx, checkout: { id?: unknown, externalCustomerId?: unknown, customerId?: unknown, productId?: unknown, amount?: unknown, metadata?: Record<string, unknown> }): Promise<void> => {
    if (!lifecycle.abandonedCheckout || typeof checkout.id !== 'string' || checkout.amount === 0) return
    const entityId = typeof checkout.externalCustomerId === 'string' && checkout.externalCustomerId
      ? checkout.externalCustomerId
      : typeof checkout.customerId === 'string' ? await ctx.runQuery(cache.userByCustomer, { customerId: checkout.customerId }) : null
    if (!entityId || !await ctx.runMutation(records.markOnce, { key: `checkout:${checkout.id}` })) return
    const openedBy = checkout.metadata?.openedBy
    await recordEvent(ctx, entityId, {
      type: 'billing.checkout_abandoned',
      actor: typeof openedBy === 'string' && openedBy ? { userId: openedBy } : null,
      targetId: checkout.id,
      data: { productId: typeof checkout.productId === 'string' ? checkout.productId : 'unknown' },
    })
  }

  // ── The admin console ──────────────────────────────────────────────────

  /**
   * The Billing tab of the admin console: the save offers, the
   * withdrawals and the confirmed renewal consent proofs, newest first, each
   * product named as the app sells it. With `entityId`, one billing
   * entity's. The caller checks the administrator.
   */
  const consoleOf = async (ctx: RunQueryCtx, entityId?: string): Promise<AdminBilling> => {
    const [rows, cancellations] = await Promise.all([ctx.runQuery(records.lifecycleConsole, entityId ? { entityId } : {}), ctx.runQuery(components.backend.cancellations.latest, entityId ? { entityId } : {})])
    const names = new Map<string, Promise<string>>()
    const name = (productId: string): Promise<string> => {
      let named = names.get(productId)
      if (!named) names.set(productId, named = nameOf(ctx, productId).catch(() => ''))
      return named
    }
    return {
      saveOffers: rows.saveOffers.map(row => ({
        id: row.id,
        entityId: row.entityId,
        subscriptionId: row.subscriptionId,
        reason: row.reason,
        kind: row.offer.kind,
        months: row.offer.months ?? null,
        plan: row.offer.plan ?? null,
        discount: row.offer.discount ?? null,
        madeAt: row.madeAt,
        acceptedAt: row.acceptedAt ?? null,
      })),
      withdrawals: await Promise.all(rows.withdrawals.map(async row => ({
        entityId: row.entityId,
        subscriptionId: row.subscriptionId ?? null,
        orderId: row.orderId ?? null,
        userId: row.userId,
        plan: (await name(row.productId)) || row.productId,
        at: row.at,
        refund: row.refund ?? null,
      }))),
      cancellations: await Promise.all(cancellations.map(async row => ({
        id: row.id,
        kind: row.kind,
        reason: row.reason ?? null,
        name: row.name,
        email: row.email,
        contract: row.contract,
        endsOn: row.endsOn ?? null,
        receivedAt: row.receivedAt,
        entityId: row.entityId ?? null,
        subscriptionId: row.subscriptionId ?? null,
        plan: row.productId === undefined ? null : (await name(row.productId)) || row.productId,
        scheduled: row.scheduled === true,
        endsAt: row.endsAt ?? null,
        left: row.left ?? null,
      }))),
      consents: await Promise.all(rows.consents.map(async row => ({
        entityId: row.entityId,
        subscriptionId: row.subscriptionId ?? null,
        userId: row.userId ?? null,
        plan: (await name(row.productId)) || row.productId,
        amount: row.amount,
        currency: row.currency,
        interval: row.interval,
        intervalCount: row.intervalCount,
        termsVersion: row.termsVersion ?? null,
        startConsent: row.startConsent ?? null,
        consentedAt: row.consentedAt,
      }))),
    }
  }

  /** The address of the person who opened a checkout, `undefined` once their account is gone. */
  const emailOf = async (ctx: RunQueryCtx, userId: string): Promise<string | undefined> => {
    const user = await ctx.runQuery(components.backend.adapter.findOne as FunctionReference<'query', 'internal'>, { model: 'user', where: [{ field: '_id', value: userId }] }) as { email?: string } | null
    return user?.email || undefined
  }

  // ── The consent of a purchase ──────────────────────────────────────────

  /**
   * A paid order whose checkout recorded a `digitalConsent`: the buyer
   * gets the confirmation that states it (Directive 2011/83/EU, Art. 8(7)).
   * For credits and a plan it says until when they may withdraw and where;
   * for digital content it ends the right (Art. 16(m)). Of a plan's orders,
   * the one its checkout paid: a renewal or a change carries the same
   * metadata, and agrees to nothing new. A late one goes out too: it is
   * owed. Once per order, by the email's key; one that can't be sent throws,
   * so the outbox tries again.
   */
  const confirmPurchase = async (ctx: RunWriteCtx, order: Pick<ProviderOrder, 'reason' | 'checkoutId'> & { orderId: string, productId: string | null, paidAt: number, metadata: Record<string, string> }): Promise<void> => {
    const { openedBy } = order.metadata
    // Without its product yet: `order.named` sends it once a read has named one.
    const consent = consentOfOrder(order.metadata)
    if (!consent || !openedBy || order.productId === null) return
    const plan = order.reason !== 'purchase'
    // A plan bought from the free one is paid as an update of its subscription, and names its checkout.
    if (order.reason === 'subscription_cycle' || (order.reason === 'subscription_update' && !order.checkoutId)) return
    const email = await emailOf(ctx, openedBy)
    if (!email) return
    const site = readEnv('SITE_URL')
    const withdrawal = consent.endsWithdrawal ? {} : { withdrawal: { until: withdrawalEnds(order.paidAt), ...(lifecycle.withdrawal && site ? { url: `${site}${settingsPath}` } : {}) } }
    await config.email.sendTemplate(ctx, 'purchaseConfirmation', { email, item: await nameOf(ctx, order.productId), paidAt: order.paidAt, ...(plan ? { plan } : {}), ...withdrawal }, { idempotencyKey: `nuxt-backend:purchase:${order.orderId}` })
  }

  // ── The soft opt-in ────────────────────────────────────────────────────

  /**
   * A paid order of a checkout that showed the soft opt-in's box
   * (`<PricingTable>`, `<BillingCheckoutLink>`): unless the person who
   * opened it ticked "Don't email me", they join every topic with
   * `softOptIn`, recorded on the consent ledger with the checkout. A sale
   * only: never a renewal, a plan change or a free order, and once per
   * checkout. Nothing without `email.preferences`. Marked once they
   * joined: a run that fails before that is tried again, and joins nobody
   * to a topic they chose about meanwhile.
   */
  const softOptIn = async (ctx: RunWriteCtx, order: Pick<ProviderOrder, 'checkoutId' | 'reason' | 'amount' | 'metadata'>): Promise<void> => {
    const box = order.metadata[EMAIL_OPT_OUT_METADATA]
    const openedBy = order.metadata.openedBy
    const join = config.email.preferences?.softOptIn
    if (!join || box !== 'false' || !openedBy || !order.checkoutId) return
    if ((order.reason !== 'purchase' && order.reason !== 'subscription_create') || order.amount === 0) return
    const mark = { key: `soft-opt-in:${order.checkoutId}` }
    const email = await emailOf(ctx, openedBy)
    if (!email || await ctx.runQuery(records.isMarked, mark)) return
    await join(ctx, { email, userId: openedBy, objected: false, checkoutId: order.checkoutId })
    await ctx.runMutation(records.markOnce, mark)
  }

  return { cancel, getCancelFlow, acceptOffer, getWithdrawal, withdraw, recordConsent, confirmConsent, remindRenewal, abandonCheckout, consoleOf, confirmPurchase, softOptIn, cancellations: createCancellations(context, { subscriptions, freePlan, nameOf, settingsPath }) }
}

/** The billing lifecycle of one billing instance. */
export type BillingLifecycleOps = ReturnType<typeof createLifecycle>
