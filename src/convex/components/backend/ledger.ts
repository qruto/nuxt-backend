import { type ObjectType, v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { activePendings } from './billing.js'
import { retierOwner } from './jobs.js'
import { vBillingProvider, vEntitlementBenefit } from './schema.js'

/**
 * The credit ledger every provider but Polar keeps here: each grant of
 * credits, once by its `externalId` (`billingCreditGrants`), and the
 * entity's plan and benefits as the catalog grants them. No provider meter
 * exists on Stripe, Dodo or Creem, so the entitlement cache's balance is
 * the record. The billing pipeline grants and takes back in its own
 * transaction (pipeline.ts); the free plan's monthly cycle, gifts, referral
 * rewards and credit refunds call these.
 *
 * Public component functions, like the rest of the cache: only the parent
 * app reaches them, through `components.backend.ledger.*`.
 */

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

/** The key prefix of a plan pass's months, as the app's credit cycle grants them: `pass:<giftId>:<month start>`. */
const PASS_GRANT_PREFIX = 'pass:'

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
export async function lapsePlanGrants(ctx: MutationCtx, userId: string, meter: MeterState, keep: readonly string[] = [], closes: (grant: Doc<'billingCreditGrants'>) => boolean = () => true, withRollover = false): Promise<number> {
  const { plans, left } = await planLeftovers(ctx, userId, meter, withRollover)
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

/**
 * The meter's plan grants that do not roll over, oldest first, with what is
 * left of each once what the meter consumed is taken from the oldest open
 * one at the time (see {@link lapsePlanGrants}).
 */
async function planLeftovers(ctx: MutationCtx, userId: string, meter: MeterState, withRollover = false): Promise<{ plans: Array<Doc<'billingCreditGrants'>>, left: number[] }> {
  // The meter's latest plan grants, oldest first, whatever packs landed between them: far more than the months any open grant shares.
  const plans: Array<Doc<'billingCreditGrants'>> = []
  const grants = ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', userId).eq('meterId', meter.meterId)).order('desc')
  for await (const grant of grants) {
    if (grant.source !== 'plan' || (grant.rollover && !withRollover)) continue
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
  return { plans, left }
}

/**
 * Whether any of the meter's balance carries past its cycle's end: all but
 * what is left of the open plan grants that do not roll over, the only
 * credits a cycle's end lapses. A pack's credits carry, on top of a plan
 * that lapses or not.
 */
async function carriesOver(ctx: MutationCtx, userId: string, meter: MeterState): Promise<boolean> {
  const { plans, left } = await planLeftovers(ctx, userId, meter)
  const expiring = plans.reduce((sum, grant, at) => grant.closed === undefined ? sum + left[at]! : sum, 0)
  return meter.balance > expiring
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
  /**
   * A yearly plan's month: the prefix of the key 0.6 granted the plan's
   * calendar month under (`cycle:<entityId>:<plan>:`, then `YYYY-MM`). An
   * open grant of 0.6 under it that landed in this month (`cycleStart` on)
   * is the month's own: it takes the new key, balance and all, and nothing
   * is granted again. One that landed before is an earlier month's, which
   * the new grant lapses as any plan grant would.
   */
  adopts: v.optional(v.string()),
  /**
   * A plan pass's month: the pass (its gift's id) the month is granted
   * for. Read in this same transaction, so a pass that ended meanwhile (a
   * paid plan that started, the sweep on its end date) grants nothing.
   */
  pass: v.optional(v.string()),
}

/** Whether the pass a month is granted for still runs: not ended, and before its end date. */
async function passRuns(ctx: MutationCtx, giftId: string, now: number): Promise<boolean> {
  const id = ctx.db.normalizeId('billingGifts', giftId)
  const gift = id ? await ctx.db.get('billingGifts', id) : null
  return gift !== null && gift.passEndedAt === undefined && gift.passEndsAt !== undefined && gift.passEndsAt > now
}

/** 0.6's key of a plan's calendar month: `cycle:<entityId>:<plan>:<YYYY-MM>`. */
const LEGACY_MONTH = /^\d{4}-\d{2}$/

/** The latest open grant 0.6 made of the plan's month under `prefix`, on this meter, landed at `since` or later: one per entity and plan. */
async function legacyMonth(ctx: MutationCtx, userId: string, meterId: string, prefix: string, since: number): Promise<Doc<'billingCreditGrants'> | null> {
  const grants = ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', userId).eq('meterId', meterId)).order('desc')
  let read = 0
  for await (const grant of grants) {
    if (++read > PLAN_GRANTS_READ) break
    if (grant.source !== 'plan' || !grant.externalId.startsWith(prefix)) continue
    return grant.closed === undefined && grant.at >= since && LEGACY_MONTH.test(grant.externalId.slice(prefix.length)) ? grant : null
  }
  return null
}

/** The order a grant is paid by: a yearly plan's month's, read now; the order named; or none. */
async function payerOf(ctx: MutationCtx, paidBy: GrantCreditsArgs['paidBy'], orderId: string | undefined) {
  if (paidBy) return payingOrder(ctx, paidBy)
  return orderId === undefined ? null : { orderId, status: 'paid' as const }
}

/**
 * Whether a yearly plan's month was lapsed by a later plan of the same
 * subscription (a change down, then back): what was left of it is then
 * granted again under its key, so the plan's month comes back as it was
 * left, never whole. Not a grant that is open, taken back by a refund, or
 * lapsed by no later plan.
 */
async function reopenable(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>): Promise<boolean> {
  if (grant.source !== 'plan' || grant.revoked || !grant.closed || grant.subscriptionId === undefined) return false
  const later = ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', grant.subscriptionId).gt('at', grant.at))
  for await (const each of later) {
    if (each.source === 'plan' && each.externalId !== grant.externalId && each.closed === undefined) return true
  }
  return false
}

/**
 * Whether the grant under `externalId` was made already: `'made'` under
 * that key, `'adopted'` when 0.6's grant of the month (`adopts`) takes the
 * key now, `null` when it is still to make, or the grant a yearly plan's
 * month (`paidBy`) reopens after a later plan of its period lapsed it.
 */
async function grantMade(ctx: MutationCtx, { userId, meterId, externalId, paidBy, adopts, cycleStart }: Pick<GrantCreditsArgs, 'userId' | 'meterId' | 'externalId' | 'paidBy' | 'adopts' | 'cycleStart'>): Promise<'made' | 'adopted' | { reopens: Doc<'billingCreditGrants'> } | null> {
  const made = await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()
  if (made) return paidBy && await reopenable(ctx, made) ? { reopens: made } : 'made'
  const legacy = adopts ? await legacyMonth(ctx, userId, meterId, adopts, cycleStart ?? 0) : null
  if (!legacy) return null
  await ctx.db.patch('billingCreditGrants', legacy._id, { externalId, ...(paidBy ? { subscriptionId: paidBy.subscriptionId } : {}) })
  return 'adopted'
}

/** What {@link grantCreditsIn} takes: `grantCredits`'s arguments, and the subscription a plan's grant is for (the billing pipeline's), which its end lapses. */
type GrantCreditsArgs = ObjectType<typeof vGrantCredits> & { subscriptionId?: string }

/** {@link grantCredits} in the caller's transaction: the billing pipeline's `order.grant`. `adopted`: a grant 0.6 made of the month took the key instead. */
export async function grantCreditsIn(ctx: MutationCtx, args: GrantCreditsArgs): Promise<{ granted: boolean, balance: number, adopted?: boolean }> {
  const { userId, meterId, amount, externalId, orderId, paidBy, adopts, cycleStart } = args
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`[nuxt-backend] ledger.grantCredits: \`amount\` must be a finite number above zero (got ${amount}).`)
  const row = await entitlementRow(ctx, userId)
  const index = row.meters.findIndex(meter => meter.meterId === meterId)
  const meter = index === -1 ? { meterId, consumedUnits: 0, creditedUnits: 0, balance: 0 } : row.meters[index]!
  const made = await grantMade(ctx, { userId, meterId, externalId, paidBy, adopts, cycleStart })
  if (typeof made === 'string') return { granted: false, balance: meter.balance, ...(made === 'adopted' ? { adopted: true } : {}) }
  if (args.pass !== undefined && !await passRuns(ctx, args.pass, Date.now())) return { granted: false, balance: meter.balance }
  const paying = await payerOf(ctx, paidBy, orderId)
  if (paying && (paying.status === 'refunded' || paying.status === 'disputed')) return { granted: false, balance: meter.balance }
  // A month reopened: its lapsed row keeps its history under an archived key, and what was left of it lands again.
  if (made) await ctx.db.patch('billingCreditGrants', made.reopens._id, { externalId: `${externalId}~${made.reopens.at}` })
  return landGrant(ctx, { row, index, meter }, { ...args, amount: made ? made.reopens.closed! : amount }, paying?.orderId)
}

/** Insert a grant and move its meter by it, after lapsing the meter's earlier plan grants where it is a plan's. */
async function landGrant(ctx: MutationCtx, { row, index, meter }: { row: Doc<'billingEntitlements'>, index: number, meter: Doc<'billingEntitlements'>['meters'][number] }, { userId, meterId, amount, externalId, source, rollover, cycleStart, cycleEnd, keep, paidBy, subscriptionId }: GrantCreditsArgs, orderId: string | undefined): Promise<{ granted: boolean, balance: number }> {
  const lapsed = source === 'plan' ? await lapsePlanGrants(ctx, userId, meter, keep) : 0
  const now = Date.now()
  const forSubscription = paidBy?.subscriptionId ?? subscriptionId
  await ctx.db.insert('billingCreditGrants', { userId, meterId, externalId, amount, source, rollover, consumedAtGrant: meter.consumedUnits, ...(orderId ? { orderId } : {}), ...(forSubscription ? { subscriptionId: forSubscription } : {}), at: now })
  const balance = meter.balance - lapsed + amount
  // The meter rolls over when any of what it holds does: a pack on top of a
  // plan whose month lapses keeps `rollover`, so only the plan's part reads
  // as expiring at the cycle's end. A meter no plan grants has no cycle.
  const planned = source === 'plan' || meter.cycleEnd !== undefined
  const next = {
    ...meter,
    balance,
    creditedUnits: meter.creditedUnits - lapsed + amount,
    ...(source === 'plan' ? pick({ cycleStart, cycleEnd }) : {}),
    ...(planned ? { rollover: rollover && source === 'plan' ? true : await carriesOver(ctx, userId, { ...meter, balance }) } : {}),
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
  returns: v.object({ granted: v.boolean(), balance: v.number(), adopted: v.optional(v.boolean()) }),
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

/** The latest order of a subscription recorded since `since`: the one paying for its period, `null` before it arrives. */
function payingOrder(ctx: { db: QueryCtx['db'] }, { subscriptionId, since }: { subscriptionId: string, since: number }) {
  return ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId).gte('paidAt', since)).order('desc').first()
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

/** End a subscription's plan credits: what is left of each open plan grant it or one of its orders made lapses. Again, nothing more. */
export async function lapseSubscriptionIn(ctx: MutationCtx, provider: string, entityId: string, subscriptionId: string): Promise<void> {
  const orders = new Set((await ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId)).collect()).filter(order => order.provider === provider).map(order => order.orderId))
  await lapseWhere(ctx, entityId, grant => grant.subscriptionId === subscriptionId || (grant.orderId !== undefined && orders.has(grant.orderId)))
}

/** Lapse what is left of each open plan grant of the entity that `match` picks; a second call lapses nothing more. */
async function lapseWhere(ctx: MutationCtx, entityId: string, match: (grant: Doc<'billingCreditGrants'>) => boolean, withRollover = false): Promise<void> {
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', entityId)).unique()
  if (!row) return
  const meters: Doc<'billingEntitlements'>['meters'] = []
  let total = 0
  for (const meter of row.meters) {
    const lapsed = await lapsePlanGrants(ctx, entityId, meter, [], match, withRollover)
    total += lapsed
    meters.push(lapsed > 0 ? { ...meter, balance: meter.balance - lapsed, creditedUnits: meter.creditedUnits - lapsed } : meter)
  }
  // Nothing lapsed (a second wake): the row stays as it is, and no reader of it runs again.
  if (total > 0) await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: Date.now() })
}

/**
 * Lapse a subscription's plan credits where no delivery does: a paused
 * plan's, once the period it paid for ends, whatever the free plan grants
 * (none, or credits that roll over). A second call lapses nothing more.
 */
export const lapseSubscription = mutation({
  args: { provider: vBillingProvider, entityId: v.string(), subscriptionId: v.string() },
  returns: v.null(),
  handler: async (ctx, { provider, entityId, subscriptionId }) => {
    await lapseSubscriptionIn(ctx, provider, entityId, subscriptionId)
    return null
  },
})

/**
 * Lapse a plan pass's credits once it is over: what is left of each month
 * it granted (keyed `pass:<giftId>:`), rollover or not, whatever the free
 * plan grants in their place: a pass's credits never outlive it, and only a
 * paid plan's rollover is kept. With no `giftId`, every pass's, for an
 * entity that holds none any more. A second call lapses nothing more.
 */
export const lapsePass = mutation({
  args: { entityId: v.string(), giftId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { entityId, giftId }) => {
    const prefix = giftId === undefined ? PASS_GRANT_PREFIX : `${PASS_GRANT_PREFIX}${giftId}:`
    await lapseWhere(ctx, entityId, grant => grant.externalId.startsWith(prefix), true)
    return null
  },
})

/** The entity a grant under `externalId` went to, or `null` when none was made. */
export const grantedTo = query({
  args: { externalId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { externalId }) =>
    (await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first())?.userId ?? null,
})

/**
 * Forget a billing entity's records here (an account's erasure): its
 * customers, subscriptions, orders, refunds, grants, usage, checkouts and
 * the outbox's effects, and what 0.6's adapters kept of it until their
 * migration ran. The provider, the merchant of record, keeps what tax law
 * has it keep.
 */
export const forgetEntity = mutation({
  args: { entityId: v.string() },
  returns: v.null(),
  handler: async (ctx, { entityId }) => {
    for await (const row of ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCustomers', row._id)
    }
    for await (const row of ctx.db.query('billingSubscriptions').withIndex('entityId_endedAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingSubscriptions', row._id)
    }
    for await (const row of ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingOrders', row._id)
    }
    for await (const row of ctx.db.query('billingReversals').withIndex('entityId_createdAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingReversals', row._id)
    }
    for await (const row of ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', entityId))) {
      await ctx.db.delete('billingCreditGrants', row._id)
    }
    for await (const row of ctx.db.query('billingUsage').withIndex('userId_at', q => q.eq('userId', entityId))) {
      await ctx.db.delete('billingUsage', row._id)
    }
    for await (const row of ctx.db.query('billingCheckouts').withIndex('entityId_productId_status', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCheckouts', row._id)
    }
    for await (const row of ctx.db.query('billingEffects').withIndex('entityId_createdAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingEffects', row._id)
    }
    for await (const row of ctx.db.query('billingCommerceCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCommerceCustomers', row._id)
    }
    for await (const row of ctx.db.query('billingCommerceOrders').withIndex('entityId_createdAt', q => q.eq('entityId', entityId))) {
      await ctx.db.delete('billingCommerceOrders', row._id)
    }
    return null
  },
})
