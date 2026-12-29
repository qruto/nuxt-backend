import { createFunctionHandle, makeFunctionReference } from 'convex/server'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { backendError, getBackendError } from '../core/errors.js'
import { adapterCall, adapterFailure, type BillingAdapter } from './adapter.js'
import type { BillingContext } from './context.js'
import { deliveryCatalogOf } from './ledger-cycle.js'
import { BILLING_CAPABILITIES } from './providers/capabilities.js'
import type { Refund } from './providers/records.js'
import { BillingHttpError, BillingUnsupportedError, ProviderAnswerError } from './providers/types.js'
import type { RunWriteCtx } from './types/base.js'
import type { BillingDomain } from './types/surface.js'

// The refund of an order: an administrator's (`billing.refundOrder`), or what
// a withdrawal from a credit pack owes (`refund`, for the lifecycle). Money goes
// back once: an order takes one ask at a time, kept in the records before
// the provider is asked and until its delivery comes. An ask whose outcome
// nobody knows stops counting after 15 minutes (`records.askRefund`).

/**
 * Whether the provider may have made the refund although the call failed: no
 * answer, a 5xx, an answer that cannot be read, or an error of no known
 * kind. Any other answer, and what the adapter itself refuses, refunded nothing.
 */
export function outcomeUnknown(error: unknown): boolean {
  if (error instanceof BillingUnsupportedError) return false
  if (!(error instanceof BillingHttpError) || error instanceof ProviderAnswerError) return true
  return error.statusCode === 0 || error.statusCode === 408 || error.statusCode >= 500
}

/** Whether two amounts are one refund's: a provider that adds the tax itself may round by one. */
const sameAmount = (a: number, b: number): boolean => Math.abs(a - b) <= 1

/** One ask: what is left of the order, or a part of it. `requestedBy` is absent for one the package makes by itself. */
export interface Ask { orderId: string, amount?: number, reason?: string, requestedBy?: string }

/** The refunds of one billing setup: `refundOrder` for an administrator, `refund` for one the package itself owes. */
export function createRefunds(context: BillingContext, adapter: BillingAdapter): { refundOrder: BillingDomain['refundOrder'], refund: (ctx: RunWriteCtx, ask: Ask) => Promise<Refund>, settleAsk: (ctx: RunWriteCtx, orderId: string) => Promise<void>, mayArrive: (ctx: RunWriteCtx, orderId: string, error: unknown) => Promise<boolean> } {
  const { components, freePlan, requireAdministrator, requireProviderAccess, requireCapability, recordEvent } = context
  const { pipeline, records } = components.backend
  const provider = adapter.name

  const orderToRefund = async (ctx: RunWriteCtx, orderId: string) => {
    const order = await ctx.runQuery(records.orderOf, { provider, orderId })
    if (!order) throw backendError('invalid_input', { field: 'orderId' }, `[nuxt-backend] refundOrder: order ${orderId} is not in the billing records.`)
    return order
  }

  /**
   * The order's refunds that the provider holds and the records do not,
   * applied as reads; none where the provider lists none (Creem). Answers the
   * one of `amount`: the ask whose outcome nobody knew went through.
   */
  const readRefunds = async (ctx: RunWriteCtx, orderId: string, amount: number): Promise<Refund | undefined> => {
    const startedAt = Date.now()
    const listed = await adapterCall('refund list', async () => await adapter.client().listRefunds?.(orderId) ?? [])
    const missing: Refund[] = []
    for (const refund of listed) {
      if ((await ctx.runQuery(records.effectRecords, { provider, refundId: refund.id })).refund === null) missing.push(refund)
    }
    if (missing.length === 0) return undefined
    const runEffects = await createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)
    await ctx.runMutation(pipeline.applyDelivery, {
      provider,
      deliveryId: `refunds:${orderId}:${startedAt}`,
      receivedAt: startedAt,
      type: 'refund.read',
      events: [],
      reads: missing.map(refund => ({ type: 'order.refunded' as const, refund, provider, version: refund.updatedAt ?? startedAt, source: 'read' as const })),
      catalog: deliveryCatalogOf(adapter, freePlan?.productId),
      ...(runEffects ? { runEffects } : {}),
    })
    return missing.find(refund => refund.status !== 'failed' && sameAmount(refund.amount, amount))
  }

  /** Let an ask go: the provider made no refund of it. A `newKey` is the next ask's, for one the provider answered. */
  const notMade = async (ctx: RunWriteCtx, orderId: string, key: string, newKey: boolean) => {
    await ctx.runMutation(records.refundNotMade, { provider, orderId, key, newKey })
  }

  /** Keep an ask of the order in the records, unless one waits or an older one's outcome is unknown. */
  const keepAsk = async (ctx: RunWriteCtx, { orderId, amount: part, reason, requestedBy }: Ask) => {
    const order = await orderToRefund(ctx, orderId)
    const amount = part ?? order.amount - order.refundedAmount
    // One key per request: one whose answer was lost is the same refund, however late. The request after it, or after a refusal, is a new one.
    const key = `refund:${order.orderId}:${amount}:${order.refundedAmount}:${order.refundsRefused ?? 0}`
    const answer = await ctx.runMutation(records.askRefund, { provider, orderId: order.orderId, key, amount, reason: reason ?? null, ...(requestedBy === undefined ? {} : { requestedBy }) })
    return { order, amount, answer }
  }

  /**
   * The order's one ask, kept, or the refund an older ask turned out to have
   * made: its outcome was unknown, so the provider's refunds are read first.
   * Throws while a refund waits, and when nothing is left.
   */
  const takeAsk = async (ctx: RunWriteCtx, ask: Ask) => {
    let kept = await keepAsk(ctx, ask)
    if (kept.answer.state === 'unknown') {
      const made = await readRefunds(ctx, ask.orderId, kept.answer.amount)
      if (made) return { made }
      await notMade(ctx, ask.orderId, kept.answer.key, true)
      kept = await keepAsk(ctx, ask)
    }
    if (kept.answer.state === 'asked') return { kept: { order: kept.order, amount: kept.amount, key: kept.answer.key } }
    if (kept.answer.state === 'nothing_left') throw backendError('invalid_input', { field: 'amount' }, `[nuxt-backend] refundOrder: order ${ask.orderId} has nothing left to refund.`)
    const until = kept.answer.state === 'waiting' ? kept.answer.until : undefined
    throw backendError('not_ready', { reason: 'refund_pending', ...(until === undefined ? {} : { until }) }, `[nuxt-backend] refundOrder: a refund of order ${ask.orderId} is on its way, and its delivery settles it. Ask again ${until === undefined ? 'once it is settled' : `after ${new Date(until).toISOString()}`}.`)
  }

  /**
   * Count an earlier ask of the order that went through unanswered, before
   * what is left of the order is worked out. One the provider doesn't show
   * stays, for the next ask to settle.
   */
  const settleAsk = async (ctx: RunWriteCtx, orderId: string): Promise<void> => {
    const amount = await ctx.runQuery(records.askedRefund, { provider, orderId })
    if (amount !== null) await readRefunds(ctx, orderId, amount)
  }

  /** Whether money of the order may still be on its way back although `refund` threw `error`: another refund waits, or the ask got no answer and stands. */
  const mayArrive = async (ctx: RunWriteCtx, orderId: string, error: unknown): Promise<boolean> =>
    getBackendError(error)?.code === 'not_ready' || await ctx.runQuery(records.askedRefund, { provider, orderId }) !== null

  /** The ask as the provider takes it: where it refunds no part of an order (Creem), the full price of one with nothing refunded is the whole. */
  const askedOf = async (ctx: RunWriteCtx, { amount, ...ask }: Ask): Promise<Ask> => {
    if (amount === undefined) return ask
    if (BILLING_CAPABILITIES[provider].refunds !== 'full') return { ...ask, amount }
    const order = await orderToRefund(ctx, ask.orderId)
    return order.refundedAmount === 0 && order.amount === amount ? ask : { ...ask, amount }
  }

  const refund = async (ctx: RunWriteCtx, ask: Ask): Promise<Refund> => {
    requireCapability('refunds', 'refund an order')
    const options = await askedOf(ctx, ask)
    const { requestedBy } = options
    if (options.amount !== undefined) requireCapability('refunds', 'refund part of an order (refund it in the provider\'s dashboard)', ['partial'])
    requireProviderAccess('refund')
    const reason = options.reason ? String(options.reason) : undefined

    const taken = await takeAsk(ctx, { orderId: options.orderId, amount: options.amount, reason, requestedBy })
    if (taken.made) return taken.made
    const { order, amount, key } = taken.kept

    const made = await adapter.client().refundOrder({
      orderId: order.orderId,
      ...(options.amount === undefined ? {} : { amount }),
      ...(reason ? { reason } : {}),
      idempotencyKey: key,
    }).catch(async (error: unknown) => {
      const failure = adapterFailure(error, 'refund')
      if (!outcomeUnknown(error)) await notMade(ctx, order.orderId, key, (getBackendError(failure)?.data as { reason?: string } | undefined)?.reason === 'refund_refused')
      throw failure
    })
    // Taken and failed at once: nothing goes back, and the next ask is a new request.
    if (made.status === 'failed') await notMade(ctx, order.orderId, key, true)
    // The refund's delivery counts it in the records and takes the credits back.
    await recordEvent(ctx, order.entityId, {
      type: 'billing.refund_issued',
      targetId: order.orderId,
      data: { reason: reason ?? 'customer_request', ...(options.amount === undefined ? {} : { amount }) },
    })
    return { ...made, orderId: made.orderId ?? order.orderId, reason: made.reason ?? reason ?? 'customer_request' }
  }

  return {
    refund,
    settleAsk,
    mayArrive,
    refundOrder: async (ctx, options) => {
      const requestedBy = await requireAdministrator(ctx, 'refundOrder', { recentSignIn: true })
      return await refund(ctx, { orderId: options.orderId, amount: options.amount, reason: options.reason, requestedBy })
    },
  }
}
