import { createFunctionHandle, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { parseSecretList } from '../core/webhook-guard.js'
import type { BackendEventActor } from '../events/index.js'
import type { BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { BillingEntitlements } from './entitlements.js'
import type { BillingFreePlan, QueueCtx } from './free-plan.js'
import type { BillingGifts } from './gifts.js'
import { createLedgerCycle, deliveryCatalogOf } from './ledger-cycle.js'
import { adapterCall, type BillingAdapter } from './adapter.js'
import { createLedgerMirror } from './ledger-mirror.js'
import type { BillingLifecycleOps } from './lifecycle.js'
import { holdsForGood, ownedRows, ownsPack } from './owned.js'
import { createPayers } from './payer.js'
import { activityOf, type EffectHandler, type EffectHandlers, type PendingEffect, runEffects } from './pipeline/effects.js'
import { namedEntity } from './pipeline/apply.js'
import { resyncReads } from './pipeline/deliver.js'
import { handleBillingDelivery, readAndApply, type ReadLoop } from './pipeline/route.js'
import type { ProviderOrder, Refund, ProviderSubscription } from './providers/records.js'
import { BillingHttpError } from './providers/types.js'
import type { createRefunds } from './refunds.js'
import type { RewardOrders } from './referral-orders.js'
import { type BillingSubscription, isHeld } from './reads.js'
import type { RunWriteCtx } from './types/base.js'
import type { BillingEvent, BillingEventHook } from './types/setup.js'

// Where the backend keeps the records (every provider), what follows a
// verified delivery: `/billing/events` runs the billing pipeline, whose
// mutation writes the records, moves the credit ledger and puts what each
// change owes the rest of the app into the outbox; the runner here works
// the outbox down: the entitlement cache, the activity trail (and the
// notifications it sends), the app's `billing:event` hook, the lifecycle
// emails, the referral program and the gifts. Each effect names the change,
// never the delivery, so a handler that keys what it sends by it sends once
// however often the effect runs.

/** How long the runner waits before its next run when it could not look at the checkouts or the subscriptions: they are due still, and asking at once would loop. */
const SWEEP_RETRY_MS = 5 * 60 * 1000

/** How long a paid checkout's payment is waited for: a bank debit settles within two weeks. */
const PAYMENT_SETTLES_MS = 14 * 86_400_000

/** A record as the component returns it, before it is shaped for the hook. */
type EffectRecords = Awaited<ReturnType<typeof readEffectRecords>>

/** What an effect names, as the records hold it now. */
function readEffectRecords(ctx: RunWriteCtx, ref: BillingContext['components']['backend']['records']['effectRecords'], effect: PendingEffect) {
  return ctx.runQuery(ref, {
    provider: effect.provider,
    ...(effect.subscriptionId === undefined ? {} : { subscriptionId: effect.subscriptionId }),
    ...(effect.orderId === undefined ? {} : { orderId: effect.orderId }),
    ...(effect.refundId === undefined ? {} : { refundId: effect.refundId }),
  })
}

/** A trial's end and length in days, as the activity trail's entry of a new subscription carries them: none without a trial. */
function trialOf(subscription: EffectRecords['subscription']): { trialEndsAt?: number, trialDays?: number } {
  if (subscription?.trialEnd == null || subscription.trialEnd <= subscription.currentPeriodStart) return {}
  return { trialEndsAt: subscription.trialEnd, trialDays: Math.round((subscription.trialEnd - subscription.currentPeriodStart) / 86_400_000) }
}

/** A stored subscription in the provider interface's shape. */
function subscriptionOfRecord(row: NonNullable<EffectRecords['subscription']>): ProviderSubscription {
  return { id: row.subscriptionId, customerId: row.customerId, entityId: row.entityId, productId: row.productId, status: row.status, cancelAtPeriodEnd: row.cancelAtPeriodEnd, currentPeriodStart: row.currentPeriodStart, currentPeriodEnd: row.currentPeriodEnd, trialEnd: row.trialEnd, endedAt: row.endedAt, amount: row.amount, currency: row.currency, pendingChange: row.pendingChange, resumesAt: row.resumesAt, updatedAt: row.providerUpdatedAt }
}

/** A stored order in the provider interface's shape. */
function orderOfRecord(row: NonNullable<EffectRecords['order']>): ProviderOrder {
  return { id: row.orderId, customerId: row.customerId, entityId: row.entityId, productId: row.productId, subscriptionId: row.subscriptionId, checkoutId: row.checkoutId, reason: row.reason, amount: row.amount, taxAmount: row.taxAmount, currency: row.currency, invoiceNumber: row.invoiceNumber, periodStart: row.periodStart, periodEnd: row.periodEnd, paidAt: row.paidAt, metadata: row.metadata, updatedAt: row.providerUpdatedAt }
}

/** A stored refund or dispute in the provider interface's shape. */
function refundOfRecord(row: NonNullable<EffectRecords['refund']>): Refund {
  return { id: row.refundId, kind: row.kind, orderId: row.orderId, status: row.status, amount: row.amount, currency: row.currency, reason: row.reason, createdAt: row.createdAt, updatedAt: row.providerUpdatedAt }
}

/**
 * The `billing:event` hook's event for an effect, with its object as the
 * records hold it: `subscription.updated` for every change of a
 * subscription, `order.refunded` for a refund and its failure,
 * `order.disputed` for a dispute opened, won or lost. A payment announced
 * before its product was read is heard of once its product is (`order.named`),
 * unless it ran first. `null` when the object is gone (an erasure since).
 */
export function hookEventOf(effect: PendingEffect, records: EffectRecords): BillingEvent | null {
  const about = { id: effect.effectId, change: effect.kind, provider: effect.provider, entityId: effect.entityId }
  if (effect.kind.startsWith('subscription.')) return records.subscription ? { type: 'subscription.updated', subscription: subscriptionOfRecord(records.subscription), ...about } : null
  const order = records.order && orderOfRecord(records.order)
  // A payment announced with no product, which a read has named since: its `order.named` effect is the one the app hears.
  if (effect.kind === 'order.paid') return order && (order.productId === null || effect.data.productId != null) ? { type: 'order.paid', order, ...about } : null
  if (effect.kind === 'order.named') return order ? { type: 'order.paid', order, ...about } : null
  if (!records.refund) return null
  return { type: effect.kind.startsWith('order.dispute') ? 'order.disputed' : 'order.refunded', refund: refundOfRecord(records.refund), order, ...about }
}

/** What the runner needs of the other billing modules. */
export interface LedgerEventKit {
  entitlements: Pick<BillingEntitlements, 'refreshEntitlements'>
  customers: Pick<BillingCustomers, 'recordTrial'>
  freePlan: BillingFreePlan
  gifts: Pick<BillingGifts, 'ledgerOrderPaid' | 'ledgerOrderReversed' | 'ledgerRefundFailed' | 'passes' | 'owned'>
  lifecycle: Pick<BillingLifecycleOps, 'confirmConsent' | 'confirmPurchase' | 'remindRenewal' | 'softOptIn' | 'abandonCheckout' | 'cancellations'>
  referralOrders: RewardOrders
  hook: BillingEventHook | undefined
  /** Refunds an order: a second plan's, which the package ends by itself, or a second payment for what is owned already. */
  refund: ReturnType<typeof createRefunds>['refund']
}

/** An open checkout of the app's, as {@link createLedgerEvents}'s `askCheckout` asks the provider about it: its key, its id there, whose and of what, and when it opened. */
export interface CheckoutAsked { key: string, checkoutId: string, entityId: string, productId: string, createdAt: number }

/**
 * How old an effect is when it runs late: past the outbox's own tries (an
 * hour and a quarter), so `doctor --fix` put it back, or it waited out an
 * outage. What it owes still runs. Its entry on the activity trail shows when
 * the change was, and news that is no longer so stays there: nobody is told.
 */
const LATE_EFFECT_MS = 2 * 60 * 60_000

/** Whether an effect runs late ({@link LATE_EFFECT_MS}). */
const isLate = (effect: Pick<PendingEffect, 'createdAt'>): boolean => Date.now() - effect.createdAt > LATE_EFFECT_MS

/** What a late effect's news of a subscription says that the subscription, as it is now, denies: no "payment failed" for one paid since. */
const OVERTAKEN: Record<string, (subscription: NonNullable<EffectRecords['subscription']>) => boolean> = {
  'subscription.created': subscription => subscription.endedAt !== null || subscription.cancelAtPeriodEnd,
  'subscription.past_due': subscription => subscription.status !== 'past_due',
  'subscription.canceled': subscription => subscription.endedAt !== null || !subscription.cancelAtPeriodEnd,
}

/** How far a provider's clock may run behind the deployment's: a checkout's own charge is never paid before it opened by more. */
const CLOCK_SKEW_MS = 5 * 60_000

/** The outbox's runner, the route the provider delivers to, and the credit cycle, for one billing setup whose records the backend keeps. */
export function createLedgerEvents(context: BillingContext, adapter: BillingAdapter, kit: LedgerEventKit) {
  const { components, recordEvent, reads, webhookLog, accessToken, freePlan, fn } = context
  const { pipeline, records, ledger, packs } = components.backend
  const payers = createPayers(context)
  const runnerReference = makeFunctionReference<'action', Record<string, never>>(RUN_BILLING_EFFECTS_FUNCTION)
  const catalog = deliveryCatalogOf(adapter, freePlan?.productId)
  const onePlan = !context.config.multipleSubscriptions
  const cycle = createLedgerCycle(context, adapter, kit.entitlements.refreshEntitlements)
  const mirror = createLedgerMirror(context)

  const recordsOf = (ctx: RunWriteCtx, effect: PendingEffect) => readEffectRecords(ctx, records.effectRecords, effect)

  /** The subscription an effect names, as the public reads show it. */
  const subscriptionOf = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<BillingSubscription | null> =>
    (await reads.subscriptions(ctx, effect.entityId)).find(subscription => subscription.id === effect.subscriptionId) ?? null

  /** The recurring interval of a catalog product, as an entry's data carries it (none for a pack). */
  const intervalOf = (productId: string | undefined) => {
    const interval = adapter.products.find(product => product.id === productId)?.interval
    return interval ? { interval } : {}
  }

  /** The entry of money that went back, or may: what this effect took of the order. */
  const reversed = (effect: PendingEffect, { order }: EffectRecords) => order && { targetId: order.orderId, data: { amount: effect.data.amount, currency: order.currency } }
  /**
   * The activity trail's entry of each type, from the effect and its records:
   * `null` for none (an order of nothing, a record that is gone).
   */
  const ACTIVITY_ENTRIES: Record<string, (effect: PendingEffect, records: EffectRecords, productId: string) => { targetId: string, data: Record<string, unknown>, actor?: BackendEventActor } | null> = {
    'billing.order_paid': (_effect, { subscription, order }) => order && order.amount > 0
      ? { targetId: order.orderId, data: { amount: order.amount, currency: order.currency, ...intervalOf(subscription?.productId) } }
      : null,
    // What this refund took back: the order's `refundedAmount` counts every other part too.
    'billing.order_refunded': (effect, records) => {
      const entry = records.refund && reversed(effect, records)
      return entry && { ...entry, ...(records.refund?.requestedBy === undefined ? {} : { actor: { userId: records.refund.requestedBy } }) }
    },
    'billing.order_disputed': reversed,
    'billing.dispute_won': reversed,
    'billing.dispute_lost': reversed,
    // A trial runs from its first period's start, which the provider dates: the row itself may be stored later.
    'billing.subscription_created': (effect, { subscription }, productId) => ({ targetId: effect.subscriptionId ?? '', data: { productId, ...intervalOf(productId), ...trialOf(subscription) } }),
    'billing.subscription_updated': (effect, _records, productId) => ({ targetId: effect.subscriptionId ?? '', data: { productId, status: String(effect.data.status ?? 'unknown') } }),
    'billing.subscription_canceled': (effect, _records, productId) => ({ targetId: effect.subscriptionId ?? '', data: { productId, ...(typeof effect.data.reason === 'string' ? { reason: effect.data.reason } : {}) } }),
    'billing.subscription_revoked': (effect, _records, productId) => ({ targetId: effect.subscriptionId ?? '', data: { productId } }),
  }

  /** Whether another plan of the entity's runs at the provider the app sells through, the free one aside. */
  const holdsAnother = async (ctx: RunWriteCtx, { entityId, subscriptionId }: PendingEffect): Promise<boolean> =>
    (await reads.ownSubscriptions(ctx, entityId)).some(other => other.id !== subscriptionId && other.productId !== freePlan?.productId && isHeld(other))

  /** Whether the entity holds for good all that the subscription's plan gives. */
  const ownedInstead = async (ctx: RunWriteCtx, { entityId, provider }: PendingEffect, { productId }: NonNullable<EffectRecords['subscription']>): Promise<boolean> => {
    const plan = adapter.planAt(provider, productId)
    return plan !== null && await holdsForGood(ctx, context, entityId, plan)
  }

  /**
   * Whether an effect's news is not so: a late one's that is {@link OVERTAKEN},
   * or the end of a subscription whose entity has taken another since, which
   * must not be asked back. Where the app sells one plan, that end is no news
   * however soon it is told: the provider's word of it came late. Nor is the
   * end of one whose plan the entity bought for good: it keeps the plan.
   */
  const overtaken = async (ctx: RunWriteCtx, effect: PendingEffect, subscription: EffectRecords['subscription']): Promise<boolean> => {
    if (!subscription) return false
    if ((effect.kind === 'subscription.canceled' || effect.kind === 'subscription.ended') && await ownedInstead(ctx, effect, subscription)) return true
    if (effect.kind === 'subscription.ended') return (onePlan || isLate(effect)) && await holdsAnother(ctx, effect)
    return isLate(effect) && (OVERTAKEN[effect.kind]?.(subscription) ?? false)
  }

  /**
   * The activity trail's entry for an effect, which sends its notifications and
   * starts its lifecycle emails. A late one is dated when the change was, and
   * one {@link overtaken} is recorded alone: it did happen, but it is no news.
   */
  const recordActivity = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const type = activityOf(effect.kind)
    if (!type) return
    const records = await recordsOf(ctx, effect)
    if (records.subscription?.free) return
    const productId = String(effect.data.productId ?? records.subscription?.productId ?? 'unknown')
    // Any other type (a subscription that ended) names the plan alone.
    const entry = (ACTIVITY_ENTRIES[type] ?? ACTIVITY_ENTRIES['billing.subscription_revoked']!)(effect, records, productId)
    if (!entry) return
    // An extra subscription's changes stay on the trail: its person hears of it once ({@link noteExtra}).
    const quiet = records.subscription?.extra === true || await overtaken(ctx, effect, records.subscription)
    const late = quiet || isLate(effect) ? { at: effect.createdAt, overtaken: quiet } : undefined
    // Each builder writes its type's own fields: the cast names one type for the call.
    await recordEvent(ctx, effect.entityId, { type: type as 'billing.subscription_revoked', actor: entry.actor ?? null, targetId: entry.targetId, data: entry.data as { productId: string } }, late)
  }

  /** Cancel a subscription at the provider at once, asked there first, and only as it still `stands` there. Whether it was cancelled. */
  const cancelIf = async (subscriptionId: string, stands: (status: ProviderSubscription['status']) => boolean): Promise<boolean> => {
    const client = adapter.client()
    if (!stands((await adapterCall('subscription read', () => client.getSubscription(subscriptionId))).status)) return false
    await adapterCall('cancellation', () => client.cancelSubscription(subscriptionId, { immediately: true }))
    return true
  }

  /**
   * An extra subscription (the pipeline's `extra`: a second plan paid from a
   * checkout opened before the first one was, or taken again in the
   * provider's portal) ended at the provider. Every
   * change of it asks again, so one the provider would not cancel is tried
   * at its next charge too.
   */
  const endExtra = async (effect: PendingEffect): Promise<void> => {
    const { kind, subscriptionId } = effect
    if (kind === 'subscription.ended' || subscriptionId === undefined || !await cancelIf(subscriptionId, status => status !== 'ended')) return
    logBackend('warn', 'billing.extra_subscription_ended', `Subscription ${subscriptionId} of billing entity ${effect.entityId} started beside a paid one: from a checkout opened before that one was paid, or taken again in the provider's portal. It was cancelled at ${effect.provider}, and what was paid for it is refunded.`)
  }

  /** A subscription's charge, paid: a yearly plan's months of the period it pays for start, as a renewal's wait for it. */
  const startPaidPeriod = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const { subscription } = await recordsOf(ctx, effect)
    if (subscription && !subscription.extra) await cycle.startCycle(ctx as QueueCtx, effect.entityId, subscription.productId)
  }

  /** What was paid for an extra subscription, refunded whole. Tried again until the provider took it; one refunded already is done. */
  const refundExtra = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const { subscription, order } = await recordsOf(ctx, effect)
    if (!subscription?.extra || !order || order.status === 'disputed' || order.refundedAmount >= order.amount) return
    const made = await kit.refund(ctx, { orderId: order.orderId, reason: 'duplicate' })
    if (made.status === 'failed') throw backendError('unavailable', { service: 'billing', reason: 'refund_refused' }, `[nuxt-backend] The refund of order ${order.orderId}, of an extra subscription, failed at ${effect.provider}.`)
  }

  /** The one word its person gets of an extra subscription: with its refunded payment, or as it starts where nothing was paid (a trial). */
  const noteExtra = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const { subscription, order } = await recordsOf(ctx, effect)
    if (!subscription?.extra) return
    const paid = order && order.amount > 0 ? { amount: order.amount, currency: order.currency } : {}
    if (effect.kind === 'subscription.created' ? effect.data.status === 'active' : !('amount' in paid) && subscription.trialEnd !== null) return
    await recordEvent(ctx, effect.entityId, { type: 'billing.extra_subscription_ended', actor: null, targetId: subscription.subscriptionId, data: { productId: subscription.productId, ...paid } })
  }

  /**
   * A started trial, counted as its owner's one. An extra one, of a second
   * checkout opened before the first was finished, is ended at the provider,
   * where nothing was charged for it: its delivery takes the plan and its
   * credits back. Asked there first, as one paid for since is left alone.
   * Whether the trial stands.
   */
  const settleTrial = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<boolean> => {
    const subscription = await subscriptionOf(ctx, effect)
    if (!subscription || await kit.customers.recordTrial(ctx, effect.entityId, { subscriptionId: subscription.id, productId: String(effect.data.productId ?? subscription.productId), startedAt: subscription.createdAt })) return true
    if (subscription.endedAt !== null) return false
    if (!await cancelIf(subscription.id, status => status === 'trialing')) return true
    logBackend('warn', 'billing.extra_trial_ended', `Subscription ${subscription.id} of billing entity ${effect.entityId} started a second trial of an owner who had theirs, from a checkout opened before the first one started. It was cancelled at ${effect.provider}, with nothing charged.`)
    return false
  }

  /** An ended plan: the free one back, or with none to return to, a plan held for good granting its month again. */
  const afterEnd = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    await kit.freePlan.restartAfterRevoke(ctx as QueueCtx, effect.entityId, effect.subscriptionId ?? '')
    if (!freePlan) await cycle.wakeAt(ctx as QueueCtx, effect.entityId, Date.now())
  }

  /** The plan as the records now hold it: the cache written again, a trial noted, a plan pass ended as kept by a paid plan, the yearly plan's monthly cycle started, the free plan back once a paid one ended. */
  const followSubscription = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    await kit.entitlements.refreshEntitlements(ctx, effect.entityId)
    if (effect.kind === 'subscription.created' && effect.data.status === 'trialing' && !await settleTrial(ctx, effect)) return
    // A paused plan keeps its features and credits until the period it paid for ends: both are written again then, now with no such period.
    if (effect.kind === 'subscription.paused') {
      const subscription = (await reads.subscriptions(ctx, effect.entityId)).find(row => row.id === effect.subscriptionId)
      if (subscription) await cycle.wakeAt(ctx as QueueCtx, effect.entityId, (subscription.currentPeriodEnd ?? Date.now()) + 1000)
    }
    if (effect.kind === 'subscription.ended') return afterEnd(ctx, effect)
    // From a checkout opened before its plan was bought for good: it ends with the period just paid for.
    if (effect.kind === 'subscription.created') await kit.gifts.owned.endCovered(ctx, effect.entityId)
    if (['subscription.created', 'subscription.activated', 'subscription.renewed', 'subscription.plan_changed', 'subscription.recovered', 'subscription.resumed'].includes(effect.kind) && typeof effect.data.productId === 'string') {
      // A paid plan the entity took while it held a pass, active and paid (a trial is neither): the pass is over, the plan kept.
      if (effect.kind !== 'subscription.renewed') await kit.gifts.passes.paidPlanStarted(ctx, effect.entityId, { id: effect.subscriptionId ?? null, productId: effect.data.productId })
      await cycle.startCycle(ctx as QueueCtx, effect.entityId, effect.data.productId)
    }
  }

  /** What a subscription's change does: an extra one is ended, and any other followed. */
  const settleSubscription = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    if ((await recordsOf(ctx, effect)).subscription?.extra) await endExtra(effect)
    else await followSubscription(ctx, effect)
  }

  /** The annual renewal reminder, on a subscription's start and each renewal. */
  const remindRenewal = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const subscription = await subscriptionOf(ctx, effect)
    if (subscription) await kit.lifecycle.remindRenewal(ctx, effect.entityId, subscription)
  }

  /** A step of a paid order, with the order as the records hold it: none once it is gone, nor for an extra subscription's, which is refunded. */
  type OrderRecord = NonNullable<EffectRecords['order']>
  const withOrder = (step: (ctx: RunWriteCtx, order: OrderRecord) => Promise<void>) => async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const { order, subscription } = await recordsOf(ctx, effect)
    if (order && !subscription?.extra) await step(ctx, order)
  }

  /** The pack that sells for good an order paid for, by its catalog key: none for any other order. */
  const packOwnedBy = (order: Pick<OrderRecord, 'productId'>): string | undefined => catalog.owned.find(({ productId }) => productId === order.productId)?.pack

  // A paid order's steps, each noted once it is through, so a retry after one failed runs none of them twice.
  /** Its checkout's consent proof confirmed. */
  /** A checkout expired unpaid (`checkout.abandoned`): the lifecycle's abandoned-checkout flow, once per checkout. Late, nothing: its person may have bought since, or forgotten it. */
  const abandonCheckout = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    const { checkoutId, productId, openedBy } = effect.data
    if (typeof checkoutId !== 'string' || isLate(effect)) return
    await kit.lifecycle.abandonCheckout(ctx, { id: checkoutId, externalCustomerId: effect.entityId, productId, ...(typeof openedBy === 'string' ? { metadata: { openedBy } } : {}) })
  }

  const confirmConsent = withOrder((ctx, order) => kit.lifecycle.confirmConsent(ctx, { subscriptionId: order.subscriptionId, checkoutId: order.checkoutId, at: order.paidAt }))
  /** The `digitalConsent` confirmed to the buyer, late too: it is owed. */
  const confirmPurchase = withOrder((ctx, order) => kit.lifecycle.confirmPurchase(ctx, order))
  /** The soft opt-in's topics joined. Late, none: the buyer may have left one since, and is not joined again. */
  const joinTopics = withOrder((ctx, order) => kit.lifecycle.softOptIn(ctx, order))
  const softOptIn = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    if (!isLate(effect)) await joinTopics(ctx, effect)
  }
  /** A referral's hold started. */
  const holdReferral = withOrder((ctx, order) => kit.referralOrders(ctx, 'order.paid', { id: order.orderId, amount: order.status === 'paid' ? order.amount : 0, metadata: order.metadata }, async () => order.entityId))
  /** A gift fulfilled. */
  const fulfilGift = withOrder(async (ctx, order) => {
    if (order.metadata.giftId === undefined) return
    // A gift's order the pipeline granted to nobody: the gift's, or the payer's when it bought no gift.
    await kit.gifts.ledgerOrderPaid(ctx, order, async () => {
      // Reversed since: its refund found no grant to take back.
      if (order.status === 'refunded' || order.status === 'disputed') return
      for (const credit of catalog.credits.filter(entry => entry.productId === order.productId && entry.source === 'pack')) {
        await ctx.runMutation(ledger.grantCredits, { userId: order.entityId, meterId: credit.meterId, amount: credit.units, externalId: `order:${order.provider}:${order.orderId}:${credit.meterId}`, source: 'pack', rollover: credit.rollover, provider: order.provider, orderId: order.orderId })
      }
      const forGood = packOwnedBy(order)
      if (forGood !== undefined) await ctx.runMutation(packs.own, { entityId: order.entityId, pack: forGood, at: order.paidAt, provider: order.provider, orderId: order.orderId })
    })
  })

  /**
   * A pack that sells for good, paid: what follows the plan it holds
   * (`owned.settle`), once. Paid for twice, from two checkouts opened before
   * either was paid, the second payment goes back whole: its delivery takes
   * that purchase away and leaves the first. Tried again until the provider
   * took it.
   */
  const settlePurchase = withOrder(async (ctx, order) => {
    if (packOwnedBy(order) === undefined) return
    const rows = await ownedRows(ctx, context, order.entityId)
    const at = rows.findIndex(row => row.orderId === order.orderId && row.provider === order.provider)
    // A gift's, or refunded before this ran.
    if (at === -1) return
    if (!ownsPack(adapter.catalog, rows.slice(0, at), rows[at]!.pack)) return kit.gifts.owned.settle(ctx, order.entityId)
    if (order.refundedAmount >= order.amount) return
    logBackend('warn', 'billing.owned_twice', `Order ${order.orderId} of billing entity ${order.entityId} paid for a pack it owns already, from a checkout opened before the first one was paid. It is refunded.`)
    const made = await kit.refund(ctx, { orderId: order.orderId, reason: 'duplicate' })
    if (made.status === 'failed') throw backendError('unavailable', { service: 'billing', reason: 'refund_refused' }, `[nuxt-backend] The refund of order ${order.orderId}, a second payment for a pack owned already, failed at ${order.provider}.`)
  })

  /** A refund, a dispute or the failure of either, of a pack that sells for good: the records hold it over, or give it back, and the plan and its credits follow. */
  const followOwned = withOrder(async (ctx, order) => {
    if (packOwnedBy(order) !== undefined) await kit.gifts.owned.settle(ctx, order.entityId)
  })

  /** A refund or a dispute: the referral it holds voided, the gift it bought void before its claim, but for a dispute still open, which may be won: its gift waits (`startClaim`, `reservePass`). Late, nothing for an order that counts as paid again (the refund failed, the dispute was won). */
  const followReversal = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    if (!effect.orderId || (isLate(effect) && (await recordsOf(ctx, effect)).order?.status === 'paid')) return
    if (effect.kind === 'order.refunded') await kit.referralOrders(ctx, 'order.refunded', { id: effect.orderId }, async () => effect.entityId)
    if (effect.kind !== 'order.disputed') await kit.gifts.ledgerOrderReversed(ctx, effect.orderId)
  }

  /**
   * A refund that failed after it went through (Stripe's card refund the
   * customer's bank returned): the pipeline counted the order paid again and
   * gave back what the refund took; the gift it voided, if any, stays void.
   * Said once, for an administrator to refund outside the provider. One
   * that failed while it was pending (it moved nothing) can be made again.
   */
  const noteRefundFailed = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    if (!effect.orderId) return
    await kit.gifts.ledgerRefundFailed(ctx, { orderId: effect.orderId })
    if (effect.data.amount === 0) {
      logBackend('error', 'billing.refund_failed', `A refund of order ${effect.orderId} failed at ${effect.provider} before it went through, so the customer got nothing back and the order stands as it was. If they are still owed it, refund it again.`)
      return
    }
    const { order } = await recordsOf(ctx, effect)
    const status = order?.status === 'paid' ? 'paid' : 'partly refunded'
    logBackend('error', 'billing.refund_failed', `A refund of order ${effect.orderId} failed at ${effect.provider} after it went through (the customer's bank returned it): the order counts as ${status} again. Credits given back: ${effect.data.credits ?? 'those the ledger still had'}. If you still mean to refund the customer, do it outside ${effect.provider}, then take the credits back.`)
  }

  /** The app's own `billing:event` hook, last: it reads the records as the package left them. */
  const callHook = async (ctx: RunWriteCtx, effect: PendingEffect): Promise<void> => {
    if (!kit.hook) return
    const event = hookEventOf(effect, await recordsOf(ctx, effect))
    if (event) await kit.hook(ctx, event)
  }

  /** Every step of the outbox, by effect kind and name; `'*'`'s run for each kind, after its own. */
  const handlersOf = (ctx: RunWriteCtx): EffectHandlers => {
    const bind = (handler: (ctx: RunWriteCtx, effect: PendingEffect) => Promise<void>): EffectHandler => effect => handler(ctx, effect)
    const subscription = { plan: bind(settleSubscription) }
    const reversal = { reversal: bind(followReversal), owned: bind(followOwned) }
    return {
      'subscription.created': { ...subscription, reminder: bind(remindRenewal), extra: bind(noteExtra) },
      'subscription.renewed': { ...subscription, reminder: bind(remindRenewal) },
      ...Object.fromEntries(['activated', 'plan_changed', 'past_due', 'recovered', 'paused', 'resumed', 'canceled', 'uncanceled', 'change_scheduled', 'change_canceled', 'ended'].map(kind => [`subscription.${kind}`, subscription])),
      'order.paid': { credits: bind(startPaidPeriod), consent: bind(confirmConsent), confirmation: bind(confirmPurchase), optIn: bind(softOptIn), referral: bind(holdReferral), gift: bind(fulfilGift), owned: bind(settlePurchase), refund: bind(refundExtra), extra: bind(noteExtra) },
      'order.named': { confirmation: bind(confirmPurchase), owned: bind(settlePurchase) },
      'order.refunded': reversal,
      'order.disputed': reversal,
      'order.dispute_lost': reversal,
      'order.dispute_won': { owned: bind(followOwned) },
      'order.refund_failed': { refundFailed: bind(noteRefundFailed), owned: bind(followOwned) },
      'checkout.abandoned': { abandoned: bind(abandonCheckout) },
      'cancellation.received': Object.fromEntries(Object.entries(kit.lifecycle.cancellations.steps).map(([name, handler]) => [name, bind(handler)])),
      '*': { activity: bind(recordActivity), hook: bind(callHook) },
    }
  }

  /** Run one of the runner's sweeps; whether it went through. */
  const stepOf = async (what: string, sweep: (ctx: RunWriteCtx) => Promise<void>, ctx: RunWriteCtx): Promise<boolean> => {
    try {
      await sweep(ctx)
      return true
    }
    catch (error) {
      logBackend('error', 'billing.effect_failed', `The billing effects runner could not look at the ${what}; it looks again in a few minutes, and runs the effects meanwhile.`, error)
      return false
    }
  }

  /** The outbox runner (`backend:runBillingEffects`): one batch, then itself again while effects are due. */
  const runBillingEffects = fn.action('runBillingEffects', {
    policy: { access: 'internal' },
    args: {},
    returns: v.null(),
    handler: async (ctx) => {
      // The checkouts past their expiry no provider said expired go first, so their abandonment runs in this batch;
      // then the subscriptions due to change on their own, read back, and the plan changes the backend keeps, made: their effects join it too.
      // One that throws stops neither the effects nor the next run, which then waits: what it left is due still.
      const swept = [await stepOf('open checkouts', sweepCheckouts, ctx), await stepOf('subscriptions due to change', wakeSubscriptions, ctx), await stepOf('scheduled plan changes', makePlannedChanges, ctx)]
      const notBefore = swept.includes(false) ? Date.now() + SWEEP_RETRY_MS : 0
      const run = await runEffects({
        lease: limit => ctx.runMutation(pipeline.leaseEffects, { limit }),
        settle: (effectId, leaseUntil, errorCode) => ctx.runMutation(pipeline.settleEffect, { effectId, leaseUntil, ...(errorCode === undefined ? {} : { errorCode }) }),
        progress: async (effectId, leaseUntil, step) => {
          await ctx.runMutation(pipeline.markEffectStep, { effectId, leaseUntil, step })
        },
        nextAt: () => ctx.runQuery(pipeline.nextEffectAt, { provider: adapter.name }),
        schedule: async (at) => {
          const self = await runnerHandle()
          if (self) await ctx.runMutation(pipeline.scheduleEffectRunner, { handle: self, at: Math.max(at, notBefore) })
        },
      }, handlersOf(ctx))
      if (run.failed > 0) logBackend('error', 'billing.effect_failed', `${run.failed} billing effects ran out of attempts and wait as \`failed\`: fix the cause, which \`billing.effect_failed\` logged at each try, then run \`npx nuxt-backend doctor --fix\` to run them again.`)
      // Then a batch of the meter mirror, where the provider has meters: the same chain of runs takes what is left.
      const again = await mirror.mirrorBatch(ctx)
      const self = again === null ? undefined : await runnerHandle()
      if (again !== null && self) await ctx.runMutation(pipeline.scheduleEffectRunner, { handle: self, at: again })
      return null
    },
  })

  /** The runner's handle, for the pipeline's mutation to schedule; `undefined` when the app does not export it, logged. */
  let handle: Promise<string | undefined> | undefined
  const runnerHandle = () => handle ??= createFunctionHandle(runnerReference).catch((error: unknown) => {
    handle = undefined
    logBackend('error', 'billing.effect_failed', `The billing effects runner (\`${RUN_BILLING_EFFECTS_FUNCTION}\`) is not exported: deliveries are kept, and what they owe waits until it is.`, error)
    return undefined
  })

  /**
   * `/billing/events`: the provider's verifier, its reads back and the
   * pipeline's mutation. Without the API key nothing can be read back, so
   * a delivery is answered 503 and the provider sends it again.
   */
  const webhookHandler = async (ctx: RunWriteCtx, request: Request): Promise<Response> => {
    if (!accessToken) return new Response('Billing is not configured', { status: 503 })
    const runEffectsHandle = await runnerHandle()
    return handleBillingDelivery(request, {
      provider: adapter.client(),
      secrets: parseSecretList(context.webhookSecret),
      catalog,
      apply: args => ctx.runMutation(pipeline.applyDelivery, { ...args, onePlan, ...(runEffectsHandle ? { runEffects: runEffectsHandle } : {}) }),
      refuse: async (outcome, deliveryId, note) => {
        await ctx.runMutation(webhookLog.record, { service: 'billing', deliveryId, outcome, ...(note === undefined ? {} : { note }) })
      },
    })
  }

  /** A subscription as `provider` reads it now, applied as a delivery of its own, its effects into the outbox. */
  const applySubscriptionRead = async (ctx: RunWriteCtx, provider: ReadLoop['provider'], subscriptionId: string, { deliveryId, type }: { deliveryId: string, type: string }): Promise<void> => {
    const runEffectsHandle = await runnerHandle()
    const receivedAt = Date.now()
    const loop: ReadLoop = { provider, now: Date.now, apply: args => ctx.runMutation(pipeline.applyDelivery, { ...args, type, catalog, onePlan, ...(runEffectsHandle ? { runEffects: runEffectsHandle } : {}) }) }
    await readAndApply(loop, { provider: adapter.name, deliveryId, sentAt: receivedAt, ordering: 'refetch', events: [{ type: 'ignored', providerType: type, refetch: { kind: 'subscription', id: subscriptionId } }] }, receivedAt)
  }

  /** One subscription as the provider holds it now, applied to the records: for a call that found them behind. */
  const readSubscription = (ctx: RunWriteCtx, subscriptionId: string): Promise<void> =>
    applySubscriptionRead(ctx, adapter.client(), subscriptionId, { deliveryId: `read:${subscriptionId}:${Date.now()}`, type: 'subscription.read' })

  /**
   * The subscriptions due to change with no delivery to say so (a trial's
   * end, a pause's end: `wakeAt`), each read from the provider and applied
   * as a delivery of its own (`wake:<id>:<at>`), its effects into the
   * outbox. One the provider has not moved on yet, or could not be read, is
   * read again an hour later.
   */
  const wakeSubscriptions = async (ctx: RunWriteCtx): Promise<void> => {
    const due = await ctx.runQuery(pipeline.dueWakes, { provider: adapter.name })
    for (const { subscriptionId, wakeAt } of due) {
      try {
        // The client inside: without the provider's key there is none, which puts the read off like any other failure, and the batch goes on.
        await applySubscriptionRead(ctx, adapter.client(), subscriptionId, { deliveryId: `wake:${subscriptionId}:${wakeAt}`, type: 'subscription.wake' })
      }
      catch (error) {
        logBackend('warn', 'billing.provider_failed', `A subscription due to change on its own could not be read from the provider; it is read again in an hour.`, error)
      }
      await ctx.runMutation(pipeline.deferWake, { provider: adapter.name, subscriptionId, at: wakeAt })
    }
  }

  /**
   * One plan change the backend keeps, looked at. The subscription is read
   * from the provider first, which settles what happened meanwhile: one
   * changed already (a run that died after the provider answered), set to
   * cancel, ended or on another product leaves nothing to make, and one that
   * renewed moves the change to its new period. Then, in the hour before the
   * period ends, the provider is asked for the change with nothing prorated,
   * and its answer applied.
   */
  const makePlannedChange = async (ctx: RunWriteCtx, subscriptionId: string): Promise<void> => {
    const client = adapter.client()
    const apply = (step: string, read: ProviderSubscription) => applySubscriptionRead(ctx, { ...client, getSubscription: async () => read }, subscriptionId, { deliveryId: `planned:${subscriptionId}:${Date.now()}:${step}`, type: 'subscription.planned' })
    await apply('read', await client.getSubscription(subscriptionId))
    const productId = await ctx.runQuery(pipeline.plannedChangeDue, { provider: adapter.name, subscriptionId })
    if (productId !== null) await apply('made', await client.changePlan({ subscriptionId, productId, proration: 'next_period' }))
  }

  /** The plan changes the backend keeps for a provider that keeps none (billing/pipeline/planned.ts), each looked at when it is due; one that failed is tried again, as the claim holds it until its next try. */
  const makePlannedChanges = async (ctx: RunWriteCtx): Promise<void> => {
    if (adapter.capabilities.scheduledChanges) return
    for (const { subscriptionId } of await ctx.runMutation(pipeline.claimPlannedChanges, { provider: adapter.name })) {
      try {
        await makePlannedChange(ctx, subscriptionId)
      }
      catch (error) {
        logBackend('warn', 'billing.plan_change_retry', `The scheduled plan change of subscription ${subscriptionId} could not be made at the provider; it is tried again until the period ends.`, error)
      }
    }
  }

  /**
   * A buyer came back from a checkout (the return id on the success URL,
   * which the client's checkout-return plugin passes on): the provider is
   * asked how the checkout stands, so a paid one applies at once rather
   * than when its webhook arrives. A completed checkout's order is read and
   * applied as a delivery of its own (`return:<key>`, once), an expired
   * one marked so; an open one, or a checkout not the caller's, is left as
   * it is. The checkout is found by its key: the caller's if they opened it
   * (`callerId`; a gift's purchaser, back with a team workspace active, settles the one
   * opened for their own) or it is for the active entity. The provider's
   * answer, not the redirect, is what counts: a success URL proves nothing
   * on any provider. A failed read is logged, and the webhook still applies
   * the order.
   */
  const finishCheckout = async (ctx: RunWriteCtx, entityId: string, key: string, callerId?: string): Promise<void> => {
    const checkout = await ctx.runQuery(records.checkoutOf, { key })
    const callers = checkout?.entityId === entityId || (callerId !== undefined && checkout?.openedBy === callerId)
    if (!checkout || !callers || checkout.provider !== adapter.name || checkout.status !== 'open' || !checkout.checkoutId) return
    try {
      await askCheckout(ctx, { ...checkout, key, checkoutId: checkout.checkoutId }, { type: 'checkout.returned' })
    }
    catch (error) {
      logBackend('warn', 'billing.return_unread', 'A buyer came back from a checkout, but it could not be read from the provider: its order applies when its webhook arrives.', error)
    }
  }

  /**
   * The order a completed checkout names, read and applied as a delivery of
   * its own (`return:<key>`, once). `false` when it cannot be read as paid
   * yet (a payment still processing): nothing is applied, the checkout
   * stays open, and the provider's refusal is logged. A read that fails in
   * a way a retry may pass throws.
   */
  const applyReturnedOrder = async (ctx: RunWriteCtx, checkout: CheckoutAsked, read: { orderId: string, subscriptionId: string | null }, type: string): Promise<boolean> => {
    const client = adapter.client()
    const paid = read.orderId
    // Its order first: one not paid yet reads as none, and the delivery below is applied once.
    let order: ProviderOrder
    try {
      order = await client.getOrder(paid)
    }
    catch (error) {
      if (error instanceof BillingHttpError && error.retryable) throw error
      logBackend('warn', 'billing.return_unread', 'A completed checkout\'s order could not be read as paid (its payment may still be processing): the checkout stays open, and its order applies when its webhook arrives.', error)
      return false
    }
    // The checkout's own charge: of the subscription it started (none, for a pack), for a period that starts once it opened.
    const ours = (charge: ProviderOrder) => charge.id === paid && charge.subscriptionId === read.subscriptionId && (charge.periodStart ?? charge.paidAt) >= checkout.createdAt - CLOCK_SKEW_MS
    const named = (charge: ProviderOrder): ProviderOrder => !ours(charge) ? charge : { ...charge, productId: charge.productId ?? checkout.productId, checkoutId: charge.checkoutId ?? checkout.checkoutId, entityId: charge.entityId ?? checkout.entityId, checkoutKey: charge.checkoutKey ?? checkout.key }
    const provider = { ...client, getOrder: async (orderId: string) => named(orderId === paid ? order : await client.getOrder(orderId)) }
    const runEffectsHandle = await runnerHandle()
    const receivedAt = Date.now()
    const loop = { provider, now: Date.now, apply: (args: Parameters<Parameters<typeof readAndApply>[0]['apply']>[0]) => ctx.runMutation(pipeline.applyDelivery, { ...args, type, catalog, onePlan, ...(runEffectsHandle ? { runEffects: runEffectsHandle } : {}) }) }
    const applied = await readAndApply(loop, { provider: adapter.name, deliveryId: `return:${checkout.key}`, sentAt: receivedAt, ordering: 'refetch', events: [{ type: 'ignored', providerType: type, refetch: { kind: 'order', id: paid } }] }, receivedAt)
    if (applied === 'retry') throw new Error(`[nuxt-backend] ${adapter.name} did not answer a read the checkout's order needs, so nothing of it was applied.`)
    return true
  }

  /** Ask about a paid checkout past its lifetime again in an hour, or let it go quietly once its payment had its time. */
  const waitForPayment = async (ctx: RunWriteCtx, { key, createdAt }: CheckoutAsked): Promise<void> => {
    const status = Date.now() - createdAt < PAYMENT_SETTLES_MS ? 'processing' : 'expired'
    await ctx.runMutation(pipeline.settleCheckout, { provider: adapter.name, key, status, quiet: true })
  }

  /**
   * Ask the provider how an open checkout of the app's stands, apply what
   * it says, and answer it. A paid one's order is read and applied as a
   * delivery of its own (`return:<key>`, once), then the checkout is
   * completed. Where that order is the checkout's own charge (of the
   * subscription it started, for a period from when it opened), what it
   * does not name (a Creem transaction names no product, no checkout, no
   * entity: granted as it reads, a pack would grant nothing) is taken from
   * the checkout the app opened; any other charge, an older one of a plan
   * changed since, is applied as it reads, and its webhook names the rest.
   * An expired one, or with `lapsed` an open one past the package's own
   * lifetime for it (the sweep's), is called abandoned, unless `quiet` (a
   * reuse: the buyer is here) or it charged nothing. A completed one whose
   * order cannot be read as paid yet (a payment still processing) is
   * `processing`: left open, so the next return or the order's webhook
   * settles it, and never handed out again. Past its lifetime (`lapsed`)
   * it is asked again in an hour, for as long as a bank debit may take
   * ({@link PAYMENT_SETTLES_MS}), then let go without a word: its buyer
   * paid, and abandoned nothing. A read that fails in a way a retry may pass throws.
   */
  const askCheckout = async (ctx: RunWriteCtx, checkout: CheckoutAsked, how: { type: string, lapsed?: boolean, quiet?: boolean }): Promise<'open' | 'completed' | 'expired' | 'processing'> => {
    const { type } = how
    const client = adapter.client()
    const read = await client.getCheckout(checkout.checkoutId)
    if (read.status === 'completed') {
      const paid = read.orderId
      if (paid && !await applyReturnedOrder(ctx, checkout, { orderId: paid, subscriptionId: read.subscriptionId }, type)) {
        if (how.lapsed) await waitForPayment(ctx, checkout)
        return 'processing'
      }
      await ctx.runMutation(pipeline.settleCheckout, { provider: adapter.name, key: checkout.key, status: 'completed', orderId: paid })
      return 'completed'
    }
    if (read.status === 'open' && !how.lapsed) return 'open'
    const abandoned = await ctx.runMutation(pipeline.settleCheckout, { provider: adapter.name, key: checkout.key, status: 'expired', amount: read.amount ?? null, quiet: how.quiet === true })
    const self = abandoned ? await runnerHandle() : undefined
    if (self) await ctx.runMutation(pipeline.scheduleEffectRunner, { handle: self, at: Date.now() })
    return 'expired'
  }

  /**
   * The outbox runner's sweep of the checkouts (`sweepCheckouts`): each of
   * the provider's open ones past its lifetime asked about before it is
   * called abandoned, so a buyer who paid where no order named the checkout
   * abandoned nothing. One the provider could not be read about is asked
   * again in an hour.
   */
  const sweepCheckouts = async (ctx: RunWriteCtx): Promise<void> => {
    const { due } = await ctx.runMutation(pipeline.sweepCheckouts, { provider: adapter.name })
    for (const checkout of due) {
      try {
        await askCheckout(ctx, checkout, { type: 'checkout.swept', lapsed: true })
      }
      catch (error) {
        logBackend('warn', 'billing.provider_failed', 'An open checkout past its lifetime could not be read from the provider; it is asked about again in an hour.', error)
        await ctx.runMutation(pipeline.settleCheckout, { provider: adapter.name, key: checkout.key, status: 'unread' })
      }
    }
  }

  /**
   * The entity's customer for a resync: the one the records link, else the
   * one the provider finds for the entity.
   */
  const resyncCustomer = async (ctx: RunWriteCtx, entityId: string): Promise<string | null> => {
    const linked = await ctx.runQuery(records.customerOf, { entityId, provider: adapter.name })
    if (linked) return linked
    const contact = await ctx.runQuery(records.entityContact, { entityId })
    // Found by the address there, a customer is this person's only once they confirmed it.
    if (!contact || (payers.byAddress && !contact.emailVerified)) return null
    return (await adapter.client().customers.find({ id: entityId, kind: contact.kind, email: contact.email }))?.id ?? null
  }

  /** Every page of a customer's subscriptions or orders. */
  const listAll = async <Item>(list: (cursor?: string) => Promise<{ items: Item[], next?: string | null }>): Promise<Item[]> => {
    const items: Item[] = []
    for (let cursor: string | undefined, page = 0; page === 0 || cursor; page++) {
      const listed = await list(cursor)
      items.push(...listed.items)
      cursor = listed.next ?? undefined
    }
    return items
  }

  /**
   * A customer's subscriptions and paid orders as the provider holds them
   * now, those of `entityId` alone. A Dodo or Creem customer may pay for
   * several entities: what names another one is left to that one's own
   * resync, and what names none keeps no entity, for the records to tell,
   * as it does where nobody of the entity confirmed the customer's address.
   * A Creem transaction names none: it goes by its subscription.
   */
  const readCustomer = async (ctx: RunWriteCtx, entityId: string, customerId: string): Promise<{ subscriptions: ProviderSubscription[], orders: ProviderOrder[] }> => {
    const client = adapter.client()
    const linked = (await ctx.runQuery(records.customerEntities, { provider: adapter.name, customerId })).map(link => link.entityId)
    const holds = await payers.holds(ctx, entityId, customerId)
    const named = <Item extends { entityId: string | null }>(item: Item): Item => ({ ...item, entityId: holds ? namedEntity(item, entityId, linked) : item.entityId })
    const ours = (item: { entityId: string | null }): boolean => item.entityId === null || item.entityId === entityId
    const subscriptions = (await listAll(cursor => client.listSubscriptions(customerId, cursor))).map(named)
    const entities = new Map(subscriptions.map(subscription => [subscription.id, subscription.entityId]))
    const orders = (await listAll(cursor => client.listOrders(customerId, cursor)))
      .map(order => named({ ...order, entityId: order.entityId ?? (order.subscriptionId ? entities.get(order.subscriptionId) ?? null : null) }))
    return { subscriptions: subscriptions.filter(ours), orders: orders.filter(ours) }
  }

  /**
   * {@link readCustomer}, or `null` where the provider does not know the
   * customer: one of another account than `BILLING_ACCESS_TOKEN`'s, or one
   * deleted there. Stripe refuses to list for such a customer, and the
   * others answer with nothing, which would read as a customer who never
   * paid.
   */
  const readKnownCustomer = async (ctx: RunWriteCtx, entityId: string, customerId: string): Promise<Awaited<ReturnType<typeof readCustomer>> | null> => {
    const read = await readCustomer(ctx, entityId, customerId).catch((error: unknown) => {
      if (error instanceof BillingHttpError && !error.retryable) return error
      throw error
    })
    if (!(read instanceof BillingHttpError) && read.subscriptions.length + read.orders.length > 0) return read
    if (!await adapter.client().customers.known(customerId)) return null
    if (read instanceof BillingHttpError) throw read
    return read
  }

  /** Log the orders a resync could tell no entity of, with no record of the app's: those naming none, paid by a customer of several, and those of a customer it could link to nobody. */
  const logUnclaimed = async (ctx: RunWriteCtx, entityId: string, orders: ProviderOrder[]): Promise<void> => {
    const linked = await ctx.runQuery(records.customerOf, { entityId, provider: adapter.name }) !== null
    const unclaimed: string[] = []
    for (const { id } of orders.filter(order => order.entityId === null || !linked)) {
      if (!await ctx.runQuery(records.orderOf, { provider: adapter.name, orderId: id })) unclaimed.push(id)
    }
    if (unclaimed.length > 0) logBackend('warn', 'billing.order_unclaimed', `billing resync left out orders of billing entity ${entityId}'s customer (${unclaimed.join(', ')}): neither the provider nor the app's records show which billing entity they are for.`)
  }

  /**
   * `billing resync`'s first read of an entity: its subscriptions and paid
   * orders as the provider holds them now, applied to the records as reads
   * under a delivery id of their own, quietly (nothing goes into the outbox:
   * the app heard of them when they happened), then the monthly cycle of the
   * plan that runs. `unlinked` for an entity with no customer at the
   * provider, of whom nothing was read there; `unknown` for one whose
   * customer the provider does not know, whose records are left as they are.
   */
  const rebuildSubscriptions = async (ctx: RunWriteCtx, entityId: string): Promise<'synced' | 'unlinked' | 'unknown'> => {
    const customerId = await resyncCustomer(ctx, entityId)
    const read = customerId ? await readKnownCustomer(ctx, entityId, customerId) : { subscriptions: [], orders: [] }
    if (!read) return 'unknown'
    const { subscriptions, orders } = read
    if (subscriptions.length > 0 || orders.length > 0) {
      const startedAt = Date.now()
      await ctx.runMutation(pipeline.applyDelivery, { provider: adapter.name, deliveryId: `resync:${entityId}:${startedAt}`, receivedAt: startedAt, type: 'resync', events: [], reads: resyncReads(adapter.name, { subscriptions, orders }, startedAt), catalog, quiet: true })
      await logUnclaimed(ctx, entityId, orders)
    }
    const running = (await reads.ownSubscriptions(ctx, entityId)).find(subscription => ['trialing', 'active', 'past_due'].includes(subscription.status))
    if (running) await cycle.startCycle(ctx as QueueCtx, entityId, running.productId)
    return customerId ? 'synced' : 'unlinked'
  }

  return { runBillingEffects, webhookHandler, rebuildSubscriptions, readSubscription, finishCheckout, askCheckout, cycle: cycle.cycle }
}
