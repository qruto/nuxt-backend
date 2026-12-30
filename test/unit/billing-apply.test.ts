import type { ObjectType } from 'convex/values'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { billingOrderFields, billingReversalFields, billingSubscriptionFields } from '#hub/component-schema'
import { applyOrder, applyRefund, applySubscription, entityOf, heldRefund, keepsPlan, namedEntity, subscriptionChanges, wakeAtOf } from '../../src/convex/billing/pipeline/apply'
import type { IncomingOrder, IncomingRefund, IncomingSubscription, OrderRow, Ownership, RefundRow, SubscriptionRow } from '../../src/convex/billing/pipeline/apply'
import type { ProviderOrder, Refund, ProviderSubscription } from '../../src/convex/billing/providers/records'

// The billing pipeline's state machine (pipeline/apply.ts), with no Convex
// and no provider: what a delivery does to a stored row, in every order the
// providers were seen to deliver in. Each case names the live bug or the
// ruling it holds: "Dec 8" is the live checks of Dodo and Creem, "open" an
// item #292 left on main, "research" the billing components review,
// "review" the review of PR #304. The same rules run through each adapter
// in billing-provider-suite.ts.

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1)

const subscription = (over: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
  id: 'sub_1',
  customerId: 'cus_1',
  entityId: 'entity_1',
  productId: 'prod_pro',
  status: 'active',
  cancelAtPeriodEnd: false,
  currentPeriodStart: T0,
  currentPeriodEnd: T0 + 30 * DAY,
  trialEnd: null,
  endedAt: null,
  amount: 1900,
  currency: 'eur',
  pendingChange: null,
  resumesAt: null,
  updatedAt: null,
  ...over,
})

/** A state a webhook delivered. */
const delivered = (version: number, over: Partial<ProviderSubscription> = {}): IncomingSubscription => ({ subscription: subscription(over), entityId: 'entity_1', provider: 'dodo', version, source: 'delivery' })
/** The provider's own answer: a refetch, a resync. */
const read = (version: number, over: Partial<ProviderSubscription> = {}): IncomingSubscription => ({ ...delivered(version, over), source: 'read' })
/** A state of the catalog's free product. */
const free = (state: IncomingSubscription): IncomingSubscription => ({ ...state, subscription: { ...state.subscription, productId: 'prod_free', amount: 0 }, free: true })

/** Apply states in the order given, as the one mutation would, and collect what each came to. */
function run(states: IncomingSubscription[]) {
  let row = null as SubscriptionRow | null
  const outcomes: string[] = []
  const effects: string[] = []
  const ledger: string[] = []
  for (const state of states) {
    const applied = applySubscription(row, state)
    outcomes.push(applied.outcome)
    effects.push(...applied.effects.map(effect => effect.kind))
    ledger.push(...applied.ledger.map(move => move.kind))
    if (applied.write?.kind === 'row') row = applied.write.row
    else if (applied.write && row) row = { ...row, providerUpdatedAt: applied.write.providerUpdatedAt }
  }
  if (!row) throw new Error('No state was stored.')
  return { row, outcomes, effects, ledger }
}

describe('the rows the functions take', () => {
  it('are the tables\' own fields', () => {
    expectTypeOf<SubscriptionRow>().toEqualTypeOf<ObjectType<typeof billingSubscriptionFields>>()
    expectTypeOf<Omit<OrderRow, 'status' | 'refundedAmount' | 'announced'>>().toEqualTypeOf<ObjectType<typeof billingOrderFields>>()
    expectTypeOf<Omit<RefundRow, 'entityId' | 'counted'>>().toEqualTypeOf<ObjectType<typeof billingReversalFields>>()
  })
})

describe('a subscription\'s state', () => {
  it('is never stored from a delivery\'s payload alone: the provider is asked first (review: a retried old delivery)', () => {
    expect(applySubscription(null, delivered(1))).toEqual({ ledger: [], effects: [], outcome: 'refetch', refetch: { kind: 'subscription', id: 'sub_1' } })
    expect(applySubscription(null, delivered(1, { status: 'ended', endedAt: T0, currentPeriodEnd: null })).outcome).toBe('refetch')
  })

  it('starts once, from the provider\'s answer, and moves no credit of its own', () => {
    const { row, outcomes, effects, ledger } = run([read(1)])
    expect(outcomes).toEqual(['applied'])
    expect(effects).toEqual(['subscription.created'])
    // A subscription moves no credit: its paid order grants.
    expect(ledger).toEqual([])
    expect(row).toMatchObject({ subscriptionId: 'sub_1', entityId: 'entity_1', status: 'active', free: false, activated: true, providerUpdatedAt: 1 })
  })

  it('records a failed renewal once when two deliveries say it (Dec 8: Dodo sends subscription.updated beside subscription.on_hold)', () => {
    const { outcomes, effects, ledger } = run([read(1), delivered(2, { status: 'past_due' }), delivered(2, { status: 'past_due' })])
    expect(outcomes).toEqual(['applied', 'applied', 'unchanged'])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due'])
    expect(ledger).toEqual([])
  })

  it('drops a state older than the stored one (open: an older subscription.paid after a newer update)', () => {
    const { row, outcomes } = run([read(1), delivered(5, { cancelAtPeriodEnd: true }), delivered(3)])
    expect(outcomes).toEqual(['applied', 'applied', 'stale'])
    expect(row.cancelAtPeriodEnd).toBe(true)
  })

  it('never lets a stale snapshot bring a failed renewal back to active (open: the noted state was not versioned)', () => {
    const { row, outcomes, effects } = run([read(1), delivered(4, { status: 'past_due' }), delivered(2), delivered(4, { status: 'past_due' })])
    expect(outcomes).toEqual(['applied', 'applied', 'stale', 'unchanged'])
    expect(row.status).toBe('past_due')
    expect(effects.filter(kind => kind === 'subscription.past_due')).toHaveLength(1)
  })

  it('moves the version on a newer repeat, so an older state in between stays older', () => {
    // Canceled at 2 and taken back at 3; the delivery of 3 arrives first and repeats the stored state.
    const { row, outcomes, effects } = run([read(1), delivered(3), delivered(2, { cancelAtPeriodEnd: true })])
    expect(outcomes).toEqual(['applied', 'unchanged', 'stale'])
    expect(row).toMatchObject({ cancelAtPeriodEnd: false, providerUpdatedAt: 3 })
    expect(effects).toEqual(['subscription.created'])
  })

  it('writes nothing for the same state at the same version', () => {
    const { row } = run([read(1)])
    expect(applySubscription(row, delivered(1))).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
    expect(applySubscription(row, read(1))).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
  })

  it('does not apply another state at the row\'s own version from a delivery: the two cannot be ordered, so the subscription is read (review)', () => {
    const { row, outcomes } = run([read(1), delivered(1, { cancelAtPeriodEnd: true })])
    expect(outcomes).toEqual(['applied', 'refetch'])
    expect(row.cancelAtPeriodEnd).toBe(false)
    expect(applySubscription(row, delivered(1, { cancelAtPeriodEnd: true }))).toEqual({ ledger: [], effects: [], outcome: 'refetch', refetch: { kind: 'subscription', id: 'sub_1' } })
    // The provider's own answer at that version is the state.
    expect(applySubscription(row, read(1, { cancelAtPeriodEnd: true }))).toMatchObject({ outcome: 'applied', write: { kind: 'row', row: { cancelAtPeriodEnd: true } } })
  })

  it('never comes back once it ended, and its plan\'s credits lapse (research)', () => {
    const { row, outcomes, effects, ledger } = run([read(1), delivered(2, { status: 'ended', endedAt: T0 + DAY, currentPeriodEnd: null }), delivered(9), read(10)])
    expect(outcomes).toEqual(['applied', 'applied', 'final', 'final'])
    expect(row.status).toBe('ended')
    expect(effects).toEqual(['subscription.created', 'subscription.ended'])
    expect(ledger).toEqual(['plan.lapse'])
  })

  it('keeps one first read ended, so a late creation cannot start it (research: a deletion before the row exists)', () => {
    const { row, outcomes, effects, ledger } = run([read(5, { status: 'ended', endedAt: T0, currentPeriodEnd: null }), delivered(1), delivered(9)])
    expect(outcomes).toEqual(['applied', 'final', 'final'])
    expect(row.status).toBe('ended')
    expect([effects, ledger]).toEqual([[], []])
  })

  it('names a renewal and a plan change, and grants neither: each one\'s paid order does', () => {
    const renewed = run([read(1), delivered(2, { currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY })])
    expect(renewed.effects).toEqual(['subscription.created', 'subscription.renewed'])
    const upgraded = applySubscription(renewed.row, delivered(3, { productId: 'prod_pro_yearly', currentPeriodStart: T0 + 40 * DAY, currentPeriodEnd: T0 + 405 * DAY }))
    expect(upgraded.effects.map(effect => effect.kind)).toEqual(['subscription.plan_changed'])
    expect([...renewed.ledger, ...upgraded.ledger]).toEqual([])
  })

  it('a renewal that fails and is then paid: the plan is kept throughout, and only the paid order grants', () => {
    const next = { currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY }
    const { row, effects, ledger } = run([read(1), delivered(2, { status: 'past_due', ...next }), delivered(3, next)])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due', 'subscription.recovered'])
    expect(ledger).toEqual([])
    // The failed charge made no order, so nothing was granted for the new period until this one.
    const recovery = applyOrder(null, charge(3, { id: 'ord_2', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY }), row)
    expect(recovery.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_pro', subscriptionId: 'sub_1', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY }])
    // The previous period's order, first seen now: stored and announced, and it grants nothing; one a moment early still grants.
    const late = applyOrder(null, charge(4, { id: 'ord_1' }), row)
    expect([late.outcome, late.ledger, late.effects.map(effect => effect.kind)]).toEqual(['applied', [], ['order.paid']])
    expect(applyOrder(null, charge(4, { id: 'ord_3', periodStart: T0 + 30 * DAY - 1000 }), row).ledger).toHaveLength(1)
  })

  it('a renewal that fails and then ends: nothing is granted, and the plan and its credits go with the subscription', () => {
    const { row, effects, ledger } = run([read(1), delivered(2, { status: 'past_due' }), delivered(3, { status: 'ended', endedAt: T0 + 37 * DAY, currentPeriodEnd: null })])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due', 'subscription.ended'])
    expect(ledger).toEqual(['plan.lapse'])
    expect(keepsPlan(row, T0 + 38 * DAY)).toBe(false)
  })

  it('keeps the plan\'s features while trialing, active or past_due; a paused one until the period it paid for ends; a free one never', () => {
    const { row } = run([read(1)])
    const at = T0 + DAY
    expect((['trialing', 'active', 'past_due', 'incomplete', 'ended'] as const).map(status => keepsPlan({ ...row, status }, at))).toEqual([true, true, true, false, false])
    const paused = { ...row, status: 'paused' as const }
    expect(keepsPlan(paused, T0 + 30 * DAY - 1)).toBe(true)
    expect(keepsPlan(paused, T0 + 30 * DAY)).toBe(false)
    expect(keepsPlan({ ...paused, currentPeriodEnd: null }, at)).toBe(false)
    expect(keepsPlan({ ...row, free: true }, at)).toBe(false)
  })

  it('reads a subscription of the free product that the records do not hold as no paid plan: nothing stored, owed or asked', () => {
    expect(applySubscription(null, free(delivered(1)))).toEqual({ ledger: [], effects: [], outcome: 'free' })
    expect(applySubscription(null, free(read(1)))).toEqual({ ledger: [], effects: [], outcome: 'free' })
    // Its cycle's order, which Polar bills at 0, is no order either.
    expect(applyOrder(null, { ...charge(1, { amount: 0, productId: 'prod_free' }), free: true })).toEqual({ ledger: [], effects: [], outcome: 'free' })
  })

  it('keeps the row of a paid plan that moved to the free product: the plan ended, the subscription did not, and paid again it starts again (review: free, paid, free, paid)', () => {
    const downgraded = run([read(1), free(delivered(2))])
    expect(downgraded.row).toMatchObject({ status: 'active', free: true, endedAt: null, productId: 'prod_free', providerUpdatedAt: 2 })
    expect(downgraded.effects).toEqual(['subscription.created', 'subscription.ended'])
    expect(downgraded.ledger).toEqual(['plan.lapse'])
    const { row, outcomes, effects } = run([read(1), free(delivered(2)), free(delivered(3)), delivered(4), free(delivered(5)), delivered(6)])
    expect(outcomes).toEqual(['applied', 'applied', 'unchanged', 'applied', 'applied', 'applied'])
    expect(effects).toEqual(['subscription.created', 'subscription.ended', 'subscription.created', 'subscription.ended', 'subscription.created'])
    expect(row).toMatchObject({ status: 'active', free: false, productId: 'prod_pro' })
  })

  it('incomplete, then the free product, then paid: the plan starts when it is paid (review)', () => {
    const { row, outcomes, effects } = run([read(1, { status: 'incomplete' }), free(delivered(2)), delivered(3)])
    expect(outcomes).toEqual(['applied', 'applied', 'applied'])
    expect(effects).toEqual(['subscription.created'])
    expect(row).toMatchObject({ status: 'active', free: false })
  })

  it('names each change of one delivery, in order', () => {
    const before = run([read(1, { status: 'trialing', trialEnd: T0 + 7 * DAY })]).row
    const after = { ...before, status: 'active' as const, cancelAtPeriodEnd: true, pendingChange: { productId: 'prod_basic', appliesAt: T0 + 30 * DAY } }
    expect(subscriptionChanges(before, after)).toEqual(['subscription.activated', 'subscription.canceled', 'subscription.change_scheduled'])
    expect(subscriptionChanges(null, { ...before, status: 'incomplete' })).toEqual([])
    expect(subscriptionChanges({ ...before, status: 'incomplete' }, before)).toEqual(['subscription.created'])
  })

  it('activates a trial whose first charge failed before it went through, once (review: trialing, past_due, active)', () => {
    const trial = { trialEnd: T0 + 7 * DAY }
    const { row, effects } = run([read(1, { status: 'trialing', ...trial }), delivered(2, { status: 'past_due', ...trial }), delivered(3, trial), delivered(4, { status: 'past_due', ...trial }), delivered(5, trial)])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due', 'subscription.recovered', 'subscription.activated', 'subscription.past_due', 'subscription.recovered'])
    expect(row.activated).toBe(true)
    // A paid state that names no trial closes one the row still holds, whatever its status was: there is no trial after the paid period began.
    const paid = { status: 'active', trialEnd: null, currentPeriodStart: T0 + DAY, currentPeriodEnd: T0 + 32 * DAY } as const
    const stale = run([read(1, { status: 'active', trialEnd: T0 + 7 * DAY }), delivered(2, paid)]).row
    expect(stale).toMatchObject({ status: 'active', trialEnd: T0 + DAY })
    // One that was over by then keeps its own end.
    expect(run([read(1, { status: 'active', trialEnd: T0 - DAY }), delivered(2, paid)]).row).toMatchObject({ trialEnd: T0 - DAY })
    // One first seen past its trial was charged before the records knew it.
    expect(run([read(1, { status: 'past_due' }), delivered(2)]).effects).toEqual(['subscription.created', 'subscription.recovered'])
    expect(run([read(1, { status: 'past_due', ...trial }), delivered(2, trial)]).effects).toEqual(['subscription.created', 'subscription.recovered', 'subscription.activated'])
  })

  it('keeps the start of a paid period while its plan and its end stay, and never takes a trial for the paid one', () => {
    const moved = { currentPeriodStart: T0 + DAY, currentPeriodEnd: T0 + 30 * DAY }
    const paid = { currentPeriodStart: T0, currentPeriodEnd: T0 + 30 * DAY }
    const declined = run([read(1, paid), delivered(2, moved)])
    expect(declined.row).toMatchObject(paid)
    expect(declined.effects).toEqual(['subscription.created'])
    // Another plan, or another end, is another period.
    expect(run([read(1, paid), delivered(2, { ...moved, productId: 'prod_team' })]).row).toMatchObject(moved)
    const renewed = run([read(1, paid), delivered(2, { currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY })])
    expect(renewed.row.currentPeriodStart).toBe(T0 + 30 * DAY)
    expect(renewed.effects).toEqual(['subscription.created', 'subscription.renewed'])
    // A trial and what is paid after it can end together where the provider names no trial any more.
    expect(run([read(1, { status: 'trialing', trialEnd: paid.currentPeriodEnd, ...paid }), delivered(2, { status: 'active', trialEnd: null, ...moved })]).row).toMatchObject({ ...moved, trialEnd: T0 + DAY })
  })

  it('names a pending change scheduled again for another product or another day, and not one that stayed (review)', () => {
    const change = (productId: string, appliesAt = T0 + 30 * DAY) => ({ pendingChange: { productId, appliesAt } })
    const { effects } = run([read(1), delivered(2, change('prod_basic')), delivered(3, change('prod_team')), delivered(4, change('prod_team', T0 + 60 * DAY)), delivered(5, { ...change('prod_team', T0 + 60 * DAY), cancelAtPeriodEnd: true }), delivered(6, { cancelAtPeriodEnd: true })])
    expect(effects).toEqual(['subscription.created', 'subscription.change_scheduled', 'subscription.change_scheduled', 'subscription.change_scheduled', 'subscription.canceled', 'subscription.change_canceled'])
  })

  it('keys an effect by the provider, the row, the change and its version, not by the delivery (Dec 8: Creem\'s manual resend has a new delivery id)', () => {
    const first = applySubscription(null, read(1))
    const row = first.write?.kind === 'row' ? first.write.row : null
    const canceled = applySubscription(row, delivered(2, { cancelAtPeriodEnd: true }))
    expect(first.effects.map(effect => effect.id)).toEqual(['sub:dodo:sub_1:subscription.created:1'])
    expect(canceled.effects.map(effect => effect.id)).toEqual(['sub:dodo:sub_1:subscription.canceled:2'])
    // The same state again, under any delivery id, finds nothing changed.
    expect(applySubscription(canceled.write?.kind === 'row' ? canceled.write.row : null, delivered(2, { cancelAtPeriodEnd: true })).effects).toEqual([])
    // The same id at another provider is another subscription's effect.
    expect(applySubscription(null, { ...read(1), provider: 'creem' }).effects.map(effect => effect.id)).toEqual(['sub:creem:sub_1:subscription.created:1'])
  })

  it('keeps the entity it was first written for', () => {
    const { row } = run([read(1), { ...delivered(2, { cancelAtPeriodEnd: true }), entityId: 'entity_2' }])
    expect(row.entityId).toBe('entity_1')
  })

  it('asks for a read when a trial ends, when the period a paused one paid for ends, and when the pause does', () => {
    const trialing = run([read(1, { status: 'trialing', trialEnd: T0 + 7 * DAY })]).row
    expect(wakeAtOf(trialing, T0)).toBe(T0 + 7 * DAY)
    const paused = { ...trialing, status: 'paused' as const, resumesAt: T0 + 44 * DAY }
    expect(wakeAtOf(paused, T0)).toBe(T0 + 30 * DAY)
    expect(wakeAtOf(paused, T0 + 30 * DAY)).toBe(T0 + 44 * DAY)
    expect(wakeAtOf(paused, T0 + 44 * DAY)).toBeNull()
    expect(wakeAtOf({ ...paused, resumesAt: null }, T0 + 31 * DAY)).toBeNull()
    expect(wakeAtOf({ ...trialing, status: 'active' }, T0)).toBeNull()
  })
})

const order = (over: Partial<ProviderOrder> = {}): ProviderOrder => ({
  id: 'ord_1',
  customerId: 'cus_1',
  entityId: 'entity_1',
  productId: 'prod_pack',
  subscriptionId: null,
  checkoutId: 'chk_1',
  reason: 'purchase',
  amount: 1000,
  taxAmount: 190,
  currency: 'eur',
  invoiceNumber: null,
  periodStart: null,
  periodEnd: null,
  paidAt: T0,
  metadata: {},
  updatedAt: null,
  ...over,
})

/** A one-time purchase's payment, as a delivery carries it. */
const purchase = (version: number, over: Partial<ProviderOrder> = {}): IncomingOrder => ({ order: order(over), entityId: 'entity_1', provider: 'stripe', version, source: 'delivery' })
/** A charge of the subscription above. */
const charge = (version: number, over: Partial<ProviderOrder> = {}): IncomingOrder => purchase(version, { subscriptionId: 'sub_1', productId: 'prod_pro', reason: 'subscription_cycle', periodStart: T0, periodEnd: T0 + 30 * DAY, ...over })

const refund = (over: Partial<Refund> = {}): Refund => ({ id: 'ref_1', kind: 'refund', orderId: 'ord_1', status: 'succeeded', amount: 400, currency: 'eur', reason: null, createdAt: T0 + DAY, updatedAt: null, ...over })
const refunded = (version: number, over: Partial<Refund> = {}): IncomingRefund => ({ refund: refund(over), provider: 'stripe', version, source: 'delivery' })

const rowOf = <Row>(applied: { write?: { kind: 'row', row: Row } | { kind: 'version' } }): Row => {
  if (applied.write?.kind !== 'row') throw new Error('Nothing was stored.')
  return applied.write.row
}
const paid = (): OrderRow => rowOf(applyOrder(null, purchase(1)))

describe('an order', () => {
  it('is paid once: a second delivery grants nothing (Dec 8: Dodo\'s card update refilled credits)', () => {
    const first = applyOrder(null, purchase(1))
    expect(first.effects.map(effect => effect.id)).toEqual(['order:stripe:ord_1:paid'])
    expect(first.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_pack', subscriptionId: null, periodStart: null, periodEnd: null }])
    expect(rowOf(first).announced).toBe(true)
    expect(applyOrder(paid(), purchase(1))).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
    expect(applyOrder(paid(), purchase(7))).toMatchObject({ ledger: [], effects: [], outcome: 'unchanged', write: { kind: 'version', providerUpdatedAt: 7 } })
  })

  it('takes a correction without paying again, and not from a state older than its own', () => {
    const corrected = applyOrder(paid(), purchase(2, { taxAmount: 200 }))
    expect(corrected).toMatchObject({ outcome: 'applied', effects: [], ledger: [], write: { kind: 'row', row: { taxAmount: 200, announced: true } } })
    expect(applyOrder(rowOf(corrected), purchase(1))).toEqual({ ledger: [], effects: [], outcome: 'stale' })
  })

  it('does not take other facts at its own version from a delivery: the order is read (review)', () => {
    expect(applyOrder(paid(), purchase(1, { taxAmount: 200 }))).toEqual({ ledger: [], effects: [], outcome: 'refetch', refetch: { kind: 'order', id: 'ord_1' } })
    expect(applyOrder(paid(), { ...purchase(1, { taxAmount: 200 }), source: 'read' }).outcome).toBe('applied')
  })

  it('is recorded as history with nothing granted or announced; its payment\'s own event announces it once, whatever the version (review: Polar sends order.updated first)', () => {
    const touched = applyOrder(null, { ...purchase(5), history: true })
    expect(touched).toMatchObject({ outcome: 'applied', ledger: [], effects: [], write: { kind: 'row', row: { status: 'paid', announced: false, providerUpdatedAt: 5 } } })
    // The payment's event is older than the touch that overtook it.
    const announced = applyOrder(rowOf(touched), purchase(4, { taxAmount: 0 }))
    expect(announced.effects.map(effect => effect.kind)).toEqual(['order.paid'])
    expect(announced.ledger).toHaveLength(1)
    // The row keeps the newer facts and version.
    expect(rowOf(announced)).toMatchObject({ announced: true, taxAmount: 190, providerUpdatedAt: 5 })
    expect(applyOrder(rowOf(announced), purchase(4)).outcome).toBe('stale')
    // History again, of an order already announced: its facts, by the version rule.
    expect(applyOrder(rowOf(announced), { ...purchase(6), history: true })).toMatchObject({ outcome: 'unchanged', effects: [], ledger: [] })
    expect(applyOrder(rowOf(announced), { ...purchase(7, { taxAmount: 200 }), history: true })).toMatchObject({ outcome: 'applied', effects: [], ledger: [], write: { kind: 'row', row: { taxAmount: 200, announced: true } } })
    expect(applyOrder(rowOf(touched), { ...purchase(5), history: true })).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
  })

  it('grants a subscription\'s charge under the subscription\'s current period start, never a date of its own lines (review)', () => {
    const { row } = run([read(1)])
    // A plan change's charge: its lines start ten days into the period.
    const changed = applyOrder(null, charge(2, { id: 'ord_2', reason: 'subscription_update', periodStart: T0 + 10 * DAY }), row)
    expect(changed.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_pro', subscriptionId: 'sub_1', periodStart: T0, periodEnd: T0 + 30 * DAY }])
    expect(rowOf(changed).periodStart).toBe(T0 + 10 * DAY)
  })

  it('reads the subscription first when the records do not hold it, or hold it in a period the order is past', () => {
    const asks = { ledger: [], effects: [], outcome: 'refetch', refetch: { kind: 'subscription', id: 'sub_1' } }
    expect(applyOrder(null, charge(1))).toEqual(asks)
    const { row } = run([read(1)])
    expect(applyOrder(null, charge(2, { id: 'ord_2', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY }), row)).toEqual(asks)
    // Asked, and still in the old period: the provider's answer stands.
    expect(applyOrder(null, charge(2, { id: 'ord_2', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY }), row, true).ledger).toMatchObject([{ kind: 'order.grant', periodStart: T0 }])
    // History asks for nothing.
    expect(applyOrder(null, { ...charge(1), history: true }).outcome).toBe('applied')
  })

  it('records and announces a charge with no plan left to grant to, and grants nothing: no subscription held after the read, one that ended, one on the free product', () => {
    const { row } = run([read(1)])
    for (const subscription of [null, { ...row, status: 'ended' as const }, { ...row, free: true }]) {
      const applied = applyOrder(null, charge(1), subscription, true)
      expect(applied.ledger).toEqual([])
      expect(applied.effects.map(effect => effect.kind)).toEqual(['order.paid'])
      expect(rowOf(applied).announced).toBe(true)
    }
    // One charged while still incomplete is granted: the subscription's own event is on its way.
    expect(applyOrder(null, charge(1), { ...row, status: 'incomplete' }).ledger).toHaveLength(1)
  })
})

describe('a refund', () => {
  it('counts against its order once, and two refunds add up', () => {
    const first = applyRefund(paid(), null, refunded(2))
    expect(first.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(first.effects.map(effect => effect.id)).toEqual(['refund:stripe:ref_1:order.refunded'])
    expect(first.ledger).toEqual([{ kind: 'order.revoke', orderId: 'ord_1', refundId: 'ref_1' }])
    const after = { ...paid(), ...first.order! }
    expect(applyRefund(after, rowOf(first), refunded(2))).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
    const second = applyRefund(after, null, refunded(3, { id: 'ref_2', amount: 600 }))
    expect(second.order).toEqual({ status: 'refunded', refundedAmount: 1000 })
  })

  it('waits for an order not recorded yet, and counts when it lands', () => {
    const held = applyRefund(null, null, refunded(2))
    expect(held).toMatchObject({ outcome: 'applied', effects: [], ledger: [] })
    expect(held.order).toBeUndefined()
    expect(rowOf(held)).toMatchObject({ entityId: null, counted: 0 })
    const landed = applyRefund(paid(), rowOf(held), refunded(2))
    expect(landed.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(landed.write).toMatchObject({ kind: 'row', row: { entityId: 'entity_1', counted: 400 } })
  })

  it('gives back what it took when it fails after all, once', () => {
    const took = applyRefund(paid(), null, refunded(2))
    const failed = applyRefund({ ...paid(), ...took.order! }, rowOf(took), refunded(3, { status: 'failed' }))
    expect(failed.order).toEqual({ status: 'paid', refundedAmount: 0 })
    expect(failed.effects.map(effect => effect.kind)).toEqual(['order.refund_failed'])
    expect(failed.ledger).toEqual([{ kind: 'order.restore', orderId: 'ord_1', refundId: 'ref_1' }])
    expect(applyRefund(paid(), rowOf(failed), refunded(4, { status: 'failed' })).outcome).toBe('final')
  })

  it('says a pending refund failed, which moves nothing, and a refund first heard of as failed not at all', () => {
    const pending = rowOf(applyRefund(paid(), null, refunded(2, { status: 'pending' })))
    const failed = applyRefund(paid(), pending, refunded(3, { status: 'failed' }))
    expect(failed.order).toBeUndefined()
    expect(failed.ledger).toEqual([])
    expect(failed.effects).toMatchObject([{ kind: 'order.refund_failed', data: { amount: 0 } }])
    expect(applyRefund(paid(), rowOf(failed), refunded(4, { status: 'failed' })).effects).toEqual([])
    expect(applyRefund(paid(), null, refunded(2, { status: 'failed' })).effects).toEqual([])
  })

  it('counts nothing while it is pending', () => {
    const pending = applyRefund(paid(), null, refunded(2, { status: 'pending' }))
    expect(pending.order).toBeUndefined()
    expect(pending.effects).toEqual([])
  })

  it('does not take another status or amount at its own version from a delivery: the refund is read (review)', () => {
    const pending = rowOf(applyRefund(paid(), null, refunded(2, { status: 'pending' })))
    const asks = { ledger: [], effects: [], outcome: 'refetch', refetch: { kind: 'refund', id: 'ref_1' } }
    expect(applyRefund(paid(), pending, refunded(2))).toEqual(asks)
    expect(applyRefund(paid(), pending, refunded(2, { status: 'pending', amount: 900 }))).toEqual(asks)
    expect(applyRefund(paid(), pending, { ...refunded(2), source: 'read' })).toMatchObject({ outcome: 'applied', order: { refundedAmount: 400 } })
    expect(applyRefund(paid(), pending, refunded(1)).outcome).toBe('stale')
  })
})

describe('whose a delivery is (S15)', () => {
  const whose = (over: Partial<Ownership>) => entityOf({ record: null, linked: [], claimed: null, proven: false, ...over })

  it('is the linked customer\'s entity, the named one for a new customer, and no one\'s when the two disagree', () => {
    expect(whose({ linked: ['entity_1'], claimed: 'entity_1' })).toBe('entity_1')
    expect(whose({ linked: ['entity_1'] })).toBe('entity_1')
    expect(whose({ claimed: 'entity_2', proven: true })).toBe('entity_2')
    expect(whose({ linked: ['entity_1'], claimed: 'entity_2' })).toBeNull()
    expect(whose({})).toBeNull()
  })

  it('takes a claim on the provider\'s word alone for no one: the app\'s records hold the entity, or opened the checkout for it', () => {
    expect(whose({ claimed: 'entity_2' })).toBeNull()
    expect(whose({ linked: ['entity_1'], claimed: 'entity_2', proven: true })).toBe('entity_2')
  })

  it('is the recorded entity whatever the customer pays for since, and no one\'s when the delivery names another', () => {
    expect(whose({ record: 'entity_1', linked: ['entity_1', 'entity_2'] })).toBe('entity_1')
    expect(whose({ record: 'entity_1', linked: ['entity_1', 'entity_2'], claimed: 'entity_2', proven: true })).toBeNull()
  })

  it('is, for a customer of several, the one it names, and no one\'s when it names none', () => {
    expect(whose({ linked: ['entity_1', 'entity_2'], claimed: 'entity_2' })).toBe('entity_2')
    expect(whose({ linked: ['entity_1', 'entity_2'] })).toBeNull()
    expect(namedEntity({ entityId: null }, 'entity_1', ['entity_1', 'entity_2'])).toBeNull()
    expect(namedEntity({ entityId: null }, 'entity_1', ['entity_1'])).toBe('entity_1')
    expect(namedEntity({ entityId: 'entity_2' }, 'entity_1', [])).toBe('entity_2')
  })
})

describe('a refund held for its order', () => {
  it('is applied again as it was stored, as the records\' own state, and counts once', () => {
    const row = rowOf(applyRefund(null, null, { ...refunded(4), provider: 'polar' }))
    expect(heldRefund(row)).toEqual({ provider: 'polar', version: 4, source: 'read', refund: refund({ updatedAt: 4 }) })
    const counted = applyRefund(paid(), row, heldRefund(row))
    expect(counted.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(counted.effects.map(effect => effect.id)).toEqual(['refund:polar:ref_1:order.refunded'])
  })
})

describe('a dispute', () => {
  const dispute = (version: number, status: Refund['status']): IncomingRefund => refunded(version, { id: 'dp_1', kind: 'dispute', status, amount: 1000 })

  it('takes the order from the day it opens, and gives it back when it is won', () => {
    const opened = applyRefund(paid(), null, dispute(2, 'pending'))
    expect(opened.order).toEqual({ status: 'disputed', refundedAmount: 1000 })
    expect(opened.effects.map(effect => effect.kind)).toEqual(['order.disputed'])
    const won = applyRefund({ ...paid(), ...opened.order! }, rowOf(opened), dispute(3, 'failed'))
    expect(won.order).toEqual({ status: 'paid', refundedAmount: 0 })
    expect(won.effects.map(effect => effect.kind)).toEqual(['order.dispute_won'])
    expect(won.ledger).toEqual([{ kind: 'order.restore', orderId: 'ord_1', refundId: 'dp_1' }])
  })

  it('lost, says so once and moves nothing more (review)', () => {
    const opened = applyRefund(paid(), null, dispute(2, 'pending'))
    const disputed = { ...paid(), ...opened.order! }
    const lost = applyRefund(disputed, rowOf(opened), dispute(3, 'succeeded'))
    expect(lost.effects.map(effect => effect.id)).toEqual(['refund:stripe:dp_1:order.dispute_lost'])
    expect(lost.effects[0]!.data).toMatchObject({ amount: 1000, refundedAmount: 1000 })
    expect([lost.ledger, lost.order]).toEqual([[], undefined])
    expect(applyRefund(disputed, rowOf(lost), dispute(4, 'succeeded'))).toMatchObject({ outcome: 'unchanged', effects: [] })
    // First seen already lost: it opens and is lost in one state.
    expect(applyRefund(paid(), null, dispute(2, 'succeeded')).effects.map(effect => effect.kind)).toEqual(['order.disputed', 'order.dispute_lost'])
  })

  it('lost before its order was recorded, says both when the order lands', () => {
    const held = rowOf(applyRefund(null, null, dispute(2, 'succeeded')))
    expect(held).toMatchObject({ entityId: null, counted: 0 })
    const landed = applyRefund(paid(), held, heldRefund(held))
    expect(landed.effects.map(effect => effect.kind)).toEqual(['order.disputed', 'order.dispute_lost'])
    expect(landed.order).toEqual({ status: 'disputed', refundedAmount: 1000 })
  })
})
