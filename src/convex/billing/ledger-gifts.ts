import { createFunctionHandle, makeFunctionReference } from 'convex/server'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { backendError, getBackendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { withCheckoutReturn } from './checkout.js'
import { adapterCall, adapterFailure, type BillingAdapter, pricesManyCurrencies } from './adapter.js'
import type { BillingContext } from './context.js'
import { isOwnedPack } from './catalog.js'
import { notRecipient } from './gift-access.js'
import { type BillingOwnedPacks, requireUnownedPack } from './owned.js'
import { outcomeUnknown } from './refunds.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { Gift } from './types/records.js'

// Gifts on the credit ledger, on every provider: a pack, or a plan
// pass (passes.ts), bought as its plan's private gift product for the
// length. The purchaser buys the pack itself, on
// their own billing entity, with the gift's id in the checkout's metadata
// and codes kept off the page: the receipt is theirs, and the order is
// recorded on their entity, but its credits are not granted to them (the
// pipeline skips a gift's order; this grants it when it bought none). The
// recipient's claim needs no checkout: the backend component's ledger
// grants the pack's credits to the entity they claim into, once, under the
// gift's own key, as many as the pack held when it was bought, and a pack
// that sells a feature or a plan for good is that entity's from then on. A
// refund or a lost dispute of the purchase before the claim voids the gift,
// and an open dispute holds its claim back; one after the claim leaves what
// it gave with the recipient, as on Polar.

/** A paid order as the gift checks read it: the records' row. */
export interface GiftOrder {
  orderId: string
  entityId: string
  productId: string | null
  amount: number
  currency: string
  metadata: Record<string, string>
}

/** A gift purchase's paid order, as the shared checks read it. */
export interface GiftPaidOrder {
  id?: string
  netAmount?: number
  currency?: string
}

/** What the rest of the gift flow hands the adapter's half. */
export interface LedgerGiftKit {
  deliver: (ctx: RunWriteCtx, gift: Gift) => Promise<void>
  recordGift: (ctx: RunWriteCtx, entityId: string | undefined, event: Parameters<BillingContext['recordEvent']>[2]) => Promise<void>
  recordClaimed: (ctx: RunWriteCtx, gift: Gift, entityId: string, userId: string | undefined) => Promise<void>
  overCap: (ctx: RunWriteCtx, gift: Gift, order: GiftPaidOrder) => Promise<boolean>
  owned: Pick<BillingOwnedPacks, 'settle'>
}

/** What the purchaser reads when they have not paid for anything yet. */
const NO_EARLIER_ORDER = 'Gifts open after your first purchase. Buy a plan or a pack first, then send one.'

/** The half of gifts where the backend keeps the records, for one billing instance. */
export function createLedgerGifts(context: BillingContext, adapter: BillingAdapter, kit: LedgerGiftKit) {
  const { gifts, records, ledger, packs } = context.components.backend
  const { name } = adapter

  /**
   * Refuse what the provider can't sell as a gift: a currency picked at
   * checkout where it takes none, and any gift where its page always takes a
   * discount code (Creem).
   */
  const requireSupported = (args: { currency?: string }): void => {
    context.requireCapability('gifts', 'sell a gift')
    if (args.currency !== undefined && pricesManyCurrencies(adapter.catalog)) context.requireCapability('currencies', 'choose the currency at checkout')
  }

  /**
   * Refuse a purchaser with no earlier paid order on any entity they own,
   * read from the order ledger: a stolen card could otherwise buy gifts for
   * strangers at once, and a claimed gift can't be taken back.
   */
  const requireEarlierOrder = async (ctx: RunQueryCtx, entityIds: readonly string[]): Promise<void> => {
    for (const entityId of entityIds) {
      const { page } = await ctx.runQuery(records.ordersOf, { entityId, paginationOpts: { numItems: 10, cursor: null } })
      if (page.some(order => (order.status === 'paid' || order.status === 'partially_refunded') && order.amount > 0)) return
    }
    throw backendError('forbidden', { reason: 'gift_refused', message: NO_EARLIER_ORDER }, NO_EARLIER_ORDER)
  }

  /** The purchaser's checkout of the pack, for their own entity, the gift in its metadata and no code on the page. */
  const openCheckout = async (ctx: RunWriteCtx, input: { giftId: string, productId: string, entityId: string, purchaserUserId: string, buyer: { customerId: string | null, email: string }, workspace?: string, currency?: string, successUrl: string, metadata?: Record<string, string> }): Promise<{ url: string }> => {
    const { customerId, email } = input.buyer
    const key = `gift:${input.giftId}`
    // A gift is bought at its price: no code is passed, and none is taken where the provider lets the checkout say so.
    const session = await adapterCall('gift checkout', () => adapter.client().createCheckout({
      productId: input.productId,
      kind: 'one_time',
      entity: { id: input.entityId, kind: context.billTo === 'user' ? 'user' : 'workspace', email, ...(input.workspace ? { name: input.workspace } : {}), ...(context.billTo === 'user' && email ? { owner: { email } } : {}) },
      ...(customerId ? { customerId } : {}),
      ...(input.currency && context.capabilities.currencies ? { currency: input.currency } : {}),
      // The return carries the key the checkout is recorded under, so the buyer's return settles it.
      successUrl: withCheckoutReturn(input.successUrl, key),
      allowDiscountCodes: false,
      metadata: { ...input.metadata, giftId: input.giftId },
      idempotencyKey: key,
    }))
    // Opened by the purchaser, whose return settles it from whichever workspace is active; the outbox runner expires it if no provider says so.
    const runEffects = await createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)
    await ctx.runMutation(records.recordCheckout, { provider: name, entityId: input.entityId, productId: input.productId, key, checkoutId: session.id, url: session.url, expiresAt: session.expiresAt, openedBy: input.purchaserUserId, ...(runEffects ? { runEffects } : {}) })
    return { url: session.url }
  }

  /** A pack's credits as the catalog has them now: what a gift bought today holds, none for one that sells no credits. */
  const packCredits = (packKey: string | undefined): NonNullable<Gift['packCredits']> | undefined => {
    const credits = packKey ? adapter.catalog.packs?.[packKey]?.credits : undefined
    return credits ? { meter: credits.meter, units: credits.units, rollover: credits.rollover ?? true } : undefined
  }

  /**
   * Ask the provider to refund a gift's purchase in full. One it accepts may
   * still be pending; one it takes and fails at once throws
   * `refund_refused`. The key is the cancellation's attempt: one the
   * provider refused moves it on (`refuseCancel`), as a key it refused is
   * refused again.
   */
  const askRefund = async (gift: Gift, orderId: string, reason: string): Promise<void> => {
    // A cancellation after a failed refund is a new attempt: under the same key Stripe would answer the failed one again.
    const idempotencyKey = `gift:${gift.id}:refund${gift.refundFailedAt === undefined ? '' : `:${gift.refundFailedAt}`}`
    const made = await adapter.client().refundOrder({ orderId, reason, idempotencyKey })
    if (made.status === 'failed') {
      throw backendError('unavailable', { service: 'billing', reason: 'refund_refused' }, `[nuxt-backend] ${name} declined the gift refund: it failed at once, so nothing was refunded and the gift stays as it was. Its refund on the payment in the ${name} dashboard says why: settle that and cancel again, or refund the purchaser outside ${name}.`)
    }
  }

  /**
   * The refund of a gift over its cap, which is voided whatever the refund
   * does: a refusal is logged for the operator to refund by hand, so its
   * webhook never loops on it.
   */
  const refundOverCap = async (gift: Gift, orderId: string): Promise<void> => {
    try {
      await adapterCall('gift refund', () => askRefund(gift, orderId, 'Gift over its limit'))
    }
    catch (error) {
      logBackend('error', 'billing.gift_refund_failed', 'A gift over its limit was voided, but the refund of its purchase failed or went unanswered: check the payment in the provider dashboard, and refund it there if no refund went through.', error)
    }
  }

  /** Whether the provider holds a refund of the whole purchase, or `null` when it does not say. */
  const refundHeld = async (gift: Gift, orderId: string): Promise<boolean | null> => {
    try {
      const made = (await adapter.client().listRefunds?.(orderId) ?? []).filter(refund => refund.status !== 'failed')
      // A provider that adds the tax itself may round by one.
      return made.length > 0 && made.reduce((sum, refund) => sum + refund.amount, 0) + 1 >= (gift.amount ?? 0)
    }
    catch {
      return null
    }
  }

  /**
   * The refund of a gift its sender cancels. `made` when the provider took
   * it, now or before (an earlier cancellation that got no answer), and the
   * gift ends, and stays ended should the refund fail later
   * (`refundFailed`). `refused` when the provider certainly made none;
   * `unknown` when nobody can say, so the money may be on its way back.
   */
  const refundCancelled = async (gift: Gift, orderId: string): Promise<{ outcome: 'made' } | { outcome: 'refused' | 'unknown', error: Error }> => {
    try {
      await askRefund(gift, orderId, 'Gift cancelled by its sender')
      return { outcome: 'made' }
    }
    catch (error) {
      const held = await refundHeld(gift, orderId)
      if (held) return { outcome: 'made' }
      const certain = held === false && (getBackendError(error) !== null || !outcomeUnknown(error))
      return { outcome: certain ? 'refused' : 'unknown', error: adapterFailure(error, 'gift refund') }
    }
  }

  /**
   * A refund of a gift's purchase that failed at the provider after it
   * accepted it (`refund.failed`: on Stripe, a card refund the customer's
   * bank returned). The gift stays as the refund left it: one its sender
   * cancelled stays cancelled, never sent to its recipient again, as the
   * sender asked. The purchaser was not refunded, and Stripe takes no new
   * refund of that charge, so the operator refunds them outside the
   * provider, as Stripe asks. Answers whether the order bought a gift,
   * which says it for the order.
   */
  const refundFailed = async (ctx: RunWriteCtx, refund: { orderId: string }): Promise<boolean> => {
    if (!await ctx.runQuery(gifts.getByOrder, { billingOrderId: refund.orderId })) return false
    logBackend('error', 'billing.gift_refund_failed', `A refund of gift order ${refund.orderId} failed at the provider, so its purchaser was not refunded and the gift stays as it is: refund the purchase outside the provider.`)
    return true
  }

  /** A gift's credits granted to `entityId`, once under the gift's key: the entity that has them, another one's where a claim racing this one granted first. */
  const grantGift = async (ctx: RunWriteCtx, giftId: string, entityId: string, credits: NonNullable<Gift['packCredits']>): Promise<string> => {
    const externalId = `gift:${giftId}`
    const { granted } = await ctx.runMutation(ledger.grantCredits, { userId: entityId, meterId: credits.meter, amount: credits.units, externalId, source: 'pack', rollover: credits.rollover })
    return granted ? entityId : (await ctx.runQuery(ledger.grantedTo, { externalId }) ?? entityId)
  }

  /** What follows a gift that is owned for good: its claim stands whatever fails here. */
  const settleOwner = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    try {
      await kit.owned.settle(ctx, entityId)
    }
    catch (error) {
      logBackend('error', 'billing.owned_unsettled', `A gift gave billing entity ${entityId} a plan for good, but what follows could not all be done: a subscription to that plan may still renew. Look at it, and cancel it at the billing provider.`, error)
    }
  }

  /**
   * The recipient's claim of a pack: held against the purchaser's
   * cancellation, then what the pack sells for good is the entity's and its
   * credits are granted, both once, under the gift's key, and the gift
   * marked claimed. An entity that owns what the pack sells is refused
   * (`already_owned`): the gift waits for another workspace of theirs, or
   * for its sender to cancel it.
   */
  const claim = async (ctx: RunWriteCtx, gift: Gift, recipient: { userId: string, email: string }, entityId: string): Promise<void> => {
    // The terms bought; a gift from before they were kept reads the catalog.
    const credits = gift.packCredits ?? packCredits(gift.pack)
    const sold = gift.pack === undefined ? undefined : adapter.catalog.packs?.[gift.pack]
    const forGood = sold !== undefined && isOwnedPack(sold) ? gift.pack : undefined
    if (!credits && forGood === undefined) {
      throw backendError('not_ready', { reason: 'no_catalog' }, '[nuxt-backend] claimGift: the catalog no longer has this gift\'s pack.')
    }
    if (forGood !== undefined) await requireUnownedPack(ctx, context, entityId, forGood, 'claimGift')
    if (!await ctx.runMutation(gifts.startClaim, { giftId: gift.id, userId: recipient.userId, entityId, email: recipient.email, provider: name })) {
      if ((await ctx.runQuery(gifts.get, { giftId: gift.id }))?.recipientEmail !== recipient.email) throw notRecipient()
      throw backendError('forbidden', { reason: 'gift_refunded' }, '[nuxt-backend] claimGift: this gift is being cancelled by its sender, or its payment is disputed, so it can\'t be received.')
    }
    // A claim racing this one into another workspace came first: all of the gift goes there, and it records where.
    const owner = forGood === undefined ? entityId : await ctx.runMutation(packs.own, { entityId, pack: forGood, at: Date.now(), giftId: gift.id })
    const credited = credits ? await grantGift(ctx, gift.id, owner, credits) : owner
    await ctx.runMutation(gifts.markClaimed, { giftId: gift.id, userId: recipient.userId, entityId: credited })
    await kit.recordClaimed(ctx, gift, credited, recipient.userId)
    if (forGood !== undefined) await settleOwner(ctx, credited)
  }

  /** End an unclaimed gift whose purchase was refunded, or its dispute lost. */
  const voidGift = async (ctx: RunWriteCtx, gift: Gift): Promise<void> => {
    if (await ctx.runMutation(gifts.markRefunded, { giftId: gift.id })) await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.refunded', actor: null, targetId: gift.id })
  }

  /**
   * A paid order the pipeline recorded, which names a gift: the pipeline
   * granted its pack to nobody. A gift's own purchase (its pack,
   * on the purchaser's entity, at a price above zero) is checked against
   * the caps, marked paid and delivered; a refund that came before it voids
   * it instead, and an open dispute holds back its claim. An order that names a gift it did not buy,
   * or a second one for a gift paid already, grants its pack to whoever
   * paid, under the key the pipeline grants a pack's order by; a gift
   * voided before it was paid (over its cap, or refunded first) grants
   * nothing on a run again. `status` is the order's as recorded now.
   */
  const orderPaid = async (ctx: RunWriteCtx, order: GiftOrder & { status: string }, grantToPayer: () => Promise<void>): Promise<void> => {
    const giftId = order.metadata.giftId
    if (!giftId) return
    const gift = await ctx.runQuery(gifts.get, { giftId })
    if (!gift || !isPurchase(gift, order)) {
      const outcome = 'If it bought credits, they went to whoever paid; if a plan, nobody got it, and the order is yours to refund.'
      if (gift) logBackend('warn', 'billing.gift_unverified', `Order ${order.orderId} was paid and names a gift it did not buy (another product, customer or order). ${outcome}`)
      else logBackend('error', 'billing.gift_unverified', `Order ${order.orderId} was paid and names a gift that is gone. ${outcome}`)
      await grantToPayer()
      return
    }
    const current = gift.status === 'pending' ? await payPending(ctx, gift, order) : gift
    if (current?.status === 'paid' && current.billingOrderId === order.orderId) await kit.deliver(ctx, current)
  }

  /** Whether `order` is the gift's own purchase: its pack, on the purchaser's entity, above zero, and no other order paid it. */
  const isPurchase = (gift: Gift, order: GiftOrder): boolean =>
    order.productId === gift.giftProductId && order.entityId === gift.purchaserEntityId && order.amount > 0
    && (gift.billingOrderId === undefined || gift.billingOrderId === order.orderId)

  /**
   * A pending gift's purchase landing: void when the order was reversed
   * first, refunded when over its cap, else paid. `markPaid` itself ends it
   * refunded when the order is no longer paid in the records by then.
   * Returns the gift as it now stands, `null` once it is settled here.
   */
  const payPending = async (ctx: RunWriteCtx, gift: Gift, order: GiftOrder & { status: string }): Promise<Gift | null> => {
    if (order.status !== 'paid' && order.status !== 'disputed') {
      await voidGift(ctx, gift)
      return null
    }
    if (await kit.overCap(ctx, gift, { id: order.orderId, netAmount: order.amount, currency: order.currency })) return null
    await ctx.runMutation(gifts.markPaid, { giftId: gift.id, billingOrderId: order.orderId, provider: name, amount: order.amount, currency: order.currency })
    const current = await ctx.runQuery(gifts.get, { giftId: gift.id })
    if (current?.status === 'refunded') await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.refunded', actor: null, targetId: gift.id })
    else if (current?.status === 'paid') await kit.recordGift(ctx, gift.purchaserEntityId, { type: 'gift.purchased', actor: null, targetId: gift.id, data: { amount: order.amount, currency: order.currency } })
    return current
  }

  /**
   * A refund (in full or in part) or a lost dispute of an order: the gift it
   * bought is void before its claim. One claimed, or being claimed, leaves
   * what it gave with the recipient, and the loss is logged.
   */
  const orderReversed = async (ctx: RunWriteCtx, orderId: string): Promise<void> => {
    const gift = await ctx.runQuery(gifts.getByOrder, { billingOrderId: orderId })
    if (!gift || gift.status === 'refunded') return
    if (gift.status === 'claimed' || gift.claimingUserId !== undefined) {
      logBackend('warn', 'billing.gift_refunded_after_claim', 'A gift purchase was refunded after its recipient claimed it; what it gave stays with them.')
      return
    }
    await voidGift(ctx, gift)
  }

  return { requireSupported, requireEarlierOrder, openCheckout, packCredits, refundOverCap, refundCancelled, refundFailed, claim, orderPaid, orderReversed }
}

export type LedgerGifts = ReturnType<typeof createLedgerGifts>
