import type { FunctionHandle } from 'convex/server'
import { v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel.js'
import { internalMutation, mutation, query, type QueryCtx } from './_generated/server.js'
import { vBillingProvider, vGift, vPackCredits } from './schema.js'
import { keepWake } from './wake.js'
import { NOTICE_LIMIT, RECIPIENT_CHANGES } from '../../billing/gift-rules.js'

/**
 * Gift purchases: one person pays for a credit pack that a recipient
 * (identified by email) claims. This module owns the `billingGifts`
 * lifecycle; the payments run at the app level in the billing domain (see
 * `src/convex/billing/gifts.ts`), which calls these functions
 * via `components.backend.gifts.*`.
 *
 * Lifecycle: `create` (the purchaser's checkout started, `pending`) →
 * `markPaid` (the purchase order is paid on the purchaser's own customer) →
 * `startClaim` (the recipient claims it for a workspace) → `markClaimed` (the
 * pack's credits are in that workspace's ledger). A refund of the purchase
 * before the claim ends it `refunded` instead.
 *
 * A gift is delivered when its notice goes out: at once, or on the date the
 * purchaser chose (`deliverAt`). Until `deliveredAt` is stamped the
 * recipient neither sees nor claims it, and the purchaser can still change
 * the date, the address, or cancel. A plan pass (`plan`, `months`) is a
 * gift too: its claim switches a free workspace to the pass and keeps the end
 * date here, where the sweep follows it.
 *
 * These are `public` component functions, only reachable through the parent app
 * — never directly by browser clients (the same pattern as `billing.*`).
 */

function toWire(row: Doc<'billingGifts'>) {
  return {
    id: row._id as string,
    recipientEmail: row.recipientEmail,
    purchaserUserId: row.purchaserUserId,
    purchaserEmail: row.purchaserEmail,
    purchaserName: row.purchaserName,
    productIds: row.productIds,
    message: row.message,
    status: row.status,
    billingCustomerId: row.billingCustomerId,
    billingOrderId: row.billingOrderId,
    purchaserEntityId: row.purchaserEntityId,
    pack: row.pack,
    giftProductId: row.giftProductId,
    packCredits: row.packCredits,
    amount: row.amount,
    currency: row.currency,
    discountId: row.discountId,
    claimingEntityId: row.claimingEntityId,
    claimingUserId: row.claimingUserId,
    claimOrderId: row.claimOrderId,
    claimedByUserId: row.claimedByUserId,
    claimedEntityId: row.claimedEntityId,
    createdAt: row.createdAt,
    paidAt: row.paidAt,
    notifiedAt: row.notifiedAt,
    claimedAt: row.claimedAt,
    refundedAt: row.refundedAt,
    refundFailedAt: row.refundFailedAt,
    plan: row.plan,
    months: row.months,
    deliverAt: row.deliverAt,
    deliveredAt: row.deliveredAt,
    noticedAt: row.noticedAt,
    noticeCount: row.noticeCount,
    recipientChanges: row.recipientChanges,
    remindedAt: row.remindedAt,
    passStartedAt: row.passStartedAt,
    passEndsAt: row.passEndsAt,
    passNoticedAt: row.passNoticedAt,
    passEndedAt: row.passEndedAt,
    reverseTrial: row.reverseTrial,
  }
}

/**
 * Whether the recipient may see and claim a paid gift: its notice went out,
 * or it was paid before gifts had delivery dates (no date, no stamp).
 */
export function isDelivered(row: Pick<Doc<'billingGifts'>, 'deliveredAt' | 'deliverAt'>): boolean {
  return row.deliveredAt !== undefined || row.deliverAt === undefined
}

/**
 * How long a gift stays `pending` before it is dropped. Its checkout ends
 * within a day, but a payment made in it (a bank debit) can take two weeks
 * to go through, and the gift is what says who it is for.
 */
const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** The most gifts one read returns: plenty for a person, and bounded. */
const READ_CAP = 100
const DAY_MS = 24 * 60 * 60 * 1000
/** A gift unclaimed this long after it was delivered gets its one reminder. */
export const REMINDER_AFTER_MS = 7 * DAY_MS
/** How long before a pass ends its workspace's managers are told. */
export const PASS_NOTICE_BEFORE_MS = 7 * DAY_MS

/** How long before a reverse trial ends its workspace is told: three days, of a trial a few weeks long. */
export const TRIAL_PASS_NOTICE_BEFORE_MS = 3 * DAY_MS
/** How many tasks one sweep hands the app: more are left for the next wake, which the app schedules. */
const SWEEP_BATCH = 50

/**
 * Record a gift when its purchaser's checkout starts (status `pending` until
 * the order is paid), dropping the purchaser's own abandoned ones on the way,
 * so pending rows never pile up.
 */
export const create = mutation({
  args: {
    recipientEmail: v.string(),
    purchaserUserId: v.string(),
    purchaserEntityId: v.optional(v.string()),
    purchaserName: v.optional(v.string()),
    pack: v.optional(v.string()),
    plan: v.optional(v.string()),
    months: v.optional(v.number()),
    deliverAt: v.optional(v.number()),
    productIds: v.array(v.string()),
    giftProductId: v.optional(v.string()),
    packCredits: v.optional(vPackCredits),
    message: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const abandoned = await ctx.db.query('billingGifts')
      .withIndex('purchaserUserId_createdAt', q => q.eq('purchaserUserId', args.purchaserUserId).lt('createdAt', Date.now() - PENDING_TTL_MS))
      .take(READ_CAP)
    for (const row of abandoned) {
      if (row.status === 'pending') await ctx.db.delete('billingGifts', row._id)
    }
    const id = await ctx.db.insert('billingGifts', {
      ...args,
      recipientEmail: args.recipientEmail.toLowerCase(),
      status: 'pending',
      createdAt: Date.now(),
    })
    return id as string
  },
})

/**
 * Mark a gift paid once the provider confirms its purchase order, with what
 * the order charged. Idempotent: only a pending gift is paid.
 */
export const markPaid = mutation({
  args: {
    giftId: v.id('billingGifts'),
    billingOrderId: v.optional(v.string()),
    amount: v.optional(v.number()),
    currency: v.optional(v.string()),
    /** The provider of an order kept in `billingOrders` (Stripe, Dodo, Creem), read here as it stands now. */
    provider: v.optional(vBillingProvider),
  },
  returns: v.null(),
  handler: async (ctx, { giftId, provider, ...paid }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status !== 'pending') return null
    const now = Date.now()
    // An order refunded since the outbox read it as paid: the gift ends here, in this transaction. A disputed one's waits for the dispute.
    const order = paid.billingOrderId === undefined || provider === undefined ? null : await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', paid.billingOrderId!)).first()
    if (order && order.status !== 'paid' && order.status !== 'disputed') {
      await ctx.db.patch('billingGifts', giftId, { status: 'refunded', refundedAt: now })
      return null
    }
    // The date the purchaser chose, else now: delivered by the paying webhook or the sweep, never by a read.
    await ctx.db.patch('billingGifts', giftId, { status: 'paid', paidAt: now, deliverAt: gift.deliverAt ?? now, ...paid })
    return null
  },
})

/**
 * Stamp the recipient-notification email as sent. The caller stamps only
 * after the send succeeded, so a failed send is retried on the next delivery
 * of `order.paid`, and skips the send once the stamp is there, so a replay
 * long after the email's own record is gone still emails nobody twice.
 * Returns whether this call set the stamp.
 */
export const markNotified = mutation({
  args: { giftId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { giftId }) => {
    const id = ctx.db.normalizeId('billingGifts', giftId)
    if (!id) return false
    const gift = await ctx.db.get('billingGifts', id)
    if (!gift || gift.notifiedAt !== undefined) return false
    await ctx.db.patch('billingGifts', gift._id, { notifiedAt: Date.now() })
    return true
  },
})

/** Whether a cancellation holds the gift: from before its refund until the refund's outcome is known, however long. No claim starts meanwhile. */
const canceling = (gift: Doc<'billingGifts'>): boolean => gift.cancelingUntil !== undefined

/** A paid gift nobody started to claim. */
async function unclaimedGift(ctx: QueryCtx, giftId: Id<'billingGifts'>): Promise<Doc<'billingGifts'> | null> {
  const gift = await ctx.db.get('billingGifts', giftId)
  return gift && gift.status === 'paid' && gift.claimingUserId === undefined ? gift : null
}

/** Whether a plan pass's claim holds the gift now, while it switches the workspace at the provider. */
const passClaiming = (gift: Doc<'billingGifts'>, now: number): boolean => gift.claimingUntil !== undefined && gift.claimingUntil > now

/** Who claims a gift: the claimant's verified address, lowercased, and the provider the app sells through. */
const vClaimant = { email: v.string(), provider: vBillingProvider }

/** Whether a paid gift is still the claimant's to receive: addressed to them (the purchaser may have changed it since), and its payment not disputed. */
async function claimable(ctx: QueryCtx, gift: Doc<'billingGifts'>, { email, provider }: { email: string, provider: Doc<'billingOrders'>['provider'] }): Promise<boolean> {
  if (gift.recipientEmail !== email) return false
  const { billingOrderId } = gift
  if (billingOrderId === undefined) return true
  const order = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', billingOrderId)).first()
  return order?.status !== 'disputed'
}

/**
 * Record the claim checkout the recipient opened: who, and for which
 * billing entity. A later claim of the same gift replaces it — the discount
 * is single-use, so only one claim order can ever be paid. Refused while
 * the purchaser's cancellation holds the gift, and as {@link claimable} says.
 */
export const startClaim = mutation({
  args: { giftId: v.id('billingGifts'), userId: v.string(), entityId: v.string(), ...vClaimant },
  returns: v.boolean(),
  handler: async (ctx, { giftId, userId, entityId, ...claimant }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status !== 'paid' || canceling(gift) || !await claimable(ctx, gift, claimant)) return false
    await ctx.db.patch('billingGifts', giftId, { claimingUserId: userId, claimingEntityId: entityId })
    return true
  },
})

/** Mark a gift claimed once its $0 claim order is paid. Idempotent. */
export const markClaimed = mutation({
  args: { giftId: v.id('billingGifts'), userId: v.string(), entityId: v.string(), claimOrderId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { giftId, userId, entityId, claimOrderId }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status !== 'paid') return null
    await ctx.db.patch('billingGifts', giftId, {
      status: 'claimed',
      claimedByUserId: userId,
      claimedEntityId: entityId,
      claimOrderId,
      claimedAt: Date.now(),
    })
    return null
  },
})

/**
 * End an unclaimed gift whose purchase was refunded. Returns whether this
 * call ended it: not one its recipient started to claim, which is left to
 * its claim.
 */
export const markRefunded = mutation({
  args: { giftId: v.id('billingGifts') },
  returns: v.boolean(),
  handler: async (ctx, { giftId }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status === 'claimed' || gift.status === 'refunded' || gift.claimingUserId !== undefined) return false
    await ctx.db.patch('billingGifts', giftId, { status: 'refunded', refundedAt: Date.now() })
    return true
  },
})

/**
 * Gifts addressed to an email (lowercased) that are its recipient's to see:
 * paid and claimed ones, or one `status` of them. Read through the status
 * index, newest first and bounded, so a pile of someone else's checkouts for
 * an address never reaches its recipient.
 */
export const listByEmail = query({
  args: { email: v.string(), status: v.optional(v.union(v.literal('paid'), v.literal('claimed'))) },
  returns: v.array(vGift),
  handler: async (ctx, { email, status }) => {
    const normalized = email.toLowerCase()
    const rows = []
    for (const each of status ? [status] : ['paid', 'claimed'] as const) {
      rows.push(...(await ctx.db
        .query('billingGifts')
        .withIndex('recipientEmail_status', q => q.eq('recipientEmail', normalized).eq('status', each))
        .order('desc')
        .take(READ_CAP))
        // A gift dated for later is not the recipient's to see yet.
        .filter(isDelivered))
    }
    return rows.map(toWire)
  },
})

/**
 * The gifts a purchaser bought, newest first and bounded: every state past
 * the open checkout (`paid` splits into scheduled and delivered by the
 * caller, from `deliveredAt`).
 */
export const listByPurchaser = query({
  args: { purchaserUserId: v.string() },
  returns: v.array(vGift),
  handler: async (ctx, { purchaserUserId }) => {
    const rows = await ctx.db.query('billingGifts').withIndex('purchaserUserId_createdAt', q => q.eq('purchaserUserId', purchaserUserId)).order('desc').take(READ_CAP)
    return rows.filter(row => row.status !== 'pending').map(toWire)
  },
})

/**
 * How many gifts an address was sent since a moment: paid, claimed or
 * refunded ones, those moved to it since included, plus the checkouts still
 * open since `pendingSince`. What the per-address cap counts, so nobody can flood one inbox. Pass
 * `excludeGiftId` to leave out the gift being paid for.
 */
export const countToAddress = query({
  args: { email: v.string(), since: v.number(), pendingSince: v.number(), excludeGiftId: v.optional(v.string()) },
  returns: v.number(),
  handler: async (ctx, { email, since, pendingSince, excludeGiftId }) => {
    let count = 0
    const rows = ctx.db.query('billingGifts').withIndex('recipientEmail_createdAt', q => q.eq('recipientEmail', email.toLowerCase()).gte('createdAt', since))
    for await (const row of rows) {
      if (row._id === excludeGiftId || row.reverseTrial || (row.status === 'pending' && row.createdAt < pendingSince)) continue
      count++
    }
    // An older gift the purchaser addressed to it since.
    for await (const row of ctx.db.query('billingGifts').withIndex('recipientEmail_status', q => q.eq('recipientEmail', email.toLowerCase()).eq('status', 'paid'))) {
      if (row._id !== excludeGiftId && row.createdAt < since && (row.addressedAt ?? 0) >= since) count++
    }
    return count
  },
})

/**
 * How many gifts a purchaser bought since a moment — paid, claimed or
 * refunded — plus the checkouts still open since `pendingSince` (a checkout
 * that may yet be paid counts against the cap, an abandoned one does not),
 * and when the oldest of them was created: what the per-purchaser cap counts.
 * Pass `excludeGiftId` to leave out the gift being paid for.
 */
export const countBought = query({
  args: { purchaserUserId: v.string(), since: v.number(), pendingSince: v.number(), excludeGiftId: v.optional(v.string()) },
  returns: v.object({ count: v.number(), oldest: v.union(v.number(), v.null()) }),
  handler: async (ctx, { purchaserUserId, since, pendingSince, excludeGiftId }) => {
    let count = 0
    let oldest: number | null = null
    const rows = ctx.db.query('billingGifts').withIndex('purchaserUserId_createdAt', q => q.eq('purchaserUserId', purchaserUserId).gte('createdAt', since))
    for await (const row of rows) {
      if (row._id === excludeGiftId || (row.status === 'pending' && row.createdAt < pendingSince)) continue
      count++
      oldest ??= row.createdAt
    }
    return { count, oldest }
  },
})

/**
 * A single gift by id, or `null`: for an id that is no gift's too, since
 * the id comes from a caller's arguments or an order's metadata, and a
 * malformed one refuses like a missing gift.
 */
export const get = query({
  args: { giftId: v.string() },
  returns: v.union(vGift, v.null()),
  handler: async (ctx, { giftId }) => {
    const id = ctx.db.normalizeId('billingGifts', giftId)
    const row = id ? await ctx.db.get('billingGifts', id) : null
    return row ? toWire(row) : null
  },
})

/**
 * The gift a paid purchase order bought, or `null`: how an adapter
 * provider's refund or dispute, which names only its order, finds it.
 */
export const getByOrder = query({
  args: { billingOrderId: v.string() },
  returns: v.union(vGift, v.null()),
  handler: async (ctx, { billingOrderId }) => {
    const row = await ctx.db.query('billingGifts').withIndex('billingOrderId', q => q.eq('billingOrderId', billingOrderId)).first()
    return row ? toWire(row) : null
  },
})

/**
 * The personal workspace of a user, the billing entity a gift is bought from
 * and claimed into by default: the workspace the sign-in hook made for them
 * (its slug starts `personal-<their id>`) that they still own, with no other
 * member. `null` when they have none, unless `orOwned` takes one they own
 * with others in it: the one made for them first, else the oldest. A
 * referral reward lands there, since it is theirs to give.
 */
export const personalEntity = query({
  args: { userId: v.string(), orOwned: v.optional(v.boolean()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { userId, orOwned }) => {
    const prefix = `personal-${userId.toLowerCase()}`
    const owned: Array<{ id: string, own: boolean }> = []
    for await (const member of ctx.db.query('member').withIndex('userId', q => q.eq('userId', userId))) {
      if (!member.role.split(',').some(role => role.trim() === 'owner')) continue
      const id = ctx.db.normalizeId('organization', member.organizationId)
      const workspace = id ? await ctx.db.get('organization', id) : null
      if (!workspace) continue
      const own = workspace.slug.startsWith(prefix)
      owned.push({ id: member.organizationId, own })
      if (!own) continue
      // Personal only while its owner is its one member: one others joined is shared.
      const members = await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', member.organizationId)).take(2)
      if (members.length === 1) return member.organizationId
    }
    return orOwned ? (owned.find(each => each.own) ?? owned[0])?.id ?? null : null
  },
})

// ── Delivery, notices and the purchaser's changes ───────────────────────

/** Stamp a paid gift delivered: the recipient may see and claim it from now on. Returns whether this call stamped it. */
export const markDelivered = mutation({
  args: { giftId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { giftId }) => {
    const id = ctx.db.normalizeId('billingGifts', giftId)
    const gift = id ? await ctx.db.get('billingGifts', id) : null
    if (!gift || gift.status !== 'paid' || gift.deliveredAt !== undefined) return false
    await ctx.db.patch('billingGifts', gift._id, { deliveredAt: Date.now() })
    return true
  },
})

/**
 * Count a notice that went out (the first, a reminder or a resend): when,
 * how many, and for a reminder that the one reminder is spent.
 */
export const noteNotice = mutation({
  args: { giftId: v.string(), reminder: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { giftId, reminder }) => {
    const id = ctx.db.normalizeId('billingGifts', giftId)
    const gift = id ? await ctx.db.get('billingGifts', id) : null
    if (!gift) return null
    const now = Date.now()
    await ctx.db.patch('billingGifts', gift._id, { noticedAt: now, noticeCount: (gift.noticeCount ?? 0) + 1, ...(reminder ? { remindedAt: now } : {}) })
    return null
  },
})

/**
 * Address an unclaimed gift to someone else: the old address can no longer
 * claim it, the new one gets a notice and a reminder of its own, under keys
 * of their own. How many went out and when stays the gift's, whoever got
 * them. Refused once a claim started, while the purchaser's cancellation
 * holds it, and once its changes or its notices are used up. Returns whether
 * it changed.
 */
export const setRecipient = mutation({
  args: { giftId: v.id('billingGifts'), recipientEmail: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { giftId, recipientEmail }) => {
    const gift = await unclaimedGift(ctx, giftId)
    if (!gift || canceling(gift)) return false
    const changes = gift.recipientChanges ?? 0
    if (changes >= RECIPIENT_CHANGES || (gift.noticeCount ?? 0) >= NOTICE_LIMIT) return false
    await ctx.db.patch('billingGifts', giftId, {
      recipientEmail: recipientEmail.toLowerCase(),
      addressedAt: Date.now(),
      notifiedAt: undefined,
      remindedAt: undefined,
      recipientChanges: changes + 1,
    })
    return true
  },
})

/**
 * Hold a gift for its purchaser's cancellation, before any money moves:
 * refused (`false`) once its recipient started a claim, or until `until`
 * while another cancellation runs. The hold outlasts `until`: only its
 * outcome lets the gift go, so a claim never starts on one whose refund may
 * have gone through.
 */
export const beginCancel = mutation({
  args: { giftId: v.id('billingGifts'), until: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { giftId, until }) => {
    const gift = await unclaimedGift(ctx, giftId)
    if (!gift || (gift.cancelingUntil ?? 0) > Date.now()) return false
    await ctx.db.patch('billingGifts', giftId, { cancelingUntil: until })
    return true
  },
})

/** A mutation that ends one cancellation, the one that took the hold with `until`, by what `change` says of the hold. */
function endCancellation(change: (now: number) => Partial<Doc<'billingGifts'>>) {
  return mutation({
    args: { giftId: v.id('billingGifts'), until: v.number() },
    returns: v.null(),
    handler: async (ctx, { giftId, until }) => {
      const gift = await ctx.db.get('billingGifts', giftId)
      if (gift?.cancelingUntil === until) await ctx.db.patch('billingGifts', giftId, change(Date.now()))
      return null
    },
  })
}

/**
 * End a cancellation whose refund may have gone through: the gift stays
 * held, and its purchaser may cancel again at once.
 */
export const pauseCancel = endCancellation(now => ({ cancelingUntil: now }))

/**
 * Let go of a cancellation whose refund the provider refused at once: the
 * gift is claimable again, and the next cancellation is a new refund
 * attempt (`refundFailedAt`), as the provider answers a key it refused
 * with the same refusal.
 */
export const refuseCancel = endCancellation(now => ({ cancelingUntil: undefined, refundFailedAt: now }))

/** Move the delivery date of a gift not delivered yet. Returns whether it moved. */
export const setDeliverAt = mutation({
  args: { giftId: v.id('billingGifts'), deliverAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { giftId, deliverAt }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status !== 'paid' || isDelivered(gift)) return false
    await ctx.db.patch('billingGifts', giftId, { deliverAt })
    return true
  },
})

// ── Plan passes ─────────────────────────────────────────────────────────

/**
 * The pass a workspace holds at `now`: not ended by the sweep, and before
 * its end date. One past its end date is over whether or not the sweep has
 * recorded it yet, so it holds no later pass back. A claimed pack has no
 * end date, so it is never one.
 */
async function runningPass(ctx: QueryCtx, entityId: string, now: number): Promise<Doc<'billingGifts'> | null> {
  return await ctx.db.query('billingGifts').withIndex('claimedEntityId_passEndedAt_passEndsAt', q => q.eq('claimedEntityId', entityId).eq('passEndedAt', undefined).gt('passEndsAt', now)).first()
}

/** Whether a workspace holds a pass, or a plan pass's claim into it is on its way: it takes one at a time. */
async function passHeld(ctx: QueryCtx, entityId: string, now: number, giftId?: string): Promise<boolean> {
  if (await runningPass(ctx, entityId, now)) return true
  const claiming = await ctx.db.query('billingGifts').withIndex('claimingEntityId_claimingUntil', q => q.eq('claimingEntityId', entityId).gt('claimingUntil', now)).take(2)
  return claiming.some(row => row._id !== giftId)
}

/** What a running pass keeps from its start: who holds it, where, and when it ends. The plan is the backend's own record: no subscription carries it. */
function passStart({ userId, entityId, endsAt }: { userId: string, entityId: string, endsAt: number }, now: number) {
  return { claimedAt: now, claimedByUserId: userId, claimedEntityId: entityId, passStartedAt: now, passEndsAt: endsAt }
}

const vLegacyPass = v.object({ giftId: v.id('billingGifts'), subscriptionId: v.string(), startedAt: v.number(), months: v.optional(v.number()), endsAt: v.optional(v.number()) })

/**
 * The plan passes of an entity that 0.6 held on a Polar subscription and
 * that are not the backend's own yet: what `billing resync` adopts.
 */
export const legacyPasses = query({
  args: { entityId: v.string() },
  returns: v.array(vLegacyPass),
  handler: async (ctx, { entityId }) => {
    const rows = await ctx.db.query('billingGifts').withIndex('claimedEntityId_passEndedAt', q => q.eq('claimedEntityId', entityId).eq('passEndedAt', undefined)).take(READ_CAP)
    return rows.flatMap(row => row.passSubscriptionId === undefined
      ? []
      : [{ giftId: row._id, subscriptionId: row.passSubscriptionId, startedAt: row.passStartedAt ?? row.claimedAt ?? row.createdAt, ...(row.months !== undefined ? { months: row.months } : {}), ...(row.passEndsAt !== undefined ? { endsAt: row.passEndsAt } : {}) }])
  },
})

/**
 * Make a 0.6 pass the backend's own: from its start to `endsAt`, held by
 * no subscription, ended by the sweep on its day as any pass is. `false`
 * for one adopted already or ended.
 */
export const adoptLegacyPass = mutation({
  args: { giftId: v.id('billingGifts'), startedAt: v.number(), endsAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { giftId, startedAt, endsAt }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift?.passSubscriptionId || gift.passEndedAt !== undefined) return false
    await ctx.db.patch('billingGifts', giftId, { passStartedAt: startedAt, passEndsAt: endsAt, passSubscriptionId: undefined, passReturnFrom: undefined, passReturnScheduledAt: undefined })
    return true
  },
})

/**
 * Hold a plan pass for one claim into a workspace until `until`, before it
 * starts: `reserved`; `busy` while another claim, the purchaser's
 * cancellation or a dispute of its payment holds it, or when it is
 * addressed to someone else now; `taken` when the workspace holds a
 * pass or another one is being claimed into it; `closed` for a gift that
 * is no longer paid and unclaimed.
 */
export const reservePass = mutation({
  args: { giftId: v.id('billingGifts'), userId: v.string(), entityId: v.string(), until: v.number(), ...vClaimant },
  returns: v.union(v.literal('reserved'), v.literal('busy'), v.literal('taken'), v.literal('closed')),
  handler: async (ctx, { giftId, userId, entityId, until, ...claimant }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    const now = Date.now()
    if (!gift || gift.status !== 'paid' || gift.plan === undefined) return 'closed'
    if (passClaiming(gift, now) || canceling(gift) || !await claimable(ctx, gift, claimant)) return 'busy'
    if (await passHeld(ctx, entityId, now, giftId)) return 'taken'
    await ctx.db.patch('billingGifts', giftId, { claimingUserId: userId, claimingEntityId: entityId, claimingUntil: until })
    return 'reserved'
  },
})

/**
 * Let go of a plan pass's claim that did not finish: the gift is its
 * recipient's to claim again. Only the claim the hold is still for lets go
 * (its holder and its `until`, as `reservePass` recorded them): one whose
 * hold lapsed, and that another claim took since, leaves that one's hold.
 */
export const releasePass = mutation({
  args: { giftId: v.id('billingGifts'), userId: v.string(), entityId: v.string(), until: v.number() },
  returns: v.null(),
  handler: async (ctx, { giftId, userId, entityId, until }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (gift?.status === 'paid' && gift.claimingUserId === userId && gift.claimingEntityId === entityId && gift.claimingUntil === until) {
      await ctx.db.patch('billingGifts', giftId, { claimingUserId: undefined, claimingEntityId: undefined, claimingUntil: undefined })
    }
    return null
  },
})

/**
 * Claim a plan pass: the recipient's workspace holds the plan from
 * `startedAt` until `endsAt`, both from the caller's one reading of the
 * clock, so the pass lasts exactly its months. Only the claim that holds the gift records it: its holder and
 * its `until`, as `reservePass` recorded them, so a claim whose hold
 * lapsed and that a retry took since records nothing. Returns whether this
 * call claimed it.
 */
export const startPass = mutation({
  args: { giftId: v.id('billingGifts'), userId: v.string(), entityId: v.string(), until: v.number(), startedAt: v.number(), endsAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { giftId, until, startedAt, ...start }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.status !== 'paid' || gift.plan === undefined || gift.claimingUserId !== start.userId || gift.claimingEntityId !== start.entityId || gift.claimingUntil !== until) return false
    await ctx.db.patch('billingGifts', giftId, { status: 'claimed', claimingUntil: undefined, ...passStart(start, startedAt) })
    return true
  },
})

/**
 * Start a reverse trial: a new workspace holds a plan until `endsAt`,
 * recorded as a pass nobody bought, so the gift sweep follows it like a
 * gifted one. Refused (`false`) when the address already started one,
 * with plus tags and dots taken out (`address`), or the workspace holds a
 * pass.
 */
export const startTrialPass = mutation({
  args: { address: v.string(), userId: v.string(), entityId: v.string(), plan: v.string(), productId: v.string(), endsAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { address, plan, productId, ...start }) => {
    const before = await ctx.db.query('billingGifts').withIndex('recipientEmail_status', q => q.eq('recipientEmail', address).eq('status', 'trial')).first()
    if (before) return false
    const now = Date.now()
    if (await passHeld(ctx, start.entityId, now)) return false
    await ctx.db.insert('billingGifts', { recipientEmail: address, purchaserUserId: '', productIds: [productId], status: 'trial', plan, createdAt: now, ...passStart(start, now), reverseTrial: true })
    return true
  },
})

/**
 * Start a referral reward's pass: a referrer on the free plan got free
 * months of a plan, recorded as a pass nobody bought so the gift sweep
 * follows it like a gifted one. Answers `false` when this referral's reward
 * was recorded already, or the workspace holds a pass.
 */
export const startRewardPass = mutation({
  args: { rewardId: v.string(), userId: v.string(), entityId: v.string(), plan: v.string(), months: v.number(), productId: v.string(), endsAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { rewardId, plan, months, productId, ...start }) => {
    if (await ctx.db.query('billingGifts').withIndex('rewardId', q => q.eq('rewardId', rewardId)).first()) return false
    const now = Date.now()
    if (await passHeld(ctx, start.entityId, now)) return false
    await ctx.db.insert('billingGifts', { recipientEmail: '', purchaserUserId: '', productIds: [productId], status: 'reward', plan, months, createdAt: now, ...passStart(start, now), rewardId })
    return true
  },
})

/** Whether an address (plus tags and dots taken out) already started a reverse trial. */
export const trialPassTaken = query({
  args: { address: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { address }) => Boolean(await ctx.db.query('billingGifts').withIndex('recipientEmail_status', q => q.eq('recipientEmail', address).eq('status', 'trial')).first()),
})

/**
 * Record what the sweep did for a pass: the ending notice sent, or the pass
 * over (also when the workspace kept the plan by paying for it: the end
 * date returns it nowhere). Returns whether this call took the step, so a
 * step two runs race to take is taken, and recorded, once.
 */
export const notePass = mutation({
  args: { giftId: v.id('billingGifts'), step: v.union(v.literal('noticed'), v.literal('ended')) },
  returns: v.boolean(),
  handler: async (ctx, { giftId, step }) => {
    const gift = await ctx.db.get('billingGifts', giftId)
    if (!gift || gift.passEndsAt === undefined) return false
    const now = Date.now()
    if (step === 'noticed' && gift.passNoticedAt === undefined) await ctx.db.patch('billingGifts', giftId, { passNoticedAt: now })
    else if (step === 'ended' && gift.passEndedAt === undefined) await ctx.db.patch('billingGifts', giftId, { passEndedAt: now })
    else return false
    return true
  },
})

/**
 * The pass a workspace holds now, if any: its plan, when it began and ends,
 * and the referral it rewards when it is one's. One past its end date is
 * over, whether or not the sweep has ended it yet.
 */
export const activePass = query({
  args: { entityId: v.string() },
  returns: v.union(v.object({ id: v.string(), plan: v.string(), months: v.optional(v.number()), startedAt: v.number(), endsAt: v.number(), trial: v.optional(v.literal(true)), rewardId: v.optional(v.string()) }), v.null()),
  handler: async (ctx, { entityId }) => {
    const gift = await runningPass(ctx, entityId, Date.now())
    if (gift?.plan === undefined || gift.passEndsAt === undefined || gift.passStartedAt === undefined) return null
    return { id: gift._id as string, plan: gift.plan, months: gift.months, startedAt: gift.passStartedAt, endsAt: gift.passEndsAt, ...(gift.reverseTrial ? { trial: true as const } : {}), ...(gift.rewardId ? { rewardId: gift.rewardId } : {}) }
  },
})

// ── The sweep ───────────────────────────────────────────────────────────

/** One thing the sweep found to do, for the app to carry out. */
const vTask = v.object({
  kind: v.union(v.literal('deliver'), v.literal('remind'), v.literal('end_pass'), v.literal('pass_notice')),
  giftId: v.string(),
})

type Task = { kind: 'deliver' | 'remind' | 'end_pass' | 'pass_notice', giftId: string }

/** The ids of the paid gifts whose delivery is due: not delivered, dated for now or earlier. A gift paid before delivery dates (no date) counts. */
async function dueDeliveries(ctx: QueryCtx, now: number, limit: number): Promise<string[]> {
  const rows = await ctx.db.query('billingGifts').withIndex('status_deliveredAt_deliverAt', q => q.eq('status', 'paid').eq('deliveredAt', undefined).lte('deliverAt', now)).take(limit)
  return rows.map(row => row._id)
}

/** The ids of the delivered gifts still unclaimed a week later, that were never reminded. */
async function dueReminders(ctx: QueryCtx, now: number, limit: number): Promise<string[]> {
  const rows = await ctx.db.query('billingGifts').withIndex('status_remindedAt_deliveredAt', q => q.eq('status', 'paid').eq('remindedAt', undefined).gt('deliveredAt', 0).lte('deliveredAt', now - REMINDER_AFTER_MS)).take(limit)
  return rows.map(row => row._id)
}

/** The ids of the running passes whose end date came. */
async function dueEnds(ctx: QueryCtx, now: number, limit: number): Promise<string[]> {
  const rows = await ctx.db.query('billingGifts').withIndex('passEndedAt_passEndsAt', q => q.eq('passEndedAt', undefined).gt('passEndsAt', 0).lte('passEndsAt', now)).take(limit)
  return rows.map(row => row._id)
}

/** The ids of the running passes whose workspace is to be told they end: a week before, three days for a reverse trial. */
async function dueNotices(ctx: QueryCtx, now: number, limit: number): Promise<string[]> {
  const read = (trial: true | undefined, before: number) => ctx.db.query('billingGifts')
    .withIndex('passEndedAt_passNoticedAt_reverseTrial_passEndsAt', q => q.eq('passEndedAt', undefined).eq('passNoticedAt', undefined).eq('reverseTrial', trial).gt('passEndsAt', now).lte('passEndsAt', now + before))
    .take(limit)
  return [...await read(undefined, PASS_NOTICE_BEFORE_MS), ...await read(true, TRIAL_PASS_NOTICE_BEFORE_MS)].map(row => row._id)
}

/**
 * What is due at `now`, bounded: each kind of step read from its own index
 * range, oldest first, and taken in turns, so steps of one kind that keep
 * failing never hold up the others.
 */
async function dueTasks(ctx: QueryCtx, now: number, limit: number): Promise<Task[]> {
  const kinds: Array<[Task['kind'], string[]]> = [
    ['end_pass', await dueEnds(ctx, now, limit)],
    ['pass_notice', await dueNotices(ctx, now, limit)],
    ['deliver', await dueDeliveries(ctx, now, limit)],
    ['remind', await dueReminders(ctx, now, limit)],
  ]
  const tasks: Task[] = []
  for (let turn = 0; tasks.length < limit && kinds.some(([, ids]) => turn < ids.length); turn++) {
    for (const [kind, ids] of kinds) {
      if (turn < ids.length && tasks.length < limit) tasks.push({ kind, giftId: ids[turn]! })
    }
  }
  return tasks
}

/** The tasks the sweep hands the app when it wakes it, and whether more wait. */
export const due = query({
  args: { now: v.number(), limit: v.optional(v.number()) },
  returns: v.object({ tasks: v.array(vTask), more: v.boolean() }),
  handler: async (ctx, { now, limit }) => {
    const cap = Math.min(limit ?? SWEEP_BATCH, SWEEP_BATCH)
    const tasks = await dueTasks(ctx, now, cap + 1)
    return { tasks: tasks.slice(0, cap), more: tasks.length > cap }
  },
})

/** Keep the handle the component's sweep wakes the app by. Idempotent. */
export const registerSweep = mutation({
  args: { wake: v.string() },
  returns: v.null(),
  handler: async (ctx, { wake }) => {
    await keepWake(ctx, 'billingGiftSweep', wake)
    return null
  },
})

/**
 * The component's own sweep (crons.ts): wake the app when a delivery, a
 * reminder or a pass step is due. It reads and returns otherwise, and does
 * nothing in an app that never sold a gift.
 */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const row = await ctx.db.query('billingGiftSweep').first()
    if (!row) return null
    if ((await dueTasks(ctx, Date.now(), 1)).length > 0) await ctx.scheduler.runAfter(0, row.wake as FunctionHandle<'action', { op: 'sweep' }>, { op: 'sweep' })
    return null
  },
})
