import { backendError } from '../core/errors.js'
import { adapterCall, adapterFailure, type BillingAdapter } from './adapter.js'
import { ProviderAnswerError } from './providers/types.js'
import { BILLING_ACCESS, type BillingContext, resolveLimit } from './context.js'
import type { Order, UsageEvent } from './types/options.js'
import type { BillingDomain } from './types/surface.js'

// The order history, the invoices and the usage history of a provider whose
// records the backend keeps (every provider): the orders from `billingOrders`, which the billing pipeline fills from the
// provider's deliveries, the usage from `billingUsage`, which a settled
// spend writes, and the invoice through the adapter. The
// provider, the merchant of record, issues the invoice and keeps the tax.

interface OrderRecord extends Omit<Order, 'id' | 'name' | 'hasInvoice'> {
  orderId: string
}

/** A kept order as `listOrders` lists one. Field by field: the record also holds what stays on the server. */
function orderOf(order: OrderRecord, name: string | null, invoices: boolean): Order {
  return {
    id: order.orderId,
    reason: order.reason,
    status: order.status,
    amount: order.amount,
    taxAmount: order.taxAmount,
    refundedAmount: order.refundedAmount,
    currency: order.currency,
    paidAt: order.paidAt,
    periodStart: order.periodStart,
    periodEnd: order.periodEnd,
    productId: order.productId,
    name,
    subscriptionId: order.subscriptionId,
    invoiceNumber: order.invoiceNumber,
    // A Stripe order named by its Checkout Session charged nothing, and has none.
    hasInvoice: invoices && !order.orderId.startsWith('cs_'),
  }
}

/** The records' own cursor, opaque at the boundary like the provider's page number. */
/** The app's file storage, as an action's context has it: where an invoice PDF is kept. */
interface InvoiceStorage {
  store: (blob: Blob) => Promise<string>
  getUrl: (id: string) => Promise<string | null>
  delete: (id: string) => Promise<void>
}

/** Whether bytes are a PDF: they open with `%PDF-`. */
function isPdf(bytes: ArrayBuffer): boolean {
  return new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(5, bytes.byteLength))) === '%PDF-'
}

function paginationOpts(options: { cursor?: string, limit?: number }) {
  return { cursor: options.cursor ?? null, numItems: resolveLimit(options.limit) }
}

/** A page of the records in the shape every billing list returns: what it holds, and one page more while there is one. */
function pageOf<T>(items: T[], read: { isDone: boolean, continueCursor: string }) {
  return {
    items,
    pagination: { totalCount: items.length, maxPage: read.isDone ? 1 : 2 },
    ...(read.isDone ? {} : { nextCursor: read.continueCursor }),
  }
}

/** The history of one billing setup on a provider whose records the backend keeps, in the shape {@link createHistory} returns. */
export function createLedgerHistory(context: BillingContext, adapter: BillingAdapter) {
  const { components, reads, accessToken, creditMeters, resolveMeter, requireEntity, requireCapability, throttle } = context
  const records = components.backend.records

  const getOrders: BillingDomain['getOrders'] = async (ctx, options = {}) => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.records)
    if (!accessToken) return null
    const read = await ctx.runQuery(records.ordersOf, { entityId: userId, paginationOpts: paginationOpts(options) })
    const invoices = adapter.capabilities.invoices !== 'none'
    const items = await Promise.all(read.page.map(async order => orderOf(order, order.productId === null ? null : (await reads.product(ctx, order.productId))?.name ?? null, invoices)))
    return pageOf(items, read)
  }

  /** The order, when it is the entity's own; refused like someone else's when it is not there. */
  const ownOrder = async (ctx: Parameters<BillingDomain['getInvoiceUrl']>[0], userId: string, orderId: string) => {
    const order = await ctx.runQuery(records.orderOf, { provider: adapter.name, orderId })
    if (order?.entityId === userId) return order
    throw backendError('forbidden', { reason: 'not_owner' }, '[nuxt-backend] getInvoiceUrl: that order is not on this billing account.')
  }

  const getInvoiceUrl: BillingDomain['getInvoiceUrl'] = async (ctx, orderId) => {
    requireCapability('invoices', 'read an invoice')
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.records)
    if (!accessToken) return null
    await throttle(ctx, userId, 'invoice reads')
    const order = await ownOrder(ctx, userId, orderId)
    // A provider that serves the PDF from its API (Dodo): read with the key once, kept in file storage, a URL to it after.
    const storage = (ctx as { storage?: InvoiceStorage }).storage
    const kept = order.invoiceFile && storage ? await storage.getUrl(order.invoiceFile) : null
    if (kept) return { url: kept }
    const invoice = await adapterCall('invoice read', () => adapter.client().getInvoice(orderId))
    if (invoice.state === 'pending') return null
    if (invoice.kind === 'link') return { url: invoice.url }
    if (!storage) throw backendError('unavailable', { service: 'billing', reason: 'provider_unsupported' }, '[nuxt-backend] getInvoiceUrl: an invoice PDF is read in an action.')
    // The adapter bounded its size and type; a body that is no PDF is kept nowhere.
    if (!isPdf(invoice.bytes)) throw adapterFailure(new ProviderAnswerError(adapter.name, 'invoice read'), 'invoice read')
    const stored = await storage.store(new Blob([invoice.bytes], { type: 'application/pdf' }))
    const file = await ctx.runMutation(records.keepInvoice, { provider: adapter.name, orderId, file: stored }) ?? stored
    if (file !== stored) await storage.delete(stored)
    const url = await storage.getUrl(file)
    return url ? { url } : null
  }

  const getUsageHistory: BillingDomain['getUsageHistory'] = async (ctx, options = {}) => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.read)
    // A friendly meter name resolves to its id; an unconfigured raw id passes straight through.
    const meterId = options.meter ? (creditMeters[options.meter] ? resolveMeter({ meter: options.meter })?.meterId : options.meter) : undefined
    const read = await ctx.runQuery(records.usageOf, {
      userId,
      ...(meterId ? { meterId } : {}),
      ...(options.startTimestamp ? { since: options.startTimestamp.getTime() } : {}),
      ...(options.endTimestamp ? { until: options.endTimestamp.getTime() + 1 } : {}),
      paginationOpts: paginationOpts(options),
    })
    const items = read.page.map((spend): UsageEvent => {
      const unit = Object.values(creditMeters).find(entry => entry.meterId === spend.meterId)?.unit
      return { id: spend.externalId, timestamp: new Date(spend.at).toISOString(), name: spend.name, units: spend.amount, ...(unit ? { unit } : {}), metadata: { ...spend.metadata, meterId: spend.meterId } }
    })
    return pageOf(items, read)
  }

  return { getOrders, getInvoiceUrl, getUsageHistory }
}
