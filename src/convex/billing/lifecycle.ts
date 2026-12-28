import type { Auth, FunctionReference } from 'convex/server'
import { resolveBackendPaths } from '../core/paths.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { adapterCall } from './adapter.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import { readEnv } from '../core/delivery.js'
import type { CatalogDiscounts } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import { addMonths, type CatalogInterval } from './catalog.js'
import { planOfProduct } from './catalog-keys.js'
import type { BillingPasses } from './passes.js'
import { EMAIL_OPT_OUT_METADATA } from './purchase.js'
import { consentOfOrder } from './consent.js'
import { type BillingSubscriptions, CANCELLATION_COMMENT_MAX } from './subscriptions.js'
import type { ProviderOrder } from './providers/records.js'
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
) {
  const lifecycle = config.lifecycle ?? {}
  refuseInvalidLifecycle(lifecycle)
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

  /** When a subscription started, epoch ms. */
  const startOf = (subscription: BillingSubscription): number => subscription.createdAt

  /**
   * When a subscription's plan was bought, epoch ms: its renewing checkout's
   * confirmed consent proof, else its start. A plan bought from the free
   * plan is an upgrade of the free plan's subscription in place, which keeps
   * the free plan's start; the withdrawal period and a renewal reminder's age
   * run from the purchase.
   */
  const purchaseOf = async (ctx: RunQueryCtx, subscription: BillingSubscription): Promise<number | null> =>
    await ctx.runQuery(records.purchasedAt, { subscriptionId: subscription.id }) ?? startOf(subscription)

  /** Whether a subscription is inside its withdrawal period at `now`, while the withdrawal button is on. */
  const inWithdrawalPeriod = async (ctx: RunQueryCtx, subscription: BillingSubscription, now: number): Promise<boolean> => {
    const purchase = lifecycle.withdrawal ? await purchaseOf(ctx, subscription) : null
    return purchase !== null && now < withdrawalEnds(purchase)
  }

  // ── Save offers ────────────────────────────────────────────────────────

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
    if ('downgrade' in rule) {
      const current = planOf(subscription.productId)
      const prices = catalogIds?.plans?.[rule.downgrade]
      const productId = prices?.[(current?.interval ?? 'month') as 'month'] ?? prices?.month
      if (!productId || productId === subscription.productId || catalogIds?.retired?.includes(rule.downgrade) || await freePlan.isFreeProduct(ctx, productId)) return null
      return { kind: 'downgrade' as const, plan: rule.downgrade, productId }
    }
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

  /**
   * The entity's latest purchase that was not withdrawn from, with its
   * withdrawal period, if any: the one still open at `now` when `now` is
   * given. A query passes none, since it can't read the clock and stay
   * fresh: the period's `endsAt` says when it closes.
   */
  const openWithdrawal = async (ctx: RunQueryCtx, entityId: string, { subscriptionId, now }: { subscriptionId?: string, now?: number } = {}): Promise<{ period: Withdrawal, subscription: BillingSubscription } | null> => {
    if (!lifecycle.withdrawal) return null
    const all = await reads.subscriptions(ctx, entityId)
    let latest: { period: Withdrawal, subscription: BillingSubscription } | null = null
    for (const subscription of all) {
      if (subscriptionId !== undefined && subscription.id !== subscriptionId) continue
      const period = await periodOf(ctx, subscription, now)
      if (period && (!latest || period.startedAt > latest.period.startedAt)) latest = { period, subscription }
    }
    return latest
  }

  /** A held, paid subscription's withdrawal period, not withdrawn from: open at `now` when given. `null` otherwise. */
  const periodOf = async (ctx: RunQueryCtx, subscription: BillingSubscription, now: number | undefined): Promise<Withdrawal | null> => {
    if (subscription.endedAt != null || !HELD_STATUSES.has(subscription.status)) return null
    const startedAt = await purchaseOf(ctx, subscription)
    if (startedAt === null || (now !== undefined && now >= withdrawalEnds(startedAt))) return null
    if (await freePlan.isFreeProduct(ctx, subscription.productId) || await ctx.runQuery(records.withdrawalOf, { subscriptionId: subscription.id })) return null
    return { subscriptionId: subscription.id, plan: planOf(subscription.productId)?.plan ?? null, startedAt, endsAt: withdrawalEnds(startedAt) }
  }

  /**
   * What `<WithdrawalButton>` shows, for a billing manager: the caller's
   * entity's latest purchase with its withdrawal period (`period`, `null`
   * without one or with the button off), open until `period.endsAt`, which
   * the button compares with the clock. `null` for anyone who may not
   * manage the billing.
   */
  const getWithdrawal = async (ctx: RunQueryCtx & { auth?: Auth }): Promise<{ period: Withdrawal | null } | null> => {
    const entity = await allowedEntity(ctx, BILLING_ACCESS.change)
    if (!entity) return null
    return { period: lifecycle.withdrawal ? (await openWithdrawal(ctx, entity.id))?.period ?? null : null }
  }

  /**
   * Withdraw from a purchase inside its withdrawal period: the subscription ends at
   * once at the provider, the withdrawal is recorded with its date and time,
   * and the caller gets a receipt by email. The refund is an
   * administrator's (`billing.refundOrder`), less what was used: the
   * `billing.contract_withdrawn` event tells them.
   */
  const withdraw = async (ctx: RunWriteCtx & { auth?: Auth }, options: SubscriptionTarget = {}): Promise<{ withdrawnAt: number }> => {
    // The caller in person, the subscription its own (`not_owner` else), never the free plan.
    const { userId: entityId, subscription } = await subscriptions.subscriptionToChange(ctx, 'withdrawal', options)
    const open = await openWithdrawal(ctx, entityId, { subscriptionId: subscription.id, now: Date.now() })
    if (!open) throw backendError('invalid_input', { field: 'subscriptionId', reason: 'withdrawal_closed' }, '[nuxt-backend] withdraw: no purchase of this billing account is inside its withdrawal period.')
    // Per caller: a legal right no one else in the entity can use up.
    await throttleCaller(ctx, 'withdrawals')
    const identity = await ctx.auth?.getUserIdentity()
    const caller = { userId: identity?.subject ?? entityId, email: typeof (identity as { email?: unknown } | null)?.email === 'string' ? (identity as unknown as { email: string }).email : '' }
    // The provider's own immediate cancellation; its delivery ends the plan's credits.
    await adapterCall('withdrawal', () => adapter.client().cancelSubscription(open.subscription.id, { immediately: true }))
    const withdrawnAt = Date.now()
    await ctx.runMutation(records.recordWithdrawal, { entityId, subscriptionId: open.subscription.id, userId: caller.userId, productId: open.subscription.productId, at: withdrawnAt })
    await recordEvent(ctx, entityId, { type: 'billing.contract_withdrawn', targetId: open.subscription.id, data: { productId: open.subscription.productId } })
    if (caller.email) {
      try {
        await config.email.sendTemplate(ctx, 'withdrawalReceipt', {
          email: caller.email,
          plan: await nameOf(ctx, open.subscription.productId),
          withdrawnAt,
        }, { senderId: caller.userId, idempotencyKey: `nuxt-backend:withdrawal:${open.subscription.id}` })
      }
      catch (error) {
        logBackend('error', 'billing.withdrawal_receipt_failed', 'A withdrawal went through, but its receipt email could not be sent; the activity trail holds its date and time.', error)
      }
    }
    return { withdrawnAt }
  }

  // ── Consent proof, reminders and abandoned checkouts ───────────────────

  /**
   * Keep what a renewing checkout showed, as it is made: the plan, the price
   * and its interval, the terms version the person agreed to and who. The
   * subscription it starts, or the free plan's it upgrades, confirms it.
   * Never fails the checkout: a lost proof is logged.
   */
  const recordConsent = async (ctx: RunWriteCtx & { auth?: Auth }, entityId: string, checkout: { id: string, amount?: number | null, currency?: string | null, productId?: string | null, interval?: CatalogInterval | null }): Promise<void> => {
    const { interval } = checkout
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
        subscriptionId: row.subscriptionId,
        userId: row.userId,
        plan: (await name(row.productId)) || row.productId,
        at: row.at,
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
        consentedAt: row.consentedAt,
      }))),
    }
  }

  /** The address of the person who opened a checkout, `undefined` once their account is gone. */
  const emailOf = async (ctx: RunQueryCtx, userId: string): Promise<string | undefined> => {
    const user = await ctx.runQuery(components.backend.adapter.findOne as FunctionReference<'query', 'internal'>, { model: 'user', where: [{ field: '_id', value: userId }] }) as { email?: string } | null
    return user?.email || undefined
  }

  // ── The digital-content consent ────────────────────────────────────────

  /**
   * A paid order whose checkout recorded the digital-content consent: the
   * buyer gets the confirmation that states it, which ends their right of
   * withdrawal (Directive 2011/83/EU, Art. 16(m) with Art. 8(7)). A late one
   * goes out too: until it does, the buyer may withdraw. Once per order, by
   * the email's key; one that can't be sent throws, so the outbox tries again.
   */
  const confirmPurchase = async (ctx: RunWriteCtx, order: { orderId: string, productId: string | null, paidAt: number, metadata: Record<string, string> }): Promise<void> => {
    const { openedBy } = order.metadata
    // Without its product yet: `order.named` sends it once a read has named one.
    if (!consentOfOrder(order.metadata) || !openedBy || order.productId === null) return
    const email = await emailOf(ctx, openedBy)
    if (!email) return
    await config.email.sendTemplate(ctx, 'purchaseConfirmation', { email, item: await nameOf(ctx, order.productId), paidAt: order.paidAt }, { idempotencyKey: `nuxt-backend:purchase:${order.orderId}` })
  }

  // ── The soft opt-in ────────────────────────────────────────────────────

  /**
   * A paid order of a checkout that showed the soft opt-in's box
   * (`<PricingTable>`, `<BillingCheckoutLink>`): unless the person who
   * opened it ticked "Don't email me", they join every topic with
   * `softOptIn`, recorded on the consent ledger with the checkout. A sale
   * only: never a renewal, a plan change or a free order, and once per
   * checkout. Nothing without `email.preferences`. Marked before they
   * join: a second run would join them again to a topic they left since.
   */
  const softOptIn = async (ctx: RunWriteCtx, order: Pick<ProviderOrder, 'checkoutId' | 'reason' | 'amount' | 'metadata'>): Promise<void> => {
    const box = order.metadata[EMAIL_OPT_OUT_METADATA]
    const openedBy = order.metadata.openedBy
    const join = config.email.preferences?.softOptIn
    if (!join || box !== 'false' || !openedBy || !order.checkoutId) return
    if ((order.reason !== 'purchase' && order.reason !== 'subscription_create') || order.amount === 0) return
    const email = await emailOf(ctx, openedBy)
    if (!email || !await ctx.runMutation(records.markOnce, { key: `soft-opt-in:${order.checkoutId}` })) return
    await join(ctx, { email, userId: openedBy, objected: false, checkoutId: order.checkoutId })
  }

  return { cancel, getCancelFlow, acceptOffer, getWithdrawal, withdraw, recordConsent, confirmConsent, remindRenewal, abandonCheckout, consoleOf, confirmPurchase, softOptIn }
}

/** The billing lifecycle of one billing instance. */
export type BillingLifecycleOps = ReturnType<typeof createLifecycle>
