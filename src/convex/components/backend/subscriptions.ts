import type { WithoutSystemFields } from 'convex/server'
import { type Infer, v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { internal } from './_generated/api.js'
import { internalMutation, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { needsAttention } from './alerts.js'
import { lapseSubscriptionIn, type PackCredits, packCreditsOf, planCreditsOf, takeUnusedPack } from './ledger.js'
import { ownsOfOrder, withdrawOwnedPacks } from './packs.js'
import { vBillingProvider, vRenewalConsent, vSaveOfferTerms } from './schema.js'

// The billing lifecycle's own records: the cancel flow's save
// offers, the renewal consent proof, what was sent once (an annual reminder,
// an abandoned checkout's hand-off) and the withdrawals. The app's
// the billing domain decides; these only keep what it decided, each write
// checked and taken once.

const DAY_MS = 24 * 60 * 60 * 1000

/** How many days after a withdrawal its refund is due (Directive 2011/83/EU, Art. 13(1)). */
const REFUND_DAYS = 14

/** How long an offer stays open after the cancel flow made it: the flow is one sitting. */
export const SAVE_OFFER_OPEN_MS = 60 * 60 * 1000

/** A confirmed consent proof, as an administrator reads it. */
const vConsentProof = vRenewalConsent.omit('checkoutId', 'entityId', 'createdAt', 'consentedAt', 'keepUntil').extend({ consentedAt: v.number() })

const vOfferRow = v.object({
  id: v.string(),
  entityId: v.string(),
  subscriptionId: v.string(),
  reason: v.string(),
  offer: vSaveOfferTerms,
  madeAt: v.number(),
  acceptedAt: v.optional(v.number()),
})

/**
 * Keep an offer the cancel flow makes; answers its id, the one the browser
 * names it by, or `null` when the entity was made one since `since`: the
 * one-in-12-months rule is kept where the offer is, so two cancellations at
 * once get one offer.
 */
export const recordOffer = mutation({
  args: { entityId: v.string(), subscriptionId: v.string(), reason: v.string(), offer: vSaveOfferTerms, since: v.number() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { since, ...args }) => {
    if (await ctx.db.query('billingSaveOffers').withIndex('entityId_madeAt', q => q.eq('entityId', args.entityId).gte('madeAt', since)).first()) return null
    return await ctx.db.insert('billingSaveOffers', { ...args, madeAt: Date.now() }) as string
  },
})

/** When the entity was last made an offer since `since`, or `null`: the one-in-12-months rule reads it. */
export const lastOffer = query({
  args: { entityId: v.string(), since: v.number() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { entityId, since }) => {
    const row = await ctx.db.query('billingSaveOffers').withIndex('entityId_madeAt', q => q.eq('entityId', entityId).gte('madeAt', since)).order('desc').first()
    return row?.madeAt ?? null
  },
})

/** The most offers {@link offerCounts} reads: a cancel flow makes one per entity a year, so a window rarely holds this many. */
const OFFER_COUNT_LIMIT = 10_000

/**
 * How many save offers the cancel flow made in `[since, until)`, and how
 * many of those were accepted: the Revenue view's count beside the billing
 * provider's cancellations per reason. A bounded read through `madeAt`;
 * `truncated` when the window held more than {@link OFFER_COUNT_LIMIT}.
 */
export const offerCounts = query({
  args: { since: v.number(), until: v.number() },
  returns: v.object({ made: v.number(), accepted: v.number(), truncated: v.boolean() }),
  handler: async (ctx, { since, until }) => {
    const rows = await ctx.db.query('billingSaveOffers').withIndex('madeAt', q => q.gte('madeAt', since).lt('madeAt', until)).take(OFFER_COUNT_LIMIT + 1)
    const counted = rows.slice(0, OFFER_COUNT_LIMIT)
    return { made: counted.length, accepted: counted.filter(row => row.acceptedAt !== undefined).length, truncated: rows.length > OFFER_COUNT_LIMIT }
  },
})

/**
 * Take an offer for acceptance, once: the entity's own, made for this
 * subscription when the subscription is named, still open, and not taken
 * before. Answers the offer, or `null` when it is none of these.
 */
export const takeOffer = mutation({
  args: { offerId: v.string(), entityId: v.string() },
  returns: v.union(vOfferRow, v.null()),
  handler: async (ctx, { offerId, entityId }) => {
    const id = ctx.db.normalizeId('billingSaveOffers', offerId)
    const row = id ? await ctx.db.get('billingSaveOffers', id) : null
    const now = Date.now()
    if (!row || row.entityId !== entityId || row.acceptedAt !== undefined || now - row.madeAt > SAVE_OFFER_OPEN_MS) return null
    await ctx.db.patch('billingSaveOffers', row._id, { acceptedAt: now })
    const { _id, _creationTime, ...rest } = row
    return { ...rest, id: _id as string, acceptedAt: now }
  },
})

/** Give an offer back when applying it failed at the provider, so the customer may try again. */
export const releaseOffer = mutation({
  args: { offerId: v.string() },
  returns: v.null(),
  handler: async (ctx, { offerId }) => {
    const id = ctx.db.normalizeId('billingSaveOffers', offerId)
    if (id) await ctx.db.patch('billingSaveOffers', id, { acceptedAt: undefined })
    return null
  },
})

/** The renewal consent a checkout showed, kept as it is made and confirmed when its subscription arrives. */
export const recordConsent = mutation({
  args: vRenewalConsent.omit('createdAt', 'subscriptionId', 'consentedAt', 'keepUntil'),
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.query('billingRenewalConsents').withIndex('checkoutId', q => q.eq('checkoutId', args.checkoutId)).first()
    if (!existing) await ctx.db.insert('billingRenewalConsents', { ...args, createdAt: Date.now() })
    return null
  },
})

/** {@link confirmConsent}, inside a caller's own transaction: the billing pipeline's, for a provider whose charge names no checkout. */
export async function confirmConsentIn(ctx: MutationCtx, { checkoutId, subscriptionId, at, provider }: { checkoutId: string, subscriptionId: string, at: number, provider?: Infer<typeof vBillingProvider> }): Promise<boolean> {
  const row = await ctx.db.query('billingRenewalConsents').withIndex('checkoutId', q => q.eq('checkoutId', checkoutId)).first()
  if (!row || row.consentedAt !== undefined) return false
  const subscription = provider ? await ctx.db.query('billingSubscriptions').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', subscriptionId)).unique() : null
  const charged = subscription?.amount != null && subscription.currency ? { amount: subscription.amount, currency: subscription.currency } : {}
  await ctx.db.patch('billingRenewalConsents', row._id, { subscriptionId, consentedAt: at, ...charged })
  return true
}

/**
 * The subscription a checkout started arrived: its consent proof is
 * confirmed, with the time it was given, and with what each renewal
 * charges as the provider holds the subscription, where the records keep
 * it (a pipeline provider's, named by `provider`): a code or a trial on
 * the checkout leaves the catalog's price, which was kept as it opened,
 * wrong. Answers whether one was.
 */
export const confirmConsent = mutation({
  args: { checkoutId: v.string(), subscriptionId: v.string(), at: v.number(), provider: v.optional(vBillingProvider) },
  returns: v.boolean(),
  handler: confirmConsentIn,
})

/**
 * When a subscription's plan was last bought through a renewing checkout:
 * its newest confirmed consent proof, or `null`. An upgrade from the free
 * plan keeps the free plan's subscription and its start, so this is the
 * purchase the withdrawal period runs from.
 */
export const purchasedAt = query({
  args: { subscriptionId: v.string() },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { subscriptionId }) => (await latestConsent(ctx, subscriptionId))?.consentedAt ?? null,
})

/** A subscription's newest confirmed consent proof: what its buyer agreed to last. */
const latestConsent = (ctx: { db: QueryCtx['db'] }, subscriptionId: string): Promise<Doc<'billingRenewalConsents'> | null> =>
  ctx.db.query('billingRenewalConsents').withIndex('subscriptionId_consentedAt', q => q.eq('subscriptionId', subscriptionId).gt('consentedAt', 0)).order('desc').first()

/** A billing entity's confirmed consent proofs, newest first: what an administrator shows a regulator. */
export const consents = query({
  args: { entityId: v.string() },
  returns: v.array(vConsentProof),
  handler: async (ctx, { entityId }) => {
    const rows = await ctx.db.query('billingRenewalConsents').withIndex('entityId', q => q.eq('entityId', entityId)).order('desc').take(100)
    return rows.flatMap(({ subscriptionId, productId, amount, currency, interval, intervalCount, termsVersion, startConsent, userId, consentedAt }) =>
      consentedAt === undefined ? [] : [{ subscriptionId, productId, amount, currency, interval, intervalCount, termsVersion, startConsent, userId, consentedAt }])
  },
})

/** The mark of a step under `key`, when it is still fresh: set less than `every` milliseconds before `now`, or ever without `every`. */
const freshMark = (row: Doc<'billingLifecycleMarks'> | null, now: number, every?: number): boolean => row !== null && (every === undefined || now - row.at < every)

/** Whether {@link markOnce} would answer `false`: the step was done within the window. What a step that marks itself after its work reads first. */
export const isMarked = query({
  args: { key: v.string(), every: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, { key, every }) => freshMark(await ctx.db.query('billingLifecycleMarks').withIndex('key', q => q.eq('key', key)).first(), Date.now(), every),
})

/**
 * Mark a step of the lifecycle done, once per `every` milliseconds: answers
 * `true` when it was not done within that window (and marks it now), `false`
 * when it was. Without `every`, once for good.
 */
export const markOnce = mutation({
  args: { key: v.string(), every: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, { key, every }) => {
    const now = Date.now()
    const row = await ctx.db.query('billingLifecycleMarks').withIndex('key', q => q.eq('key', key)).first()
    if (freshMark(row, now, every)) return false
    if (row) await ctx.db.patch('billingLifecycleMarks', row._id, { at: now })
    else await ctx.db.insert('billingLifecycleMarks', { key, at: now })
    return true
  },
})

/** Record a withdrawal, once per subscription. Answers whether this call recorded it. */
export const recordWithdrawal = mutation({
  args: { entityId: v.string(), subscriptionId: v.string(), userId: v.string(), productId: v.string(), at: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const existing = await ctx.db.query('billingWithdrawals').withIndex('subscriptionId', q => q.eq('subscriptionId', args.subscriptionId)).first()
    if (existing) return false
    await keepWithdrawal(ctx, args)
    return true
  },
})

/** Take back the withdrawal of a subscription the provider refused to end. */
export const dropWithdrawal = mutation({
  args: { subscriptionId: v.string() },
  returns: v.null(),
  handler: async (ctx, { subscriptionId }) => {
    const row = await ctx.db.query('billingWithdrawals').withIndex('subscriptionId', q => q.eq('subscriptionId', subscriptionId)).first()
    if (row) await ctx.db.delete('billingWithdrawals', row._id)
    return null
  },
})

/** The withdrawal of a subscription, if one was made: when. */
export const withdrawalOf = query({
  args: { subscriptionId: v.string() },
  returns: v.union(v.object({ at: v.number(), userId: v.string() }), v.null()),
  handler: async (ctx, { subscriptionId }) => {
    const row = await ctx.db.query('billingWithdrawals').withIndex('subscriptionId', q => q.eq('subscriptionId', subscriptionId)).first()
    return row ? { at: row.at, userId: row.userId } : null
  },
})

/**
 * What a withdrawal owes: `due` in all, in the currency's smallest unit,
 * tax included (`null` where the records can't say), and the orders the
 * package refunds it from. No orders: an administrator decides.
 */
const vOwed = v.object({
  due: v.union(v.number(), v.null()),
  currency: v.string(),
  orders: v.array(v.object({ orderId: v.string(), amount: v.number(), whole: v.boolean() })),
})

/** An amount spread over the orders it was paid by, the newest first, never more than an order still holds; `whole` says all of it goes back. */
function spread(amount: number, orders: Array<Doc<'billingOrders'>>): Infer<typeof vOwed>['orders'] {
  let left = amount
  return [...orders].sort((a, b) => b.paidAt - a.paidAt).flatMap(({ orderId, ...order }) => {
    const held = order.amount - order.refundedAmount
    const part = Math.min(left, held)
    left -= part
    return part > 0 ? [{ orderId, amount: part, whole: part === held }] : []
  })
}

/**
 * What of an order's amount paid for the time still to come at `at`: of its
 * own period, or of the subscription's where the provider names none,
 * counted from the payment. `null` where neither has an end.
 */
function paidAhead(order: Doc<'billingOrders'>, period: { start: number, end: number | null }, at: number): number | null {
  const { start, end } = order.periodStart !== null && order.periodEnd !== null && order.periodEnd > order.periodStart ? { start: order.periodStart, end: order.periodEnd } : period
  const from = Math.max(start, order.paidAt)
  return end === null || end <= from ? null : order.amount * Math.min(end - from, Math.max(0, end - at)) / (end - from)
}

/**
 * What a buyer who agreed to pay for what they use gets back for a plan,
 * rounded up to them: the share of the credits they did not use, or, for a
 * plan without credits, of the time it had left to run, as the Court of
 * Justice counts it (C-641/19). `null` where neither can be told.
 */
function unusedOf(orders: Array<Doc<'billingOrders'>>, credits: { total: number, used: number }, period: { start: number, end: number | null }, at: number): number | null {
  if (credits.total > 0) return Math.ceil(orders.reduce((total, order) => total + order.amount, 0) * (credits.total - credits.used) / credits.total)
  const ahead = orders.map(order => paidAhead(order, period, at))
  return ahead.includes(null) ? null : Math.ceil(ahead.reduce<number>((total, amount) => total + amount!, 0))
}

/**
 * Settle the withdrawal from a plan once its subscription ended: what is
 * left of its credits leaves the balance, those that roll over too, and the
 * withdrawal keeps what it owes of what was paid since `since`, the
 * purchase, less what was refunded of it already. A buyer who asked at
 * checkout for the plan to start at once pays for what they used
 * ({@link unusedOf}); one who didn't gets everything (Directive 2011/83/EU,
 * Art. 14(3) and (4)). An administrator sends that one where credits were
 * used, so nobody takes them for free by withdrawing again and again. A
 * `trial` owes nothing. `null` where no payment is known.
 */
export const settleWithdrawal = mutation({
  args: { provider: vBillingProvider, subscriptionId: v.string(), since: v.number(), period: v.object({ start: v.number(), end: v.union(v.number(), v.null()) }), currency: v.string(), trial: v.boolean() },
  returns: v.union(v.null(), vOwed),
  handler: async (ctx, { provider, subscriptionId, since, period, trial, ...args }) => {
    const row = await ctx.db.query('billingWithdrawals').withIndex('subscriptionId', q => q.eq('subscriptionId', subscriptionId)).first()
    if (!row) return null
    await lapseSubscriptionIn(ctx, provider, row.entityId, subscriptionId)
    // A day early: the purchase and its order are dated by two clocks.
    const orders = (await planOrders(ctx, provider, subscriptionId)).filter(order => order.amount > 0 && order.paidAt >= since - DAY_MS)
    if (orders.length === 0 && !trial) return null
    const currency = orders[0]?.currency ?? args.currency
    const refunded = orders.reduce((total, order) => total + order.refundedAmount, 0)
    const credits = await planCreditsOf(ctx, subscriptionId, new Set(orders.map(order => order.orderId)))
    const asked = (await latestConsent(ctx, subscriptionId))?.startConsent !== undefined
    const owed = asked ? unusedOf(orders, credits, period, row.at) : orders.reduce((total, order) => total + order.amount, 0)
    const due = owed === null ? null : Math.max(0, owed - refunded)
    await ctx.db.patch('billingWithdrawals', row._id, { refund: { provider, due, currency, before: await refundedOf(ctx, provider, subscriptionId) } })
    return { due, currency, orders: due !== null && (asked || credits.used === 0) ? spread(due, orders) : [] }
  },
})

/** Every order of a subscription, as the records keep them. */
const planOrders = async (ctx: { db: QueryCtx['db'] }, provider: Infer<typeof vBillingProvider>, subscriptionId: string): Promise<Array<Doc<'billingOrders'>>> =>
  (await ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId)).collect()).filter(order => order.provider === provider)

/** What a subscription's orders have refunded by now. */
const refundedOf = async (ctx: { db: QueryCtx['db'] }, provider: Infer<typeof vBillingProvider>, subscriptionId: string): Promise<number> =>
  (await planOrders(ctx, provider, subscriptionId)).reduce((total, order) => total + order.refundedAmount, 0)

/** A pack's order a withdrawal may reach: bought (never a gift), paid, and not withdrawn from. */
async function withdrawable(ctx: { db: QueryCtx['db'] }, order: Doc<'billingOrders'> | null): Promise<Doc<'billingOrders'> | null> {
  if (!order || order.reason !== 'purchase' || order.amount <= 0 || order.metadata.giftId !== undefined) return null
  if (order.status !== 'paid' && order.status !== 'partially_refunded') return null
  return await ctx.db.query('billingWithdrawals').withIndex('orderId', q => q.eq('orderId', order.orderId)).first() ? null : order
}

/**
 * What is owed for a pack: the price's share of the credits not used,
 * rounded up to the buyer, and never more than the order still holds. All of
 * it for a buyer who used none. `null` for one who used some without having
 * asked for them at once (`askedAtOnce`): they may owe nothing for those, and
 * how much goes back is an administrator's to say. So it is for a pack that
 * sold a feature or a plan for good too (`owns`) once some of its credits
 * are used: no share of the price is the credits'. With none used, or none
 * sold, all of it is owed, as what they used of the feature has no price.
 */
function owedFor(order: Doc<'billingOrders'>, { total, kept, unused }: PackCredits, askedAtOnce: boolean, owns: boolean): number | null {
  if (unused < kept && (!askedAtOnce || owns)) return null
  if (total === 0) return order.amount - order.refundedAmount
  return Math.min(order.amount - order.refundedAmount, Math.ceil(order.amount * unused / total))
}

/** How many of an entity's latest orders the withdrawal button looks through: far more than anyone buys in its two weeks. */
const WITHDRAWABLE_ORDERS = 30

/** What is left to withdraw from of a pack's order: its credits, and whether what it sold for good is still owned. `null` for one that sold neither. */
async function packLeft(ctx: { db: QueryCtx['db'] }, order: Doc<'billingOrders'>): Promise<{ credits: PackCredits, owns: boolean } | null> {
  const credits = await packCreditsOf(ctx, order)
  const owns = await ownsOfOrder(ctx, order)
  return credits.total > 0 || owns ? { credits, owns } : null
}

/**
 * The packs among the entity's latest orders that were neither given
 * back nor withdrawn from, newest first, with what is left of each and what
 * would be owed for it (`dueAtOnce` for a buyer who asked for the credits at
 * once, `due` for one who did not). `owns`: it sold a feature or a plan for
 * good. Whether the period is open and what the
 * buyer agreed to is the app's side's to say.
 */
export const withdrawablePacks = query({
  args: { entityId: v.string(), provider: vBillingProvider, orderId: v.optional(v.string()) },
  returns: v.array(v.object({
    orderId: v.string(),
    productId: v.union(v.null(), v.string()),
    paidAt: v.number(),
    currency: v.string(),
    metadata: v.record(v.string(), v.string()),
    credits: v.object({ total: v.number(), unused: v.number() }),
    owns: v.boolean(),
    dueAtOnce: v.union(v.number(), v.null()),
    due: v.union(v.number(), v.null()),
  })),
  handler: async (ctx, { entityId, provider, orderId }) => {
    const orders = orderId === undefined
      ? await ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId)).order('desc').take(WITHDRAWABLE_ORDERS)
      : await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
    const packs = []
    for (const candidate of orders) {
      const order = candidate.entityId === entityId && candidate.provider === provider ? await withdrawable(ctx, candidate) : null
      const left = order && await packLeft(ctx, order)
      if (!order || !left) continue
      const { credits, owns } = left
      packs.push({ orderId: order.orderId, productId: order.productId, paidAt: order.paidAt, currency: order.currency, metadata: order.metadata, credits: { total: credits.total, unused: credits.unused }, owns, dueAtOnce: owedFor(order, credits, true, owns), due: owedFor(order, credits, false, owns) })
    }
    return packs
  },
})

/**
 * Withdraw from a pack, once: what is left of its credits leaves the
 * balance, what it sold for good is over, and the withdrawal is recorded
 * with what is owed, in one transaction, so nothing is spent in between.
 * `null` when there is nothing to withdraw
 * from any more: given back, withdrawn from, or, for a buyer who asked for
 * the credits at once, all used.
 */
export const withdrawPack = mutation({
  args: { entityId: v.string(), provider: vBillingProvider, orderId: v.string(), userId: v.string(), askedAtOnce: v.boolean() },
  returns: v.union(v.null(), vOwed.extend({ at: v.number(), productId: v.string(), owned: v.boolean() })),
  handler: async (ctx, { entityId, provider, orderId, userId, askedAtOnce }) => {
    const order = await withdrawable(ctx, await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique())
    if (!order || order.entityId !== entityId) return null
    const left = await packLeft(ctx, order)
    if (!left || (askedAtOnce && !left.owns && left.credits.unused === 0)) return null
    const due = owedFor(order, left.credits, askedAtOnce, left.owns)
    await takeUnusedPack(ctx, order)
    await withdrawOwnedPacks(ctx, order)
    const at = Date.now()
    const productId = order.productId ?? ''
    await keepWithdrawal(ctx, { entityId, orderId, userId, productId, at, refund: { provider, due, currency: order.currency, before: order.refundedAmount } })
    return { at, productId, owned: left.owns, due, currency: order.currency, orders: due === null ? [] : spread(due, [order]) }
  },
})

/**
 * Where a withdrawal's refund stands: `open`, an administrator's to send;
 * `pending`, asked of the provider and not confirmed yet; `sent`; or
 * `none` where nothing is due.
 */
const vRefundStatus = v.union(v.literal('open'), v.literal('pending'), v.literal('sent'), v.literal('none'))

const vWithdrawalRow = v.object({
  entityId: v.string(),
  subscriptionId: v.optional(v.string()),
  orderId: v.optional(v.string()),
  userId: v.string(),
  productId: v.string(),
  at: v.number(),
  /** `amount` is what is still to send while `open` (`null` where the administrator decides it), else what was due. */
  refund: v.optional(v.object({ amount: v.union(v.number(), v.null()), currency: v.string(), status: vRefundStatus })),
})

/** The orders a withdrawal is refunded from. */
async function ordersOf(ctx: { db: QueryCtx['db'] }, { subscriptionId, orderId }: Doc<'billingWithdrawals'>, provider: Infer<typeof vBillingProvider>): Promise<Array<Doc<'billingOrders'>>> {
  if (subscriptionId !== undefined) return await planOrders(ctx, provider, subscriptionId)
  if (orderId === undefined) return []
  return await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
}

/** The refunds of these orders the provider was asked for and has not confirmed. */
async function pendingOf(ctx: { db: QueryCtx['db'] }, orders: Array<Doc<'billingOrders'>>): Promise<number> {
  let pending = 0
  for (const { provider, orderId } of orders) {
    const reversals = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
    for (const { kind, status, amount } of reversals) if (kind === 'refund' && status === 'pending') pending += amount
  }
  return pending
}

/** A withdrawal as the admin console lists it: where its refund stands is read from its orders as they are now. */
async function withdrawalRow(ctx: { db: QueryCtx['db'] }, withdrawal: Doc<'billingWithdrawals'>): Promise<typeof vWithdrawalRow.type> {
  const { entityId, subscriptionId, orderId, refund, userId, productId, at } = withdrawal
  const row = { entityId, subscriptionId, orderId, userId, productId, at }
  if (!refund) return row
  const { due, currency, before } = refund
  const stand = (status: typeof vRefundStatus.type, amount = due) => ({ ...row, refund: { amount, currency, status } })
  if (due === 0) return stand('none')
  const orders = await ordersOf(ctx, withdrawal, refund.provider)
  const returned = orders.reduce((total, order) => total + order.refundedAmount, 0) - before
  // A provider that adds the tax itself may round by one. Where the administrator decides the amount, any refund settles it.
  const covers = (amount: number) => amount > 0 && (due === null || amount + 1 >= due)
  if (covers(returned)) return stand('sent')
  const pending = await pendingOf(ctx, orders)
  return covers(returned + pending) ? stand('pending') : stand('open', due === null ? null : due - returned - pending)
}

/** The day of a withdrawal's 14 its refund is looked at first: four are left to send it. */
const REFUND_LOOK_DAYS = 10

/** Keep a withdrawal, and look at its refund before it is due ({@link checkRefund}). */
async function keepWithdrawal(ctx: MutationCtx, row: WithoutSystemFields<Doc<'billingWithdrawals'>>): Promise<void> {
  const withdrawalId = await ctx.db.insert('billingWithdrawals', row)
  await ctx.scheduler.runAt(row.at + REFUND_LOOK_DAYS * DAY_MS, internal.subscriptions.checkRefund, { withdrawalId })
}

/** Raise an alert while a withdrawal's refund has not arrived, each day until the one after it was due: nobody could turn an older one off. */
export const checkRefund = internalMutation({
  args: { withdrawalId: v.id('billingWithdrawals') },
  returns: v.null(),
  handler: async (ctx, { withdrawalId }): Promise<null> => {
    // Gone: the provider refused to end the subscription.
    const withdrawal = await ctx.db.get('billingWithdrawals', withdrawalId)
    if (!withdrawal) return null
    const status = (await withdrawalRow(ctx, withdrawal)).refund?.status
    if (status === 'sent' || status === 'none') return null
    const due = withdrawal.at + REFUND_DAYS * DAY_MS
    await needsAttention(ctx, 'withdrawal_due', `The refund of a withdrawal has not arrived, and is due by ${new Date(due).toISOString().slice(0, 10)}: the admin console's Billing tab lists what is left to send.`)
    const next = Date.now() + DAY_MS
    if (next <= due + DAY_MS) await ctx.scheduler.runAt(next, internal.subscriptions.checkRefund, { withdrawalId })
    return null
  },
})

/** Raise the alert that a withdrawal's refund did not go out by itself, wholly or in part. */
export const refundLeft = mutation({
  args: { provider: vBillingProvider },
  returns: v.null(),
  handler: async (ctx, { provider }) => {
    await needsAttention(ctx, 'withdrawal', `Someone withdrew from a purchase at ${provider}, and its refund, or a part of it, did not go out by itself. It is due within ${REFUND_DAYS} days: the admin console's Billing tab lists it.`)
    return null
  },
})

/** How many of each kind of record the admin console's Billing tab lists. */
const CONSOLE_ROWS = 50

/**
 * The billing lifecycle's records for the admin console, newest first: the
 * save offers the cancel flow made (and whether each was taken), the EU
 * withdrawals, and the confirmed renewal consent proofs, the latest 50 of
 * each. With `entityId`, that billing entity's alone: what an administrator
 * shows a regulator or a customer who asks.
 */
export const lifecycleConsole = query({
  args: { entityId: v.optional(v.string()) },
  returns: v.object({
    saveOffers: v.array(vOfferRow),
    withdrawals: v.array(vWithdrawalRow),
    consents: v.array(vConsentProof.extend({ entityId: v.string() })),
  }),
  handler: async (ctx, { entityId }) => {
    const offers = entityId === undefined
      ? ctx.db.query('billingSaveOffers').withIndex('madeAt')
      : ctx.db.query('billingSaveOffers').withIndex('entityId_madeAt', q => q.eq('entityId', entityId))
    const withdrawals = entityId === undefined
      ? ctx.db.query('billingWithdrawals').withIndex('at')
      : ctx.db.query('billingWithdrawals').withIndex('entityId', q => q.eq('entityId', entityId))
    // A proof counts once its subscription arrived: the checkouts that started none stay out.
    const consents = entityId === undefined
      ? await ctx.db.query('billingRenewalConsents').withIndex('consentedAt_createdAt', q => q.gt('consentedAt', 0)).order('desc').take(CONSOLE_ROWS)
      : (await ctx.db.query('billingRenewalConsents').withIndex('entityId', q => q.eq('entityId', entityId)).order('desc').take(CONSOLE_ROWS * 2))
          .filter(row => row.consentedAt !== undefined)
          .sort((a, b) => b.consentedAt! - a.consentedAt!)
          .slice(0, CONSOLE_ROWS)
    return {
      saveOffers: (await offers.order('desc').take(CONSOLE_ROWS)).map(({ _id, _creationTime, ...row }) => ({ ...row, id: _id as string })),
      withdrawals: await Promise.all((await withdrawals.order('desc').take(CONSOLE_ROWS)).map(row => withdrawalRow(ctx, row))),
      consents: consents.map(({ entityId, subscriptionId, productId, amount, currency, interval, intervalCount, termsVersion, startConsent, userId, consentedAt }) => ({
        entityId, subscriptionId, productId, amount, currency, interval, intervalCount, termsVersion, startConsent, userId, consentedAt: consentedAt!,
      })),
    }
  },
})
