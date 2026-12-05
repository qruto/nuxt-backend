import { backendError } from '../../errors.js'
import { logBackend } from '../../log.js'
import { withCheckoutReturn } from './checkout.js'
import { commerceCall, type CommerceMode, polarOnly, pricesManyCurrencies } from './commerce.js'
import type { BillingContext } from './context.js'
import type { NeutralOrder } from './providers/types.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { GiftRecord } from './types/records.js'

// Gifts on an adapter provider (Stripe Managed Payments, Dodo, Creem): a
// credit pack, never a plan pass. The purchaser buys the pack itself, on
// their own billing entity, with the gift's id in the checkout's metadata
// and codes kept off the page: the receipt is theirs, and the order is
// recorded on their entity, but its credits are not granted to them. The
// recipient's claim needs no checkout: the backend component's ledger
// grants the pack's credits to the entity they claim into, once, under the
// gift's own key, as many as the pack held when it was bought. A refund or
// a dispute of the purchase before the claim voids the gift; one after it
// leaves the credits with the recipient, as on Polar.

/** A gift purchase's paid order, as the shared checks read it. */
export interface GiftPaidOrder {
  id?: string
  netAmount?: number
  currency?: string
}

/** What the rest of the gift flow hands the adapter's half. */
export interface CommerceGiftKit {
  deliver: (ctx: RunWriteCtx, gift: GiftRecord) => Promise<void>
  recordGift: (ctx: RunWriteCtx, entityId: string | undefined, event: Parameters<BillingContext['recordEvent']>[2]) => Promise<void>
  recordClaimed: (ctx: RunWriteCtx, gift: GiftRecord, entityId: string, userId: string | undefined) => Promise<void>
  overCap: (ctx: RunWriteCtx, gift: GiftRecord, order: GiftPaidOrder) => Promise<boolean>
}

/** What the purchaser reads when they have not paid for anything yet. */
const NO_EARLIER_ORDER = 'Gifts open after your first purchase. Buy a plan or a credit pack first, then send one.'

/** The adapter's half of gifts, for one `setupBilling` call in adapter mode. */
export function createCommerceGifts(context: BillingContext, mode: CommerceMode, kit: CommerceGiftKit) {
  const gifts = context.components.backend.gifts
  const { refs, name } = mode

  /**
   * Refuse what a gift is only on Polar: a plan pass, a currency picked at
   * checkout, and any gift on Creem, whose hosted page always takes a
   * discount code, so a pack could be bought for less and given whole.
   */
  const requireSupported = (args: { plan?: string, currency?: string }): void => {
    if (name === 'creem') throw polarOnly(name, 'a gift')
    if (args.plan !== undefined) throw polarOnly(name, 'a plan as a gift')
    if (args.currency !== undefined && pricesManyCurrencies(mode.config.definition)) throw polarOnly(name, 'choosing the currency at checkout')
  }

  /**
   * Refuse a purchaser with no earlier paid order on any entity they own,
   * read from the order ledger: a stolen card could otherwise buy gifts for
   * strangers at once, and a claimed gift can't be taken back.
   */
  const requireEarlierOrder = async (ctx: RunQueryCtx, entityIds: readonly string[]): Promise<void> => {
    for (const entityId of entityIds) {
      const { page } = await ctx.runQuery(refs.listOrders, { entityId, paginationOpts: { numItems: 10, cursor: null } })
      if (page.some(order => (order.status === 'paid' || order.status === 'partially_refunded') && order.amount > 0)) return
    }
    throw backendError('forbidden', { reason: 'gift_refused', message: NO_EARLIER_ORDER }, NO_EARLIER_ORDER)
  }

  /** The purchaser's checkout of the pack, for their own entity, the gift in its metadata and no code on the page. */
  const openCheckout = async (ctx: RunQueryCtx, input: { giftId: string, productId: string, entityId: string, email?: string, successUrl: string, metadata?: Record<string, string> }): Promise<{ url: string }> => {
    const providerCustomerId = await ctx.runQuery(refs.customerOf, { entityId: input.entityId, provider: name })
    const session = await commerceCall('gift checkout', () => mode.client().createCheckout({
      productId: input.productId,
      kind: 'one_time',
      customer: { entityId: input.entityId, ...(input.email ? { email: input.email } : {}), ...(providerCustomerId ? { providerCustomerId } : {}) },
      successUrl: withCheckoutReturn(input.successUrl, input.giftId),
      // A gift is bought at its price: a code on it would turn a discount into credits for someone else.
      allowDiscountCodes: false,
      metadata: { ...input.metadata, giftId: input.giftId },
      idempotencyKey: `gift:${input.giftId}`,
    }))
    return { url: session.url }
  }

  /** A pack's credits as the catalog has them now: what a gift bought today holds. */
  const packCredits = (packKey: string | undefined): NonNullable<GiftRecord['packCredits']> | undefined => {
    const pack = packKey ? mode.config.definition.packs?.[packKey] : undefined
    return pack ? { meter: pack.credits.meter, units: pack.credits.units, rollover: pack.credits.rollover ?? true } : undefined
  }

  /**
   * Refund a gift's purchase in full at the provider. One it declines at
   * once throws `refund_refused` and leaves the gift as it was; one it
   * accepts (done, or still pending) ends the gift, and should it fail
   * later, `refundFailed` opens a cancelled gift again. The key is the
   * cancellation's attempt: one the provider refused moves it on
   * (`refuseCancel`), as a key it refused is refused again. A gift over its cap
   * is voided whatever the refund does: a refusal there is logged for the
   * operator to refund by hand, so its webhook never loops on it.
   */
  const refund = async (gift: GiftRecord, orderId: string, reason: 'cap' | 'cancel'): Promise<void> => {
    // A cancellation after a failed refund is a new attempt: under the same key Stripe would answer the failed one again.
    const idempotencyKey = `gift:${gift.id}:refund${gift.refundFailedAt === undefined ? '' : `:${gift.refundFailedAt}`}`
    try {
      const made = await commerceCall('gift refund', () => mode.client().refundOrder({ orderId, reason: reason === 'cancel' ? 'Gift cancelled by its sender' : 'Gift over its limit', idempotencyKey }))
      if (made.status === 'failed') {
        throw backendError('unavailable', { service: 'billing', reason: 'refund_refused' }, `[nuxt-backend] ${name} declined the gift refund: it failed at once, so nothing was refunded.`)
      }
    }
    catch (error) {
      if (reason === 'cancel') throw error
      logBackend('error', 'billing.gift_refund_failed', 'A gift over its limit was voided, but the refund of its purchase failed: refund it in the provider dashboard.', error)
    }
  }

  /**
   * A refund of a gift's purchase that failed (Stripe's `refund.failed`,
   * after the ledger took the refund off its order): a gift its purchaser
   * cancelled is theirs to give again, and delivered if its date came
   * meanwhile, as is one whose cancellation the failure beat to its end
   * (the cancellation lets go, and ends nothing); one voided another way
   * stays void. Either way the money
   * never moved, which the operator has to see. A failure of a refund made
   * before the gift last opened again was seen to then. Answers whether the
   * order bought a gift, which says it for the order.
   */
  const refundFailed = async (ctx: RunWriteCtx, refund: { orderId: string, createdAt?: number }): Promise<boolean> => {
    const gift = await ctx.runQuery(gifts.getByOrder, { billingOrderId: refund.orderId })
    if (!gift) return false
    if (gift.refundFailedAt !== undefined && refund.createdAt !== undefined && refund.createdAt < gift.refundFailedAt) return true
    const reopened = gift.status === 'refunded' && await ctx.runMutation(gifts.reopenRefunded, { giftId: gift.id })
    // Its failure can land before the cancellation ended the gift: letting go of it then ends nothing.
    if (reopened || (gift.status !== 'refunded' && await ctx.runMutation(gifts.refuseCancel, { giftId: gift.id }))) {
      logBackend('error', 'billing.gift_refund_failed', 'The refund of a cancelled gift failed at the provider, so the gift is open again: its sender may cancel it anew.')
      const open = await ctx.runQuery(gifts.get, { giftId: gift.id })
      if (open) await kit.deliver(ctx, open)
      return true
    }
    logBackend('error', 'billing.gift_refund_failed', 'A refund of a gift\'s purchase failed at the provider, and the gift was not opened again: if it stays void, refund its purchase outside the provider.')
    return true
  }

  /**
   * The recipient's claim of a pack: held against the purchaser's
   * cancellation, then the pack's credits granted to the entity once,
   * under the gift's key, and the gift marked claimed.
   */
  const claim = async (ctx: RunWriteCtx, gift: GiftRecord, recipient: { userId: string }, entityId: string): Promise<{ url: null }> => {
    // The terms bought; a gift from before they were kept reads the catalog.
    const credits = gift.packCredits ?? packCredits(gift.pack)
    if (!credits) {
      throw backendError('not_ready', { reason: 'no_catalog' }, '[nuxt-backend] claimGift: the catalog no longer has this gift\'s credit pack.')
    }
    if (!await ctx.runMutation(gifts.startClaim, { giftId: gift.id, userId: recipient.userId, entityId })) {
      throw backendError('forbidden', { reason: 'gift_refunded' }, '[nuxt-backend] claimGift: this gift is being cancelled by its sender, so it can\'t be received.')
    }
    const externalId = `gift:${gift.id}`
    const { granted } = await ctx.runMutation(refs.grantCredits, { userId: entityId, meterId: credits.meter, amount: credits.units, externalId, source: 'pack', rollover: credits.rollover })
    // A claim racing this one into another workspace granted first: the gift records where the credits went.
    const credited = granted ? entityId : (await ctx.runQuery(refs.grantedTo, { externalId }) ?? entityId)
    await ctx.runMutation(gifts.markClaimed, { giftId: gift.id, userId: recipient.userId, entityId: credited })
    await kit.recordClaimed(ctx, gift, credited, recipient.userId)
    return { url: null }
  }

  /** End an unclaimed gift whose purchase was refunded or disputed. */
  const voidGift = async (ctx: RunWriteCtx, gift: GiftRecord): Promise<void> => {
    if (await ctx.runMutation(gifts.markRefunded, { giftId: gift.id })) await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.refunded', actor: null, targetId: gift.id })
  }

  /**
   * A paid order on the adapter's webhook: whether it bought a gift, so its
   * pack is not granted to the purchaser. A gift's own purchase (its pack,
   * on the purchaser's entity, at a price above zero) is checked against
   * the caps, marked paid and delivered; a refund or a dispute that came
   * before it voids it instead. An order that names a gift it did not buy,
   * or a second one for a gift paid already, grants its pack to whoever
   * paid, as any pack's order does; a gift voided before it was paid (over
   * its cap, or refunded first) grants nothing on a redelivery. `ledger` is
   * the order as recorded.
   */
  const orderPaid = async (ctx: RunWriteCtx, order: NeutralOrder, ledger: { status: string } | null): Promise<boolean> => {
    const giftId = order.metadata.giftId
    if (!giftId) return false
    const gift = await ctx.runQuery(gifts.get, { giftId })
    if (!gift || !isPurchase(gift, order)) {
      logBackend('warn', 'billing.gift_unverified', 'A paid order named a gift it did not buy (another product, customer or order), so its pack went to whoever paid.')
      return false
    }
    const current = gift.status === 'pending' ? await payPending(ctx, gift, order, ledger) : gift
    if (current?.status === 'paid' && current.billingOrderId === order.id) await kit.deliver(ctx, current)
    return true
  }

  /** Whether `order` is the gift's own purchase: its pack, on the purchaser's entity, above zero, and no other order paid it. */
  const isPurchase = (gift: GiftRecord, order: NeutralOrder): boolean =>
    order.productId === gift.giftProductId && order.entityId === gift.purchaserEntityId && order.amount > 0
    && (gift.billingOrderId === undefined || gift.billingOrderId === order.id)

  /**
   * A pending gift's purchase landing: void when the order was reversed
   * first, refunded when over its cap, else paid. `markPaid` itself ends it
   * refunded when the order was reversed after `ledger` was read. Returns
   * the gift as it now stands, `null` once it is settled here.
   */
  const payPending = async (ctx: RunWriteCtx, gift: GiftRecord, order: NeutralOrder, ledger: { status: string } | null): Promise<GiftRecord | null> => {
    if (ledger && ledger.status !== 'paid') {
      await voidGift(ctx, gift)
      return null
    }
    if (await kit.overCap(ctx, gift, { id: order.id, netAmount: order.amount, currency: order.currency })) return null
    await ctx.runMutation(gifts.markPaid, { giftId: gift.id, billingOrderId: order.id, amount: order.amount, currency: order.currency })
    const current = await ctx.runQuery(gifts.get, { giftId: gift.id })
    if (current?.status === 'refunded') await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.refunded', actor: null, targetId: gift.id })
    else if (current?.status === 'paid') await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.purchased', actor: null, targetId: gift.id, data: { amount: order.amount, currency: order.currency } })
    return current
  }

  /**
   * A refund (in full or in part) or a dispute of an order: the gift it
   * bought is void before its claim. One claimed, or being claimed, keeps
   * its credits with the recipient, and the loss is logged.
   */
  const orderReversed = async (ctx: RunWriteCtx, orderId: string): Promise<void> => {
    const gift = await ctx.runQuery(gifts.getByOrder, { billingOrderId: orderId })
    if (!gift || gift.status === 'refunded') return
    if (gift.status === 'claimed' || gift.claimingUserId !== undefined) {
      logBackend('warn', 'billing.gift_refunded_after_claim', 'A gift purchase was refunded after its recipient claimed it; the credits stay with them.')
      return
    }
    await voidGift(ctx, gift)
  }

  return { requireSupported, requireEarlierOrder, openCheckout, packCredits, refund, refundFailed, claim, orderPaid, orderReversed }
}

export type CommerceGifts = ReturnType<typeof createCommerceGifts>
