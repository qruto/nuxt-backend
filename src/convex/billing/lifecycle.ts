import type { Auth, FunctionReference } from 'convex/server'
import { resolveBackendPaths } from '../core/paths.js'
import { teamAddresses } from '../core/address.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { adapterFailure } from './adapter.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import { readEnv } from '../core/delivery.js'
import type { CatalogDiscounts } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import { addMonths, type CatalogInterval } from './catalog.js'
import { packOfProduct, planOfProduct } from './catalog-keys.js'
import type { BillingPasses } from './passes.js'
import { EMAIL_OPT_OUT_METADATA } from './purchase.js'
import { consentOfOrder } from './consent.js'
import { type BillingSubscriptions, CANCELLATION_COMMENT_MAX } from './subscriptions.js'
import type { ProviderOrder } from './providers/records.js'
import { type createRefunds, outcomeUnknown } from './refunds.js'
import type { BillingSubscription } from './reads.js'
import type { CancellationReason, RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingLifecycle, CancelFlow, CancelOutcome, AdminBilling, SaveOffer, SaveOfferRule, Withdrawal } from './types/lifecycle.js'
import type { CancelSubscriptionOptions, SubscriptionTarget } from './types/options.js'

// The billing lifecycle: what the package does around a
// subscription's life beyond the provider's own. The cancel flow's save
// offers, the EU withdrawal button, the renewal consent proof, the annual
// renewal reminder for short cycles, an abandoned checkout's hand-off to the
// lifecycle emails. Every rule that
// keeps a save offer lawful is the server's: the browser only names one.

const DAY_MS = 24 * 60 * 60 * 1000

const HOUR_MS = 60 * 60 * 1000

/**
 * When the EU withdrawal period of a purchase ends, epoch ms: with the last
 * hour of the 14th day after the day of the purchase (Consumer Rights
 * Directive, Art. 9), moved past a Saturday or Sunday to Monday (Regulation
 * 1182/71, Art. 3). The buyer's time zone is unknown, so the day of the
 * purchase is the latest date it had anywhere (UTC+14) and the last day ends
 * where it ends last (UTC-12): never earlier than the buyer's own. A public
 * holiday moves the end too, by the buyer's country, which this knows
 * nothing of: the app's owner honours it by hand.
 */
export function withdrawalEnds(purchasedAt: number): number {
  const lastDay = new Date(purchasedAt + 14 * HOUR_MS)
  lastDay.setUTCHours(0, 0, 0, 0)
  lastDay.setUTCDate(lastDay.getUTCDate() + 14)
  const weekday = lastDay.getUTCDay()
  if (weekday === 6 || weekday === 0) lastDay.setUTCDate(lastDay.getUTCDate() + (weekday === 6 ? 2 : 1))
  return lastDay.getTime() + DAY_MS + 12 * HOUR_MS
}

/** One save offer per billing entity in this window: someone who cancels again within the year cancels in one step. */
export const SAVE_OFFER_WINDOW_MS = 365 * DAY_MS

/**
 * How long after the last renewal reminder (and the subscription's start)
 * the next is due: about eleven months, so each lands once a year at a
 * monthly renewal close to the anniversary.
 */
export const RENEWAL_REMINDER_EVERY_MS = 330 * DAY_MS

/** The provider's eight cancellation reasons: the keys `saveOffers` takes. */
export const CANCELLATION_REASONS: readonly CancellationReason[] = ['customer_service', 'low_quality', 'missing_features', 'switched_service', 'too_complex', 'too_expensive', 'unused', 'other']

/** Statuses of a subscription that is held: what a withdrawal can end. */
const HELD_STATUSES = new Set(['active', 'trialing', 'past_due'])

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
  { components, config, catalogIds, requireEntity, allowedEntity, throttleCaller, recordEvent, cache, adapter, capabilities, reads }: BillingContext,
  subscriptions: BillingSubscriptions,
  discounts: CatalogDiscounts,
  passes: Pick<BillingPasses, 'managersOf' | 'planName'>,
  freePlan: Pick<BillingFreePlan, 'isFreeProduct'>,
  { refund, settleAsk, mayArrive }: Pick<ReturnType<typeof createRefunds>, 'refund' | 'settleAsk' | 'mayArrive'>,
) {
  const lifecycle = config.lifecycle ?? {}
  refuseInvalidLifecycle(lifecycle)
  const notify = teamAddresses(typeof lifecycle.withdrawal === 'object' ? lifecycle.withdrawal.notify : undefined, 'defineBackend({ billing: { lifecycle: { withdrawal } } }): `notify`')
  const settingsPath = resolveBackendPaths(config.paths, 'defineBackend').settings
  const records = components.backend.subscriptions

  /** A product's catalog plan and the interval it prices, or `null` for one the catalog does not name. */
  const planOf = (productId: string) => planOfProduct(catalogIds, productId)

  /** A product's name as the app sells it: its plan's, else the provider's. */
  const nameOf = async (ctx: RunQueryCtx, productId: string): Promise<string> => {
    const plan = planOf(productId)?.plan
    if (plan) return await passes.planName(ctx, plan)
    return (await reads.product(ctx, productId))?.name ?? ''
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
    if (capabilities.discounts !== 'catalog') return null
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
      else if (offer.kind === 'downgrade') await subscriptions.changePlan(ctx, { subscriptionId, ...planOf(offer.productId!)!, proration: 'next_period' })
      else await subscriptions.applyDiscount(ctx, { entityId: userId, discount: offer.discount!, subscriptionId })
    }
    catch (error) {
      await ctx.runMutation(records.releaseOffer, { offerId })
      throw error
    }
    await recordEvent(ctx, userId, { type: 'billing.save_offer_accepted', targetId: subscriptionId, data: { reason: taken.reason, offer: offer.kind } })
  }

  // ── The withdrawal button ──────────────────────────────────────────────

  /** A held, paid subscription's withdrawal period, not withdrawn from: `null` otherwise. */
  const planPeriod = async (ctx: RunQueryCtx, subscription: BillingSubscription): Promise<Withdrawal | null> => {
    if (subscription.endedAt != null || !HELD_STATUSES.has(subscription.status)) return null
    const startedAt = await purchaseOf(ctx, subscription)
    if (startedAt === null || await freePlan.isFreeProduct(ctx, subscription.productId) || await ctx.runQuery(records.withdrawalOf, { subscriptionId: subscription.id })) return null
    return { kind: 'plan', subscriptionId: subscription.id, plan: planOf(subscription.productId)?.plan ?? null, startedAt, endsAt: withdrawalEnds(startedAt) }
  }

  /**
   * The withdrawal periods of the entity's credit packs, or of the one
   * `orderId` names. None for digital content its buyer gave the right up
   * for, nor for a pack whose credits, asked for at once, are all used: the
   * service is performed.
   */
  const packPeriods = async (ctx: RunQueryCtx, entityId: string, orderId?: string): Promise<Array<{ period: Withdrawal & { kind: 'pack' }, askedAtOnce: boolean }>> => {
    const packs = await ctx.runQuery(records.withdrawablePacks, { entityId, provider: adapter.name, ...(orderId === undefined ? {} : { orderId }) })
    return packs.flatMap(({ orderId, productId, paidAt, currency, metadata, credits, dueAtOnce, due }) => {
      const consent = consentOfOrder(metadata)
      if (consent?.endsWithdrawal || (consent && credits.unused === 0)) return []
      return [{
        askedAtOnce: consent !== null,
        period: { kind: 'pack' as const, orderId, pack: productId === null ? null : packOfProduct(catalogIds, productId), credits, refund: consent ? dueAtOnce : due, currency, startedAt: paidAt, endsAt: withdrawalEnds(paidAt) },
      }]
    })
  }

  /**
   * What `<WithdrawalButton>` shows, for a billing manager: the purchases
   * of the caller's entity that were not withdrawn from, newest first, each
   * open until its `endsAt`. The button compares that with the clock, since
   * a query can't read it and stay fresh. None with the button off. `null`
   * for anyone who may not manage the billing.
   */
  const getWithdrawal = async (ctx: RunQueryCtx & { auth?: Auth }): Promise<{ periods: Withdrawal[] } | null> => {
    const entity = await allowedEntity(ctx, BILLING_ACCESS.change)
    if (!entity) return null
    if (!lifecycle.withdrawal) return { periods: [] }
    const plans = await Promise.all((await reads.ownSubscriptions(ctx, entity.id)).map(subscription => planPeriod(ctx, subscription)))
    const packs = (await packPeriods(ctx, entity.id)).map(({ period }) => period)
    return { periods: [...plans.filter(period => period !== null), ...packs].sort((a, b) => b.startedAt - a.startedAt) }
  }

  /** The refusal of a withdrawal from a purchase whose period is over, or that was withdrawn from. */
  const withdrawalClosed = (field: 'subscriptionId' | 'orderId') =>
    backendError('invalid_input', { field, reason: 'withdrawal_closed' }, '[nuxt-backend] withdraw: this purchase of the billing account is not inside a withdrawal period.')

  /** Who withdraws, and the address their receipt goes to (`''` for an account with none). */
  const callerOf = async (ctx: { auth?: Auth }, entityId: string): Promise<{ userId: string, email: string }> => {
    const identity = await ctx.auth?.getUserIdentity()
    return { userId: identity?.subject ?? entityId, email: typeof identity?.email === 'string' ? identity.email : '' }
  }

  /** The receipt of a withdrawal that went through: one that can't be sent is logged, and undoes nothing. */
  const sendReceipt = async (ctx: RunWriteCtx, caller: { userId: string, email: string }, purchase: { id: string, productId: string, withdrawnAt: number, pack?: { refund: number | null, currency: string } }): Promise<void> => {
    if (!caller.email) return
    const { id, productId, withdrawnAt, pack } = purchase
    try {
      await config.email.sendTemplate(ctx, 'withdrawalReceipt', { email: caller.email, plan: await nameOf(ctx, productId), withdrawnAt, ...(pack ? { pack } : {}) }, { senderId: caller.userId, idempotencyKey: `nuxt-backend:withdrawal:${id}` })
    }
    catch (error) {
      logBackend('error', 'billing.withdrawal_receipt_failed', 'A withdrawal went through, but its receipt email could not be sent; the activity trail holds its date and time.', error)
    }
  }

  /**
   * What follows a plan's withdrawal once its subscription ended: its
   * credits leave the balance, and the addresses `notify` names are told
   * what was paid and used, for the refund they owe. The withdrawal stands
   * whatever fails here: the subscription's end takes the credits too, and
   * the admin console lists the refund.
   */
  const settlePlan = async (ctx: RunWriteCtx, purchase: { subscriptionId: string, productId: string, since: number, withdrawnAt: number }): Promise<void> => {
    const { subscriptionId, productId, since, withdrawnAt } = purchase
    const unsettled = (what: string, error?: unknown) =>
      logBackend('error', 'billing.withdrawal_unsettled', `A withdrawal from subscription ${subscriptionId} went through, but ${what}: refund it within 14 days.`, error)
    const refund = await ctx.runMutation(records.settleWithdrawal, { provider: adapter.name, subscriptionId, since }).catch((error: unknown) => {
      unsettled('what its unused credits come to could not be worked out', error)
      return 'unknown' as const
    })
    if (notify.length === 0) return
    const plan = await nameOf(ctx, productId).catch(() => '') || productId
    for (const email of notify) {
      const untold = 'an address `notify` names could not be told'
      try {
        // No id: the deployment has no email key, or the address is one the provider refuses.
        const id = await config.email.sendTemplate(ctx, 'withdrawalReceived', { email, plan, withdrawnAt, subscriptionId, refund }, { idempotencyKey: `nuxt-backend:withdrawal-received:${subscriptionId}:${email}` })
        if (id === null) unsettled(untold)
      }
      catch (error) {
        unsettled(untold, error)
      }
    }
  }

  /**
   * Log a withdrawal's refund that did not go through. One whose outcome
   * nobody knows, or that waits behind another, may still arrive: paid by
   * hand too, the buyer would have it twice.
   */
  const logRefundFailed = async (ctx: RunWriteCtx, { orderId, due, currency }: { orderId: string, due: number, currency: string }, error: unknown): Promise<void> => {
    const amount = `${due} (${currency}, in its smallest unit)`
    const outcome = await mayArrive(ctx, orderId, error).catch(() => true)
      ? `nobody knows yet whether its refund of ${amount} did: look at the order's refunds at ${adapter.name} first, and refund only what is missing`
      : `its refund did not go out: refund ${amount} by hand`
    logBackend('error', 'billing.withdrawal_refund_failed', `A withdrawal from order ${orderId} went through, but ${outcome}, within 14 days.`, error)
  }

  /**
   * Withdraw from a credit pack: what is left of it leaves the balance, in
   * the transaction that records the withdrawal, then the provider refunds
   * its share of the price. The withdrawal stands whatever the refund does:
   * one that did not go out (the provider refuses, or refunds no part of an
   * order, as Creem) is logged and stays owed in the admin console, and so
   * does one only an administrator can work out.
   */
  const withdrawPack = async (ctx: RunWriteCtx & { auth?: Auth }, orderId: string): Promise<{ withdrawnAt: number }> => {
    const { id: entityId } = await requireEntity(ctx, BILLING_ACCESS.change)
    const [open] = lifecycle.withdrawal ? await packPeriods(ctx, entityId, orderId) : []
    if (!open || Date.now() >= open.period.endsAt) throw withdrawalClosed('orderId')
    await throttleCaller(ctx, 'withdrawals')
    // An earlier refund nobody heard of counts first, so what is owed is what is left. The withdrawal waits for no provider.
    await settleAsk(ctx, orderId).catch(error => logBackend('warn', 'billing.provider_failed', `The earlier refund of order ${orderId} could not be read back before a withdrawal from it.`, error))
    const caller = await callerOf(ctx, entityId)
    const made = await ctx.runMutation(records.withdrawPack, { entityId, provider: adapter.name, orderId, userId: caller.userId, askedAtOnce: open.askedAtOnce })
    if (!made) throw withdrawalClosed('orderId')
    const { at: withdrawnAt, due, currency, whole, productId } = made
    if (due) {
      try {
        const sent = await refund(ctx, { orderId, ...(whole ? {} : { amount: due }), reason: 'withdrawal', requestedBy: caller.userId })
        if (sent.status === 'failed') throw new Error(`${adapter.name} took the refund and failed it at once.`)
      }
      catch (error) {
        await logRefundFailed(ctx, { orderId, due, currency }, error)
      }
    }
    await sendReceipt(ctx, caller, { id: orderId, productId, withdrawnAt, pack: { refund: due, currency } })
    // Last: a trail that can't be written must not keep the money or the receipt back.
    await recordEvent(ctx, entityId, { type: 'billing.contract_withdrawn', targetId: orderId, data: { productId } })
    return { withdrawnAt }
  }

  /**
   * End a withdrawn subscription at once at the provider, whose delivery
   * ends the plan's credits. Refused, the withdrawal is taken back and the
   * caller may try again; so is one whose answer was lost while the
   * subscription still runs. One nobody can read back stands, and is
   * logged: it may have ended.
   */
  const endWithdrawn = async (ctx: RunWriteCtx, subscriptionId: string): Promise<void> => {
    const client = adapter.client()
    try {
      await client.cancelSubscription(subscriptionId, { immediately: true })
    }
    catch (error) {
      const read = outcomeUnknown(error) ? await client.getSubscription(subscriptionId).catch(() => 'unread' as const) : null
      if (read === 'unread') {
        const provider = adapter.name
        logBackend('error', 'billing.withdrawal_unconfirmed', `A withdrawal from subscription ${subscriptionId} is recorded, but ${provider} did not answer whether the subscription ended: end it there if it still runs.`, error)
      }
      else if (!read || HELD_STATUSES.has(read.status)) {
        await ctx.runMutation(records.dropWithdrawal, { subscriptionId })
        throw adapterFailure(error, 'withdrawal')
      }
    }
  }

  /**
   * Withdraw from a purchase inside its withdrawal period. A credit pack,
   * by its `orderId`: `withdrawPack`. A plan: the withdrawal is recorded
   * with its date and time, the subscription ends at once at the provider
   * (`endWithdrawn`), its credits leave the balance, and the caller gets a
   * receipt by email. The refund is an administrator's
   * (`billing.refundOrder`), less what was used: `settlePlan` tells them.
   */
  const withdraw = async (ctx: RunWriteCtx & { auth?: Auth }, { orderId, ...options }: SubscriptionTarget & { orderId?: string } = {}): Promise<{ withdrawnAt: number }> => {
    if (orderId !== undefined) {
      if (options.subscriptionId !== undefined) throw backendError('invalid_input', { field: 'orderId' }, '[nuxt-backend] withdraw: name one purchase, a plan by `subscriptionId` or a credit pack by `orderId`.')
      return await withdrawPack(ctx, orderId)
    }
    // The caller in person, the subscription its own (`not_owner` else), never the free plan.
    const { userId: entityId, subscription } = await subscriptions.subscriptionToChange(ctx, 'withdrawal', options)
    const open = lifecycle.withdrawal ? await planPeriod(ctx, subscription) : null
    if (!open || Date.now() >= open.endsAt) throw withdrawalClosed('subscriptionId')
    // Per caller: a legal right no one else in the entity can use up.
    await throttleCaller(ctx, 'withdrawals')
    const caller = await callerOf(ctx, entityId)
    const withdrawnAt = Date.now()
    // First: a lost answer must not leave a cancelled plan that nobody knows was withdrawn from.
    if (!await ctx.runMutation(records.recordWithdrawal, { entityId, subscriptionId: subscription.id, userId: caller.userId, productId: subscription.productId, at: withdrawnAt })) throw withdrawalClosed('subscriptionId')
    await endWithdrawn(ctx, subscription.id)
    await recordEvent(ctx, entityId, { type: 'billing.contract_withdrawn', targetId: subscription.id, data: { productId: subscription.productId } })
    await sendReceipt(ctx, caller, { id: subscription.id, productId: subscription.productId, withdrawnAt })
    await settlePlan(ctx, { subscriptionId: subscription.id, productId: subscription.productId, since: open.startedAt, withdrawnAt })
    return { withdrawnAt }
  }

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
      const userId = (await ctx.auth?.getUserIdentity())?.subject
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
    const rows = await ctx.runQuery(records.lifecycleConsole, entityId ? { entityId } : {})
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

  return { cancel, getCancelFlow, acceptOffer, getWithdrawal, withdraw, recordConsent, confirmConsent, remindRenewal, abandonCheckout, consoleOf, confirmPurchase, softOptIn }
}

/** The billing lifecycle of one billing instance. */
export type BillingLifecycleOps = ReturnType<typeof createLifecycle>
