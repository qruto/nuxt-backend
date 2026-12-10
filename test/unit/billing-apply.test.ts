import type { ObjectType } from 'convex/values'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { billingOrderFields, billingReversalFields, billingSubscriptionFields } from '#hub/component-schema'
import { applyOrder, applyRefund, applySubscription, entityOf, heldRefund, keepsPlan, subscriptionChanges, wakeAtOf } from '../../src/convex/billing/pipeline/apply'
import type { ApplyDeliveryArgs, ApplyDeliveryResult, IncomingSubscription, OrderRow, RefundRow, SubscriptionRow } from '../../src/convex/billing/pipeline/apply'
import type { Order, Refund, Subscription } from '../../src/convex/billing/providers/records'

// The billing pipeline's state machine (pipeline/apply.ts), with no Convex
// and no provider: what a delivery does to a stored row, in every order the
// providers were seen to deliver in. Each case names the live bug or the
// ruling it holds: "Dec 8" is the live checks of Dodo and Creem, "open" an
// item #292 left on main, "research" the billing components review.

const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 1)

const subscription = (over: Partial<Subscription> = {}): Subscription => ({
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

const incoming = (version: number, over: Partial<Subscription> = {}): IncomingSubscription => ({ subscription: subscription(over), entityId: 'entity_1', provider: 'dodo', version })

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
    expectTypeOf<Omit<OrderRow, 'status' | 'refundedAmount'>>().toEqualTypeOf<ObjectType<typeof billingOrderFields>>()
    expectTypeOf<Omit<RefundRow, 'entityId' | 'counted'>>().toEqualTypeOf<ObjectType<typeof billingReversalFields>>()
  })
})

describe('a subscription\'s state', () => {
  it('starts once, with the period\'s credits', () => {
    const { row, outcomes, effects, ledger } = run([incoming(1)])
    expect(outcomes).toEqual(['applied'])
    expect(effects).toEqual(['subscription.created'])
    // A subscription moves no credit: its paid order grants.
    expect(ledger).toEqual([])
    expect(row).toMatchObject({ subscriptionId: 'sub_1', entityId: 'entity_1', status: 'active', providerUpdatedAt: 1 })
  })

  it('records a failed renewal once when two deliveries say it (Dec 8: Dodo sends subscription.updated beside subscription.on_hold)', () => {
    const { outcomes, effects, ledger } = run([incoming(1), incoming(2, { status: 'past_due' }), incoming(2, { status: 'past_due' })])
    expect(outcomes).toEqual(['applied', 'applied', 'unchanged'])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due'])
    expect(ledger).toEqual([])
  })

  it('drops a state older than the stored one (open: an older subscription.paid after a newer update)', () => {
    const { row, outcomes } = run([incoming(1), incoming(5, { cancelAtPeriodEnd: true }), incoming(3)])
    expect(outcomes).toEqual(['applied', 'applied', 'stale'])
    expect(row.cancelAtPeriodEnd).toBe(true)
  })

  it('never lets a stale snapshot bring a failed renewal back to active (open: the noted state was not versioned)', () => {
    const { row, outcomes, effects } = run([incoming(1), incoming(4, { status: 'past_due' }), incoming(2), incoming(4, { status: 'past_due' })])
    expect(outcomes).toEqual(['applied', 'applied', 'stale', 'unchanged'])
    expect(row.status).toBe('past_due')
    expect(effects.filter(kind => kind === 'subscription.past_due')).toHaveLength(1)
  })

  it('moves the version on a newer repeat, so an older state in between stays older', () => {
    // Canceled at 2 and taken back at 3; the delivery of 3 arrives first and repeats the stored state.
    const { row, outcomes, effects } = run([incoming(1), incoming(3), incoming(2, { cancelAtPeriodEnd: true })])
    expect(outcomes).toEqual(['applied', 'unchanged', 'stale'])
    expect(row).toMatchObject({ cancelAtPeriodEnd: false, providerUpdatedAt: 3 })
    expect(effects).toEqual(['subscription.created'])
  })

  it('writes nothing for the same state at the same version', () => {
    const first = applySubscription(null, incoming(1))
    const again = applySubscription(first.write?.kind === 'row' ? first.write.row : null, incoming(1))
    expect(again).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
  })

  it('applies another state at the same version (research: skip only when the stored one is strictly newer)', () => {
    const { row, outcomes } = run([incoming(1), incoming(1, { cancelAtPeriodEnd: true })])
    expect(outcomes).toEqual(['applied', 'applied'])
    expect(row.cancelAtPeriodEnd).toBe(true)
  })

  it('never comes back once it ended (research)', () => {
    const { row, outcomes, effects, ledger } = run([incoming(1), incoming(2, { status: 'ended', endedAt: T0 + DAY, currentPeriodEnd: null }), incoming(9)])
    expect(outcomes).toEqual(['applied', 'applied', 'final'])
    expect(row.status).toBe('ended')
    expect(effects).toEqual(['subscription.created', 'subscription.ended'])
    expect(ledger).toEqual([])
  })

  it('keeps one first seen ended, so a late creation cannot start it (research: a deletion before the row exists)', () => {
    const { row, outcomes, effects } = run([incoming(5, { status: 'ended', endedAt: T0, currentPeriodEnd: null }), incoming(1)])
    expect(outcomes).toEqual(['applied', 'final'])
    expect(row.status).toBe('ended')
    expect(effects).toEqual([])
  })

  it('names a renewal and a plan change, and grants neither: each one\'s paid order does', () => {
    const renewed = run([incoming(1), incoming(2, { currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY })])
    expect(renewed.effects).toEqual(['subscription.created', 'subscription.renewed'])
    const upgraded = applySubscription(renewed.row, incoming(3, { productId: 'prod_pro_yearly', currentPeriodStart: T0 + 40 * DAY, currentPeriodEnd: T0 + 405 * DAY }))
    expect(upgraded.effects.map(effect => effect.kind)).toEqual(['subscription.plan_changed'])
    expect([...renewed.ledger, ...upgraded.ledger]).toEqual([])
  })

  it('a renewal that fails and is then paid: the plan is kept throughout, and only the paid order grants', () => {
    const next = { currentPeriodStart: T0 + 30 * DAY, currentPeriodEnd: T0 + 60 * DAY }
    const { row, effects, ledger } = run([incoming(1), incoming(2, { status: 'past_due', ...next }), incoming(3, next)])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due', 'subscription.recovered'])
    expect(ledger).toEqual([])
    expect([keepsPlan('active'), keepsPlan('trialing'), keepsPlan('past_due')]).toEqual([true, true, true])
    // The failed charge made no order, so nothing was granted for the new period until this one.
    const recovery = applyOrder(null, { order: order({ id: 'ord_2', subscriptionId: row.subscriptionId, productId: row.productId, reason: 'subscription_cycle', periodStart: next.currentPeriodStart, periodEnd: next.currentPeriodEnd }), entityId: 'entity_1', provider: 'dodo', version: 3 })
    expect(recovery.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_2', productId: 'prod_pro', subscriptionId: 'sub_1', periodStart: T0 + 30 * DAY, periodEnd: T0 + 60 * DAY }])
  })

  it('a renewal that fails and then ends: nothing is granted, and the plan goes with the subscription', () => {
    const { row, effects, ledger } = run([incoming(1), incoming(2, { status: 'past_due' }), incoming(3, { status: 'ended', endedAt: T0 + 37 * DAY, currentPeriodEnd: null })])
    expect(effects).toEqual(['subscription.created', 'subscription.past_due', 'subscription.ended'])
    expect(ledger).toEqual([])
    expect(keepsPlan(row.status)).toBe(false)
    expect([keepsPlan('incomplete'), keepsPlan('paused')]).toEqual([false, false])
  })

  it('reads a subscription of the free product as no paid plan: nothing stored, nothing owed', () => {
    const free = applySubscription(null, { ...incoming(1, { productId: 'prod_free', amount: 0 }), free: true })
    expect(free).toEqual({ ledger: [], effects: [], outcome: 'free' })
    // Its cycle's order, which Polar bills at 0, is no order either.
    expect(applyOrder(null, { order: order({ amount: 0, productId: 'prod_free', subscriptionId: 'sub_1', reason: 'subscription_cycle' }), entityId: 'entity_1', provider: 'polar', version: 1, free: true })).toEqual({ ledger: [], effects: [], outcome: 'free' })
  })

  it('ends a paid plan whose subscription moved to the free product', () => {
    const { row } = run([incoming(1)])
    const downgraded = applySubscription(row, { ...incoming(2, { productId: 'prod_free', amount: 0 }), free: true })
    expect(downgraded.effects.map(effect => effect.kind)).toEqual(['subscription.ended'])
    expect(downgraded.write).toMatchObject({ kind: 'row', row: { status: 'ended', endedAt: 2, productId: 'prod_free' } })
  })

  it('names each change of one delivery, in order', () => {
    const before = run([incoming(1, { status: 'trialing', trialEnd: T0 + 7 * DAY })]).row
    const after = { ...before, status: 'active' as const, cancelAtPeriodEnd: true, pendingChange: { productId: 'prod_basic', appliesAt: T0 + 30 * DAY } }
    expect(subscriptionChanges(before, after)).toEqual(['subscription.activated', 'subscription.canceled', 'subscription.change_scheduled'])
    expect(subscriptionChanges(null, { ...before, status: 'incomplete' })).toEqual([])
    expect(subscriptionChanges({ ...before, status: 'incomplete' }, before)).toEqual(['subscription.created'])
  })

  it('keys an effect by the change, not by the delivery (Dec 8: Creem\'s manual resend has a new delivery id)', () => {
    const first = applySubscription(null, incoming(1))
    const row = first.write?.kind === 'row' ? first.write.row : null
    const canceled = applySubscription(row, incoming(2, { cancelAtPeriodEnd: true }))
    expect(first.effects.map(effect => effect.id)).toEqual(['sub:sub_1:subscription.created'])
    expect(canceled.effects.map(effect => effect.id)).toEqual(['sub:sub_1:subscription.canceled:2'])
    // The same state again, under any delivery id, finds nothing changed.
    expect(applySubscription(canceled.write?.kind === 'row' ? canceled.write.row : null, incoming(2, { cancelAtPeriodEnd: true })).effects).toEqual([])
  })

  it('keeps the entity it was first written for', () => {
    const { row } = run([incoming(1), { ...incoming(2, { cancelAtPeriodEnd: true }), entityId: 'entity_2' }])
    expect(row.entityId).toBe('entity_1')
  })

  it('asks for a write when a trial or a pause ends by time', () => {
    const trialing = run([incoming(1, { status: 'trialing', trialEnd: T0 + 7 * DAY })]).row
    expect(wakeAtOf(trialing)).toBe(T0 + 7 * DAY)
    expect(wakeAtOf({ ...trialing, status: 'paused', resumesAt: T0 + 14 * DAY })).toBe(T0 + 14 * DAY)
    expect(wakeAtOf({ ...trialing, status: 'active' })).toBeNull()
  })
})

const order = (over: Partial<Order> = {}): Order => ({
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
  periodStart: null,
  periodEnd: null,
  paidAt: T0,
  metadata: {},
  updatedAt: null,
  ...over,
})

const refund = (over: Partial<Refund> = {}): Refund => ({ id: 'ref_1', kind: 'refund', orderId: 'ord_1', status: 'succeeded', amount: 400, currency: 'eur', reason: null, createdAt: T0 + DAY, updatedAt: null, ...over })

const paid = (): OrderRow => {
  const applied = applyOrder(null, { order: order(), entityId: 'entity_1', provider: 'stripe', version: 1 })
  if (applied.write?.kind !== 'row') throw new Error('The order was not stored.')
  return applied.write.row
}

describe('an order', () => {
  it('is paid once: a second delivery grants nothing (Dec 8: Dodo\'s card update refilled credits)', () => {
    const first = applyOrder(null, { order: order(), entityId: 'entity_1', provider: 'stripe', version: 1 })
    expect(first.effects.map(effect => effect.id)).toEqual(['order:ord_1:paid'])
    expect(first.ledger).toEqual([{ kind: 'order.grant', orderId: 'ord_1', productId: 'prod_pack', subscriptionId: null, periodStart: null, periodEnd: null }])
    expect(applyOrder(paid(), { order: order(), entityId: 'entity_1', provider: 'stripe', version: 1 })).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
  })

  it('takes a correction without paying again', () => {
    const corrected = applyOrder(paid(), { order: order({ taxAmount: 200 }), entityId: 'entity_1', provider: 'stripe', version: 2 })
    expect(corrected.outcome).toBe('applied')
    expect(corrected.effects).toEqual([])
    expect(corrected.ledger).toEqual([])
  })
})

describe('a refund', () => {
  it('counts against its order once, and two refunds add up', () => {
    const first = applyRefund(paid(), null, { refund: refund(), provider: 'stripe', version: 2 })
    expect(first.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(first.effects.map(effect => effect.id)).toEqual(['refund:ref_1:order.refunded'])
    expect(first.ledger).toEqual([{ kind: 'order.revoke', orderId: 'ord_1', refundId: 'ref_1', amount: 400, of: 1000 }])
    const stored = first.write?.kind === 'row' ? first.write.row : null
    const refunded = { ...paid(), ...first.order! }
    expect(applyRefund(refunded, stored, { refund: refund(), provider: 'stripe', version: 2 })).toEqual({ ledger: [], effects: [], outcome: 'unchanged' })
    const second = applyRefund(refunded, null, { refund: refund({ id: 'ref_2', amount: 600 }), provider: 'stripe', version: 3 })
    expect(second.order).toEqual({ status: 'refunded', refundedAmount: 1000 })
  })

  it('waits for an order not recorded yet, and counts when it lands', () => {
    const held = applyRefund(null, null, { refund: refund(), provider: 'stripe', version: 2 })
    expect(held).toMatchObject({ outcome: 'applied', effects: [], ledger: [] })
    expect(held.order).toBeUndefined()
    const stored = held.write?.kind === 'row' ? held.write.row : null
    expect(stored).toMatchObject({ entityId: null, counted: 0 })
    const landed = applyRefund(paid(), stored, { refund: refund(), provider: 'stripe', version: 2 })
    expect(landed.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(landed.write).toMatchObject({ kind: 'row', row: { entityId: 'entity_1', counted: 400 } })
  })

  it('gives back what it took when it fails after all, once', () => {
    const took = applyRefund(paid(), null, { refund: refund(), provider: 'stripe', version: 2 })
    const stored = took.write?.kind === 'row' ? took.write.row : null
    const failed = applyRefund({ ...paid(), ...took.order! }, stored, { refund: refund({ status: 'failed' }), provider: 'stripe', version: 3 })
    expect(failed.order).toEqual({ status: 'paid', refundedAmount: 0 })
    expect(failed.effects.map(effect => effect.kind)).toEqual(['order.refund_failed'])
    expect(failed.ledger).toEqual([{ kind: 'order.restore', orderId: 'ord_1', refundId: 'ref_1' }])
    const after = failed.write?.kind === 'row' ? failed.write.row : null
    expect(applyRefund(paid(), after, { refund: refund({ status: 'failed' }), provider: 'stripe', version: 4 }).outcome).toBe('final')
  })

  it('counts nothing while it is pending', () => {
    const pending = applyRefund(paid(), null, { refund: refund({ status: 'pending' }), provider: 'creem', version: 2 })
    expect(pending.order).toBeUndefined()
    expect(pending.effects).toEqual([])
  })
})

describe('a delivery', () => {
  it('carries each event as its function takes it, a paid order\'s subscription first (Dec 8: Creem\'s subscription.paid)', () => {
    const bought = { type: 'order.paid' as const, order: order({ subscriptionId: 'sub_1', reason: 'subscription_create' }), entityId: 'entity_1', provider: 'creem' as const, version: 1, subscription: { ...incoming(1), provider: 'creem' as const } }
    const refunded = { type: 'order.refunded' as const, refund: refund(), provider: 'creem' as const, version: 2 }
    const delivery: ApplyDeliveryArgs = { service: 'billing', provider: 'creem', deliveryId: 'evt_1', receivedAt: T0, events: [bought, refunded] }
    expect(delivery.events).toHaveLength(2)
    const started = applySubscription(null, bought.subscription)
    const charged = applyOrder(null, bought)
    const taken = applyRefund(charged.write?.kind === 'row' ? charged.write.row : null, null, refunded)
    const result: ApplyDeliveryResult = {
      duplicate: false,
      outcomes: [started.outcome, charged.outcome, taken.outcome],
      effects: started.effects.length + charged.effects.length + taken.effects.length,
    }
    expect(result).toEqual({ duplicate: false, outcomes: ['applied', 'applied', 'applied'], effects: 3 })
    expect([...started.effects, ...charged.effects, ...taken.effects].map(effect => effect.kind)).toEqual(['subscription.created', 'order.paid', 'order.refunded'])
  })
})

describe('whose a delivery is (S15)', () => {
  it('is the linked customer\'s entity, the named one for a new customer, and no one\'s when the two disagree', () => {
    expect(entityOf('entity_1', 'entity_1')).toBe('entity_1')
    expect(entityOf('entity_1', null)).toBe('entity_1')
    expect(entityOf(null, 'entity_2')).toBe('entity_2')
    expect(entityOf('entity_1', 'entity_2')).toBeNull()
    expect(entityOf(null, null)).toBeNull()
  })
})

describe('a refund held for its order', () => {
  it('is applied again as it was stored, and counts once', () => {
    const held = applyRefund(null, null, { refund: refund(), provider: 'polar', version: 4 })
    const row = held.write?.kind === 'row' ? held.write.row : null
    if (!row) throw new Error('The refund was not kept.')
    expect(heldRefund(row)).toEqual({ provider: 'polar', version: 4, refund: refund({ updatedAt: 4 }) })
    const counted = applyRefund(paid(), row, heldRefund(row))
    expect(counted.order).toEqual({ status: 'partially_refunded', refundedAmount: 400 })
    expect(counted.effects.map(effect => effect.id)).toEqual(['refund:ref_1:order.refunded'])
  })
})

describe('a dispute', () => {
  it('takes the order from the day it opens, and gives it back when it is won', () => {
    const opened = applyRefund(paid(), null, { refund: refund({ id: 'dp_1', kind: 'dispute', status: 'pending', amount: 1000 }), provider: 'stripe', version: 2 })
    expect(opened.order).toEqual({ status: 'disputed', refundedAmount: 1000 })
    expect(opened.effects.map(effect => effect.kind)).toEqual(['order.disputed'])
    const stored = opened.write?.kind === 'row' ? opened.write.row : null
    const won = applyRefund({ ...paid(), ...opened.order! }, stored, { refund: refund({ id: 'dp_1', kind: 'dispute', status: 'failed', amount: 1000 }), provider: 'stripe', version: 3 })
    expect(won.order).toEqual({ status: 'paid', refundedAmount: 0 })
    expect(won.effects.map(effect => effect.kind)).toEqual(['order.dispute_closed'])
  })
})
