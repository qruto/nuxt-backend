import { customersDelete } from '@polar-sh/sdk/funcs/customersDelete.js'
import { customersDeleteExternal } from '@polar-sh/sdk/funcs/customersDeleteExternal.js'
import { customersMembersDeleteExternal } from '@polar-sh/sdk/funcs/customersMembersDeleteExternal.js'
import { ordersList } from '@polar-sh/sdk/funcs/ordersList.js'
import { logBackend } from '../core/log.js'
import { adapterCall, type BillingAdapter } from './adapter.js'
import { everyPage } from './providers/listing.js'
import { type BillingContext, isProviderNotFound } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { AccountBillingErasure, AccountBillingExport } from './types/surface.js'

// Billing's part of an account's export and erasure, in the app: the
// provider customer of each billing entity that goes with the account, and
// its member of each workspace's team customer that stays. The component's
// own billing cache is erased by the component (`account.forget`), which
// marks each entity as deleting first, so the subscription that ends when
// its customer goes starts no free plan again.

/** The most orders an export lists per billing entity: the newest ones. */
const EXPORT_ORDERS_MAX = 100

/** Export and erasure of one `setupBilling` call. */
export function createBillingErasure(
  { billTo, provider, adapter, reads, components, accessToken, unwrapProvider }: BillingContext,
  forgetEntity: (ctx: RunWriteCtx, entityId: string) => Promise<void>,
  { mappedCustomer }: Pick<BillingCustomers, 'mappedCustomer'>,
) {
  /** The billing entities that go with an account: the workspaces it was the only member of, or itself when billed on its own. */
  const entitiesOf = ({ userId, deleted }: { userId: string, deleted: readonly string[] }): string[] =>
    billTo === 'user' ? [userId] : [...deleted]

  /** A provider refusal, unless it says the thing is gone already. */
  const unlessGone = (result: { ok: true } | { ok: false, error: unknown }, operation: string): void => {
    if (!result.ok && !isProviderNotFound(result.error)) unwrapProvider(result as { ok: false, error: unknown }, operation)
  }

  /**
   * Delete and anonymize an entity's provider customer: by its external id,
   * or, for a customer a release before 0.2 mapped and no read keyed
   * since, by the provider id the app mapped it to: erasure still reaches it.
   */
  const deleteCustomer = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    const byExternal = await customersDeleteExternal(provider.polar, { externalId: entityId, anonymize: true })
    if (byExternal.ok || !isProviderNotFound(byExternal.error)) return unlessGone(byExternal, 'customer erasure')
    const mapped = await mappedCustomer(ctx, entityId)
    if (mapped) unlessGone(await customersDelete(provider.polar, { id: mapped, anonymize: true }), 'customer erasure')
  }

  /**
   * An entity's customer at an adapter provider: deleted where the provider
   * can (Stripe, whose deletion cancels its subscriptions; one already gone
   * is fine). Dodo and Creem have no call for it, and keep the customer for
   * their books as merchants of record: each of its subscriptions that
   * bills is cancelled there first, at once, so the provider bills the
   * person no more once the app forgets them, and the log says the customer
   * stays, for an operator to delete in the dashboard if the person asks.
   * One that never charged (`incomplete`: a checkout left at its payment,
   * which a provider may refuse to cancel) bills nothing and is left, the
   * log saying how many. A cancellation that fails throws: the erasure
   * stops before the app forgets anything, and is retried. An entity no
   * checkout made a customer of asks nothing.
   */
  const deleteAdapterCustomer = async (ctx: RunWriteCtx, billing: BillingAdapter, entityId: string): Promise<void> => {
    const customerId = await ctx.runQuery(components.backend.records.customerOf, { entityId, provider: billing.name })
    if (!customerId) return
    if (billing.capabilities.erasure) return adapterCall('customer erasure', () => billing.client().customers.delete(customerId))
    const client = billing.client()
    const provider = billing.name
    const subscriptions = await adapterCall('subscription list', () => everyPage(provider, 'subscription list', cursor => client.listSubscriptions(customerId, cursor)))
    const unpaid = subscriptions.filter(subscription => subscription.status === 'incomplete').length
    for (const subscription of subscriptions) {
      if (subscription.status !== 'ended' && subscription.status !== 'incomplete') await adapterCall('cancellation', () => client.cancelSubscription(subscription.id, { immediately: true }))
    }
    const left = unpaid === 0 ? '' : ` It left ${unpaid} subscription(s) there that never charged, which bill nothing.`
    logBackend('info', 'billing.customer_kept', `An account's erasure cancelled its subscriptions at ${provider} and left its customer there: ${provider} has no API to delete a customer, and keeps it for its books. Delete it in the ${provider} dashboard if the person asks.${left}`)
  }

  /**
   * The provider customer of every entity that goes with the account,
   * deleted at the provider (Polar anonymizes it, and keeps its orders for
   * its books; Dodo and Creem have no call for it, see
   * {@link deleteAdapterCustomer}), then its quota counts and cache; the account's member of each
   * workspace's team customer that stays, removed. A customer or a member
   * already gone is fine, so it is safe to run again. Without an access
   * token there is nothing at the provider to erase.
   */
  const forgetAccount: AccountBillingErasure = async (ctx, erasure) => {
    for (const entityId of entitiesOf(erasure)) {
      // Read before the cache that holds an adapter's customer id goes.
      if (adapter) await deleteAdapterCustomer(ctx, adapter, entityId)
      else if (accessToken) await deleteCustomer(ctx, entityId)
      await forgetEntity(ctx, entityId)
    }
    if (billTo !== 'workspace' || !accessToken || adapter) return
    for (const workspaceId of erasure.left) {
      unlessGone(await customersMembersDeleteExternal(provider.polar, { externalId: workspaceId, memberExternalId: erasure.userId }), 'member erasure')
    }
  }

  /** The newest orders of one entity's customer, as an export lists them; `null` when the provider could not be read. */
  const ordersOf = async (ctx: RunQueryCtx, entityId: string) => {
    if (adapter) {
      const read = await ctx.runQuery(components.backend.records.ordersOf, { entityId, paginationOpts: { cursor: null, numItems: EXPORT_ORDERS_MAX } })
      return read.page.map(order => ({ id: order.orderId, createdAt: new Date(order.paidAt).toISOString(), status: order.status, productId: order.productId, amount: order.amount, currency: order.currency, billingReason: order.reason }))
    }
    if (!accessToken) return []
    const result = await ordersList(provider.polar, { externalCustomerId: entityId, limit: EXPORT_ORDERS_MAX, sorting: ['-created_at'] })
    if (!result.ok) {
      if (isProviderNotFound(result.error)) return []
      logBackend('warn', 'billing.provider_failed', 'An account export could not read its orders at the billing provider; the export goes without them.')
      return null
    }
    return result.value.result.items.map(order => ({
      id: order.id,
      createdAt: order.createdAt.toISOString(),
      status: String(order.status),
      productId: order.productId ?? null,
      amount: order.netAmount,
      currency: order.currency,
      billingReason: String(order.billingReason),
    }))
  }

  /**
   * What billing holds of the entities an account owns alone, for its
   * export: each one's subscriptions as the app synced them, and its orders
   * at the provider.
   */
  const exportAccount: AccountBillingExport = async (ctx, account) => Promise.all(entitiesOf(account).map(async entityId => ({
    entityId,
    subscriptions: await reads.subscriptions(ctx, entityId),
    orders: await ordersOf(ctx, entityId),
  })))

  return { forgetAccount, exportAccount }
}
