import type { BillingAdapter, ProductView } from './adapter.js'
import type { SubscriptionStatus } from './providers/records.js'
import type { BillingProviderName } from './providers/types.js'
import type { RunQueryCtx } from './types/base.js'
import type { BillingComponents } from './types/setup.js'

// What the billing modules read of an entity's plan, whichever provider
// sells it: its subscriptions, its current one with its product, a product,
// the catalog and its customer id. They are `billingSubscriptions` and
// `billingCustomers`, which the billing pipeline writes, and the catalog in
// code, each read in one shape on every provider.

/**
 * A subscription as the records hold it, whichever provider sells it: times
 * in epoch ms, its product joined on. `pendingChange` and `resumesAt` are
 * the provider's own as of `updatedAt`: `withChanges` weighs a lifecycle
 * answer recorded since against them, and drops a date already past.
 */
export interface BillingSubscription {
  id: string
  /** The provider that sells it: a former one, for a subscription bought before the app moved to another. */
  provider: BillingProviderName
  /** The billing entity it bills. */
  entityId: string
  productId: string
  product: ProductView | null
  status: SubscriptionStatus
  cancelAtPeriodEnd: boolean
  currentPeriodStart: number
  currentPeriodEnd: number | null
  /** The trial's end, `null` for a subscription that started with none. */
  trialEnd: number | null
  endedAt: number | null
  amount: number | null
  currency: string | null
  /** When it started. */
  createdAt: number
  /** When the provider last changed it. */
  updatedAt: number
  pendingChange: { productId: string, appliesAt: number } | null
  resumesAt: number | null
}

/** The entity's current subscription with its product and catalog key, as the current one is read. */
export type CurrentSubscription = BillingSubscription & { productKey: string | undefined, product: ProductView }

export interface BillingReads {
  /** Every subscription of the entity at every provider, ended ones included, but for an extra one: it was never a plan of the entity's. */
  subscriptions: (ctx: RunQueryCtx, entityId: string) => Promise<BillingSubscription[]>
  /** Those with the extra ones too, for an export and an erasure. */
  everySubscription: (ctx: RunQueryCtx, entityId: string) => Promise<BillingSubscription[]>
  /** Those at the provider the app bills with: the only ones it can change, and the ones the one-plan rule counts. */
  ownSubscriptions: (ctx: RunQueryCtx, entityId: string) => Promise<BillingSubscription[]>
  /** The one not ended at the provider the app bills with, none for a trial past its end. */
  current: (ctx: RunQueryCtx, entityId: string) => Promise<CurrentSubscription | null>
  product: (ctx: RunQueryCtx, productId: string) => Promise<ProductView | null>
  products: (ctx: RunQueryCtx, options?: { includeArchived?: boolean }) => Promise<ProductView[]>
  /** The entity's customer id at the provider, `null` before its first checkout. */
  customerId: (ctx: RunQueryCtx, entityId: string) => Promise<string | null>
}

/** A stored subscription, as `subscriptionsOf` answers one. */
interface SubscriptionRecord {
  provider: BillingProviderName
  subscriptionId: string
  entityId: string
  productId: string
  status: SubscriptionStatus
  cancelAtPeriodEnd: boolean
  currentPeriodStart: number
  currentPeriodEnd: number | null
  trialEnd: number | null
  endedAt: number | null
  amount: number | null
  currency: string | null
  pendingChange: { productId: string, appliesAt: number } | null
  resumesAt: number | null
  providerUpdatedAt: number
  createdAt: number
  /** A second plan, bought from a checkout opened before the first one was paid or taken again in the provider's portal: cancelled and refunded. */
  extra?: true
}

/** A stored subscription as the reads answer it, its product joined on. */
function subscriptionRead(row: SubscriptionRecord, product: ProductView | null): BillingSubscription {
  return {
    id: row.subscriptionId,
    provider: row.provider,
    entityId: row.entityId,
    productId: row.productId,
    product,
    status: row.status,
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    currentPeriodStart: row.currentPeriodStart,
    currentPeriodEnd: row.currentPeriodEnd,
    trialEnd: row.trialEnd,
    endedAt: row.endedAt,
    amount: row.amount,
    currency: row.currency,
    // A row that names no start of the provider's holds when the app first saw it: never later than the period it is in.
    createdAt: Math.min(row.createdAt, row.currentPeriodStart),
    updatedAt: row.providerUpdatedAt,
    pendingChange: row.pendingChange,
    resumesAt: row.resumesAt,
  }
}

/** The statuses a subscription grants its plan in: `incomplete` is one whose first payment never went through. */
export const LIVE_STATUSES: ReadonlySet<string> = new Set(['active', 'trialing', 'past_due', 'paused'])

/** A trial past its end, which the stored row may not have caught up with yet. */
function trialOver(subscription: { status: string, trialEnd: number | null }, now: number): boolean {
  return subscription.status === 'trialing' && subscription.trialEnd != null && subscription.trialEnd <= now
}

export function createBillingReads(adapter: BillingAdapter, components: BillingComponents): BillingReads {
  const products = adapter.ids.products
  const byId = new Map(adapter.products.map(row => [row.id, row]))
  const records = components.backend.records
  const rowsOf = (ctx: RunQueryCtx, entityId: string): Promise<SubscriptionRecord[]> => ctx.runQuery(records.subscriptionsOf, { entityId })
  const read = (row: SubscriptionRecord) => subscriptionRead(row, byId.get(row.productId) ?? null)
  const subscriptions: BillingReads['subscriptions'] = async (ctx, entityId) => (await rowsOf(ctx, entityId)).filter(row => !row.extra).map(read)
  const ownSubscriptions: BillingReads['ownSubscriptions'] = async (ctx, entityId) =>
    (await subscriptions(ctx, entityId)).filter(row => row.provider === adapter.name)
  return {
    subscriptions,
    everySubscription: async (ctx, entityId) => (await rowsOf(ctx, entityId)).map(read),
    ownSubscriptions,
    current: async (ctx, entityId) => {
      const now = Date.now()
      const subscription = (await ownSubscriptions(ctx, entityId)).find(row => row.endedAt == null && LIVE_STATUSES.has(row.status))
      if (!subscription || trialOver(subscription, now)) return null
      const product = byId.get(subscription.productId)
      if (!product) return null
      const productKey = products ? Object.keys(products).find(key => products[key] === subscription.productId) : undefined
      return { ...subscription, productKey, product }
    },
    product: async (_ctx, productId) => byId.get(productId) ?? null,
    products: async (_ctx, options) => [...byId.values()].filter(row => options?.includeArchived || !row.archived),
    customerId: (ctx, entityId) => ctx.runQuery(records.customerOf, { entityId, provider: adapter.name }),
  }
}
