import type { Polar } from '@convex-dev/polar'
import type { BillingAdapter } from './adapter.js'
import type { ProviderCtx, RunQueryCtx } from './types/base.js'
import type { BillingComponents } from './types/setup.js'

// What the billing modules read of an entity's plan, whichever provider
// sells it: its subscriptions, its current one with its product, a product,
// the catalog and its customer id. On Polar these are the provider
// component's synced tables, read as before. Where the backend keeps the
// records (Stripe, Dodo, Creem) they are `billingSubscriptions` and
// `billingCustomers`, which the billing pipeline writes, and the catalog in
// code, each read in the shape Polar's rows have: the public API returns
// that shape on every provider.

/** A subscription as the synced table returns it, its product joined on. */
export type SubscriptionView = Awaited<ReturnType<Polar['listAllUserSubscriptions']>>[number]

/** A product as the synced table returns it. */
export type ProductView = NonNullable<Awaited<ReturnType<Polar['getProduct']>>>

/** The entity's current subscription with its product and catalog key, as `getCurrentSubscription` answers. */
export type CurrentView = NonNullable<Awaited<ReturnType<Polar['getCurrentSubscription']>>>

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

/** The plan change and resume date the records hold for a subscription view; `undefined` for a row of Polar's. */
export function heldChangeOf(row: object): { pendingChange: SubscriptionRecord['pendingChange'], resumesAt: number | null } | undefined {
  return HELD.get(row)
}

/**
 * A stored subscription in the shape Polar's synced table keeps one: the
 * entity as its customer, `canceled` for `ended`, the trial's start where
 * its first period was the trial. `pendingChange` and `resumesAt` are kept
 * beside it ({@link heldChangeOf}), for `withChanges` to weigh against a
 * lifecycle answer recorded since.
 */
export function subscriptionView(row: SubscriptionRecord, product: ProductView | null): SubscriptionView {
  const ending = row.endedAt === null && row.cancelAtPeriodEnd
  const view = {
    id: row.subscriptionId,
    customerId: row.entityId,
    createdAt: iso(row.createdAt)!,
    modifiedAt: iso(row.providerUpdatedAt),
    amount: row.amount,
    currency: row.currency,
    recurringInterval: (product?.recurringInterval ?? null) as SubscriptionView['recurringInterval'],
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
    product: product as SubscriptionView['product'],
  } as SubscriptionView
  HELD.set(view, { pendingChange: row.pendingChange, resumesAt: row.resumesAt })
  return view
}

/** A trial past its end, which the stored row may not have caught up with yet. */
function trialOver(subscription: { status: string, trialEnd?: string | null }, now: string): boolean {
  return subscription.status === 'trialing' && subscription.trialEnd != null && subscription.trialEnd <= now
}

export function createBillingReads(provider: Polar, adapter: BillingAdapter | null, components: BillingComponents, products: Record<string, string> | undefined): BillingReads {
  if (!adapter) {
    const pctx = (ctx: RunQueryCtx) => ctx as unknown as ProviderCtx
    return {
      subscriptions: (ctx, userId) => provider.listAllUserSubscriptions(pctx(ctx), { userId }),
      current: (ctx, userId) => provider.getCurrentSubscription(pctx(ctx), { userId }),
      product: (ctx, productId) => provider.getProduct(pctx(ctx), { productId }),
      products: (ctx, options) => provider.listProducts(pctx(ctx), options),
      customerId: async (ctx, entityId) => (await provider.getCustomerByUserId(pctx(ctx), entityId))?.id ?? null,
    }
  }
  const byId = new Map(adapter.products.map(row => [row.id, row as unknown as ProductView]))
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
      const view = { ...subscription, productKey, product } as CurrentView
      HELD.set(view, HELD.get(subscription)!)
      return view
    },
    product: async (_ctx, productId) => byId.get(productId) ?? null,
    products: async (_ctx, options) => [...byId.values()].filter(row => options?.includeArchived || !row.isArchived),
    customerId: (ctx, entityId) => ctx.runQuery(records.customerOf, { entityId, provider: adapter.name }),
  }
}
