import { type Auth, createFunctionHandle, type FunctionReference, type GenericDataModel, type GenericQueryCtx, makeFunctionReference, type Scheduler } from 'convex/server'
import { v } from 'convex/values'
import { vReceivedGift, vSentGift } from './validators.js'
import { BILLING_MANAGER_ROLES, RUN_GIFT_SWEEP_FUNCTION } from '../core/constants.js'
import { hasAnyRole } from '../core/policy.js'
import type { BillingContext } from './context.js'
import { canReceive, readEnv, UNDELIVERABLE_CAUSES, undeliverableReason } from '../core/delivery.js'
import type { BillingCustomers } from './customers.js'
import { giftDeliverAt, giftMessage, giftSenderName } from './gift-rules.js'
import { GIFT_ACCESS, giftCaller } from './gift-access.js'
import { createLedgerGifts, type GiftPaidOrder, type GiftOrder, type LedgerGifts } from './ledger-gifts.js'
import { createGiftManagement } from './gift-manage.js'
import { createPasses } from './passes.js'
import type { BillingFreePlan } from './free-plan.js'
import type { PurchaseRules } from './purchase.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { Gift } from './types/records.js'
import type { BillingAccessRule } from './types/setup.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { normalizeEmail } from '../core/tokens.js'
import { pauseCheck, refusePaused } from '../flags/pauses.js'

// Gifts: a credit pack, or a plan as a pass, on every provider. The
// purchaser buys it on their own billing entity, so the receipt and the
// invoice are theirs and nothing is created for the recipient: the pack
// itself, or a plan's private gift product for the length (ledger-gifts.ts).
// The recipient signs in — which proves the address — and claims it with no
// checkout: the credit ledger grants a pack's credits to the entity they
// claim into, and a plan pass is the backend's own record of the plan held
// until its end date (passes.ts). A refund of the purchase before the claim
// voids the gift. Gifts are service units, never money. A gift may be dated
// for later: it is paid at once and delivered (the recipient is told, and
// may see and claim it) on its date, by a scheduled function and, should
// that be missed, the component's sweep (gift-manage.ts).

export { giftSenderName } from './gift-rules.js'

/** How long a purchaser's open gift checkout counts against their cap: past it, the checkout has expired at the provider. */
const OPEN_CHECKOUT_MS = 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
/** How many gifts one purchaser may buy in a window, unless `defineBackend({ billing: { giftLimit } })` says otherwise. */
const GIFT_LIMIT = { rate: 10, period: 30 * 24 * 60 * 60 * 1000 } as const
/** How many gifts one address may be sent in a day: nobody floods an inbox. */
const ADDRESS_LIMIT = 5

/** A date this close ahead is due: the mutation that stamped it and the action reading it do not share a clock to the millisecond. */
const CLOCK_SKEW_MS = 5000

/** What the purchaser reads when the recipient is their own address. */
const OWN_ADDRESS = 'A gift is for someone else — send it to another address.'
/** What the purchaser reads when the recipient was sent five gifts today. */
const ADDRESS_FULL = 'This address can\'t receive more gifts today. Try again tomorrow.'
/**
 * Gift purchases: the purchaser's checkout, fulfilment and refund on the
 * provider's webhooks, and the recipient's claim.
 */
export function createGifts(
  context: BillingContext,
  customers: BillingCustomers,
  { requireTrustedUrl, requirePack, requirePassGift, requireClientMetadata, requireCurrency }: PurchaseRules,
  freePlan: Pick<BillingFreePlan, 'start' | 'queue' | 'isFreeProduct'>,
) {
  const { components, config, billTo, reads, requireEntity, caller, memberRole, requireProviderAccess, requireLaunched, throttle, recordEvent, fn } = context
  const { buyerOf, profileOf } = customers
  const passes = createPasses(context, customers, freePlan, ctx => registerSweep(ctx))
  const gifts = components.backend.gifts
  // The gift sweep, by the name every billing function goes by: scheduled for a gift dated later, woken by the component's cron.
  const sweepReference = makeFunctionReference<'action'>(RUN_GIFT_SWEEP_FUNCTION) as unknown as FunctionReference<'action', 'internal', { op?: 'sweep', giftId?: string }>
  // The pause_checkout kill switch: a gift is a purchase, a claim is not.
  const paused = pauseCheck(components.backend)
  // A field left undefined keeps its default.
  const limit = { rate: config.giftLimit?.rate ?? GIFT_LIMIT.rate, period: config.giftLimit?.period ?? GIFT_LIMIT.period }

  /**
   * The billing entity a person buys a gift from and claims one into: their
   * personal workspace by default, else the active workspace when they own
   * it. With `billTo: 'user'` or an app's own `resolveEntity`, the entity it
   * resolves, asked for one the person manages (`rule`). A shared workspace
   * someone only belongs to is never charged for their gift, nor handed theirs.
   */
  const ownEntity = async (ctx: RunQueryCtx & { auth: Auth }, userId: string, what: string, rule: BillingAccessRule): Promise<string> => {
    const personal = billTo === 'workspace' && !config.resolveEntity ? await ctx.runQuery(gifts.personalEntity, { userId }) : null
    if (personal) return personal
    // The active workspace, or an app's own resolver's entity, checked as
    // every billing call checks it (a ban, the membership and the manager
    // role, read fresh), and only when the person owns it: a gift is never
    // billed to, nor claimed into, a workspace they only belong to. A user
    // entity has no owner to compare.
    const entity = (await requireEntity(ctx, rule)).id
    const profile = entity ? await profileOf(ctx, entity) : null
    const owned = profile ? profile.owner?.userId === userId : billTo === 'user' || Boolean(config.resolveEntity)
    if (entity && owned) return entity
    throw backendError('no_workspace', {}, `[nuxt-backend] ${what}: no billing entity of your own — sign in again (a personal workspace is created automatically).`)
  }

  /**
   * The entity a gift is claimed into: `workspaceId` when the recipient
   * names one they manage (an owner or an admin of it, read fresh), else the
   * entity they own by default. With `billTo: 'user'` there is no workspace
   * to name.
   */
  const claimEntity = async (ctx: RunQueryCtx & { auth: Auth }, userId: string, workspaceId: string | undefined, what: string): Promise<string> => {
    if (workspaceId === undefined) return ownEntity(ctx, userId, what, GIFT_ACCESS.claim)
    if (billTo !== 'workspace' || config.resolveEntity) {
      throw backendError('invalid_input', { field: 'workspaceId' }, `[nuxt-backend] ${what}: there are no workspaces to receive into here — leave workspaceId out.`)
    }
    const role = await memberRole(ctx, userId, workspaceId)
    if (!role) throw backendError('forbidden', { reason: 'not_member' }, `[nuxt-backend] ${what}: you are no member of that workspace.`)
    if (!hasAnyRole(role, BILLING_MANAGER_ROLES)) {
      throw backendError('forbidden', { reason: 'not_billing_manager' }, `[nuxt-backend] ${what}: only an owner or an admin of a workspace can receive a gift into it.`)
    }
    return workspaceId
  }

  /**
   * How many gifts a purchaser has bought in the window, open checkouts
   * included unless `settledOnly`, leaving out `excludeGiftId`.
   */
  const giftsBought = (ctx: RunQueryCtx, purchaserUserId: string, { settledOnly = false, excludeGiftId }: { settledOnly?: boolean, excludeGiftId?: string } = {}) => {
    const now = Date.now()
    return ctx.runQuery(gifts.countBought, {
      purchaserUserId,
      since: now - limit.period,
      pendingSince: settledOnly ? Number.MAX_SAFE_INTEGER : now - OPEN_CHECKOUT_MS,
      ...(excludeGiftId ? { excludeGiftId } : {}),
    })
  }

  /**
   * Refuse a purchaser who already bought `giftLimit.rate` gifts in the
   * window, counting the checkouts they still have open: several opened at
   * once can't each slip under the cap and all be paid.
   */
  const requireGiftAllowance = async (ctx: RunQueryCtx, purchaserUserId: string): Promise<void> => {
    const { count, oldest } = await giftsBought(ctx, purchaserUserId)
    if (count < limit.rate) return
    const retryAfter = oldest === null ? undefined : Math.max(0, oldest + limit.period - Date.now())
    throw backendError('rate_limited', { limit: 'gifts', retryAfter }, `[nuxt-backend] createGiftCheckout: at most ${limit.rate} gifts in ${Math.round(limit.period / DAY_MS)} days — try again later.`)
  }

  /**
   * How many gifts an address was sent in the last day, open checkouts
   * included unless `settledOnly`, leaving out `excludeGiftId`.
   */
  const giftsSentTo = (ctx: RunQueryCtx, recipientEmail: string, { settledOnly = false, excludeGiftId }: { settledOnly?: boolean, excludeGiftId?: string } = {}) => {
    const now = Date.now()
    return ctx.runQuery(gifts.countToAddress, {
      email: recipientEmail,
      since: now - DAY_MS,
      pendingSince: settledOnly ? Number.MAX_SAFE_INTEGER : now - OPEN_CHECKOUT_MS,
      ...(excludeGiftId ? { excludeGiftId } : {}),
    })
  }

  /** Refuse a recipient already sent five gifts in the last day, so nobody floods one inbox. */
  const requireAddressAllowance = async (ctx: RunQueryCtx, recipientEmail: string): Promise<void> => {
    if (await giftsSentTo(ctx, recipientEmail) >= ADDRESS_LIMIT) throw backendError('forbidden', { reason: 'gift_refused', message: ADDRESS_FULL }, ADDRESS_FULL)
  }

  /**
   * Refuse a purchaser with no earlier paid order on any entity they own: a
   * stolen card that could buy gifts for strangers at once would be a way
   * to cash it out, and a claimed gift can't be taken back.
   */
  const requireEarlierOrder = async (ctx: RunQueryCtx, entityIds: string[]): Promise<void> => {
    await ledgerGifts.requireEarlierOrder(ctx, entityIds)
  }

  /** The app's own `canGift` veto, with its sentence when it wrote one. */
  const askCanGift = async (ctx: Parameters<NonNullable<typeof config.canGift>>[0], input: Parameters<NonNullable<typeof config.canGift>>[1]): Promise<void> => {
    if (!config.canGift) return
    const verdict = await config.canGift(ctx, input)
    if (verdict === true) return
    // The app's own sentence, when it wrote one: anything else reads as the default, never as a crash.
    const message = typeof verdict === 'object' && verdict !== null && typeof verdict.message === 'string' && verdict.message
      ? verdict.message
      : 'This address can\'t receive gifts.'
    throw backendError('forbidden', { reason: 'gift_refused', message }, message)
  }

  /** The recipient as the gift sends it to: a valid address, never the purchaser's own. */
  const requireRecipient = (typed: string, purchaserEmail: string): string => {
    const recipientEmail = normalizeEmail(typed)
    if (!canReceive(recipientEmail)) {
      throw backendError('invalid_input', { field: 'recipientEmail' }, '[nuxt-backend] createGiftCheckout: a valid recipient email is required.')
    }
    if (recipientEmail === purchaserEmail) {
      throw backendError('forbidden', { reason: 'gift_refused', message: OWN_ADDRESS }, OWN_ADDRESS)
    }
    return recipientEmail
  }

  /**
   * What a gift is, from the arguments: a pack by `pack`, or a plan pass by
   * `plan` and its `months`, one or the other. The products it is bought
   * with and claimed onto, resolved against the catalog.
   */
  const requireGiftItem = async (ctx: RunQueryCtx, args: { pack?: string, plan?: string, months?: number }): Promise<{ productId: string, giftProductId: string }> => {
    if ((args.pack === undefined) === (args.plan === undefined)) {
      throw backendError('invalid_input', { field: args.plan === undefined ? 'pack' : 'plan' }, '[nuxt-backend] createGiftCheckout: name the gift: a credit pack by `pack`, or a plan by `plan` with its `months`.')
    }
    if ((args.months === undefined) !== (args.plan === undefined)) {
      throw backendError('invalid_input', { field: 'months' }, '[nuxt-backend] createGiftCheckout: `months` goes with a `plan` (a plan pass), and a plan needs its `months`.')
    }
    if (args.plan === undefined) {
      const productId = await requirePack(ctx, args.pack!)
      // The provider sells the pack itself: the order names the gift, and grants the purchaser nothing.
      return { productId, giftProductId: productId }
    }
    const { planProductId, purchaseProductId } = requirePassGift(args.plan, args.months!)
    return { productId: planProductId, giftProductId: purchaseProductId }
  }

  /**
   * A gift is a credit pack named by its catalog key, or a plan named by its
   * key with a length in months (a plan pass): never a product outside the
   * catalog, and never a plan's own subscription, which would renew on
   * someone's card. The purchaser buys the item's private gift product on
   * their own billing entity's customer, with discount codes off: they get
   * the receipt, and the recipient's details appear nowhere in the checkout.
   * Every input is checked before the provider hears of it. `currency` pays
   * in one the gift product is priced in (`billing sync` gives it every
   * currency of its pack or plan), else in the catalog's own. `deliverAt`
   * dates the notice for later, at most a year ahead.
   */
  const createGiftCheckout = fn.action('createGiftCheckout', {
    policy: { access: 'user', sensitive: true },
    returns: v.object({ url: v.string() }),
    args: {
      pack: v.optional(v.string()),
      plan: v.optional(v.string()),
      months: v.optional(v.number()),
      recipientEmail: v.string(),
      message: v.optional(v.string()),
      deliverAt: v.optional(v.number()),
      origin: v.string(),
      successUrl: v.string(),
      metadata: v.optional(v.record(v.string(), v.string())),
      currency: v.optional(v.string()),
    },
    handler: async (ctx, args) => {
      const purchaser = await giftCaller(ctx, 'createGiftCheckout', GIFT_ACCESS.buy, caller)
      await refusePaused(paused, ctx, 'checkout')
      requireLaunched('gift checkout')
      ledgerGifts.requireSupported(args)
      const recipientEmail = requireRecipient(args.recipientEmail, purchaser.email)
      const message = giftMessage(args.message)
      const deliverAt = giftDeliverAt(args.deliverAt)
      requireTrustedUrl(args.origin, 'origin')
      requireTrustedUrl(args.successUrl, 'successUrl')
      requireClientMetadata(args.metadata)
      // Every gift checkout reaches the provider for an address the purchaser
      // picked, so a purchaser is held to the `billingSync` limit (keyed by
      // their user id) like every other client-callable provider call — before
      // the pack is even read.
      await throttle(ctx, purchaser.userId, 'gift checkouts')
      const item = await requireGiftItem(ctx, args)
      const currency = await requireCurrency(ctx, args.currency, item.giftProductId)
      const entityId = await ownEntity(ctx, purchaser.userId, 'createGiftCheckout', GIFT_ACCESS.buy)
      await requireGiftAllowance(ctx, purchaser.userId)
      await askCanGift(ctx, { recipientEmail, purchaserUserId: purchaser.userId, purchaserEntityId: entityId })
      // A gift whose email the deployment cannot deliver is refused before
      // anyone pays for it, as a code or an invitation is: after the app's
      // own refusal, so that is the one the purchaser reads.
      const unsendable = undeliverableReason(recipientEmail)
      if (unsendable) {
        logBackend('warn', 'email.undeliverable', `A gift checkout was refused: ${UNDELIVERABLE_CAUSES[unsendable]}`)
        throw backendError('unavailable', { service: 'email', reason: unsendable === 'test-mode' ? 'test_mode' : 'unconfigured' }, '[nuxt-backend] createGiftCheckout: the gift email to this recipient would not arrive.')
      }
      await requireAddressAllowance(ctx, recipientEmail)
      const profile = await profileOf(ctx, entityId)
      await requireEarlierOrder(ctx, profile?.ownedEntityIds ?? [entityId])
      const giftId = await ctx.runMutation(gifts.create, {
        recipientEmail,
        purchaserUserId: purchaser.userId,
        purchaserEntityId: entityId,
        // As the gift shows it: a name has no length limit of its own, and every read of the gift filters it again.
        purchaserName: giftSenderName(purchaser.name),
        ...(args.plan === undefined ? { pack: args.pack } : { plan: args.plan, months: args.months }),
        productIds: [item.productId],
        giftProductId: item.giftProductId,
        // A claim grants from the ledger: the pack's credits are kept as bought.
        ...(args.pack !== undefined ? { packCredits: ledgerGifts.packCredits(args.pack) } : {}),
        message,
        ...(deliverAt === undefined ? {} : { deliverAt }),
      })
      return await ledgerGifts.openCheckout(ctx, { giftId, productId: item.giftProductId, entityId, purchaserUserId: purchaser.userId, buyer: await buyerOf(ctx, { id: entityId, kind: billTo, email: purchaser.email }), ...(profile ? { workspace: profile.name } : {}), ...(currency ? { currency } : {}), successUrl: args.successUrl, ...(args.metadata ? { metadata: args.metadata } : {}) })
    },
  })

  /** The refusal of a gift whose purchase is not paid yet. */
  const notPaid = () => backendError('not_ready', { reason: 'not_paid' }, '[nuxt-backend] claimGift: this gift is not paid for yet.')

  /**
   * Claim one gift addressed to the caller's verified email, into a billing
   * entity they manage (`workspaceId`, else their own), with no checkout: a
   * pack's credits are granted to it once, and a plan pass starts there,
   * for an entity on the free plan. `url` is always `null`. A gift dated
   * for later can't be claimed before its date.
   */
  const claimGift = fn.action('claimGift', {
    policy: { access: 'user', sensitive: true },
    args: { giftId: v.string(), successUrl: v.optional(v.string()), workspaceId: v.optional(v.string()) },
    returns: v.object({ url: v.union(v.string(), v.null()) }),
    handler: async (ctx, { giftId, successUrl, workspaceId }): Promise<{ url: string | null }> => {
      const recipient = await giftCaller(ctx, 'claimGift', GIFT_ACCESS.claim, caller)
      if (!recipient.email || !recipient.emailVerified) {
        throw backendError('forbidden', { reason: 'no_email' }, '[nuxt-backend] claimGift: the signed-in identity has no verified email.')
      }
      const gift = await ctx.runQuery(gifts.get, { giftId })
      // Email ownership is proven by the sign-in code, so the identity's
      // verified email matching the gift's recipient is the authorization. A
      // gift that does not exist refuses like someone else's.
      if (!gift || gift.recipientEmail !== recipient.email) {
        throw backendError('forbidden', { reason: 'not_recipient' }, '[nuxt-backend] claimGift: this gift is addressed to a different email.')
      }
      if (gift.status === 'refunded') {
        throw backendError('forbidden', { reason: 'gift_refunded' }, '[nuxt-backend] claimGift: this gift was refunded, so it can\'t be received.')
      }
      if (gift.status === 'claimed') return { url: null }
      if (gift.status !== 'paid') throw notPaid()
      // Dated for later: not the recipient's before its notice goes out.
      if (!delivered(gift)) {
        throw backendError('not_ready', { reason: 'not_delivered' }, '[nuxt-backend] claimGift: this gift arrives on a later date.')
      }
      requireProviderAccess('gift claim')
      requireTrustedUrl(successUrl, 'successUrl')
      await throttle(ctx, recipient.userId, 'gift claims')
      const entityId = await claimEntity(ctx, recipient.userId, workspaceId, 'claimGift')
      if (gift.plan) {
        await passes.claimPass(ctx, gift, recipient, entityId)
        await recordClaimed(ctx, gift, entityId, recipient.userId)
        return { url: null }
      }
      return await ledgerGifts.claim(ctx, gift, recipient, entityId)
    },
  })

  /**
   * The gifts addressed to the caller's verified email that are theirs to
   * see: paid and claimed ones, with who sent them, what and when — never the
   * purchaser's email or a billing id. `null` for a caller with no verified
   * email.
   */
  const receivedGifts = async (ctx: GenericQueryCtx<GenericDataModel>) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return null
    const claims = identity as unknown as Record<string, unknown>
    const email = typeof claims.email === 'string' && claims.emailVerified === true ? claims.email.toLowerCase() : null
    if (!email) return null
    // A banned or deleted account, or an ended session, receives nothing, whatever its token says.
    const stored = await caller(ctx, identity)
    if (!stored || stored.banned) return null
    const rows = await ctx.runQuery(gifts.listByEmail, { email })
    return rows.map(gift => ({
      id: gift.id,
      purchaserName: giftSenderName(gift.purchaserName),
      pack: gift.pack,
      plan: gift.plan,
      months: gift.months,
      productIds: gift.productIds,
      message: gift.message,
      status: gift.status,
      createdAt: gift.createdAt,
      paidAt: gift.paidAt,
      deliveredAt: gift.deliveredAt,
      claimedAt: gift.claimedAt,
    }))
  }

  /**
   * Whether the recipient may see and claim a gift: its notice went out, or
   * it was paid before gifts had delivery dates (no date, no stamp).
   */
  const delivered = (gift: Pick<Gift, 'deliveredAt' | 'deliverAt'>): boolean => gift.deliveredAt !== undefined || gift.deliverAt === undefined

  /**
   * Tell the recipient: the first notice once per gift, then a reminder or a
   * resend whenever asked. Send first, stamp after. A send that throws — a
   * template override, a transient failure — leaves no stamp, so the
   * redelivery of `order.paid` (or the next sweep) sends again; a run that
   * sent but never stamped is absorbed by the idempotency key while the first
   * email's record exists; and once stamped, a replay sends nothing however
   * late it comes. An email the deployment cannot deliver at all (test mode,
   * no key, no sender) is skipped and logged instead: a throw would fail
   * every redelivery and keep the app's own `order.paid` handler from
   * running, while the gift stands and the recipient can claim it in the app.
   * It stays unstamped, so a redelivery once the setting is fixed sends it.
   * The key is namespaced so it can never collide with one of the app's own,
   * and is the gift's alone for its first notice: later ones count up, and an
   * address the purchaser changed to gets keys of its own, a first one too. The
   * email names the sender and the gift and links to the app with no token;
   * the message stays in the app. Returns whether an email went out.
   */
  const notifyRecipient = async (ctx: RunWriteCtx, gift: Gift, kind: 'first' | 'reminder' | 'again' = 'first'): Promise<boolean> => {
    if (kind === 'first' && gift.notifiedAt !== undefined) return false
    const unsendable = undeliverableReason(gift.recipientEmail)
    if (unsendable) {
      logBackend('warn', 'email.undeliverable', `A paid gift's email to its recipient was not sent: ${UNDELIVERABLE_CAUSES[unsendable]}`)
      return false
    }
    const product = gift.productIds[0] ? await reads.product(ctx, gift.productIds[0]) : null
    const item = gift.plan ? await passes.planName(ctx, gift.plan) : product?.name ?? gift.pack ?? 'credits'
    const count = gift.noticeCount ?? 0
    const key = gift.recipientChanges ? `nuxt-backend:gift:${gift.id}:to${gift.recipientChanges}` : `nuxt-backend:gift:${gift.id}`
    // In the recipient's language when they have an account, else the purchaser's.
    await config.email.sendTemplate(ctx, 'gift', {
      recipientEmail: gift.recipientEmail,
      purchaserName: giftSenderName(gift.purchaserName),
      item,
      ...(gift.plan && gift.months ? { months: gift.months } : {}),
      claimUrl: readEnv('SITE_URL') ?? '',
      ...(kind === 'reminder' ? { reminder: true } : {}),
    }, { senderId: gift.purchaserUserId, idempotencyKey: kind === 'first' ? key : `${key}:${count + 1}` })
    if (kind === 'first') await ctx.runMutation(gifts.markNotified, { giftId: gift.id })
    await ctx.runMutation(gifts.noteNotice, { giftId: gift.id, reminder: kind === 'reminder' })
    return true
  }

  /** The scheduler of a function context that has one (an action's or an HTTP action's): a hand-built test context may not. */
  const schedulerOf = (ctx: RunWriteCtx): Scheduler | undefined => (ctx as { scheduler?: Scheduler }).scheduler

  const keepSweep = async (ctx: RunWriteCtx): Promise<void> => {
    await ctx.runMutation(gifts.registerSweep, { wake: await createFunctionHandle(sweepReference) })
  }

  /**
   * Keep the handle the component's sweep wakes the app by, so a delivery
   * that a restart missed is still made, and every plan pass is told it
   * ends and ended. Never fails a payment or a pass's start: for a dated
   * gift the sweep is the backstop, not the path.
   */
  const registerSweep = async (ctx: RunWriteCtx): Promise<void> => {
    try {
      await keepSweep(ctx)
    }
    catch (error) {
      logBackend('warn', 'billing.gift_sweep_unregistered', 'The gift sweep could not be registered: a gift dated for later is delivered by its scheduled function only, and a plan pass that ends loses its plan and credits on its end date but is told and recorded only once the sweep is registered.', error)
    }
  }

  /**
   * Hand a paid gift to the recipient: tell them, then stamp it delivered so
   * they see it and may claim it. A gift dated for later is scheduled instead
   * (its scheduled function and the sweep deliver it on its date). A gift whose email can't go out is still delivered:
   * the recipient finds it in the app.
   */
  const deliver = async (ctx: RunWriteCtx, gift: Gift): Promise<void> => {
    if (gift.status !== 'paid') return
    if (gift.deliverAt !== undefined && gift.deliverAt > Date.now() + CLOCK_SKEW_MS) {
      if (delivered(gift)) return
      await registerSweep(ctx)
      await schedulerOf(ctx)?.runAfter(gift.deliverAt - Date.now(), sweepReference, { giftId: gift.id })
      return
    }
    // The first notice goes once: a redelivery of the payment sends it if it never went, and nothing if it did.
    await notifyRecipient(ctx, gift)
    if (!delivered(gift)) await ctx.runMutation(gifts.markDelivered, { giftId: gift.id })
  }

  /** The one reminder of a gift still unclaimed a week after it was delivered. */
  const remind = async (ctx: RunWriteCtx, gift: Gift): Promise<void> => {
    if (gift.status !== 'paid' || !delivered(gift) || gift.remindedAt !== undefined) return
    await notifyRecipient(ctx, gift, 'reminder')
    // Spent even when the email could not go out: one reminder, not one per sweep.
    if (!(await ctx.runQuery(gifts.get, { giftId: gift.id }))?.remindedAt) await ctx.runMutation(gifts.noteNotice, { giftId: gift.id, reminder: true })
  }

  /**
   * A gift paid past its cap — several checkouts opened at once, all paid —
   * is refunded in full instead of delivered: the purchaser's cap and the
   * address's daily cap hold at payment, not only at checkout.
   */
  const overCap = async (ctx: RunWriteCtx, gift: Gift, order: GiftPaidOrder): Promise<boolean> => {
    const { count } = await giftsBought(ctx, gift.purchaserUserId, { settledOnly: true, excludeGiftId: gift.id })
    const purchaserFull = count >= limit.rate
    if (!purchaserFull && await giftsSentTo(ctx, gift.recipientEmail, { settledOnly: true, excludeGiftId: gift.id }) < ADDRESS_LIMIT) return false
    if (purchaserFull) logBackend('error', 'billing.gift_over_limit', 'A gift was paid past its purchaser\'s gift limit, so it was refunded instead of delivered.')
    else logBackend('error', 'billing.gift_over_address_limit', 'A gift was paid past its recipient address\'s daily limit, so it was refunded instead of delivered.')
    if (order.id) await ledgerGifts.refundOverCap(gift, order.id)
    if (await ctx.runMutation(gifts.markRefunded, { giftId: gift.id })) await recordGift(ctx, gift.purchaserEntityId, { type: 'gift.refunded', actor: null, targetId: gift.id })
    return true
  }

  /**
   * Record a gift's step for the entity it concerns: the purchaser's for a
   * purchase and a refund, the recipient's for a claim. A gift bought before
   * 0.2 names no purchasing entity, and records nothing.
   */
  const recordGift = async (ctx: RunWriteCtx, entityId: string | undefined, event: Parameters<typeof recordEvent>[2]): Promise<void> => {
    if (entityId) await recordEvent(ctx, entityId, event)
  }

  /** A claim happened: the recipient's entity records it, and the purchaser's entity learns its gift was received. */
  const recordClaimed = async (ctx: RunWriteCtx, gift: Gift, entityId: string, userId: string | undefined): Promise<void> => {
    await recordGift(ctx, entityId, { type: 'gift.claimed', actor: userId ? { userId } : null, targetId: gift.id })
    if (gift.purchaserEntityId && gift.purchaserEntityId !== entityId) await recordGift(ctx, gift.purchaserEntityId, { type: 'gift.claimed', actor: null, targetId: gift.id })
  }

  // The records' half, made once the pieces it shares are: its handlers run later.
  const ledgerGifts: LedgerGifts = createLedgerGifts(context, context.adapter, { deliver, recordGift, recordClaimed, overCap })

  const management = createGiftManagement(context, {
    passes,
    delivered,
    deliver,
    remind,
    notifyRecipient,
    askCanGift: askCanGift as never,
    requireAddressAllowance,
    recordGift,
    schedulerOf,
    sweepReference,
    registerSweep,
    keepSweep,
    refundCancelled: ledgerGifts.refundCancelled,
  })

  /** A paid order in the records that names a gift (the outbox's `order.paid`): fulfilled, or its pack granted to whoever paid when it bought none. */
  const ledgerOrderPaid = async (ctx: RunWriteCtx, order: GiftOrder & { status: string }, grantToPayer: () => Promise<void>): Promise<void> => {
    await ledgerGifts.orderPaid(ctx, order, grantToPayer)
  }

  /** A refund or a dispute of an order in the records: the gift it bought is void before its claim. */
  const ledgerOrderReversed = async (ctx: RunWriteCtx, orderId: string): Promise<void> => {
    await ledgerGifts.orderReversed(ctx, orderId)
  }

  /** A refund of an order in the records that failed after the provider accepted it: logged when the order bought a gift. */
  const ledgerRefundFailed = async (ctx: RunWriteCtx, refund: { orderId: string }): Promise<void> => {
    await ledgerGifts.refundFailed(ctx, refund)
  }

  const { sentGifts, ...managed } = management
  /** The caller's gifts: the ones received (`direction: 'received'`), or the ones sent. */
  const listGifts = fn.query('listGifts', {
    policy: { access: 'user' },
    args: { direction: v.union(v.literal('received'), v.literal('sent')) },
    returns: v.union(v.null(), v.array(vReceivedGift), v.array(vSentGift)),
    handler: (ctx, { direction }) => (direction === 'received' ? receivedGifts(ctx) : sentGifts(ctx)),
  })

  return { createGiftCheckout, ledgerOrderPaid, ledgerOrderReversed, ledgerRefundFailed, claimGift, listGifts, passes, registerSweep, ...managed }
}

export type BillingGifts = ReturnType<typeof createGifts>
