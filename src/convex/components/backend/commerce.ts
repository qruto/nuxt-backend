import { paginationOptsValidator } from 'convex/server'
import { type ObjectType, v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { activePendings } from './billing.js'
import { retierOwner } from './jobs.js'
import { commerceOrderFields, vCommerceOrderStatus, vEntitlementBenefit } from './schema.js'

/**
 * The records a billing provider on the neutral adapters (Stripe Managed
 * Payments, Dodo, Creem) leaves to the app: which customer each billing
 * entity is at the provider, the orders it paid, and its credit grants. On
 * Polar the provider keeps all three (its customers, orders and meters);
 * here no provider meter exists, so the entitlement cache's balance is the
 * record, and every grant lands once by its `externalId`.
 *
 * Public component functions, like the rest of the cache: only the parent
 * app reaches them, through `components.backend.commerce.*`.
 */

const vOrder = v.object({ ...commerceOrderFields, status: vCommerceOrderStatus, refundedAmount: v.number(), createdAt: v.number() })

/** An order's row by its id, or `null`. */
function orderRow(ctx: { db: QueryCtx['db'] }, orderId: string) {
  return ctx.db.query('billingCommerceOrders').withIndex('orderId', q => q.eq('orderId', orderId)).first()
}

/** An order row as the app reads it: without the refund ids and the system fields. */
function orderOf(row: Doc<'billingCommerceOrders'>): typeof vOrder.type {
  const { _id: _ignored, _creationTime: _time, refundIds: _refunds, failedRefundIds: _failed, refundsRefused: _refused, ...order } = row
  return order
}

/** An order row as the app reads it, or `null` for none. */
function orderOrNull(row: Doc<'billingCommerceOrders'> | null): typeof vOrder.type | null {
  return row ? orderOf(row) : null
}

/** The entity's customer at `provider`, or `null`. */
export const customerOf = query({
  args: { entityId: v.string(), provider: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { entityId, provider }) =>
    (await ctx.db.query('billingCommerceCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).first())?.customerId ?? null,
})

/** The entity a provider customer belongs to, or `null` for one no checkout of the app made. */
export const entityOfCustomer = query({
  args: { provider: v.string(), customerId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { provider, customerId }) =>
    (await ctx.db.query('billingCommerceCustomers').withIndex('provider_customerId', q => q.eq('provider', provider).eq('customerId', customerId)).first())?.entityId ?? null,
})

/**
 * Note the entity's customer at the provider, from a delivery that names
 * both. The latest one wins: a provider that made a second customer for a
 * checkout that named none is the one the portal opens next.
 */
export const linkCustomer = mutation({
  args: { entityId: v.string(), provider: v.string(), customerId: v.string() },
  returns: v.null(),
  handler: async (ctx, { entityId, provider, customerId }) => {
    const existing = await ctx.db.query('billingCommerceCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).first()
    if (!existing) await ctx.db.insert('billingCommerceCustomers', { entityId, provider, customerId })
    else if (existing.customerId !== customerId) await ctx.db.patch('billingCommerceCustomers', existing._id, { customerId })
    return null
  },
})

/** Where an order stands with `amount` more refunded (all of what is left when it names none). */
function refunded(row: Pick<Doc<'billingCommerceOrders'>, 'amount' | 'refundedAmount'>, amount: number | undefined) {
  const refundedAmount = Math.min(row.amount, row.refundedAmount + (amount === undefined || !Number.isFinite(amount) ? row.amount : Math.max(0, amount)))
  return { refundedAmount, status: refundedAmount >= row.amount ? 'refunded' as const : 'partially_refunded' as const }
}

/**
 * Record a paid order once: `false` for one recorded before (a
 * redelivery). The refunds and the dispute held for it, which arrived
 * first, apply as it lands, in the order they came: a dispute keeps the
 * order disputed whatever is refunded with it, so its credits go back. A
 * held refund that failed is only noted, so neither it nor a later
 * delivery of it counts.
 */
export const recordOrder = mutation({
  args: commerceOrderFields,
  returns: v.boolean(),
  handler: async (ctx, order) => {
    const existing = await orderRow(ctx, order.orderId)
    if (existing) return false
    let row: Omit<Doc<'billingCommerceOrders'>, '_id' | '_creationTime'> = { ...order, status: 'paid', refundedAmount: 0, refundIds: [], createdAt: Date.now() }
    for await (const reversal of ctx.db.query('billingCommerceReversals').withIndex('orderId', q => q.eq('orderId', order.orderId))) {
      if (reversal.kind === 'dispute') row = { ...row, status: 'disputed' }
      else if (reversal.failed) row = { ...row, refundIds: [...new Set([...row.refundIds, reversal.refundId])], failedRefundIds: [...row.failedRefundIds ?? [], reversal.refundId] }
      else if (!row.refundIds.includes(reversal.refundId)) {
        const next = refunded(row, reversal.amount)
        row = { ...row, refundedAmount: next.refundedAmount, status: row.status === 'disputed' ? 'disputed' : next.status, refundIds: [...row.refundIds, reversal.refundId] }
      }
      await ctx.db.delete('billingCommerceReversals', reversal._id)
    }
    await ctx.db.insert('billingCommerceOrders', row)
    return true
  },
})

/**
 * Hold a refund or a dispute that names an order not recorded yet, for
 * the order to apply as it lands (`recordOrder`). Answers `false` when the
 * order is recorded by now: the caller moves it as it would any other.
 */
export const holdReversal = mutation({
  args: { orderId: v.string(), kind: v.union(v.literal('refund'), v.literal('dispute')), refundId: v.optional(v.string()), amount: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, { orderId, kind, refundId, amount }) => {
    if (await orderRow(ctx, orderId)) return false
    const id = kind === 'dispute' ? 'dispute' : refundId ?? 'refund'
    for await (const held of ctx.db.query('billingCommerceReversals').withIndex('orderId', q => q.eq('orderId', orderId))) {
      if (held.refundId === id) return true
    }
    await ctx.db.insert('billingCommerceReversals', { orderId, kind, refundId: id, ...(amount === undefined ? {} : { amount }), at: Date.now() })
    return true
  },
})

/** One order by its id, or `null`. */
export const getOrder = query({
  args: { orderId: v.string() },
  returns: v.union(vOrder, v.null()),
  handler: async (ctx, { orderId }) => orderOrNull(await orderRow(ctx, orderId)),
})

/** An entity's orders, newest first, a page at a time. */
export const listOrders = query({
  args: { entityId: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(vOrder), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { entityId, paginationOpts }) => {
    const read = await ctx.db.query('billingCommerceOrders').withIndex('entityId_createdAt', q => q.eq('entityId', entityId)).order('desc').paginate(paginationOpts)
    return { page: read.page.map(orderOf), isDone: read.isDone, continueCursor: read.continueCursor }
  },
})

/** A refund of an order, by its id at the provider, and how much it was when the provider says. */
const vRefund = { orderId: v.string(), refundId: v.string(), amount: v.optional(v.number()) }

/**
 * Count a refund against its order, once per refund id. A disputed order
 * stays disputed, as `recordOrder` keeps it, so a failure of the refund
 * later never opens what the dispute took back. Answers the order as it
 * now stands and whether this refund was new; `null` for an order the app
 * never recorded.
 */
export const refundOrder = mutation({
  args: vRefund,
  returns: v.union(v.object({ order: vOrder, counted: v.boolean() }), v.null()),
  handler: async (ctx, { orderId, refundId, amount }) => {
    const row = await orderRow(ctx, orderId)
    if (!row) return null
    if (row.refundIds.includes(refundId)) return { order: orderOf(row), counted: false }
    const next = refunded(row, amount)
    const { refundedAmount } = next
    const status = row.status === 'disputed' ? 'disputed' as const : next.status
    await ctx.db.patch('billingCommerceOrders', row._id, { refundedAmount, status, refundIds: [...row.refundIds, refundId] })
    return { order: { ...orderOf(row), refundedAmount, status }, counted: true }
  },
})

/**
 * The attempt an order's next refund request is keyed by: the same one
 * while the provider has refused none, so a retry of a request whose answer
 * was lost is that request again, never a second refund. `refused` names
 * the attempt the provider refused (a short balance, say), moving the key
 * on from it: under it, the provider would answer the refusal again. Only
 * the current attempt's refusal moves it, so a late or repeated one (a
 * double click's, the same key answered twice) never skips past a newer
 * request that went through. `0` for an order not recorded.
 */
export const refundAttempt = mutation({
  args: { orderId: v.string(), refused: v.optional(v.number()) },
  returns: v.number(),
  handler: async (ctx, { orderId, refused }) => {
    const row = await orderRow(ctx, orderId)
    if (!row) return 0
    const attempt = row.refundsRefused ?? 0
    if (refused !== attempt) return attempt
    await ctx.db.patch('billingCommerceOrders', row._id, { refundsRefused: attempt + 1 })
    return attempt + 1
  },
})

/**
 * Mark a refund failed, once per refund id: a card refund the customer's
 * bank returned after it succeeded (Stripe's `refund.failed`). The money
 * never reached the customer, so one counted comes off its order, and the
 * grants a whole refund took back open again with what they lost; one not
 * counted yet never is, should its earlier delivery land late. For an
 * order not recorded yet, the refund is held as failed (see
 * {@link recordOrder}). One that doesn't say its amount beside other
 * refunds of the order moves nothing. A disputed order stays disputed, its
 * credits gone. `null` for an order not recorded yet, or a refund marked
 * failed before.
 */
export const failRefund = mutation({
  args: vRefund,
  returns: v.union(v.object({ order: vOrder, undone: v.boolean(), restored: v.number() }), v.null()),
  handler: async (ctx, { orderId, refundId, amount }) => {
    const row = await orderRow(ctx, orderId)
    if (!row) return await failHeldRefund(ctx, orderId, refundId)
    if (row.failedRefundIds?.includes(refundId)) return null
    const failedRefundIds = [...row.failedRefundIds ?? [], refundId]
    const known = amount !== undefined && Number.isFinite(amount)
    const others = row.refundIds.some(id => id !== refundId && !failedRefundIds.includes(id))
    // Not counted yet, it never is; of an amount it doesn't say beside other refunds, how much to take off can't be told.
    if (!row.refundIds.includes(refundId) || (!known && others)) {
      await ctx.db.patch('billingCommerceOrders', row._id, { refundIds: [...new Set([...row.refundIds, refundId])], failedRefundIds })
      return { order: orderOf(row), undone: false, restored: 0 }
    }
    const refundedAmount = Math.max(0, row.refundedAmount - (known ? Math.max(0, amount!) : row.amount))
    const status = row.status === 'disputed' ? 'disputed' as const : refundedAmount === 0 ? 'paid' as const : 'partially_refunded' as const
    await ctx.db.patch('billingCommerceOrders', row._id, { refundedAmount, status, failedRefundIds })
    const restored = row.status === 'refunded' && status !== 'disputed' ? await reopenOrderGrants(ctx, row) : 0
    return { order: { ...orderOf(row), refundedAmount, status }, undone: true, restored }
  },
})

/**
 * A refund of an order not recorded yet, held as failed, whether its
 * success came first or not: the order lands without it, and its success
 * delivered later finds it held and counts nothing.
 */
async function failHeldRefund(ctx: MutationCtx, orderId: string, refundId: string): Promise<null> {
  for await (const held of ctx.db.query('billingCommerceReversals').withIndex('orderId', q => q.eq('orderId', orderId))) {
    if (held.kind === 'refund' && held.refundId === refundId) {
      await ctx.db.patch('billingCommerceReversals', held._id, { failed: true })
      return null
    }
  }
  await ctx.db.insert('billingCommerceReversals', { orderId, kind: 'refund', refundId, failed: true, at: Date.now() })
  return null
}

/** The grants an order's whole refund took back, open again with what they lost: how much came back. */
async function reopenOrderGrants(ctx: MutationCtx, row: Doc<'billingCommerceOrders'>): Promise<number> {
  let restored = 0
  for (const grant of await ctx.db.query('billingCreditGrants').withIndex('userId_orderId', q => q.eq('userId', row.entityId).eq('orderId', row.orderId)).collect()) {
    restored += await restore(ctx, grant)
  }
  return restored
}

/** Mark an order disputed (a chargeback opened): `null` for one the app never recorded. */
export const disputeOrder = mutation({
  args: { orderId: v.string() },
  returns: v.union(vOrder, v.null()),
  handler: async (ctx, { orderId }) => {
    const row = await orderRow(ctx, orderId)
    if (!row) return null
    await ctx.db.patch('billingCommerceOrders', row._id, { status: 'disputed' })
    return { ...orderOf(row), status: 'disputed' as const }
  },
})

/** The entity's entitlement row, made empty when it has none: a grant needs a row to land on. */
async function entitlementRow(ctx: MutationCtx, userId: string): Promise<Doc<'billingEntitlements'>> {
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', userId)).unique()
  if (row) return row
  const id = await ctx.db.insert('billingEntitlements', { userId, activeProductIds: [], benefits: [], meters: [], updatedAt: Date.now() })
  return (await ctx.db.get('billingEntitlements', id))!
}

/**
 * Write an entity's plan, its products and benefits, as the catalog grants
 * them, keeping its meters and reservations as they are: on an adapter
 * provider the balance is the record, never a provider's read, so `upsert`
 * (which takes the meters from the read) is not the call.
 */
export const setPlanState = mutation({
  args: {
    userId: v.string(),
    customerId: v.optional(v.string()),
    activeProductIds: v.array(v.string()),
    benefits: v.array(vEntitlementBenefit),
  },
  returns: v.null(),
  handler: async (ctx, { userId, customerId, activeProductIds, benefits }) => {
    const row = await entitlementRow(ctx, userId)
    await ctx.db.patch('billingEntitlements', row._id, { ...(customerId === undefined ? {} : { customerId }), activeProductIds, benefits, updatedAt: Date.now() })
    // A plan that changed moves the owner's waiting jobs up a tier, never down.
    await retierOwner(ctx, userId)
    return null
  },
})

type MeterState = Doc<'billingEntitlements'>['meters'][number]

/** The fields of `values` that are set. */
function pick<T extends Record<string, unknown>>(values: T): Partial<T> {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as Partial<T>
}

/** How many of a meter's latest plan grants a lapse reads: years of monthly grants. */
const PLAN_GRANTS_READ = 200

/**
 * Close the meter's open plan grants that do not roll over, each with what
 * is left of it, as far as the balance still holds it, but those `keep`
 * names. What the meter consumed is taken once, from the oldest grant open
 * at the time: each stretch between two grants' landings goes to the grants
 * landed by then, oldest first. A grant already closed took what it was
 * spent of before it closed, so the open ones are not charged for it again.
 * `closes` picks the open grants that lapse (all of them by default); the
 * rest still count in who spent what. One a refund took back lapses too:
 * no longer revoked, a failure of that refund leaves it closed, its credits
 * gone as they would be now (see {@link restore}). Answers how many
 * credits lapsed.
 */
export async function lapsePlanGrants(ctx: MutationCtx, userId: string, meter: MeterState, keep: readonly string[] = [], closes: (grant: Doc<'billingCreditGrants'>) => boolean = () => true): Promise<number> {
  // The meter's latest plan grants, oldest first, whatever packs landed between them: far more than the months any open grant shares.
  const plans: Array<Doc<'billingCreditGrants'>> = []
  const grants = ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', userId).eq('meterId', meter.meterId)).order('desc')
  for await (const grant of grants) {
    if (grant.source !== 'plan' || grant.rollover) continue
    plans.unshift(grant)
    if (plans.length === PLAN_GRANTS_READ) break
  }
  const left = plans.map(grant => grant.amount - (grant.closed ?? 0))
  plans.forEach((grant, landed) => {
    let stretch = Math.max(0, (plans[landed + 1]?.consumedAtGrant ?? meter.consumedUnits) - grant.consumedAtGrant)
    for (let at = 0; at <= landed && stretch > 0; at++) {
      const taken = Math.min(left[at]!, stretch)
      left[at]! -= taken
      stretch -= taken
    }
  })
  let lapsed = 0
  for (const [at, grant] of plans.entries()) {
    if (keep.includes(grant.externalId) || !closes(grant)) continue
    if (grant.revoked) await ctx.db.patch('billingCreditGrants', grant._id, { revoked: undefined })
    if (grant.closed !== undefined) continue
    const closed = Math.min(left[at]!, Math.max(0, meter.balance - lapsed))
    lapsed += closed
    await ctx.db.patch('billingCreditGrants', grant._id, { closed })
  }
  return lapsed
}

/** `grantCredits`'s arguments. */
const vGrantCredits = {
  userId: v.string(),
  meterId: v.string(),
  amount: v.number(),
  externalId: v.string(),
  source: v.union(v.literal('plan'), v.literal('pack'), v.literal('grant')),
  rollover: v.boolean(),
  cycleStart: v.optional(v.number()),
  cycleEnd: v.optional(v.number()),
  keep: v.optional(v.array(v.string())),
  orderId: v.optional(v.string()),
  /**
   * A yearly plan's month: the subscription whose order pays for it, and
   * since when that order can have been recorded (its period's start).
   * Read in this same transaction, so a refund or an order landing
   * meanwhile is never missed; a period whose order was taken back whole
   * grants nothing.
   */
  paidBy: v.optional(v.object({ subscriptionId: v.string(), since: v.number() })),
}

/** The order a grant is paid by: a yearly plan's month's, read now; the order named; or none. */
async function payerOf(ctx: MutationCtx, paidBy: GrantCreditsArgs['paidBy'], orderId: string | undefined) {
  if (paidBy) return payingOrder(ctx, paidBy)
  return orderId === undefined ? null : { orderId, status: 'paid' as const }
}

/** What {@link grantCreditsIn} takes: `grantCredits`'s arguments, and the subscription a plan's grant is for (the billing pipeline's), which its end lapses. */
type GrantCreditsArgs = ObjectType<typeof vGrantCredits> & { subscriptionId?: string }

/** {@link grantCredits} in the caller's transaction: the billing pipeline's `order.grant`. */
export async function grantCreditsIn(ctx: MutationCtx, { userId, meterId, amount, externalId, source, rollover, cycleStart, cycleEnd, keep, orderId, paidBy, subscriptionId }: GrantCreditsArgs): Promise<{ granted: boolean, balance: number }> {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`[nuxt-backend] commerce.grantCredits: \`amount\` must be a finite number above zero (got ${amount}).`)
  const row = await entitlementRow(ctx, userId)
  const index = row.meters.findIndex(meter => meter.meterId === meterId)
  const meter = index === -1 ? { meterId, consumedUnits: 0, creditedUnits: 0, balance: 0 } : row.meters[index]!
  if (await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()) {
    return { granted: false, balance: meter.balance }
  }
  const paying = await payerOf(ctx, paidBy, orderId)
  if (paying && (paying.status === 'refunded' || paying.status === 'disputed')) return { granted: false, balance: meter.balance }
  const lapsed = source === 'plan' ? await lapsePlanGrants(ctx, userId, meter, keep) : 0
  const now = Date.now()
  const forSubscription = paidBy?.subscriptionId ?? subscriptionId
  await ctx.db.insert('billingCreditGrants', { userId, meterId, externalId, amount, source, rollover, consumedAtGrant: meter.consumedUnits, ...(paying ? { orderId: paying.orderId } : {}), ...(forSubscription ? { subscriptionId: forSubscription } : {}), at: now })
  const next = {
    ...meter,
    balance: meter.balance - lapsed + amount,
    creditedUnits: meter.creditedUnits - lapsed + amount,
    ...(source === 'plan' ? { ...pick({ cycleStart, cycleEnd }), rollover } : {}),
  }
  const meters = index === -1 ? [...row.meters, next] : row.meters.map((entry, at) => at === index ? next : entry)
  await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: now })
  return { granted: true, balance: next.balance }
}

/**
 * Grant credits once per `externalId`, on a meter the row may not list yet.
 * A plan's grant (`source: 'plan'`) first lapses what is left of the
 * meter's earlier plan grants that do not roll over: a month's allowance
 * ends where the next begins, and what was spent since it landed came out
 * of it first. `keep` names the grants that stay open: the monthly cycle's
 * other plans' of the same month. Answers whether the grant was new, and
 * the balance.
 */
export const grantCredits = mutation({
  args: vGrantCredits,
  returns: v.object({ granted: v.boolean(), balance: v.number() }),
  handler: (ctx, args) => grantCreditsIn(ctx, args),
})

/**
 * Take a grant back, once: a refunded or disputed order's credits, as many
 * of them as the balance still holds, the meter's open reservations
 * counted in (what was spent stays spent). A reservation held when the
 * grant goes is reclaimed with it: released, it brings the balance back to
 * where the grant left it; settled, the meter stays short by that spend
 * until the next grant. Answers how many left the balance; `0` for a grant
 * never made or already closed.
 */
export const revokeGrant = mutation({
  args: { userId: v.string(), externalId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId, externalId }) => {
    const grant = await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()
    return grant && grant.userId === userId ? await revoke(ctx, grant) : 0
  },
})

/**
 * Take back every grant an order paid for, each once as `revokeGrant`
 * takes one: its own, and a yearly plan's months. Answers how many left
 * the balance.
 */
export const revokeOrderGrants = mutation({
  args: { userId: v.string(), orderId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId, orderId }) => {
    // Read as it stands now: a refund that failed since its delivery counted it left the order paid, its grants open.
    const order = await orderRow(ctx, orderId)
    if (order && order.status !== 'refunded' && order.status !== 'disputed') return 0
    let taken = 0
    for (const grant of await ctx.db.query('billingCreditGrants').withIndex('userId_orderId', q => q.eq('userId', userId).eq('orderId', orderId)).collect()) {
      taken += await revoke(ctx, grant)
    }
    return taken
  },
})

/**
 * End a subscription's plan credits as the subscription ends, as Polar
 * removes a revoked benefit's credits: what is left of each open plan grant
 * one of its orders paid for lapses, as at the next month's grant, and of
 * each month granted for it (a yearly plan's, its order landed or not).
 * Grants that roll over keep, as packs do. Answers how many credits lapsed.
 */
export const lapseSubscriptionGrants = mutation({
  args: { userId: v.string(), subscriptionId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId, subscriptionId }) => {
    const orderIds = new Set<string>()
    for await (const order of ctx.db.query('billingCommerceOrders').withIndex('subscriptionId_createdAt', q => q.eq('subscriptionId', subscriptionId))) {
      if (order.entityId === userId) orderIds.add(order.orderId)
    }
    const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', userId)).unique()
    if (!row) return 0
    let total = 0
    const meters: MeterState[] = []
    for (const meter of row.meters) {
      const lapsed = await lapsePlanGrants(ctx, userId, meter, [], grant => grant.subscriptionId === subscriptionId || (grant.orderId !== undefined && orderIds.has(grant.orderId)))
      total += lapsed
      meters.push(lapsed > 0 ? { ...meter, balance: meter.balance - lapsed, creditedUnits: meter.creditedUnits - lapsed } : meter)
    }
    if (total > 0) await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: Date.now() })
    return total
  },
})

/**
 * Tie the grants under `externalIds` that no order paid for yet to
 * `orderId`: a yearly plan's months the cycle granted before the order
 * that pays for them arrived, granted between `from` and `until` (its
 * period) where they are given.
 */
export const linkGrants = mutation({
  args: { userId: v.string(), orderId: v.string(), externalIds: v.array(v.string()), from: v.optional(v.number()), until: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { userId, orderId, externalIds, from = -Infinity, until = Infinity }) => {
    for (const externalId of externalIds) {
      const grant = await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()
      if (grant && grant.userId === userId && grant.orderId === undefined && grant.at >= from && grant.at <= until) await ctx.db.patch('billingCreditGrants', grant._id, { orderId })
    }
    return null
  },
})

/** The latest order of a subscription recorded since `since`: the one paying for its period, `null` before it arrives. */
function payingOrder(ctx: { db: QueryCtx['db'] }, { subscriptionId, since }: { subscriptionId: string, since: number }) {
  return ctx.db.query('billingCommerceOrders').withIndex('subscriptionId_createdAt', q => q.eq('subscriptionId', subscriptionId).gte('createdAt', since)).order('desc').first()
}

/** Close one grant, as many of its credits as the balance still holds: `0` for one already closed. */
export async function revoke(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>): Promise<number> {
  if (grant.closed !== undefined) return 0
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', grant.userId)).unique()
  const index = row ? row.meters.findIndex(meter => meter.meterId === grant.meterId) : -1
  const meter = index === -1 ? undefined : row!.meters[index]!
  const held = activePendings(row?.pendingSpends, Date.now()).filter(entry => entry.meterId === grant.meterId).reduce((sum, entry) => sum + entry.amount, 0)
  // Of what open reservations hold, only as much as this grant still has unspent: settled spends since it landed came out of it first.
  const settledSince = Math.max(0, (meter?.consumedUnits ?? 0) - held - grant.consumedAtGrant)
  const heldOfIt = Math.min(held, Math.max(0, grant.amount - settledSince))
  const taken = meter ? Math.min(grant.amount, Math.max(0, meter.balance + heldOfIt)) : 0
  await ctx.db.patch('billingCreditGrants', grant._id, { closed: taken, revoked: true })
  if (meter && taken > 0) {
    const meters = row!.meters.map((entry, at) => at === index ? { ...entry, balance: entry.balance - taken, creditedUnits: entry.creditedUnits - taken } : entry)
    await ctx.db.patch('billingEntitlements', row!._id, { meters, updatedAt: Date.now() })
  }
  return taken
}

/**
 * Open again a grant a refund took back, its credits back on the balance:
 * `0` for one no refund took, or one that would have lapsed since (a later
 * plan grant, its subscription's end), which a lapse left no longer revoked.
 */
export async function restore(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>): Promise<number> {
  if (!grant.revoked) return 0
  const back = grant.closed ?? 0
  await ctx.db.patch('billingCreditGrants', grant._id, { closed: undefined, revoked: undefined })
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', grant.userId)).unique()
  if (!row || back === 0 || !row.meters.some(meter => meter.meterId === grant.meterId)) return 0
  const meters = row.meters.map(meter => meter.meterId === grant.meterId ? { ...meter, balance: meter.balance + back, creditedUnits: meter.creditedUnits + back } : meter)
  await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: Date.now() })
  return back
}

/** The entity a grant under `externalId` went to, or `null` when none was made. */
export const grantedTo = query({
  args: { externalId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { externalId }) =>
    (await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first())?.userId ?? null,
})

/**
 * Forget a billing entity's records here (an account's erasure): its
 * customers, orders and grants. The provider, the merchant of record,
 * keeps what tax law has it keep.
 */
export const forgetEntity = mutation({
  args: { entityId: v.string() },
  returns: v.null(),
  handler: async (ctx, { entityId }) => {
    for await (const row of ctx.db.query('billingCommerceCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCommerceCustomers', row._id)
    }
    for await (const row of ctx.db.query('billingCommerceOrders').withIndex('entityId_createdAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCommerceOrders', row._id)
    }
    for await (const row of ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', entityId))) {
      await ctx.db.delete('billingCreditGrants', row._id)
    }
    return null
  },
})
