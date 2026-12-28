import { adapterCall } from './adapter.js'
import type { BillingContext } from './context.js'
import { CUSTOMER_BY_ADDRESS } from './providers/types.js'
import type { RunQueryCtx } from './types/base.js'

// Whose a customer at the provider is. Dodo and Creem file a purchase under
// the customer of the address it was paid with, and a buyer may type
// anyone's: a payment proves whose the order is, never whose the customer.
// That is proven by the address alone, one the payer confirmed here.

/** Read whose customers are, at the provider the app sells through. */
export function createPayers({ adapter, components, config }: Pick<BillingContext, 'adapter' | 'components' | 'config'>) {
  const { records } = components.backend

  /** Whether the provider knows a customer by the address, not by the entity. */
  const byAddress = CUSTOMER_BY_ADDRESS.has(adapter.name)

  /** The customer's address as the provider holds it now, in lower case; `null` for a customer it no longer has. */
  const addressOf = async (customerId: string): Promise<string | null> => {
    const { emailOf } = adapter.client().customers
    return emailOf ? (await adapterCall('customer read', () => emailOf(customerId)))?.toLowerCase() ?? null : null
  }

  /** The person at `address` who manages the entity's billing, with it confirmed; `paid` once an order of the entity on this customer came of a checkout they opened. */
  const payerAt = async (ctx: RunQueryCtx, entityId: string, customerId: string, address: string): Promise<{ userId: string, paid: boolean } | null> =>
    await ctx.runQuery(records.payerAt, { provider: adapter.name, entityId, customerId, email: address })

  /** Whether an object of the customer that names no entity may be taken for the entity's. An app's own entities have no people here to ask. */
  const holds = async (ctx: RunQueryCtx, entityId: string, customerId: string): Promise<boolean> => {
    if (!byAddress || config.resolveEntity) return true
    const address = await addressOf(customerId)
    return address !== null && await payerAt(ctx, entityId, customerId, address) !== null
  }

  return { byAddress, addressOf, payerAt, holds }
}
