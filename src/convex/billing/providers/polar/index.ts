import { BILLING_CAPABILITIES } from '../capabilities.js'
import type { BillingProvider, BillingProviderOptions } from '../provider.js'

// Polar: a merchant of record. One adapter among four, over `fetch`: no
// `@polar-sh/sdk`, no `@convex-dev/polar` component.
//
// - API: https://docs.polar.sh/api-reference. Polar dates its API versions
//   and a webhook endpoint keeps the one it was created with: how a request
//   pins one, and what a delivery says of its own, is to be read on the
//   sandbox before either is written here.
// - Webhooks: Standard Webhooks, verified by core/webhook-signatures.ts.
//   The key is the secret read as Standard Webhooks reads one (base64 after
//   `whsec_`, or the raw `polar_whs_…` bytes); 0.6's second reading of an
//   old secret as its UTF-8 bytes is gone: an endpoint made before
//   2026-09-08 gets a new secret (`rotateSecret`).
// - Ordering: every object carries `modified_at` (`null` until first
//   modified: `created_at` then).
// - A handler has ten seconds; an endpoint is disabled after ten
//   deliveries fail in a row.
// - No idempotency key on any create.
// - Hosts: `sandbox-api.polar.sh` and `api.polar.sh`, under `/v1`.

/** The events the endpoint subscribes to: everything `verifyWebhook` reads as more than `ignored`. */
export const POLAR_WEBHOOK_EVENTS = [
  'subscription.created',
  'subscription.updated',
  'subscription.active',
  'subscription.canceled',
  'subscription.uncanceled',
  'subscription.past_due',
  'subscription.revoked',
  'order.paid',
  'order.updated',
  'order.refunded',
  'refund.created',
  'refund.updated',
  'customer.deleted',
  'checkout.expired',
] as const

const later = (call: string): never => {
  throw new Error(`[nuxt-backend] The Polar adapter's ${call} is not implemented yet.`)
}

/** The Polar adapter. */
export function createPolarProvider({ environment }: BillingProviderOptions): BillingProvider {
  return {
    name: 'polar',
    environment,
    capabilities: BILLING_CAPABILITIES.polar,
    createCheckout: async () => later('createCheckout'),
    getCheckout: async () => later('getCheckout'),
    createPortal: async () => later('createPortal'),
    verifyRedirect: async () => later('verifyRedirect'),
    customers: {
      find: async () => later('customers.find'),
      create: async () => later('customers.create'),
      delete: async () => later('customers.delete'),
    },
    getSubscription: async () => later('getSubscription'),
    listSubscriptions: async () => later('listSubscriptions'),
    getOrder: async () => later('getOrder'),
    listOrders: async () => later('listOrders'),
    changePlan: async () => later('changePlan'),
    cancelPlanChange: async () => later('cancelPlanChange'),
    cancelSubscription: async () => later('cancelSubscription'),
    uncancelSubscription: async () => later('uncancelSubscription'),
    pauseSubscription: async () => later('pauseSubscription'),
    resumeSubscription: async () => later('resumeSubscription'),
    refundOrder: async () => later('refundOrder'),
    getInvoice: async () => later('getInvoice'),
    catalog: {
      list: async () => later('catalog.list'),
      upsert: async () => later('catalog.upsert'),
      archive: async () => later('catalog.archive'),
    },
    webhooks: { ensure: async () => later('webhooks.ensure') },
    discounts: {
      list: async () => later('discounts.list'),
      upsert: async () => later('discounts.upsert'),
      archive: async () => later('discounts.archive'),
    },
    usage: { ingest: async () => later('usage.ingest') },
    rotateSecret: async () => later('rotateSecret'),
    verifyWebhook: async () => later('verifyWebhook'),
  }
}
