import { componentsGeneric, type defineSchema, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'

// Billing records as the pipeline writes them, for tests that start from a
// state rather than from deliveries: the entity's customer, a subscription
// and a paid order, on the provider `BILLING_PROVIDER` names (Polar when
// unset). The rows are the records', so every read sees them as it sees a
// delivery's.

type Refs = {
  testKit: {
    linkCustomer: FunctionReference<'mutation', 'internal', { provider: string, entityId: string, customerId: string }, null>
    putRecord: FunctionReference<'mutation', 'internal', { table: 'billingSubscriptions' | 'billingOrders' | 'billingEntitlements' | 'billingGifts' | 'billingCommerceCustomers', row: Record<string, unknown> }, string>
  }
}

type AnyTest = TestConvex<ReturnType<typeof defineSchema>>

const refs = (): Refs => (componentsGeneric() as unknown as Record<string, Refs>).backend!
const provider = (): string => process.env.BILLING_PROVIDER || 'polar'

/** A row as 0.6 left it: an entity's cached entitlements, a gift, or an adapter's customer. Its id. */
export async function seedLegacyRow(t: AnyTest, table: 'billingEntitlements' | 'billingGifts' | 'billingCommerceCustomers', row: Record<string, unknown>): Promise<string> {
  return await t.mutation(refs().testKit.putRecord, { table, row })
}

/** Link `customerId` to `entityId`, as the first delivery for the entity does, at the provider the app sells through or the one `at` names. */
export async function seedRecordCustomer(t: AnyTest, entityId: string, customerId: string, at = provider()): Promise<void> {
  await t.mutation(refs().testKit.linkCustomer, { provider: at, entityId, customerId })
}

/** A subscription row; `fields` override the defaults: active on `productId`, its month started a minute ago. */
export async function seedSubscription(t: AnyTest, entityId: string, fields: { subscriptionId: string, customerId: string, productId: string } & Record<string, unknown>): Promise<void> {
  const now = Date.now()
  await t.mutation(refs().testKit.putRecord, {
    table: 'billingSubscriptions',
    row: {
      provider: provider(),
      entityId,
      status: 'active',
      cancelAtPeriodEnd: false,
      currentPeriodStart: now - 60_000,
      currentPeriodEnd: now + 30 * 24 * 3600_000,
      trialEnd: null,
      endedAt: null,
      amount: 1000,
      currency: 'usd',
      pendingChange: null,
      resumesAt: null,
      free: false,
      activated: true,
      providerUpdatedAt: now - 60_000,
      createdAt: now - 60_000,
      ...fields,
    },
  })
}

/** A paid order row; `fields` override the defaults: a one-time purchase of `productId`, paid now. */
export async function seedOrder(t: AnyTest, entityId: string, fields: { orderId: string, customerId: string, productId: string | null } & Record<string, unknown>): Promise<void> {
  const now = Date.now()
  await t.mutation(refs().testKit.putRecord, {
    table: 'billingOrders',
    row: {
      provider: provider(),
      entityId,
      subscriptionId: null,
      checkoutId: null,
      reason: 'purchase',
      amount: 1000,
      taxAmount: 0,
      currency: 'usd',
      invoiceNumber: null,
      periodStart: null,
      periodEnd: null,
      paidAt: now,
      metadata: {},
      providerUpdatedAt: now,
      status: 'paid',
      refundedAmount: 0,
      announced: true,
      ...fields,
    },
  })
}
