import { POLAR_READ_EVENTS } from './providers/polar/read.js'

/**
 * Polar's webhook event names, every one it sends: an email event under
 * one of them is a billing event, which email never tracks.
 */
export const ALL_BILLING_EVENTS = [
  'checkout.created',
  'checkout.updated',
  'checkout.expired',
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'customer.state_changed',
  'customer_seat.assigned',
  'customer_seat.claimed',
  'customer_seat.revoked',
  'member.created',
  'member.updated',
  'member.deleted',
  'order.created',
  'order.updated',
  'order.paid',
  'order.refunded',
  'subscription.created',
  'subscription.updated',
  'subscription.active',
  'subscription.canceled',
  'subscription.uncanceled',
  'subscription.revoked',
  'subscription.past_due',
  'refund.created',
  'refund.updated',
  'product.created',
  'product.updated',
  'benefit.created',
  'benefit.updated',
  'benefit_grant.created',
  'benefit_grant.cycled',
  'benefit_grant.updated',
  'benefit_grant.revoked',
  'organization.updated',
  'subscription.paused',
  'subscription.resumed',
] as const

/**
 * The note the billing webhook route writes on a delivery about a free
 * plan, which DevTools folds into one row a run of them: the free plan's
 * renewals arrive every cycle for every billing entity.
 */
/**
 * Whether a billing event refreshes the entity's entitlements: the pipeline
 * reads it, and it is about a subscription, an order or a refund, which the
 * records hold.
 */
export function refreshesEntitlements(type: string): boolean {
  return POLAR_READ_EVENTS.includes(type) && /^(?:subscription|order|refund)\./.test(type)
}

export const FREE_PLAN_NOTE = 'free plan'
