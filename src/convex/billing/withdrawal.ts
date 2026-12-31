import type { Auth } from 'convex/server'
import { identityOf } from '../core/caller.js'
import { backendError, getBackendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { teamAddresses } from '../core/address.js'
import type { EmailData } from '../email/templates.js'
import { adapterFailure } from './adapter.js'
import { packOfProduct, planOfProduct } from './catalog-keys.js'
import { consentOfOrder } from './consent.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingFreePlan } from './free-plan.js'
import type { BillingSubscription } from './reads.js'
import { type createRefunds, outcomeUnknown } from './refunds.js'
import type { BillingSubscriptions } from './subscriptions.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { Withdrawal } from './types/lifecycle.js'
import type { SubscriptionTarget } from './types/options.js'

// The EU withdrawal button (`billing.lifecycle.withdrawal`): the purchases
// a person may still withdraw from, a withdrawal, its receipt and the money
// it owes. The refund goes out by itself wherever the amount is certain;
// what is left to an administrator (a provider that refunds no part of an
// order, a refund that failed, a buyer who never agreed to pay for what they
// used) is told to the addresses `notify` names and raised as an alert, with
// the day it is due.

const HOUR_MS = 60 * 60 * 1000

const DAY_MS = 24 * HOUR_MS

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

/** Statuses of a subscription that is held: what a withdrawal can end. */
const HELD_STATUSES = new Set(['active', 'trialing', 'past_due'])

/** What a withdrawal owes, as the records work it out: `due` in all (`null` where they can't say), and the orders it is refunded from by itself, none where an administrator decides. */
interface Owed { due: number | null, currency: string, orders: Array<{ orderId: string, amount: number, whole: boolean }> }

/** A purchase just withdrawn from: `id` is the subscription's, or a pack's order's. */
interface Withdrawn { kind: EmailData<'withdrawalReceipt'>['kind'], id: string, item: string, withdrawnAt: number }

/** What is left of a refund to an administrator, and why. */
type RefundLeft = Pick<EmailData<'withdrawalRefundDue'>, 'refund' | 'reason'>

/** Why a refund is an administrator's, the one that needs the most care first: of several orders' it is the one told. */
const LEFT_REASONS = ['unconfirmed', 'declined', 'partial'] as const

/** What the withdrawal asks of the rest of the billing. */
export interface WithdrawalKit {
  subscriptions: Pick<BillingSubscriptions, 'subscriptionToChange'>
  freePlan: Pick<BillingFreePlan, 'isFreeProduct' | 'start'>
  refunds: Pick<ReturnType<typeof createRefunds>, 'refund' | 'settleAsk' | 'mayArrive'>
  /** A product's name as the app sells it. */
  nameOf: (ctx: RunQueryCtx, productId: string) => Promise<string>
  /** When a subscription's plan was bought, epoch ms. */
  purchaseOf: (ctx: RunQueryCtx, subscription: BillingSubscription) => Promise<number | null>
}

/** The withdrawal button of one billing instance. */
export function createWithdrawals(
  { components, config, catalogIds, requireEntity, allowedEntity, throttleCaller, recordEvent, adapter, reads }: BillingContext,
  { subscriptions, freePlan, refunds: { refund, settleAsk, mayArrive }, nameOf, purchaseOf }: WithdrawalKit,
) {
  const option = config.lifecycle?.withdrawal
  const notify = teamAddresses(typeof option === 'object' ? option.notify : undefined, 'defineBackend({ billing: { lifecycle: { withdrawal } } }): `notify`')
  const records = components.backend.subscriptions
  const provider = adapter.name

  /** A product's name for the button, one no longer sold included: `null` where only the provider's id is known. */
  const soldAs = async (ctx: RunQueryCtx, productId: string | null): Promise<string | null> => {
    const name = productId === null ? null : await nameOf(ctx, productId)
    return name === productId ? null : name
  }

  /** A held, paid subscription's withdrawal period, not withdrawn from: `null` otherwise. */
  const planPeriod = async (ctx: RunQueryCtx, subscription: BillingSubscription): Promise<Withdrawal | null> => {
    if (subscription.endedAt != null || !HELD_STATUSES.has(subscription.status)) return null
    const startedAt = await purchaseOf(ctx, subscription)
    if (startedAt === null || await freePlan.isFreeProduct(ctx, subscription.productId) || await ctx.runQuery(records.withdrawalOf, { subscriptionId: subscription.id })) return null
    return { kind: 'plan', subscriptionId: subscription.id, plan: planOfProduct(catalogIds, subscription.productId)?.plan ?? null, name: await soldAs(ctx, subscription.productId), startedAt, endsAt: withdrawalEnds(startedAt) }
  }

  /**
   * The withdrawal periods of the entity's packs, or of the one
   * `orderId` names. None for digital content its buyer gave the right up
   * for, nor for a pack of credits alone whose credits, asked for at once,
   * are all used: the service is performed.
   */
  const packPeriods = async (ctx: RunQueryCtx, entityId: string, orderId?: string): Promise<Array<{ period: Withdrawal & { kind: 'pack' }, askedAtOnce: boolean }>> => {
    const packs = await ctx.runQuery(records.withdrawablePacks, { entityId, provider, ...(orderId === undefined ? {} : { orderId }) })
    const names = await Promise.all(packs.map(({ productId }) => soldAs(ctx, productId)))
    return packs.flatMap(({ orderId, productId, paidAt, currency, metadata, credits, owns, dueAtOnce, due }, index) => {
      const consent = consentOfOrder(metadata)
      if (consent?.endsWithdrawal || (consent && !owns && credits.unused === 0)) return []
      return [{
        askedAtOnce: consent !== null,
        period: { kind: 'pack' as const, orderId, pack: productId === null ? null : packOfProduct(catalogIds, productId), name: names[index] ?? null, ...(owns ? { lifetime: true as const } : {}), credits, refund: consent ? dueAtOnce : due, currency, startedAt: paidAt, endsAt: withdrawalEnds(paidAt) },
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
    if (!option) return { periods: [] }
    const plans = await Promise.all((await reads.ownSubscriptions(ctx, entity.id)).map(subscription => planPeriod(ctx, subscription)))
    const packs = (await packPeriods(ctx, entity.id)).map(({ period }) => period)
    return { periods: [...plans.filter(period => period !== null), ...packs].sort((a, b) => b.startedAt - a.startedAt) }
  }

  /** The refusal of a withdrawal from a purchase whose period is over, or that was withdrawn from. */
  const withdrawalClosed = (field: 'subscriptionId' | 'orderId') =>
    backendError('invalid_input', { field, reason: 'withdrawal_closed' }, '[nuxt-backend] withdraw: this purchase of the billing account is not inside a withdrawal period.')

  /** Who withdraws, and the address their receipt goes to (`''` for an account with none). */
  const callerOf = async (ctx: { auth?: Auth }, entityId: string): Promise<{ userId: string, email: string }> => {
    const identity = await identityOf(ctx)
    return { userId: identity?.subject ?? entityId, email: typeof identity?.email === 'string' ? identity.email : '' }
  }

  /** The receipt of a withdrawal that went through, with the amount that goes back where it is certain: one that can't be sent is logged, and undoes nothing. */
  const sendReceipt = async (ctx: RunWriteCtx, caller: { userId: string, email: string }, { kind, id, item, withdrawnAt }: Withdrawn, owed: Owed | null): Promise<void> => {
    if (!caller.email) return
    const refund = owed?.due && owed.orders.length > 0 ? { amount: owed.due, currency: owed.currency } : null
    try {
      await config.email.sendTemplate(ctx, 'withdrawalReceipt', { email: caller.email, kind, item, withdrawnAt, refund }, { senderId: caller.userId, idempotencyKey: `nuxt-backend:withdrawal:${id}` })
    }
    catch (error) {
      logBackend('error', 'billing.withdrawal_receipt_failed', 'A withdrawal went through, but its receipt email could not be sent; the activity trail holds its date and time.', error)
    }
  }

  /** Refund one order of a withdrawal: `null` once the provider took it, else why it is an administrator's. */
  const refundOne = async (ctx: RunWriteCtx, { orderId, amount, whole }: Owed['orders'][number], currency: string, requestedBy: string): Promise<typeof LEFT_REASONS[number] | null> => {
    try {
      const sent = await refund(ctx, { orderId, ...(whole ? {} : { amount }), reason: 'withdrawal', requestedBy })
      if (sent.status === 'failed') throw new Error(`${provider} took the refund and failed it at once.`)
      return null
    }
    catch (error) {
      const reason = (getBackendError(error)?.data as { reason?: string } | undefined)?.reason === 'provider_unsupported'
        ? 'partial'
        : await mayArrive(ctx, orderId, error).catch(() => true) ? 'unconfirmed' : 'declined'
      const sum = `${amount} (${currency}, in its smallest unit)`
      // One that may still arrive, paid by hand too, would reach the buyer twice.
      const outcome = reason === 'unconfirmed'
        ? `nobody knows yet whether its refund of ${sum} did: look at the order's refunds at ${provider} first, and refund only what is missing`
        : `its refund did not go out: refund ${sum} by hand`
      logBackend('error', 'billing.withdrawal_refund_failed', `A withdrawal from order ${orderId} went through, but ${outcome}, within 14 days.`, error)
      return reason
    }
  }

  /** Refund what a withdrawal owes, order by order. Answers what is left to an administrator, `null` for nothing. */
  const payBack = async (ctx: RunWriteCtx, kind: Withdrawn['kind'], owed: Owed | null, requestedBy: string): Promise<RefundLeft | null> => {
    if (!owed) return { refund: null, reason: 'unknown' }
    const { due, currency, orders } = owed
    if (due === 0) return null
    if (orders.length === 0) return { refund: due === null ? null : { amount: due, currency }, reason: due === null && kind === 'plan' ? 'unknown' : 'no_consent' }
    let amount = 0
    const reasons = new Set<typeof LEFT_REASONS[number]>()
    for (const order of orders) {
      const reason = await refundOne(ctx, order, currency, requestedBy)
      if (!reason) continue
      amount += order.amount
      reasons.add(reason)
    }
    const reason = LEFT_REASONS.find(each => reasons.has(each))
    return reason ? { refund: { amount, currency }, reason } : null
  }

  /** Tell the team of a refund left to them: an alert, and an email to each address `notify` names. The withdrawal stands whatever fails here, and the admin console lists the refund. */
  const tellTeam = async (ctx: RunWriteCtx, { id, item, withdrawnAt }: Withdrawn, left: RefundLeft): Promise<void> => {
    const untold = (what: string, error?: unknown) =>
      logBackend('error', 'billing.withdrawal_unsettled', `A withdrawal from ${id} went through and its refund is yours to send within 14 days, but ${what}.`, error)
    await ctx.runMutation(records.refundLeft, { provider }).catch((error: unknown) => untold('no alert could be raised', error))
    for (const email of notify) {
      const missed = 'an address `notify` names could not be told'
      try {
        // No id: the deployment has no email key, or the address is one the provider refuses.
        const sent = await config.email.sendTemplate(ctx, 'withdrawalRefundDue', { email, item, id, withdrawnAt, ...left }, { idempotencyKey: `nuxt-backend:withdrawal-refund-due:${id}:${email}` })
        if (sent === null) untold(missed)
      }
      catch (error) {
        untold(missed, error)
      }
    }
  }

  /**
   * What follows once a purchase is withdrawn from: the receipt, the refund,
   * and the team told of what did not go out by itself. Then the activity
   * trail, last: one that can't be written must not keep the money or the
   * receipt back.
   */
  const settle = async (ctx: RunWriteCtx, entityId: string, caller: { userId: string, email: string }, purchase: Omit<Withdrawn, 'item'> & { productId: string }, owed: Owed | null): Promise<void> => {
    const { productId, ...withdrawn } = purchase
    const about = { ...withdrawn, item: await nameOf(ctx, productId).catch(() => '') || productId }
    await sendReceipt(ctx, caller, about, owed)
    const left = await payBack(ctx, withdrawn.kind, owed, caller.userId)
    if (left) await tellTeam(ctx, about, left)
    await recordEvent(ctx, entityId, { type: 'billing.contract_withdrawn', targetId: withdrawn.id, data: { productId } })
  }

  /**
   * Withdraw from a pack: what is left of its credits leaves the balance and
   * what it sold for good is over, in the transaction that records the
   * withdrawal and what it owes, so nothing is spent in between.
   */
  const withdrawPack = async (ctx: RunWriteCtx & { auth?: Auth }, orderId: string): Promise<{ withdrawnAt: number }> => {
    const { id: entityId } = await requireEntity(ctx, BILLING_ACCESS.change)
    const [open] = option ? await packPeriods(ctx, entityId, orderId) : []
    if (!open || Date.now() >= open.period.endsAt) throw withdrawalClosed('orderId')
    await throttleCaller(ctx, 'withdrawals')
    // An earlier refund nobody heard of counts first, so what is owed is what is left. The withdrawal waits for no provider.
    await settleAsk(ctx, orderId).catch(error => logBackend('warn', 'billing.provider_failed', `The earlier refund of order ${orderId} could not be read back before a withdrawal from it.`, error))
    const caller = await callerOf(ctx, entityId)
    const made = await ctx.runMutation(records.withdrawPack, { entityId, provider, orderId, userId: caller.userId, askedAtOnce: open.askedAtOnce })
    if (!made) throw withdrawalClosed('orderId')
    const { at: withdrawnAt, productId, owned, ...owed } = made
    // The plan it held for good is over: the free plan's features and credits are back, or those of what they still hold.
    if (owned) await freePlan.start(ctx, entityId).catch(error => logBackend('error', 'billing.owned_unsettled', `A withdrawal from order ${orderId} went through, but the plan and credits of billing entity ${entityId} could not be written again: run \`npx nuxt-backend billing resync\` for it.`, error))
    await settle(ctx, entityId, caller, { kind: owned ? 'lifetime' : 'pack', id: orderId, productId, withdrawnAt }, owed)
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
        logBackend('error', 'billing.withdrawal_unconfirmed', `A withdrawal from subscription ${subscriptionId} is recorded, but ${provider} did not answer whether the subscription ended: end it there if it still runs.`, error)
      }
      else if (!read || HELD_STATUSES.has(read.status)) {
        await ctx.runMutation(records.dropWithdrawal, { subscriptionId })
        throw adapterFailure(error, 'withdrawal')
      }
    }
  }

  /**
   * Withdraw from a plan: the withdrawal is recorded with its date and
   * time, the subscription ends at once at the provider
   * ({@link endWithdrawn}), and its credits leave the balance.
   */
  const withdrawPlan = async (ctx: RunWriteCtx & { auth?: Auth }, target: SubscriptionTarget): Promise<{ withdrawnAt: number }> => {
    // The caller in person, the subscription its own (`not_owner` else), never the free plan.
    const { userId: entityId, subscription } = await subscriptions.subscriptionToChange(ctx, 'withdrawal', target)
    const { id: subscriptionId, productId, currentPeriodStart, currentPeriodEnd, status, currency } = subscription
    const open = option ? await planPeriod(ctx, subscription) : null
    if (!open || Date.now() >= open.endsAt) throw withdrawalClosed('subscriptionId')
    // Per caller: a legal right no one else in the entity can use up.
    await throttleCaller(ctx, 'withdrawals')
    const caller = await callerOf(ctx, entityId)
    const withdrawnAt = Date.now()
    // First: a lost answer must not leave a cancelled plan that nobody knows was withdrawn from.
    if (!await ctx.runMutation(records.recordWithdrawal, { entityId, subscriptionId, userId: caller.userId, productId, at: withdrawnAt })) throw withdrawalClosed('subscriptionId')
    await endWithdrawn(ctx, subscriptionId)
    const owed = await ctx.runMutation(records.settleWithdrawal, { provider, subscriptionId, since: open.startedAt, period: { start: currentPeriodStart, end: currentPeriodEnd }, currency: currency ?? 'usd', trial: status === 'trialing' }).catch((error: unknown) => {
      logBackend('error', 'billing.withdrawal_unsettled', `A withdrawal from subscription ${subscriptionId} went through, but what it owes could not be worked out: refund it within 14 days.`, error)
      return null
    })
    await settle(ctx, entityId, caller, { kind: 'plan', id: subscriptionId, productId, withdrawnAt }, owed)
    return { withdrawnAt }
  }

  /**
   * Withdraw from a purchase inside its withdrawal period: a pack by
   * its `orderId`, else a plan. What it bought ends at once, the caller gets
   * a receipt by email, and the money goes back by itself, less what they
   * used if they agreed to pay for it at checkout.
   */
  const withdraw = async (ctx: RunWriteCtx & { auth?: Auth }, { orderId, ...target }: SubscriptionTarget & { orderId?: string } = {}): Promise<{ withdrawnAt: number }> => {
    if (orderId === undefined) return await withdrawPlan(ctx, target)
    if (target.subscriptionId !== undefined) throw backendError('invalid_input', { field: 'orderId' }, '[nuxt-backend] withdraw: name one purchase, a plan by `subscriptionId` or a pack by `orderId`.')
    return await withdrawPack(ctx, orderId)
  }

  return { getWithdrawal, withdraw }
}
