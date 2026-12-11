import type { BillingAdapter } from './adapter.js'
import type { RunQueryCtx } from './types/base.js'
import type { BillingComponents } from './types/setup.js'

// What the billing modules read of an entity's plan, whichever provider
// sells it: its subscriptions, its current one with its product, a product,
// the catalog and its customer id. They are `billingSubscriptions` and
// `billingCustomers`, which the billing pipeline writes, and the catalog in
// code, each read in one shape on every provider.

/** A product of the catalog, as the code serves it (`catalogProductRows`). */
export type ProductView = BillingAdapter['products'][number]

/** A subscription as the records hold it, its product joined on; dates as ISO strings. */
export interface SubscriptionView {
  id: string
  /** The billing entity, as the subscription's customer. */
  customerId: string
  createdAt: string
  modifiedAt: string | null
  amount: number | null
  currency: string | null
  recurringInterval: ProductView['recurringInterval']
  status: 'incomplete' | 'trialing' | 'active' | 'past_due' | 'paused' | 'canceled'
  currentPeriodStart: string
  currentPeriodEnd: string | null
  cancelAtPeriodEnd: boolean
  startedAt: string | null
  endedAt: string | null
  endsAt: string | null
  productId: string
  checkoutId: null
  metadata: Record<string, never>
  trialStart: string | null
  trialEnd: string | null
  product: ProductView | null
}

/** The entity's current subscription with its product and catalog key, as `getCurrentSubscription` answers. */
export type CurrentView = SubscriptionView & { productKey: string | undefined, product: ProductView }

export interface BillingReads {
  /** Every subscription of the entity, ended ones included. */
  subscriptions: (ctx: RunQueryCtx, entityId: string) => Promise<SubscriptionView[]>
  /** The one not ended, none for a trial past its end. */
  current: (ctx: RunQueryCtx, entityId: string) => Promise<CurrentView | null>
  product: (ctx: RunQueryCtx, productId: string) => Promise<ProductView | null>
  products: (ctx: RunQueryCtx, options?: { includeArchived?: boolean }) => Promise<ProductView[]>
  /** The entity's customer id at the provider, `null` before its first checkout. */
  customerId: (ctx: RunQueryCtx, entityId: string) => Promise<string | null>
}

/** A stored subscription, as `subscriptionsOf` answers one. */
interface SubscriptionRecord {
  subscriptionId: string
  entityId: string
  productId: string
  status: 'incomplete' | 'trialing' | 'active' | 'past_due' | 'paused' | 'ended'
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
}

const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString()

/** The plan change and resume date a stored subscription holds, by the view made of it: what `withChanges` weighs a lifecycle answer against. */
const HELD = new WeakMap<object, { pendingChange: SubscriptionRecord['pendingChange'], resumesAt: number | null }>()

/** The plan change and resume date the records hold for a subscription view; `undefined` for a view made elsewhere. */
export function heldChangeOf(row: object): { pendingChange: SubscriptionRecord['pendingChange'], resumesAt: number | null } | undefined {
  return HELD.get(row)
}

/**
 * A stored subscription as the reads answer it: the entity as its customer, `canceled` for `ended`, the trial's start where
 * its first period was the trial. `pendingChange` and `resumesAt` are kept
 * beside it ({@link heldChangeOf}), for `withChanges` to weigh against a
 * lifecycle answer recorded since.
 */
export function subscriptionView(row: SubscriptionRecord, product: ProductView | null): SubscriptionView {
  const ending = row.endedAt === null && row.cancelAtPeriodEnd
  const view: SubscriptionView = {
    id: row.subscriptionId,
    customerId: row.entityId,
    createdAt: iso(row.createdAt)!,
    modifiedAt: iso(row.providerUpdatedAt),
    amount: row.amount,
    currency: row.currency,
    recurringInterval: product?.recurringInterval ?? null,
    status: row.status === 'ended' ? 'canceled' : row.status,
    currentPeriodStart: iso(row.currentPeriodStart)!,
    currentPeriodEnd: iso(row.currentPeriodEnd),
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    startedAt: iso(row.createdAt),
    endedAt: iso(row.endedAt),
    endsAt: row.endedAt !== null ? iso(row.endedAt) : ending ? iso(row.currentPeriodEnd) : null,
    productId: row.productId,
    checkoutId: null,
    metadata: {},
    trialStart: row.trialEnd === null ? null : iso(row.createdAt),
    trialEnd: iso(row.trialEnd),
    product,
  }
  HELD.set(view, { pendingChange: row.pendingChange, resumesAt: row.resumesAt })
  return view
}

/** A trial past its end, which the stored row may not have caught up with yet. */
function trialOver(subscription: { status: string, trialEnd?: string | null }, now: string): boolean {
  return subscription.status === 'trialing' && subscription.trialEnd != null && subscription.trialEnd <= now
}

export function createBillingReads(adapter: BillingAdapter, components: BillingComponents): BillingReads {
  const products = adapter.ids.products
  const byId = new Map(adapter.products.map(row => [row.id, row]))
  const records = components.backend.records
  const subscriptions: BillingReads['subscriptions'] = async (ctx, entityId) => {
    const rows = await ctx.runQuery(records.subscriptionsOf, { entityId }) as SubscriptionRecord[]
    return rows.map(row => subscriptionView(row, byId.get(row.productId) ?? null))
  }
  return {
    subscriptions,
    current: async (ctx, entityId) => {
      const now = new Date().toISOString()
      const subscription = (await subscriptions(ctx, entityId)).find(row => row.endedAt == null)
      if (!subscription || trialOver(subscription, now)) return null
      const product = byId.get(subscription.productId)
      if (!product) return null
      const productKey = products ? Object.keys(products).find(key => products[key] === subscription.productId) : undefined
      const view: CurrentView = { ...subscription, productKey, product }
      HELD.set(view, HELD.get(subscription)!)
      return view
    },
    product: async (_ctx, productId) => byId.get(productId) ?? null,
    products: async (_ctx, options) => [...byId.values()].filter(row => options?.includeArchived || !row.isArchived),
    customerId: (ctx, entityId) => ctx.runQuery(records.customerOf, { entityId, provider: adapter.name }),
  }
}
