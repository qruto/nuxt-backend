import type { FunctionReturnType } from 'convex/server'
import { logBackend } from '../core/log.js'
import { adapterCall, adapterFailure, type BillingAdapter } from './adapter.js'
import { everyPage } from './providers/listing.js'
import type { BillingProvider } from './providers/provider.js'
import type { ProviderSubscription } from './providers/records.js'
import { ProviderAnswerError, BillingHttpError } from './providers/types.js'
import type { BillingContext } from './context.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingSubscription } from './reads.js'
import type { AccountBillingErasure, AccountBillingExport } from './types/surface.js'

/** An epoch-ms time as an ISO date, `null` for none. */
const iso = (at: number | null): string | null => at === null ? null : new Date(at).toISOString()

// Billing's part of an account's export and erasure, in the app: the
// provider customer of each billing entity that goes with the account. The component's
// own billing cache is erased by the component (`account.forget`), which
// marks each entity as deleting first, so the subscription that ends when
// its customer goes starts no free plan again.

/** The orders an export reads at once, per billing entity. */
const EXPORT_ORDERS_PAGE = 100

/** The most of an entity's newest orders an erasure reads to tell whether a subscription ever charged. */
const CHARGED_ORDERS_READ = 100

/** Export and erasure of one billing instance. */
export function createBillingErasure(
  { billTo, adapter, reads, components, accessToken }: BillingContext,
  forgetEntity: (ctx: RunWriteCtx, entityId: string) => Promise<void>,
) {
  /** The billing entities that go with an account: the workspaces it was the only member of, or itself when billed on its own. */
  const entitiesOf = ({ userId, deleted }: { userId?: string, deleted: readonly string[] }): string[] => {
    if (billTo === 'workspace') return [...deleted]
    return userId ? [userId] : []
  }

  /**
   * Every customer of an entity at the provider ({@link deleteCustomer}): it
   * has several where two first checkouts each made one, and each may hold
   * a subscription that bills. One at a provider the app no longer sells
   * through is out of reach, and the log names it for an operator.
   *
   * An entity no record links to a customer asks nothing, except where the
   * provider keys customers by the entity's id (Polar): a customer made
   * before the records kept it (0.6), or for a workspace's checkout nobody
   * paid, is deleted by that id, and none there is fine. Without an access
   * token that asks nothing either.
   */
  const deleteCustomers = async (ctx: RunWriteCtx, billing: BillingAdapter, entityId: string): Promise<void> => {
    const customers = await ctx.runQuery(components.backend.records.customersOf, { entityId })
    const here = customers.filter(({ provider }) => provider === billing.name)
    for (const { customerId } of here) await deleteCustomer(ctx, billing, entityId, customerId)
    for (const { provider, customerId } of customers) {
      if (provider === billing.name) continue
      logBackend('warn', 'billing.customer_left', `An account's erasure left its customer at ${provider}, which this app no longer sells through: ${customerId}. Cancel its subscriptions and delete it in the ${provider} dashboard.`)
    }
    if (here.length > 0) return
    const byEntity = accessToken && billing.capabilities.erasure ? billing.client().customers.deleteByEntity : undefined
    if (byEntity) await adapterCall('customer erasure', () => byEntity(entityId))
  }

  /**
   * One customer at the provider: deleted where the provider can
   * (Polar anonymizes it and keeps its orders for its books; Stripe's
   * deletion cancels its subscriptions; one already gone is fine). Dodo and Creem have no call for it, and keep the customer for
   * their books as merchants of record: each of its subscriptions not ended
   * is cancelled there first, at once, so the provider bills the person no
   * more once the app forgets them, and the log says the customer stays,
   * for an operator to delete in the dashboard if the person asks. One
   * customer there may pay for other entities too: a subscription that
   * names another one is left running, and so is one that names none and the
   * records don't hold (sold outside the app, to whoever has the address):
   * the log says so.
   *
   * An `incomplete` one is cancelled too: Creem's can still settle with no
   * buyer step (a bank payment processing), Dodo's `pending` through its
   * abandoned-checkout recovery link, and either would then bill every
   * month. Only the provider's refusal to cancel one that never charged
   * (`incomplete`, and no order of it recorded) leaves it, the log
   * counting them by the refusal's reason. Any other failure, a refusal of
   * one that has charged included, throws: the erasure stops before the app
   * forgets anything, and is retried.
   */
  const deleteCustomer = async (ctx: RunWriteCtx, billing: BillingAdapter, entityId: string, customerId: string): Promise<void> => {
    if (billing.capabilities.erasure) return adapterCall('customer erasure', () => billing.client().customers.delete(customerId))
    const client = billing.client()
    const provider = billing.name
    const listed = await adapterCall('subscription list', () => everyPage(provider, 'subscription list', cursor => client.listSubscriptions(customerId, cursor)))
    const subscriptions = listed.filter(each => each.status !== 'ended')
    const linked = (await ctx.runQuery(components.backend.records.customerEntities, { provider, customerId })).map(link => link.entityId)
    const recorded = new Set((await reads.everySubscription(ctx, entityId)).map(subscription => subscription.id))
    const own = (each: ProviderSubscription): boolean => recorded.has(each.id) || each.entityId === entityId
    const shared = linked.some(other => other !== entityId) || !subscriptions.every(own)
    const charged = await chargedSubscriptions(ctx, entityId)
    const left = new Map<string, number>()
    for (const subscription of subscriptions.filter(own)) {
      const reason = await cancelOrLeave(client, subscription, charged)
      if (reason) left.set(reason, (left.get(reason) ?? 0) + 1)
    }
    const leftNote = [...left].map(([reason, count]) => ` It left ${count} subscription(s) there that never charged and whose cancellation ${provider} refused (${reason}).`).join('')
    logBackend('info', 'billing.customer_kept', `An account's erasure cancelled its subscriptions at ${provider} and left its customer there: ${provider} has no API to delete a customer, and keeps it for its books. ${shared ? 'The customer also pays for another billing entity, or for something sold outside this app, whose subscriptions were left: deleting it in the dashboard would end those too.' : `Delete it in the ${provider} dashboard if the person asks.`}${leftNote}`)
  }

  /**
   * Cancel one subscription at once: `null` once it is cancelled, or the
   * reason the provider gave for refusing one that never charged, which is
   * left. Any other failure throws.
   */
  const cancelOrLeave = async (client: BillingProvider, subscription: ProviderSubscription, charged: ReadonlySet<string>): Promise<string | null> => {
    try {
      await client.cancelSubscription(subscription.id, { immediately: true })
      return null
    }
    catch (error) {
      // Taken, with an answer the adapter cannot read (Creem's of one with no period yet): cancelled all the same.
      if (error instanceof ProviderAnswerError && error.statusCode < 300) return null
      const neverCharged = subscription.status === 'incomplete' && !charged.has(subscription.id)
      if (!neverCharged || !(error instanceof BillingHttpError) || error.retryable) throw adapterFailure(error, 'cancellation')
      return error.code ?? `HTTP ${error.statusCode}`
    }
  }

  /** The subscriptions of an entity's newest orders: each has charged at least once. */
  const chargedSubscriptions = async (ctx: RunWriteCtx, entityId: string): Promise<Set<string>> => {
    const { page } = await ctx.runQuery(components.backend.records.ordersOf, { entityId, paginationOpts: { cursor: null, numItems: CHARGED_ORDERS_READ } })
    return new Set(page.flatMap(order => order.subscriptionId ? [order.subscriptionId] : []))
  }

  /**
   * The provider customers of every entity that goes with the account,
   * deleted or their subscriptions cancelled at the provider
   * ({@link deleteCustomers}), then its records and cache, and those kept
   * under an id that goes though the app bills by the other kind. A customer
   * already gone is fine, so it is safe to run again.
   */
  const forgetAccount: AccountBillingErasure = async (ctx, erasure) => {
    const billed = entitiesOf(erasure)
    for (const entityId of new Set([...billed, ...erasure.deleted, ...(erasure.userId ? [erasure.userId] : [])])) {
      // Read before the records that hold its customer id go.
      if (billed.includes(entityId)) await deleteCustomers(ctx, adapter, entityId)
      await forgetEntity(ctx, entityId)
    }
  }

  /** Every order of one entity, newest first, as an export lists them. */
  const ordersOf = async (ctx: RunQueryCtx, entityId: string) => {
    type OrderPage = FunctionReturnType<typeof components.backend.records.ordersOf>
    const orders: OrderPage['page'] = []
    let cursor: string | null = null
    for (let isDone = false; !isDone;) {
      const read: OrderPage = await ctx.runQuery(components.backend.records.ordersOf, { entityId, paginationOpts: { cursor, numItems: EXPORT_ORDERS_PAGE } })
      orders.push(...read.page)
      cursor = read.continueCursor
      isDone = read.isDone
    }
    return orders.map(order => ({ id: order.orderId, createdAt: new Date(order.paidAt).toISOString(), status: order.status, productId: order.productId, amount: order.amount, currency: order.currency, billingReason: order.reason }))
  }

  /** A subscription as the export writes it: what the records keep, its times as ISO dates like its orders'. */
  const exportedSubscription = (subscription: BillingSubscription) => ({
    id: subscription.id,
    productId: subscription.productId,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd,
    amount: subscription.amount,
    currency: subscription.currency,
    createdAt: iso(subscription.createdAt),
    currentPeriodStart: iso(subscription.currentPeriodStart),
    currentPeriodEnd: iso(subscription.currentPeriodEnd),
    trialEnd: iso(subscription.trialEnd),
    endedAt: iso(subscription.endedAt),
  })

  /**
   * What billing holds of the entities an account owns alone, for its
   * export: each one's subscriptions and its orders, as the records keep them.
   */
  const exportAccount: AccountBillingExport = async (ctx, account) => Promise.all(entitiesOf(account).map(async entityId => ({
    entityId,
    subscriptions: (await reads.everySubscription(ctx, entityId)).map(exportedSubscription),
    orders: await ordersOf(ctx, entityId),
  })))

  return { forgetAccount, exportAccount }
}
