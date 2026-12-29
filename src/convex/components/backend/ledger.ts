import { type GenericId, type ObjectType, v } from 'convex/values'
import { addMonths } from '../../billing/catalog.js'
import { api } from './_generated/api.js'
import type { Doc, TableNames } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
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
 * gone as they would be now (see {@link takeBack}). Credits an open
 * reservation holds of them lapse with it ({@link lapseHeld}). Answers how
 * many credits left the balance.
 */
export async function lapsePlanGrants(ctx: MutationCtx, userId: string, meter: MeterState, keep: readonly string[] = [], closes: (grant: Doc<'billingCreditGrants'>) => boolean = () => true, withRollover = false): Promise<number> {
  const plans = await planGrants(ctx, userId, meter, withRollover)
  const left = leftovers(plans, meter)
  const closing: number[] = []
  let lapsed = 0
  for (const [at, grant] of plans.entries()) {
    if (keep.includes(grant.externalId) || !closes(grant)) continue
    if (grant.revoked) await ctx.db.patch('billingCreditGrants', grant._id, { revoked: undefined })
    if (grant.closed !== undefined) continue
    const closed = Math.min(left[at]!, Math.max(0, meter.balance - lapsed))
    lapsed += closed
    await ctx.db.patch('billingCreditGrants', grant._id, { closed })
    closing.push(at)
  }
  if (closing.length > 0) await lapseHeld(ctx, userId, meter, { plans, closing, lapsed })
  return lapsed
}

type Hold = NonNullable<Doc<'billingEntitlements'>['pendingSpends']>[number]

/** What of a reservation can still go back to the balance: all but what lapsed while it was held. */
const heldOf = (hold: Hold): number => hold.amount - (hold.lapsed ?? 0)

/** The reservations open on a meter. */
const holdsOn = (row: Doc<'billingEntitlements'> | null, meterId: string): Hold[] => (row?.pendingSpends ?? []).filter(hold => hold.meterId === meterId)

const sum = (amounts: number[]): number => amounts.reduce((total, amount) => total + amount, 0)

/** Whether a reservation was made while `grant` had landed, by when the row was made: a month carried on moves its `at`. */
const heldSince = (hold: Hold, grant: Doc<'billingCreditGrants'>): boolean => hold.at >= Math.floor(grant._creationTime)

/**
 * Lapse what open reservations hold of the grants that close now
 * (`closing`, by their place in `plans`): as many credits as would have
 * lapsed had nobody held them, beyond the `lapsed` that did. They stay
 * with the reservation, the oldest first, for the work it is for; released,
 * they do not go back to the balance.
 */
async function lapseHeld(ctx: MutationCtx, userId: string, meter: MeterState, { plans, closing, lapsed }: { plans: Array<Doc<'billingCreditGrants'>>, closing: number[], lapsed: number }): Promise<void> {
  const row = await entitlementRow(ctx, userId)
  const holds = holdsOn(row, meter.meterId)
  if (holds.length === 0) return
  const unheld = leftovers(plans, meter, holds)
  let due = Math.min(sum(closing.map(at => unheld[at]!)), Math.max(0, meter.balance + sum(holds.map(heldOf)))) - lapsed
  if (due <= 0) return
  const pendingSpends = row.pendingSpends!.map((hold) => {
    const part = hold.meterId === meter.meterId && heldSince(hold, plans[closing[0]!]!) ? Math.min(due, heldOf(hold)) : 0
    due -= part
    return part > 0 ? { ...hold, lapsed: (hold.lapsed ?? 0) + part } : hold
  })
  await ctx.db.patch('billingEntitlements', row._id, { pendingSpends })
}

/** The meter's plan grants that do not roll over, oldest first; with `withRollover`, those that do too. */
async function planGrants(ctx: MutationCtx, userId: string, meter: MeterState, withRollover = false): Promise<Array<Doc<'billingCreditGrants'>>> {
  // The meter's latest plan grants, oldest first, whatever packs landed between them: far more than the months any open grant shares.
  const plans: Array<Doc<'billingCreditGrants'>> = []
  const grants = ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', userId).eq('meterId', meter.meterId)).order('desc')
  for await (const grant of grants) {
    if (grant.source !== 'plan' || (grant.rollover && !withRollover)) continue
    plans.unshift(grant)
    if (plans.length === PLAN_GRANTS_READ) break
  }
  return plans
}

/**
 * What is left of each of a meter's plan grants once what the meter
 * consumed is taken from the oldest open one at the time (see
 * {@link lapsePlanGrants}). Reserved credits count as consumed, but those
 * `unspent` holds.
 */
function leftovers(plans: Array<Doc<'billingCreditGrants'>>, meter: MeterState, unspent: Hold[] = []): number[] {
  const left = plans.map(grant => grant.amount - (grant.closed ?? 0) - (grant.takenBack ?? 0))
  plans.forEach((grant, landed) => {
    const next = plans[landed + 1]
    const held = sum(unspent.filter(hold => heldSince(hold, grant) && !(next && heldSince(hold, next))).map(heldOf))
    let stretch = Math.max(0, (next?.consumedAtGrant ?? meter.consumedUnits) - grant.consumedAtGrant - held)
    for (let at = 0; at <= landed && stretch > 0; at++) {
      const taken = Math.min(left[at]!, stretch)
      left[at]! -= taken
      stretch -= taken
    }
  })
  return left
}

/**
 * Whether any of the meter's balance carries past its cycle's end: all but
 * what is left of the open plan grants that do not roll over, the only
 * credits a cycle's end lapses. A pack's credits carry, on top of a plan
 * that lapses or not.
 */
async function carriesOver(ctx: MutationCtx, userId: string, meter: MeterState): Promise<boolean> {
  const plans = await planGrants(ctx, userId, meter)
  const left = leftovers(plans, meter)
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
  /** The order that paid for the grant. With its `provider`, the share its refunds hold already is taken back as the grant lands. */
  orderId: v.optional(v.string()),
  provider: v.optional(vBillingProvider),
  /**
   * A yearly plan's month: the subscription whose order pays for it, and
   * since when that order can have been recorded (its period's start).
   * Read in this same transaction, so a refund or an order landing
   * meanwhile is never missed; a period whose order was taken back whole
   * grants nothing, and one refunded in part grants the month less that
   * part.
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
  /**
   * Credits given back after a spend: as many as were spent since the
   * meter's last plan grant count as unspent again, so what came of the
   * plan's month ends with it, as it would have.
   */
  unspends: v.optional(v.boolean()),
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

/** The stored order a grant is paid by: a yearly plan's month's, or the one named; `null` for none. */
async function payerOf(ctx: MutationCtx, { paidBy, provider, orderId }: Pick<GrantCreditsArgs, 'paidBy' | 'provider' | 'orderId'>): Promise<Doc<'billingOrders'> | null> {
  if (paidBy) return await payingOrder(ctx, paidBy)
  if (provider === undefined || orderId === undefined) return null
  return ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
}

/** How far a paid period's end and the next one's start may differ: one starts where the other ends, give or take the provider's moments. */
const PERIOD_SLACK_MS = 60 * 60_000

/** Whether a grant is what one of the entity's orders paid for of a meter: a plan's month, and no yearly plan's (its cycle grants those). */
const paidByOrder = (grant: Doc<'billingCreditGrants'>, userId: string, meterId: string): boolean =>
  grant.userId === userId && grant.meterId === meterId && grant.source === 'plan' && grant.externalId.startsWith('order:')

/** Whether the provider says that `charge` pays for a change back to the plan `paid` holds already. A plan's first payment after a free start (a trial) is none. */
const returnsToPlan = (paid: Doc<'billingOrders'>, charge: Doc<'billingOrders'>): boolean =>
  charge.reason === 'subscription_update' && !(paid.reason === 'subscription_create' && paid.amount === 0)

/** Whether the subscription paid for another plan than `charge`'s since `since` and before it: one with no credits of its own too, which no grant shows. */
async function otherPlanPaid(ctx: MutationCtx, { subscriptionId, productId, paidAt }: Pick<Doc<'billingOrders'>, 'subscriptionId' | 'productId' | 'paidAt'>, since: number): Promise<boolean> {
  const orders = ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId).gt('paidAt', since).lte('paidAt', paidAt))
  for await (const order of orders) if (order.productId !== null && order.productId !== productId) return true
  return false
}

/** Whether the time an order paid for still runs at `start`, where a later charge's period begins: a renewal's begins where it ends. */
const stillRuns = (paidUntil: number, start: number): boolean => paidUntil > start + PERIOD_SLACK_MS

/**
 * Whether `charge` pays for a plan anew, in place of `paid`: that order was
 * refunded in full, and the charge is no smaller than it was. Creem changes
 * a plan so: it refunds the old order whole and charges the new plan whole,
 * where the others charge the difference. An order refunded by hand is not
 * paid anew by a difference.
 */
async function isPaidAnew(ctx: MutationCtx, paid: Doc<'billingOrders'>, charge: Doc<'billingOrders'>): Promise<boolean> {
  if (charge.orderId === paid.orderId || charge.currency !== paid.currency || charge.amount < paid.amount) return false
  const { refunded } = await reversedOf(ctx, paid)
  return refunded > 0 && refunded >= paid.amount
}

/**
 * The charge that pays anew ({@link isPaidAnew}) for the plan of an order
 * whose refund lands late, after the plan was left and taken again: the
 * plan's latest, in the time the order paid for. `null` for none, and for
 * one that was taken back whole itself.
 */
export async function chargeAnew(ctx: MutationCtx, paid: Doc<'billingOrders'>): Promise<Doc<'billingOrders'> | null> {
  const { subscriptionId, productId, periodEnd } = paid
  if (subscriptionId === null || productId === null || periodEnd === null) return null
  const later = ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId).gt('paidAt', paid.paidAt)).order('desc')
  for await (const charge of later) {
    if (charge.productId !== productId || !charge.announced) continue
    const again = charge.periodStart !== null && stillRuns(periodEnd, charge.periodStart) && await isPaidAnew(ctx, paid, charge)
    return again && !(await reversedOf(ctx, charge)).whole ? charge : null
  }
  return null
}

/** Put a plan's open grant under the charge that pays for it anew: what refunds of its first order had taken of it comes back, and the charge's own are taken. Answers how many credits left the balance, below zero for credits given back. */
export async function payAnew(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>, charge: Doc<'billingOrders'>): Promise<number> {
  await ctx.db.patch('billingCreditGrants', grant._id, { orderId: charge.orderId })
  const given = await takeBack(ctx, grant, await reversedOf(ctx, charge), true)
  return given + await takenAtLanding(ctx, (await ctx.db.get('billingCreditGrants', grant._id))!, charge)
}

/** Whose grants of a meter a subscription's plans made. */
interface PlanGrants {
  userId: string
  meterId: string
  subscriptionId: string
}

/** A plan's earlier grant a charge returns to, and whether the charge pays for it anew ({@link isPaidAnew}). */
interface PlanReturn {
  grant: Doc<'billingCreditGrants'>
  anew: boolean
}

/** The grants a subscription's orders paid for, newest first, each with its order. */
async function* paidGrants(ctx: MutationCtx, charge: Doc<'billingOrders'>, { userId, meterId, subscriptionId }: PlanGrants) {
  let read = 0
  const grants = ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', subscriptionId)).order('desc')
  for await (const grant of grants) {
    if (++read > PLAN_GRANTS_READ) break
    const paid = paidByOrder(grant, userId, meterId) ? await payerOf(ctx, { provider: charge.provider, orderId: grant.orderId }) : null
    if (paid) yield { grant, paid }
  }
}

/**
 * The grant a plan's `charge` returns to: the plan's own latest, when the
 * subscription left it and came back while the time that grant was paid
 * for still runs. A provider charges only the difference for such a
 * change, so the plan's credits come back as they were left, never whole.
 * One that refunds the old order and charges the plan whole again (`anew`, {@link isPaidAnew})
 * comes to the same: the credits never spent come back, paid for by the new
 * charge, and those spent on the refunded one are not granted twice.
 *
 * `null` grants the plan whole: its first charge, a renewal, a trial that
 * ended early, or a return once the time paid for is over. A return inside
 * one period is {@link changeWithin}'s: nothing of that period lapsed.
 */
export async function planGrantLeft(ctx: MutationCtx, charge: Doc<'billingOrders'>, { periodStart, ...of }: PlanGrants & { periodStart: number }): Promise<PlanReturn | null> {
  for await (const { grant, paid } of paidGrants(ctx, charge, of)) {
    if (paid.productId === charge.productId) {
      if (!stillRuns(paid.periodEnd ?? grant.at, periodStart) || (grant.trial && charge.amount > 0)) return null
      const anew = await isPaidAnew(ctx, paid, charge)
      return anew || returnsToPlan(paid, charge) || await otherPlanPaid(ctx, charge, paid.paidAt) ? { grant, anew } : null
    }
  }
  return null
}

/** The order of a subscription a grant names; `null` for none. */
async function orderOf(ctx: MutationCtx, subscriptionId: string, orderId: string | undefined): Promise<Doc<'billingOrders'> | null> {
  if (orderId === undefined) return null
  for await (const order of ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId)).order('desc')) if (order.orderId === orderId) return order
  return null
}

/** A yearly plan's month's key, `cycle:<subscriptionId>:<plan>:<month start>`, in its plan's part and its start; `null` for another grant's, and for a month's archived one. */
function monthKey(externalId: string): { plan: string, start: number } | null {
  const [, plan, start] = /^(cycle:.+:)(\d+)$/.exec(externalId) ?? []
  return plan ? { plan, start: Number(start) } : null
}

/** A plan's latest month of a subscription, and whether another plan granted credits since; `null` for none. */
async function monthBefore(ctx: MutationCtx, { userId, meterId, plan, subscriptionId }: PlanGrants & { plan: string }): Promise<{ grant: Doc<'billingCreditGrants'>, start: number, between: boolean } | null> {
  let between = false
  const grants = await ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', subscriptionId)).order('desc').take(PLAN_GRANTS_READ)
  for (const grant of grants.filter(each => each.userId === userId && each.meterId === meterId && each.source === 'plan')) {
    const month = monthKey(grant.externalId)
    if (month?.plan === plan) return { grant, start: month.start, between }
    between = true
  }
  return null
}

/**
 * The month a yearly plan's new one returns to, as {@link planGrantLeft}
 * does for an order's: the plan's own latest, still running where the new
 * one starts, with another plan taken in between. Only a provider that
 * starts a new period with each change gives the same month a new key.
 */
async function planMonthLeft(ctx: MutationCtx, { userId, meterId, externalId, paidBy }: Pick<GrantCreditsArgs, 'userId' | 'meterId' | 'externalId' | 'paidBy'>, charge: Doc<'billingOrders'> | null): Promise<PlanReturn | null> {
  const month = monthKey(externalId)
  if (!paidBy || !month) return null
  const { subscriptionId } = paidBy
  const before = await monthBefore(ctx, { userId, meterId, subscriptionId, plan: month.plan })
  if (!before || !stillRuns(addMonths(before.start, 1), month.start)) return null
  const { grant, between } = before
  const paid = await orderOf(ctx, subscriptionId, grant.orderId)
  if (!paid) return between ? { grant, anew: false } : null
  if (!between && !await otherPlanPaid(ctx, { ...paid, paidAt: charge?.paidAt ?? Date.now() }, paid.paidAt)) return null
  // Before the new charge is recorded: an order refunded whole is one the change replaces.
  return { grant, anew: charge ? await isPaidAnew(ctx, paid, charge) : (await reversedOf(ctx, paid)).whole }
}

/** One grant a subscription's plans made of a meter in one paid period: when it was paid for, and the plan's credits for a whole period. */
interface PeriodGrant {
  grant: Doc<'billingCreditGrants'>
  order: Doc<'billingOrders'> | null
  paidAt: number
  allowance: number
}

/** The bounds of a paid period, or of a yearly plan's month in it. */
interface Period { start: number, end: number }

/** Whether `grant` was made for `period`: by its own bounds, or for one of 0.7, which holds none, by the cycle of the meter it is open on. The provider's own two times, so a period that stayed is the same to the millisecond. */
const madeFor = (grant: Doc<'billingCreditGrants'>, meter: MeterState | undefined, { start, end }: Period): boolean => {
  const { cycleStart, cycleEnd } = grant.cycleStart !== undefined ? grant : grant.closed === undefined && meter ? meter : {}
  return cycleStart === start && cycleEnd === end
}

/** What a subscription's plans granted of a meter in one paid period, in the order it was paid for. */
async function periodGrants(ctx: MutationCtx, { userId, meterId, subscriptionId }: PlanGrants, period: Period): Promise<PeriodGrant[]> {
  const meter = (await entitlementRow(ctx, userId)).meters.find(entry => entry.meterId === meterId)
  const latest = await ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', subscriptionId)).order('desc').take(PLAN_GRANTS_READ)
  const made = latest.filter(grant => grant.userId === userId && grant.meterId === meterId && grant.source === 'plan' && madeFor(grant, meter, period))
  const held = await Promise.all(made.map(async (grant) => {
    const order = await orderOf(ctx, subscriptionId, grant.orderId)
    return { grant, order, paidAt: order?.paidAt ?? grant.at, allowance: grant.allowance ?? basisOf(grant) }
  }))
  return held.sort((one, other) => one.paidAt - other.paidAt)
}

/** `credits` for the share of a period left at `at`, rounded up to a whole one: the person's favour. */
const shareLeft = (credits: number, { start, end }: Period, at: number): number =>
  Math.ceil(Math.max(0, credits) * Math.min(end - start, Math.max(0, end - at)) / (end - start))

/** The most credits a whole period gives on any of the plans `held` in it, 0 for none. */
const mostOf = (held: PeriodGrant[]): number => Math.max(0, ...held.map(each => each.allowance))

/**
 * Whether what a refund took back whole still counts as granted when
 * `charge` is paid. The credits of the period's own first order do: a
 * change charges only the difference to them, however often. Not once a
 * charge pays for its plan anew ({@link isPaidAnew}). What a change had
 * added counts while its plan is the one `charge` changes; taken again
 * after another plan, its difference is paid for again.
 */
async function countsFor(ctx: MutationCtx, { grant, order, allowance }: PeriodGrant, charge: Doc<'billingOrders'>): Promise<boolean> {
  if (!grant.revoked || !order) return true
  if (order.productId === charge.productId && await isPaidAnew(ctx, order, charge)) return false
  if (basisOf(grant) >= allowance) return true
  return !await otherPlanPaid(ctx, { subscriptionId: charge.subscriptionId, productId: order.productId, paidAt: charge.paidAt - 1 }, order.paidAt)
}

/** What a charge inside a paid period grants, and whether it goes on top of what the period holds or is the first of it. */
interface PeriodChange { amount: number, onTop: boolean }

/** What the grants of later charges hold already of what `allowance` adds beyond `base`: they landed first, and were counted from less. */
function heldByLater(later: PeriodGrant[], period: Period, allowance: number, base: number): number {
  let held = 0
  let most = base
  for (const each of later.filter(entry => !entry.grant.revoked)) {
    held += Math.max(0, shareLeft(Math.min(allowance, each.allowance) - most, period, each.paidAt))
    most = Math.max(most, each.allowance)
  }
  return held
}

/**
 * What `charge` grants when it is of a period its subscription's plans
 * were in already: a change of plan that kept the paid period. What was
 * left stays, and the charge adds the difference between its plan's
 * credits and the most the period gave so far, for the share of the period
 * that was left when it was paid. An equal or a smaller plan adds nothing,
 * so changing back and forth earns nothing. Charges landing in any order
 * come to the same: one that lands after a later one grants what that one
 * did not count.
 *
 * Told by the stored subscription's period, never by the amount: a grant
 * of the same period for another plan's order, or, before that one landed or
 * where that plan had no credits on the meter, another plan's order inside
 * the period, or the provider's own word that the charge is a change
 * (`subscription_update`). `null` for any other
 * charge, whose plan is granted whole: the first one, a renewal, the first
 * payment after a trial, and a change that started a new period.
 */
export async function changeWithin(ctx: MutationCtx, charge: Doc<'billingOrders'>, { allowance, period, trial = false, ...of }: PlanGrants & { allowance: number, period: Period, trial?: boolean }): Promise<PeriodChange | null> {
  const held = await periodGrants(ctx, of, period)
  if (!trial && held.some(each => each.grant.trial)) return null
  const update = charge.reason === 'subscription_update'
  const changes = held.length > 0
    ? update || held.some(each => each.order !== null && each.order.productId !== charge.productId)
    : charge.paidAt > period.start + PERIOD_SLACK_MS && (update || await otherPlanPaid(ctx, charge, period.start - PERIOD_SLACK_MS))
  if (!changes) return null
  const before: PeriodGrant[] = []
  for (const each of held) if (each.paidAt <= charge.paidAt && await countsFor(ctx, each, charge)) before.push(each)
  const later = held.filter(each => each.paidAt > charge.paidAt)
  const base = mostOf(before)
  // The period's own first charge, landing after a change's: the plan's credits whole.
  const landsFirst = !update && held.length > 0 && held.length === later.length
  const added = landsFirst ? allowance : shareLeft(allowance - base, period, charge.paidAt)
  return { amount: Math.max(0, added - heldByLater(later, period, allowance, base)), onTop: held.length > 0 }
}

/**
 * {@link changeWithin} for a yearly plan's month, which the credit cycle
 * grants rather than an order: the months the subscription's other plans
 * have in the same month stay. A monthly plan's credits are none of them:
 * the year is a new period, paid in full. The change counts from its order, or from
 * now while that one has not landed: `payMonths` (pipeline.ts) then names
 * it as the month's payer. `null` with no other plan's month.
 */
async function monthWithin(ctx: MutationCtx, { userId, meterId, amount, paidBy, cycleStart, cycleEnd }: GrantCreditsArgs, order: Doc<'billingOrders'> | null): Promise<PeriodChange & { payer: Doc<'billingOrders'> | null } | null> {
  if (!paidBy || cycleStart === undefined || cycleEnd === undefined) return null
  const period = { start: cycleStart, end: cycleEnd }
  const held = (await periodGrants(ctx, { userId, meterId, subscriptionId: paidBy.subscriptionId }, period)).filter(each => monthKey(each.grant.externalId) !== null)
  if (held.length === 0) return null
  const payer = order && !held.some(each => each.grant.orderId === order.orderId) ? order : null
  return { amount: shareLeft(amount - mostOf(held), period, payer?.paidAt ?? Date.now()), onTop: true, payer }
}

/** Whether a plan's `charge` lands late: the subscription moved on, and the charge of the plan it moved to was paid after it and is granted already. */
export async function isOvertaken(ctx: MutationCtx, charge: Doc<'billingOrders'>, of: PlanGrants): Promise<boolean> {
  for await (const { paid } of paidGrants(ctx, charge, of)) return paid.productId !== charge.productId && paid.paidAt > charge.paidAt
  return false
}

/**
 * Whether the grant under `externalId` was made already: `'made'` under
 * that key, `'adopted'` when 0.6's grant of the month (`adopts`) takes the
 * key now, `null` when it is still to make.
 */
async function grantMade(ctx: MutationCtx, { userId, meterId, externalId, paidBy, adopts, cycleStart }: Pick<GrantCreditsArgs, 'userId' | 'meterId' | 'externalId' | 'paidBy' | 'adopts' | 'cycleStart'>): Promise<'made' | 'adopted' | null> {
  const made = await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()
  if (made) return 'made'
  const legacy = adopts ? await legacyMonth(ctx, userId, meterId, adopts, cycleStart ?? 0) : null
  if (!legacy) return null
  await ctx.db.patch('billingCreditGrants', legacy._id, { externalId, ...(paidBy ? { subscriptionId: paidBy.subscriptionId } : {}) })
  return 'adopted'
}

/** What {@link grantCreditsIn} takes: `grantCredits`'s arguments, and the subscription a plan's grant is for (the billing pipeline's), which its end lapses. `returnsTo`: the plan's earlier grant ({@link planGrantLeft}), of which only what was left is granted. `trial`: nothing was paid for it yet. `within`: a change of plan inside the paid period ({@link changeWithin}). */
type GrantCreditsArgs = ObjectType<typeof vGrantCredits> & { subscriptionId?: string, returnsTo?: PlanReturn, trial?: boolean, within?: PeriodChange }

/** A grant as it lands: `takenBack` is what refunds had already taken of the one it returns to, which never reaches the balance; `basis`, the credits that one was made with; `allowance`, the plan's own for a whole period. */
type LandingGrant = GrantCreditsArgs & { takenBack: number, basis?: number, allowance: number }

/** Whether nothing pays for a month any more: its pass is over, or all that was paid for a yearly plan's period was taken back. */
async function isUnpaid(ctx: MutationCtx, { pass, paidBy }: GrantCreditsArgs): Promise<boolean> {
  if (pass !== undefined && !await passRuns(ctx, pass, Date.now())) return true
  return paidBy !== undefined && (await periodReversed(ctx, paidBy)).whole
}

/** {@link grantCredits} in the caller's transaction: the billing pipeline's `order.grant`. `adopted`: a grant 0.6 made of the month took the key instead. */
export async function grantCreditsIn(ctx: MutationCtx, args: GrantCreditsArgs): Promise<{ granted: boolean, balance: number, adopted?: boolean }> {
  const { userId, meterId, amount, externalId, orderId, paidBy, adopts, cycleStart } = args
  if (!Number.isFinite(amount) || amount <= 0) throw new Error(`[nuxt-backend] ledger.grantCredits: \`amount\` must be a finite number above zero (got ${amount}).`)
  const row = await entitlementRow(ctx, userId)
  const index = row.meters.findIndex(meter => meter.meterId === meterId)
  const meter = index === -1 ? { meterId, consumedUnits: 0, creditedUnits: 0, balance: 0 } : row.meters[index]!
  const made = await grantMade(ctx, { userId, meterId, externalId, paidBy, adopts, cycleStart })
  if (made) return { granted: false, balance: meter.balance, ...(made === 'adopted' ? { adopted: true } : {}) }
  const order = await payerOf(ctx, args)
  if (await isUnpaid(ctx, args)) return { granted: false, balance: meter.balance }
  const month = await monthWithin(ctx, args, order)
  const within = month ?? args.within
  if (within) return landWithin(ctx, { row, index, meter }, { ...args, within }, month ? month.payer : order)
  const returnsTo = args.returnsTo ?? await planMonthLeft(ctx, args, order)
  if (returnsTo && returnsTo.grant.closed === undefined) return { granted: false, balance: await renewMonth(ctx, returnsTo.grant, args, order), adopted: true }
  const landed = await landGrant(ctx, { row, index, meter }, { ...args, allowance: amount, ...landingOf(returnsTo, amount) }, order?.orderId ?? orderId)
  return { granted: true, balance: landed.balance - await takenAtLanding(ctx, landed.grant, order, args.paidBy) }
}

/** Land what a change of plan inside a paid period adds: its own order's, whose refund alone takes it back. Nothing for an equal or a smaller plan. */
async function landWithin(ctx: MutationCtx, at: LandingAt, args: GrantCreditsArgs & { within: PeriodChange }, order: Doc<'billingOrders'> | null): Promise<{ granted: boolean, balance: number }> {
  const { amount } = args.within
  if (amount === 0) return { granted: false, balance: at.meter.balance }
  const landed = await landGrant(ctx, at, { ...args, amount, allowance: args.amount, takenBack: 0 }, order?.orderId)
  return { granted: true, balance: landed.balance - await takenAtLanding(ctx, landed.grant, order) }
}

/** Carry a plan's open month on as the one it returns to in a new period: under the new key, paid for by the new charge, or by the one that lands next ({@link payingOrder}). Answers the balance. */
async function renewMonth(ctx: MutationCtx, open: Doc<'billingCreditGrants'>, args: GrantCreditsArgs, charge: Doc<'billingOrders'> | null): Promise<number> {
  await ctx.db.patch('billingCreditGrants', open._id, { externalId: args.externalId, orderId: charge?.orderId, at: Date.now() })
  const renewed = (await ctx.db.get('billingCreditGrants', open._id))!
  await resumePlanGrant(ctx, renewed, args)
  await takenAtLanding(ctx, renewed, charge, args.paidBy)
  return (await entitlementRow(ctx, open.userId)).meters.find(meter => meter.meterId === open.meterId)?.balance ?? 0
}

/** The credits its order bought, whole: more than `amount` for a grant that came back with what was left of an earlier one. */
const basisOf = (grant: Doc<'billingCreditGrants'>): number => grant.basis ?? grant.amount

/** What lands of a closed grant a plan returns to: what was left of it, with what refunds had taken of it (nothing is left of one taken back whole). */
function leftOf(grant: Doc<'billingCreditGrants'>): { amount: number, takenBack: number, basis: number } {
  const takenBack = grant.takenBack ?? 0
  return { amount: takenBack + (grant.revoked ? 0 : grant.closed ?? 0), takenBack, basis: basisOf(grant) }
}

/** What lands of a closed grant whose plan is paid for anew: all of it that was never spent, whether it lapsed or its order's refund took it. */
const unspentOf = (grant: Doc<'billingCreditGrants'>): { amount: number, takenBack: number, basis: number } =>
  ({ amount: (grant.closed ?? 0) + (grant.takenBack ?? 0), takenBack: 0, basis: basisOf(grant) })

/** What lands of a grant: `amount` whole for a new one, else what the plan it returns to was left with. */
const landingOf = (returnsTo: PlanReturn | null, amount: number): { amount: number, takenBack: number, basis?: number } =>
  returnsTo ? (returnsTo.anew ? unspentOf : leftOf)(returnsTo.grant) : { amount, takenBack: 0 }

/** Take back, of a grant that just landed, the share its order's refunds held before it did, or those of a yearly plan's period (`paidBy`). Answers how many left the balance. */
async function takenAtLanding(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>, order: Doc<'billingOrders'> | null, paidBy?: GrantCreditsArgs['paidBy']): Promise<number> {
  return order ? takeBack(ctx, grant, paidBy ? await periodReversed(ctx, paidBy) : await reversedOf(ctx, order)) : 0
}

/** How many of `amount` credits, `unspends` when given back after a spend, were spent since the meter's last plan grant landed. What open reservations hold is not spent yet. */
async function unspendable(ctx: MutationCtx, row: Doc<'billingEntitlements'>, meter: MeterState, amount: number, unspends = false): Promise<number> {
  if (!unspends) return 0
  const plans = await planGrants(ctx, row.userId, meter, true)
  const held = sum(holdsOn(row, meter.meterId).map(heldOf))
  return Math.min(amount, Math.max(0, meter.consumedUnits - held - (plans.at(-1)?.consumedAtGrant ?? 0)))
}

/**
 * The open grants of the subscription's own paid period that a grant of it
 * leaves open, where one of its plans grants the year at once and the
 * other by the month: the year's, under the months of the plan it changed
 * to, and the month's, under the year's of that one.
 */
async function keptOfPeriod(ctx: MutationCtx, { userId, meterId, subscriptionId, paidBy, within, cycleStart, cycleEnd }: GrantCreditsArgs): Promise<string[]> {
  const of = paidBy?.subscriptionId ?? (within ? subscriptionId : undefined)
  if (of === undefined || cycleStart === undefined || cycleEnd === undefined) return []
  const grants = await ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', of)).order('desc').take(PLAN_GRANTS_READ)
  return grants.flatMap(({ userId: owner, meterId: on, closed, externalId, cycleStart: start, cycleEnd: end }) => {
    if (owner !== userId || on !== meterId || closed !== undefined || start === undefined || end === undefined) return []
    const kept = paidBy
      ? monthKey(externalId) === null && start > paidBy.since && end >= cycleEnd && end - start > cycleEnd - cycleStart
      : monthKey(externalId) !== null && start >= cycleStart && end <= cycleEnd
    return kept ? [externalId] : []
  })
}

/** Where a grant lands: the entity's row, and its meter's place and state in it. */
interface LandingAt { row: Doc<'billingEntitlements'>, index: number, meter: MeterState }

/** Insert a grant's row, with what it is of: its order, its subscription, and a plan's paid period and whole allowance. */
async function insertGrant(ctx: MutationCtx, args: LandingGrant, consumedAtGrant: number, orderId: string | undefined): Promise<Doc<'billingCreditGrants'>> {
  const { userId, meterId, amount, allowance, takenBack, basis, externalId, source, rollover, cycleStart, cycleEnd, trial } = args
  const id = await ctx.db.insert('billingCreditGrants', {
    userId, meterId, externalId, amount, source, rollover, consumedAtGrant, at: Date.now(),
    ...pick({ orderId: orderId || undefined, subscriptionId: (args.paidBy?.subscriptionId ?? args.subscriptionId) || undefined, trial: trial || undefined }),
    ...pick({ takenBack: takenBack || undefined, basis: basis === amount ? undefined : basis }),
    ...(source === 'plan' ? pick({ cycleStart, cycleEnd, allowance }) : {}),
  })
  return (await ctx.db.get('billingCreditGrants', id))!
}

/** Insert a grant and move its meter by it, after lapsing the meter's earlier plan grants where it is a plan's, and no addition to its period. */
async function landGrant(ctx: MutationCtx, { row, index, meter }: LandingAt, args: LandingGrant, orderId: string | undefined): Promise<{ grant: Doc<'billingCreditGrants'>, balance: number }> {
  const { userId, amount, takenBack, source, rollover, cycleStart, cycleEnd, keep = [], within, unspends } = args
  const lapsed = source === 'plan' && !within?.onTop ? await lapsePlanGrants(ctx, userId, meter, [...keep, ...await keptOfPeriod(ctx, args)]) : 0
  const grant = await insertGrant(ctx, args, meter.consumedUnits, orderId)
  const credited = amount - takenBack
  const balance = meter.balance - lapsed + credited
  const unspent = await unspendable(ctx, row, meter, credited, unspends)
  const consumedUnits = meter.consumedUnits - unspent
  // The meter rolls over when any of what it holds does: a pack on top of a
  // plan whose month lapses keeps `rollover`, so only the plan's part reads
  // as expiring at the cycle's end. A meter no plan grants has no cycle.
  const planned = source === 'plan' || meter.cycleEnd !== undefined
  const next = {
    ...meter,
    balance,
    consumedUnits,
    creditedUnits: meter.creditedUnits - lapsed + credited - unspent,
    ...(source === 'plan' ? pick({ cycleStart, cycleEnd }) : {}),
    ...(planned ? { rollover: rollover && source === 'plan' ? true : await carriesOver(ctx, userId, { ...meter, balance, consumedUnits }) } : {}),
  }
  const meters = index === -1 ? [...row.meters, next] : row.meters.map((entry, at) => at === index ? next : entry)
  await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: grant.at })
  return { grant, balance: next.balance }
}

/**
 * Bring a meter back to a plan whose credits are still open (they roll
 * over, or no plan with credits of its own came between): nothing is
 * granted, and what is left of the plan in between lapses, as it does where
 * credits land.
 */
export async function resumePlanGrant(ctx: MutationCtx, open: Doc<'billingCreditGrants'>, { cycleStart, cycleEnd, keep = [] }: Pick<GrantCreditsArgs, 'cycleStart' | 'cycleEnd' | 'keep'>): Promise<void> {
  const row = await entitlementRow(ctx, open.userId)
  const meter = row.meters.find(entry => entry.meterId === open.meterId)
  if (!meter) return
  const lapsed = await lapsePlanGrants(ctx, open.userId, meter, [...keep, open.externalId])
  // It is the new period's now: a change of plan in that one counts from it.
  await ctx.db.patch('billingCreditGrants', open._id, pick({ cycleStart, cycleEnd }))
  const left = { ...meter, balance: meter.balance - lapsed, creditedUnits: meter.creditedUnits - lapsed, ...pick({ cycleStart, cycleEnd }) }
  const next = { ...left, rollover: open.rollover || await carriesOver(ctx, open.userId, left) }
  await ctx.db.patch('billingEntitlements', row._id, { meters: row.meters.map(entry => entry === meter ? next : entry), updatedAt: Date.now() })
}

/**
 * Grant credits once per `externalId`, on a meter the row may not list yet.
 * A plan's grant (`source: 'plan'`) first lapses what is left of the
 * meter's earlier plan grants that do not roll over: a month's allowance
 * ends where the next begins, and what was spent since it landed came out
 * of it first. A yearly plan's month landing on another plan's of the same
 * month lapses nothing, and adds the difference ({@link changeWithin}).
 * `keep` names the grants that stay open: the monthly cycle's
 * other plans' of the same month. Answers whether the grant was new, and
 * the balance.
 */
export const grantCredits = mutation({
  args: vGrantCredits,
  returns: v.object({ granted: v.boolean(), balance: v.number(), adopted: v.optional(v.boolean()) }),
  handler: (ctx, args) => grantCreditsIn(ctx, args),
})

/**
 * Take a grant back whole, once, as a refund in full does (see
 * {@link takeBack}). Answers how many of its credits left the balance; `0`
 * for a grant never made or already closed.
 */
export const revokeGrant = mutation({
  args: { userId: v.string(), externalId: v.string() },
  returns: v.number(),
  handler: async (ctx, { userId, externalId }) => {
    const grant = await ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()
    return grant && grant.userId === userId ? await takeBack(ctx, grant, { whole: true, refunded: 0, paid: 0 }) : 0
  },
})

/** Credits 0.6 cached under the provider's own meter id, and the catalog's meter they move to. */
const vCarriedMeter = v.object({
  from: v.string(),
  to: v.string(),
  /**
   * The open period of each plan that grants on the meter, whose credits 0.6
   * has in the balance already: its month's key where the app's cycle grants
   * it, else the subscription whose order of the period pays for it.
   */
  plans: v.array(v.object({ units: v.number(), rollover: v.boolean(), cycleStart: v.number(), cycleEnd: v.optional(v.number()), externalId: v.optional(v.string()), paidBy: v.optional(v.object({ subscriptionId: v.string(), since: v.number() })) })),
  /** What each pack the catalog sells grants on the meter. */
  packs: v.array(v.object({ productId: v.string(), units: v.number(), rollover: v.boolean() })),
})

type CarriedPlan = ObjectType<{ plan: typeof vCarriedMeter }>['plan']['plans'][number]

/** A grant to stand behind carried credits: a plan's period, a pack's order, or the rest. */
type CarriedGrant = Pick<Doc<'billingCreditGrants'>, 'externalId' | 'amount' | 'source' | 'rollover' | 'orderId' | 'subscriptionId'>

const grantUnder = (ctx: MutationCtx, externalId: string) => ctx.db.query('billingCreditGrants').withIndex('externalId', q => q.eq('externalId', externalId)).first()

/** The entity's packs on the meter that no grant stands for yet, newest first, as many as `credited` can hold: none refunded, and no gift's, whose credits went to someone else. */
async function packsBought(ctx: MutationCtx, provider: Doc<'billingOrders'>['provider'], userId: string, { to, packs }: typeof vCarriedMeter.type, credited: number): Promise<CarriedGrant[]> {
  const bought: CarriedGrant[] = []
  let units = 0
  for await (const order of ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', userId)).order('desc')) {
    if (units >= credited) break
    const pack = order.provider === provider && packs.find(each => each.productId === order.productId)
    const externalId = `order:${provider}:${order.orderId}:${to}`
    if (!pack || order.metadata.giftId || order.status === 'refunded' || order.status === 'disputed' || await grantUnder(ctx, externalId)) continue
    units += pack.units
    bought.push({ externalId, amount: pack.units, source: 'pack', rollover: pack.rollover, orderId: order.orderId })
  }
  return bought
}

/** The grant a plan's open period has, under the key that period is granted by, so nothing grants it again. */
async function periodGrant(ctx: MutationCtx, provider: string, to: string, plan: CarriedPlan): Promise<CarriedGrant> {
  const order = plan.paidBy ? await payingOrder(ctx, plan.paidBy) : null
  const externalId = plan.externalId ?? (order ? `order:${provider}:${order.orderId}:${to}` : `carried:${provider}:${plan.paidBy?.subscriptionId}:${plan.cycleStart}:${to}`)
  return { externalId, amount: plan.units, source: 'plan', rollover: plan.rollover, ...(order ? { orderId: order.orderId } : {}), ...(plan.paidBy ? { subscriptionId: plan.paidBy.subscriptionId } : {}) }
}

/**
 * The grants that stand behind a meter's carried credits. What the entity's
 * packs were bought for is theirs first, so nobody loses credits they paid
 * for; what is beyond them, up to the open period's units, is the plan's,
 * which the next one lapses; the rest (gifts, rewards, credits by hand)
 * carries. What was spent came out of the plan's first. A period granted
 * here already (the resync ran before this carried anything, or the plan
 * renewed since) takes the place of 0.6's: what was left of that is
 * `dropped`, and the others stand for what is left of them alone.
 * `returned`, what 0.6 credited back with no benefit behind it, carries
 * with the rest.
 */
async function carriedGrants(ctx: MutationCtx, provider: Doc<'billingOrders'>['provider'], userId: string, carry: typeof vCarriedMeter.type, { credited, returned, spent: consumed }: { credited: number, returned: number, spent: number }): Promise<{ grants: CarriedGrant[], dropped: number, again: boolean }> {
  const bought = await packsBought(ctx, provider, userId, carry, credited)
  let planned = credited - Math.min(credited, bought.reduce((sum, pack) => sum + pack.amount, 0))
  let spent = consumed
  const periods = []
  for (const plan of carry.plans) {
    const grant = await periodGrant(ctx, provider, carry.to, plan)
    const amount = Math.min(planned, grant.amount)
    const left = amount - Math.min(amount, spent)
    planned -= amount
    spent -= amount - left
    periods.push({ grant, amount, left, made: await grantUnder(ctx, grant.externalId) !== null })
  }
  const again = periods.some(period => period.made)
  const grants = periods.filter(period => !period.made).map(({ grant, amount, left }) => ({ ...grant, amount: again ? left : amount }))
  let kept = credited + returned - periods.reduce((sum, period) => sum + period.amount, 0) - (again ? spent : 0)
  for (const pack of [...bought, { externalId: `carried:${provider}:${userId}:${carry.to}`, amount: kept, source: 'grant' as const, rollover: true }]) {
    const amount = Math.min(kept, pack.amount)
    if (amount > 0) grants.push({ ...pack, amount })
    kept -= Math.max(0, amount)
  }
  return { grants, dropped: periods.reduce((sum, period) => period.made ? sum + period.left : sum, 0), again }
}

/** Move one of 0.6's meters onto the catalog's: its balance, what was credited and spent of it, and the grants behind them. The row's meters after it. */
async function carryOne(ctx: MutationCtx, row: Doc<'billingEntitlements'>, meters: MeterState[], provider: Doc<'billingOrders'>['provider'], carry: typeof vCarriedMeter.type): Promise<MeterState[]> {
  const legacy = meters.find(meter => meter.meterId === carry.from)
  if (!legacy) return meters
  const { userId } = row
  const held = (row.pendingSpends ?? []).filter(hold => hold.meterId === carry.from).reduce((sum, hold) => sum + hold.amount, 0)
  // Below zero is overage, which 0.6 reported to the provider's meter as it was spent: taken from the next grant too, it would be paid twice.
  const balance = Math.max(legacy.balance, -held)
  const credited = Math.max(0, legacy.balance + legacy.consumedUnits)
  // 0.6 gave its welcome credits and refunds as usage below zero, which Polar counts as units not consumed, never as credited ones.
  const returned = Math.max(0, -legacy.consumedUnits)
  // Never credited, nor held: there is nothing to carry, and the period is still to grant.
  if (credited === 0 && returned === 0 && held === 0) return meters.filter(meter => meter !== legacy)
  const spent = credited + returned - balance
  const others = meters.filter(meter => meter.meterId !== carry.from && meter.meterId !== carry.to)
  const meter = meters.find(each => each.meterId === carry.to) ?? { meterId: carry.to, balance: 0, consumedUnits: 0, creditedUnits: 0 }
  // Only credited units can be a plan's: with none, its period is still to grant.
  const { grants, dropped, again } = credited + returned === 0 ? { grants: [], dropped: 0, again: false } : await carriedGrants(ctx, provider, userId, credited === 0 ? { ...carry, plans: [] } : carry, { credited, returned, spent })
  for (const grant of grants) await ctx.db.insert('billingCreditGrants', { userId, meterId: carry.to, ...grant, consumedAtGrant: meter.consumedUnits, at: Date.now() })
  const consumed = again ? held : spent
  const [period] = carry.plans
  const next: MeterState = {
    ...meter,
    balance: meter.balance + balance - dropped,
    consumedUnits: meter.consumedUnits + consumed,
    creditedUnits: meter.creditedUnits + balance - dropped + consumed,
    ...(period && !again ? pick({ cycleStart: period.cycleStart, cycleEnd: period.cycleEnd }) : {}),
  }
  return [...others, { ...next, ...(period ? { rollover: carry.plans.some(plan => plan.rollover) || await carriesOver(ctx, userId, next) } : {}) }]
}

/**
 * Move the credits 0.6 kept under the provider's own meter ids (Polar's)
 * onto the catalog's meters, where every spend and grant looks: `billing
 * resync`'s, once it read the entity's subscriptions and orders back. Each
 * balance lands as 0.6 showed it, with the grants behind it
 * ({@link carriedGrants}), and open holds follow it. The meters of no
 * catalog key are dropped once empty; one that still holds credits stays,
 * and is answered (`left`). Once: the moved meter is gone from the row.
 */
export const carryMeters = mutation({
  args: { provider: vBillingProvider, userId: v.string(), carry: v.array(vCarriedMeter), known: v.array(v.string()) },
  returns: v.object({ carried: v.boolean(), left: v.array(v.string()) }),
  handler: async (ctx, { provider, userId, carry, known }) => {
    const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', userId)).unique()
    if (!row) return { carried: false, left: [] }
    const moved = carry.filter(({ from }) => row.meters.some(meter => meter.meterId === from))
    const target = new Map(moved.map(({ from, to }) => [from, to]))
    const pendingSpends = row.pendingSpends?.map(hold => ({ ...hold, meterId: target.get(hold.meterId) ?? hold.meterId }))
    let meters: MeterState[] = row.meters
    for (const each of moved) meters = await carryOne(ctx, row, meters, provider, each)
    const isDead = (meter: MeterState) => !known.includes(meter.meterId) && meter.balance === 0 && !pendingSpends?.some(hold => hold.meterId === meter.meterId)
    meters = meters.filter(meter => !isDead(meter))
    if (moved.length > 0 || meters.length < row.meters.length) await ctx.db.patch('billingEntitlements', row._id, { meters, ...(pendingSpends ? { pendingSpends } : {}), updatedAt: Date.now() })
    return { carried: moved.length > 0, left: meters.map(meter => meter.meterId).filter(id => !known.includes(id)) }
  },
})

/**
 * What is taken back of everything paid for a yearly plan's period: a plan
 * change inside it adds an order for the difference, and a refund of that
 * one leaves the year's own standing. An order a later one paid anew
 * ({@link isPaidAnew}), or whose period a change replaced, pays for nothing.
 */
async function periodReversed(ctx: MutationCtx, { subscriptionId, since }: { subscriptionId: string, since: number }): Promise<OrderReversed> {
  const orders = await ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId).gte('paidAt', since)).collect()
  let paid = 0
  let refunded = 0
  for (const [at, order] of orders.entries()) {
    if (await replacedAt(ctx, order) !== null) continue
    let anew = false
    for (const later of orders.slice(at + 1)) anew ||= await isPaidAnew(ctx, order, later)
    if (anew) continue
    const reversed = await reversedOf(ctx, order)
    paid += order.amount
    refunded += reversed.whole ? order.amount : reversed.refunded
  }
  return { whole: refunded > 0 && refunded >= paid, refunded, paid }
}

/** The latest order of a subscription recorded since `since` that pays for its period, `null` before it arrives: never one of the period a change replaced, however soon after it. */
async function payingOrder(ctx: { db: QueryCtx['db'] }, { subscriptionId, since }: { subscriptionId: string, since: number }): Promise<Doc<'billingOrders'> | null> {
  const orders = ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId).gte('paidAt', since)).order('desc')
  for await (const order of orders) if (await replacedAt(ctx, order) === null) return order
  return null
}

/** When the subscription started a period that ends later than the one `order` paid for: a change (Creem's) or a renewal replaced it. `null` while the order's period is the subscription's. */
export async function replacedAt(ctx: { db: QueryCtx['db'] }, { provider, subscriptionId, periodEnd }: Doc<'billingOrders'>): Promise<number | null> {
  if (subscriptionId === null || periodEnd === null) return null
  const subscription = await ctx.db.query('billingSubscriptions').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', subscriptionId)).unique()
  return subscription?.currentPeriodEnd != null && subscription.currentPeriodEnd > periodEnd + 60_000 ? subscription.currentPeriodStart : null
}

/** What an order's refunds and disputes hold of it: all of it (`whole`), or `refunded` of the `paid` amount, both with the tax. */
export interface OrderReversed { whole: boolean, refunded: number, paid: number }

/**
 * What is taken back of an order now, from the reversals that count
 * against it: an open or a lost dispute holds all of it, and so do refunds
 * that add up to what was paid.
 */
export async function reversedOf(ctx: { db: QueryCtx['db'] }, order: Pick<Doc<'billingOrders'>, 'provider' | 'orderId' | 'amount'>): Promise<OrderReversed> {
  const reversals = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', order.provider).eq('orderId', order.orderId)).collect()
  const counted = reversals.filter(row => row.counted > 0)
  const refunded = counted.reduce((sum, row) => row.kind === 'refund' ? sum + row.counted : sum, 0)
  return { whole: counted.some(row => row.kind === 'dispute') || (refunded > 0 && refunded >= order.amount), refunded, paid: order.amount }
}

/** The credits of a grant of `amount` a refund holds: its share of what was paid, rounded down, or all of them. */
const shareOf = (amount: number, { whole, refunded, paid }: OrderReversed): number => whole ? amount : refunded > 0 ? Math.floor(amount * refunded / paid) : 0

/**
 * How much of a grant the balance can still give back, what was taken of it
 * before (`taken`) counted in: what was spent stays spent. Of what open
 * reservations hold, only as much as this grant still has unspent: settled
 * spends since it landed came out of it first. One held when the credits go
 * is reclaimed with them: released, it brings the balance back to where
 * they left it; settled, the meter stays short by that spend until the next
 * grant.
 */
function reclaimable(row: Doc<'billingEntitlements'> | null, grant: Doc<'billingCreditGrants'>, taken: number): number {
  const meter = row?.meters.find(entry => entry.meterId === grant.meterId)
  if (!row || !meter) return 0
  // What lapsed while it was held came of an earlier grant.
  const held = sum(holdsOn(row, grant.meterId).map(heldOf))
  const settledSince = Math.max(0, meter.consumedUnits - held - grant.consumedAtGrant)
  return Math.max(0, meter.balance + taken + Math.min(held, Math.max(0, grant.amount - settledSince)))
}

/**
 * Bring what is taken back of a grant to what its order's refunds and
 * disputes hold now ({@link reversedOf}): a target, never a step, so two
 * refunds in part come to what one of both would, and the same state again
 * moves nothing. Taking, as many credits leave as the balance still holds;
 * `giving` (a refund that failed, a dispute that was won) only ever gives
 * back, down to what the refunds left hold. A grant taken back whole closes
 * (`revoked`); one in part stays open, less that part (`takenBack`), and
 * lapses as any other. One that lapsed is left as it is: its credits are
 * gone, or would be; so is a pack its buyer withdrew from, whose credits went
 * with the withdrawal, whatever its refund does. Answers how many left the
 * balance, below zero for credits given back.
 */
export async function takeBack(ctx: MutationCtx, grant: Doc<'billingCreditGrants'>, reversed: OrderReversed, giving = false): Promise<number> {
  if (grant.withdrawn) return 0
  if (grant.closed !== undefined && (!grant.revoked || reversed.whole)) return 0
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', grant.userId)).unique()
  const taken = grant.closed ?? grant.takenBack ?? 0
  // Its share of what the order bought, of which this grant holds no more than its own.
  const target = Math.min(grant.amount, shareOf(basisOf(grant), reversed))
  const next = giving ? Math.min(taken, target) : Math.max(taken, Math.min(target, reclaimable(row, grant, taken)))
  await ctx.db.patch('billingCreditGrants', grant._id, reversed.whole
    ? { closed: next, revoked: true, takenBack: undefined }
    : { closed: undefined, revoked: undefined, takenBack: next > 0 ? next : undefined })
  const moved = next - taken
  if (moved === 0 || !row?.meters.some(meter => meter.meterId === grant.meterId)) return 0
  const meters = row.meters.map(meter => meter.meterId === grant.meterId ? { ...meter, balance: meter.balance - moved, creditedUnits: meter.creditedUnits - moved } : meter)
  await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: Date.now() })
  return moved
}

/** The credits a pack's order granted (`total`), what its refunds left of them (`kept`), and how many of those the balance still holds (`unused`). */
export interface PackCredits { total: number, kept: number, unused: number }

/**
 * What is left of a pack: as many of its credits as the balance holds, so
 * the credits a person had for free count as spent first. What an open
 * reservation holds is at work, so it counts as used.
 */
async function packGrants(ctx: { db: QueryCtx['db'] }, order: Pick<Doc<'billingOrders'>, 'entityId' | 'orderId'>) {
  const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', order.entityId)).unique()
  const grants = await ctx.db.query('billingCreditGrants').withIndex('userId_orderId', q => q.eq('userId', order.entityId).eq('orderId', order.orderId)).collect()
  return grants.filter(grant => grant.source === 'pack' && grant.closed === undefined).map((grant) => {
    const balance = Math.max(0, row?.meters.find(meter => meter.meterId === grant.meterId)?.balance ?? 0)
    const kept = grant.amount - (grant.takenBack ?? 0)
    return { grant, kept, unused: Math.min(kept, balance) }
  })
}

/** What is left of the pack an order bought: {@link packGrants}. */
export async function packCreditsOf(ctx: { db: QueryCtx['db'] }, order: Pick<Doc<'billingOrders'>, 'entityId' | 'orderId'>): Promise<PackCredits> {
  const grants = await packGrants(ctx, order)
  return {
    total: grants.reduce((sum, { grant }) => sum + grant.amount, 0),
    kept: grants.reduce((sum, { kept }) => sum + kept, 0),
    unused: grants.reduce((sum, { unused }) => sum + unused, 0),
  }
}

/**
 * Take what is left of a pack off the balance, for a withdrawal: at once, so
 * no credit is spent while its money is on the way back. That settles the
 * pack's credits: the refund that follows moves no more ({@link takeBack}).
 */
export async function takeUnusedPack(ctx: MutationCtx, order: Pick<Doc<'billingOrders'>, 'entityId' | 'orderId'>): Promise<void> {
  for (const { grant, unused } of await packGrants(ctx, order)) {
    await ctx.db.patch('billingCreditGrants', grant._id, { withdrawn: true, takenBack: (grant.takenBack ?? 0) + unused })
    const row = await ctx.db.query('billingEntitlements').withIndex('userId', q => q.eq('userId', grant.userId)).unique()
    if (!row || unused === 0) continue
    const meters = row.meters.map(meter => meter.meterId === grant.meterId ? { ...meter, balance: meter.balance - unused, creditedUnits: meter.creditedUnits - unused } : meter)
    await ctx.db.patch('billingEntitlements', row._id, { meters, updatedAt: Date.now() })
  }
}

/**
 * End a subscription's plan credits: what is left of each open plan grant it
 * or one of its orders made lapses. Credits that roll over stay, but those
 * of a plan its buyer withdrew from: their money goes back. Again, nothing
 * more.
 */
export async function lapseSubscriptionIn(ctx: MutationCtx, provider: string, entityId: string, subscriptionId: string): Promise<void> {
  const orders = new Set((await ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId)).collect()).filter(order => order.provider === provider).map(order => order.orderId))
  const withdrawn = await ctx.db.query('billingWithdrawals').withIndex('subscriptionId', q => q.eq('subscriptionId', subscriptionId)).first() !== null
  await lapseWhere(ctx, entityId, grant => grant.subscriptionId === subscriptionId || (grant.orderId !== undefined && orders.has(grant.orderId)), withdrawn)
}

/**
 * The credits a plan's paid `orders` bought, once the plan ended, and how
 * many of them were not used. Of a yearly plan granted by the month, the
 * order paid for twelve such months: those that never came count as not used.
 */
export async function planCreditsOf(ctx: { db: QueryCtx['db'] }, subscriptionId: string, orders: ReadonlySet<string>): Promise<PackCredits> {
  const grants = await ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', subscriptionId)).order('desc').take(PLAN_GRANTS_READ)
  const credits: PackCredits = { total: 0, kept: 0, unused: 0 }
  for (const grant of grants) {
    if (grant.source !== 'plan' || grant.orderId === undefined || !orders.has(grant.orderId)) continue
    const ahead = monthKey(grant.externalId) === null ? 0 : grant.amount * 11
    credits.total += grant.amount + ahead
    credits.kept += grant.amount - (grant.takenBack ?? 0) + ahead
    credits.unused += (grant.closed ?? 0) + ahead
  }
  return credits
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

/** How many rows of an entity one transaction of {@link forgetEntity} deletes. */
const FORGET_BATCH = 500

/** Delete the rows, and answer how many they were. */
async function dropRows<Table extends TableNames>(ctx: MutationCtx, table: Table, rows: Array<{ _id: GenericId<Table> }>): Promise<number> {
  for (const row of rows) await ctx.db.delete(table, row._id)
  return rows.length
}

/** What deletes everything kept of an entity here, each at most `count` rows of a table. */
const ENTITY_ROWS: ReadonlyArray<(ctx: MutationCtx, entityId: string, count: number) => Promise<number>> = [
  async (ctx, entityId, count) => dropRows(ctx, 'billingCustomers', await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingPlannedChanges', await ctx.db.query('billingPlannedChanges').withIndex('entityId', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingSubscriptions', await ctx.db.query('billingSubscriptions').withIndex('entityId_endedAt', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingOrders', await ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingReversals', await ctx.db.query('billingReversals').withIndex('entityId_createdAt', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingCreditGrants', await ctx.db.query('billingCreditGrants').withIndex('userId_meterId', q => q.eq('userId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingCheckouts', await ctx.db.query('billingCheckouts').withIndex('entityId_productId_status', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingEffects', await ctx.db.query('billingEffects').withIndex('entityId_createdAt', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingCommerceCustomers', await ctx.db.query('billingCommerceCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId)).take(count)),
  async (ctx, entityId, count) => dropRows(ctx, 'billingCommerceOrders', await ctx.db.query('billingCommerceOrders').withIndex('entityId_createdAt', q => q.eq('entityId', entityId)).take(count)),
  // Last: a row for each spend, far more than of anything else.
  async (ctx, entityId, count) => dropRows(ctx, 'billingUsage', await ctx.db.query('billingUsage').withIndex('userId_at', q => q.eq('userId', entityId)).take(count)),
]

/**
 * Forget a billing entity's records here (an account's erasure): its
 * customers, subscriptions, orders, refunds, grants, usage, checkouts and
 * the outbox's effects, and what 0.6's adapters kept of it until their
 * migration ran. {@link FORGET_BATCH} rows at a time: what is left goes in
 * transactions of its own right after. The provider, the merchant of
 * record, keeps what tax law has it keep.
 */
export const forgetEntity = mutation({
  args: { entityId: v.string() },
  returns: v.null(),
  handler: async (ctx, { entityId }): Promise<null> => {
    let left = FORGET_BATCH
    for (const drop of ENTITY_ROWS) {
      if (left === 0) break
      left -= await drop(ctx, entityId, left)
    }
    if (left === 0) await ctx.scheduler.runAfter(0, api.ledger.forgetEntity, { entityId })
    return null
  },
})
