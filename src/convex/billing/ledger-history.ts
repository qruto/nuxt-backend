import { backendError, getBackendError } from '../core/errors.js'
import { adapterCall, adapterFailure, type BillingAdapter } from './adapter.js'
import { ProviderAnswerError } from './providers/types.js'
import { BILLING_ACCESS, type BillingContext, resolveLimit } from './context.js'
import type { Order, UsageEvent } from './types/options.js'
import type { BillingDomain } from './types/surface.js'

// The order history, the invoices, the usage history and the refunds of a
// provider whose records the backend keeps (every provider): the
// orders from `billingOrders`, which the billing pipeline fills from the
// provider's deliveries, the usage from `billingUsage`, which a settled
// spend writes, and the invoice and the refund through the adapter. The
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
    hasInvoice: invoices,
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
  const { components, reads, accessToken, creditMeters, resolveMeter, requireEntity, requireAdministrator, requireProviderAccess, requireCapability, throttle, recordEvent } = context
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
      return { id: spend.externalId, timestamp: new Date(spend.at).toISOString(), name: spend.name, units: spend.amount, ...(unit ? { unit } : {}), metadata: { meterId: spend.meterId } }
    })
    return pageOf(items, read)
  }

  const refundOrder: BillingDomain['refundOrder'] = async (ctx, options) => {
    const requestedBy = await requireAdministrator(ctx, 'refundOrder', { recentSignIn: true })
    requireCapability('refunds', 'refund an order')
    if (options.amount !== undefined) requireCapability('refunds', 'refund part of an order (refund it in the provider\'s dashboard)', ['partial'])
    requireProviderAccess('refund')
    const order = await ctx.runQuery(records.orderOf, { provider: adapter.name, orderId: options.orderId })
    if (!order) throw backendError('invalid_input', { field: 'orderId' }, `[nuxt-backend] refundOrder: order ${options.orderId} is not in the billing records.`)
    const amount = options.amount ?? order.amount - order.refundedAmount
    if (!(amount > 0)) {
      throw backendError('invalid_input', { field: 'amount' }, `[nuxt-backend] refundOrder: order ${options.orderId} has nothing left to refund.`)
    }
    // One key per request until the provider refuses it: a retry whose answer was lost is the same refund, however late; after a refusal (Stripe answers its key with it again for 24 hours) the next is a new request.
    const attempt = order.refundsRefused ?? 0
    const key = `refund:${order.orderId}:${amount}:${order.refundedAmount}:${attempt}`
    // Who asked is kept first: the provider's delivery names nobody, and can come before its answer.
    await ctx.runMutation(records.askRefund, { provider: adapter.name, orderId: order.orderId, key, amount, reason: options.reason ? String(options.reason) : null, requestedBy })
    const refund = await adapterCall('refund', () => adapter.client().refundOrder({
      orderId: order.orderId,
      ...(options.amount === undefined ? {} : { amount }),
      ...(options.reason ? { reason: String(options.reason) } : {}),
      idempotencyKey: key,
    })).catch(async (error: unknown) => {
      if ((getBackendError(error)?.data as { reason?: string } | undefined)?.reason === 'refund_refused') await ctx.runMutation(records.refundRefused, { provider: adapter.name, orderId: order.orderId, key })
      throw error
    })
    // The refund's delivery counts it in the records and takes the credits back.
    await recordEvent(ctx, order.entityId, {
      type: 'billing.refund_issued',
      targetId: order.orderId,
      data: { reason: String(options.reason ?? 'customer_request'), ...(options.amount === undefined ? {} : { amount }) },
    })
    return { ...refund, orderId: refund.orderId ?? order.orderId, reason: refund.reason ?? String(options.reason ?? 'customer_request') }
  }

  return { getOrders, getInvoiceUrl, getUsageHistory, refundOrder }
}
