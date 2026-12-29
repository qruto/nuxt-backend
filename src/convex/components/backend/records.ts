import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { mutation, query } from './_generated/server.js'
import { BILLING_MANAGER_ROLES } from '../../core/constants.js'
import { hasAnyRole } from '../../core/policy.js'
import { isOwnerRole } from './billing.js'
import { CHECKOUT_EXPIRY_GRACE_MS, CHECKOUT_OPENING_MS, NOT_DELIVERED, scheduleRunner } from './pipeline.js'
import { billingOrderFields, billingReversalFields, billingSubscriptionFields, vBillingProvider, vOrderStatus, vUsageMetadata } from './schema.js'
import { customerIdOf } from './usage.js'

// The billing records the app reads where the backend keeps them (Stripe,
// Dodo, Creem; Polar's stay the provider component's until it moves onto
// the pipeline): an entity's subscriptions, customer, orders and usage, the
// object an outbox effect names, and the rows the revenue view sums. The
// billing pipeline writes most of them (pipeline.ts); here the app adds
// what it starts itself: a checkout it opened, a spend it settled, a refund
// an administrator asked for and the count of those the provider refused.
//
// Public component functions, like the rest of the cache: only the parent
// app reaches them, through `components.backend.records.*`.

const vNullableString = v.union(v.null(), v.string())

export const vSubscriptionRecord = v.object({ ...billingSubscriptionFields, createdAt: v.number(), extra: v.optional(v.literal(true)) })
export const vOrderRecord = v.object({ ...billingOrderFields, status: vOrderStatus, refundedAmount: v.number(), refundsRefused: v.optional(v.number()), invoiceFile: v.optional(v.string()) })
export const vRefundRecord = v.object({ ...billingReversalFields, entityId: vNullableString, counted: v.number(), requestedBy: v.optional(v.string()) })

/** The most subscriptions an entity's read returns: a live one and its history. */
const SUBSCRIPTIONS_READ = 100

/** The most rows of each table a revenue read sums, the usage of every meter together: Convex scans 32,000 in one read, of four tables, and returns arrays of at most 8,192. */
const REVENUE_ROWS = 7500

function subscriptionRecord({ _id, _creationTime, wakeAt: _wake, ...row }: Doc<'billingSubscriptions'>): typeof vSubscriptionRecord.type {
  return row
}

function orderRecord({ _id, _creationTime, announced: _announced, openedBy: _openedBy, ...row }: Doc<'billingOrders'>): typeof vOrderRecord.type {
  return row
}

function refundRecord({ _id, _creationTime, ...row }: Doc<'billingReversals'>): typeof vRefundRecord.type {
  return row
}

/** The entity's subscriptions at every provider, the running ones first, an `extra` one included. */
export const subscriptionsOf = query({
  args: { entityId: v.string() },
  returns: v.array(vSubscriptionRecord),
  handler: async (ctx, { entityId }) => {
    const rows = await ctx.db.query('billingSubscriptions').withIndex('entityId_endedAt', q => q.eq('entityId', entityId)).take(SUBSCRIPTIONS_READ)
    return rows.map(subscriptionRecord)
  },
})

/** The entity's customer at `provider`, or `null`: none made yet, or deleted there. */
export const customerOf = query({
  args: { entityId: v.string(), provider: vBillingProvider },
  returns: vNullableString,
  handler: (ctx, { entityId, provider }) => customerIdOf(ctx, entityId, provider),
})

/** Every customer the entity has not lost, at any provider: an erasure goes through them all. Several at one, where two first checkouts each made one. */
export const customersOf = query({
  args: { entityId: v.string() },
  returns: v.array(v.object({ provider: vBillingProvider, customerId: v.string() })),
  handler: async (ctx, { entityId }) => {
    const links = await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId)).collect()
    return links.filter(link => link.deletedAt === undefined).map(({ provider, customerId }) => ({ provider, customerId }))
  },
})

/** The entities a customer pays for: one, or several where the provider knows a customer by the address (Dodo, Creem). */
export const customerEntities = query({
  args: { provider: vBillingProvider, customerId: v.string() },
  returns: v.array(v.object({ entityId: v.string(), kind: v.union(v.literal('user'), v.literal('workspace')) })),
  handler: async (ctx, { provider, customerId }) => {
    const links = await ctx.db.query('billingCustomers').withIndex('provider_customerId', q => q.eq('provider', provider).eq('customerId', customerId)).collect()
    return links.map(({ entityId, kind }) => ({ entityId, kind }))
  },
})

/** The orders of an entity read, newest first, to find one a person paid. */
const PAYER_ORDERS_READ = 200

/**
 * The person at `email` who manages an entity's billing (themselves for a
 * user's own, an owner or an admin of a workspace), where they confirmed the
 * address: `null` for anyone else. `paid` says whether an order of the
 * entity on this customer came of a checkout they opened, which makes the
 * customer theirs to bring to it.
 */
export const payerAt = query({
  args: { entityId: v.string(), provider: vBillingProvider, customerId: v.string(), email: v.string() },
  returns: v.union(v.null(), v.object({ userId: v.string(), paid: v.boolean() })),
  handler: async (ctx, { entityId, provider, customerId, email }) => {
    const user = await ctx.db.query('user').withIndex('email_name', q => q.eq('email', email)).first()
    if (!user?.emailVerified) return null
    if (user._id === entityId) return { userId: user._id, paid: true }
    const member = await ctx.db.query('member').withIndex('organizationId_userId', q => q.eq('organizationId', entityId).eq('userId', user._id)).first()
    if (!member || !hasAnyRole(member.role, BILLING_MANAGER_ROLES)) return null
    const orders = await ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId)).order('desc').take(PAYER_ORDERS_READ)
    return { userId: user._id, paid: orders.some(order => order.openedBy === user._id && order.provider === provider && order.customerId === customerId) }
  },
})

/** The entity's customer at `provider` as the 0.7.0 data migration linked it from 0.6's cache, while the provider has not been asked about it: `billing resync` asks. */
export const carriedCustomer = query({
  args: { entityId: v.string(), provider: vBillingProvider },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { entityId, provider }) => {
    const rows = await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).take(10)
    return rows.find(row => row.carried && row.deletedAt === undefined)?.customerId ?? null
  },
})

/** What the provider said of a {@link carriedCustomer}: a customer it knows keeps its link, now checked; one it does not is unlinked. */
export const settleCustomer = mutation({
  args: { entityId: v.string(), provider: vBillingProvider, customerId: v.string(), known: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { entityId, provider, customerId, known }) => {
    const rows = await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).take(10)
    for (const row of rows.filter(row => row.customerId === customerId && row.carried)) {
      if (known) await ctx.db.patch('billingCustomers', row._id, { carried: undefined })
      else await ctx.db.delete('billingCustomers', row._id)
    }
    return null
  },
})

/** The entity's orders, newest paid first. */
export const ordersOf = query({
  args: { entityId: v.string(), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(vOrderRecord), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { entityId, paginationOpts }) => {
    const { page, isDone, continueCursor } = await ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId)).order('desc').paginate(paginationOpts)
    return { page: page.map(orderRecord), isDone, continueCursor }
  },
})

/** One order, or `null`. */
export const orderOf = query({
  args: { provider: vBillingProvider, orderId: v.string() },
  returns: v.union(v.null(), vOrderRecord),
  handler: async (ctx, { provider, orderId }) => {
    const row = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
    return row && orderRecord(row)
  },
})

/**
 * How long a refund that was asked for and not delivered yet keeps the next
 * one out. After it the outcome is unknown, and the provider is read first.
 */
export const REFUND_WAIT_MS = 15 * 60_000

/**
 * Ask for a refund, before the provider is: a pending refund under the
 * request's idempotency key, with nothing counted, that says who asked. The
 * delivery that brings the refund takes the row over (pipeline.ts
 * `refundAsked`). An order takes one ask at a time, checked here in the one
 * transaction that keeps it, so two quick presses never both pass:
 *
 * - `asked`: the ask is kept, under the `key` to send the provider: the
 *   request's, with how many refunds the order had before it, as the
 *   provider would answer one it already has under the same key;
 * - `waiting`: another ask waits for its delivery, `until` then; or a refund
 *   the provider holds as pending leaves less than `amount`, with no `until`,
 *   as only the provider knows when that one ends;
 * - `unknown`: an older ask, of `amount` under `key`, got neither an answer
 *   nor a delivery. Read the provider's refunds, forget the ask
 *   ({@link refundNotMade}) and ask again;
 * - `nothing_left`: the order holds no money to give back.
 */
export const askRefund = mutation({
  args: { provider: vBillingProvider, orderId: v.string(), key: v.string(), amount: v.number(), reason: vNullableString, requestedBy: v.optional(v.string()) },
  returns: v.union(
    v.object({ state: v.literal('nothing_left') }),
    v.object({ state: v.literal('asked'), key: v.string() }),
    v.object({ state: v.literal('waiting'), until: v.optional(v.number()) }),
    v.object({ state: v.literal('unknown'), key: v.string(), amount: v.number() }),
  ),
  handler: async (ctx, { provider, orderId, key, requestedBy, amount, reason }) => {
    const now = Date.now()
    const order = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
    if (!order || !(amount > 0)) return { state: 'nothing_left' as const }
    const reversals = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
    const asked = reversals.find(row => row.providerUpdatedAt === NOT_DELIVERED)
    if (asked && asked.createdAt + REFUND_WAIT_MS > now) return { state: 'waiting' as const, until: asked.createdAt + REFUND_WAIT_MS }
    const pending = reversals.filter(row => row.kind === 'refund' && row.status === 'pending' && row.providerUpdatedAt !== NOT_DELIVERED).reduce((sum, row) => sum + row.amount, 0)
    if (pending > 0 && order.refundedAmount + pending + amount > order.amount) return { state: 'waiting' as const }
    if (asked) return { state: 'unknown' as const, key: asked.refundId, amount: asked.amount }
    const earlier = reversals.filter(row => row.kind === 'refund').length
    const refundId = earlier === 0 ? key : `${key}:${earlier}`
    await ctx.db.insert('billingReversals', { provider, refundId, kind: 'refund', orderId, status: 'pending', amount, currency: order.currency, reason, createdAt: now, providerUpdatedAt: NOT_DELIVERED, entityId: order.entityId, counted: 0, ...(requestedBy === undefined ? {} : { requestedBy }) })
    return { state: 'asked' as const, key: refundId }
  },
})

/** The amount of the order's ask that no delivery took over yet ({@link askRefund}), or `null` with none. */
export const askedRefund = query({
  args: { provider: vBillingProvider, orderId: v.string() },
  returns: v.union(v.null(), v.number()),
  handler: async (ctx, { provider, orderId }) => {
    const reversals = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
    return reversals.find(row => row.providerUpdatedAt === NOT_DELIVERED)?.amount ?? null
  },
})

/**
 * Forget an ask that made no refund, so the next one goes out at once.
 * `newKey` gives that one a new idempotency key, where the provider would
 * answer the old one again (Stripe, for 24 hours: a refusal and a 500).
 */
export const refundNotMade = mutation({
  args: { provider: vBillingProvider, orderId: v.string(), key: v.string(), newKey: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { provider, orderId, key, newKey }) => {
    const asked = await ctx.db.query('billingReversals').withIndex('provider_refundId', q => q.eq('provider', provider).eq('refundId', key)).unique()
    if (asked) await ctx.db.delete('billingReversals', asked._id)
    if (!newKey) return null
    const order = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
    if (order) await ctx.db.patch('billingOrders', order._id, { refundsRefused: (order.refundsRefused ?? 0) + 1 })
    return null
  },
})

/**
 * What an outbox effect names, as the pipeline last wrote it: its
 * subscription, its order and its refund, each `null` when it names none
 * or the row is gone (an erasure since).
 */
export const effectRecords = query({
  args: { provider: vBillingProvider, subscriptionId: v.optional(v.string()), orderId: v.optional(v.string()), refundId: v.optional(v.string()) },
  returns: v.object({ subscription: v.union(v.null(), vSubscriptionRecord), order: v.union(v.null(), vOrderRecord), refund: v.union(v.null(), vRefundRecord) }),
  handler: async (ctx, { provider, subscriptionId, orderId, refundId }) => {
    const subscription = subscriptionId === undefined ? null : await ctx.db.query('billingSubscriptions').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', subscriptionId)).unique()
    const order = orderId === undefined ? null : await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
    const refund = refundId === undefined ? null : await ctx.db.query('billingReversals').withIndex('provider_refundId', q => q.eq('provider', provider).eq('refundId', refundId)).unique()
    return { subscription: subscription && subscriptionRecord(subscription), order: order && orderRecord(order), refund: refund && refundRecord(refund) }
  },
})

/**
 * Who a provider knows a billing entity as: its kind and the email its
 * customer was made with (a user's own, a workspace's owner's). What
 * `billing resync` finds the entity's customer by when no delivery linked
 * one. `null` for an id that is neither, or a workspace with no owner.
 */
export const entityContact = query({
  args: { entityId: v.string() },
  returns: v.union(v.null(), v.object({ kind: v.union(v.literal('user'), v.literal('workspace')), email: v.string(), emailVerified: v.boolean() })),
  handler: async (ctx, { entityId }) => {
    const userId = ctx.db.normalizeId('user', entityId)
    if (userId) {
      const user = await ctx.db.get('user', userId)
      return user ? { kind: 'user' as const, email: user.email, emailVerified: user.emailVerified } : null
    }
    if (!ctx.db.normalizeId('organization', entityId)) return null
    for await (const member of ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', entityId))) {
      if (!isOwnerRole(member.role)) continue
      const ownerId = ctx.db.normalizeId('user', member.userId)
      const owner = ownerId ? await ctx.db.get('user', ownerId) : null
      return owner ? { kind: 'workspace' as const, email: owner.email, emailVerified: owner.emailVerified } : null
    }
    return null
  },
})

/**
 * How long a checkout whose provider gives no expiry is counted open: a
 * day, which is Dodo's by its docs. Creem's give no lifetime: there the
 * day is the package's own guess. What stands on it is
 * safe either way, as the provider is asked how a checkout stands before
 * one is handed out again or called abandoned.
 */
const CHECKOUT_TTL_MS = 24 * 60 * 60 * 1000

/** How long before its expiry an open checkout is no longer handed out again: the buyer needs the time to pay. */
const CHECKOUT_REUSE_MARGIN_MS = 5 * 60 * 1000

/**
 * Before the app asks the provider for a checkout: the open one of the
 * entity's for the same product and the same terms (`fingerprint`), while
 * it has five minutes left (`reuse`); `busy` while the same one is being
 * opened, by a second click or a second tab; else `open`, with an
 * `opening` row under `key` that {@link recordCheckout} completes and
 * {@link dropCheckout} takes back. An `opening` row older than its
 * 30 seconds is an attempt that never finished, and goes.
 */
export const openCheckout = mutation({
  args: { provider: vBillingProvider, entityId: v.string(), productId: v.string(), key: v.string(), fingerprint: v.string(), openedBy: v.optional(v.string()) },
  returns: v.union(v.object({ kind: v.literal('reuse'), url: v.string(), key: v.string(), checkoutId: v.string(), createdAt: v.number() }), v.object({ kind: v.literal('busy'), retryAfter: v.number() }), v.object({ kind: v.literal('open') })),
  handler: async (ctx, { fingerprint, ...checkout }) => {
    const now = Date.now()
    const rows = (status: 'open' | 'opening') => ctx.db.query('billingCheckouts').withIndex('entityId_productId_status', q => q.eq('entityId', checkout.entityId).eq('productId', checkout.productId).eq('status', status)).take(50)
    for (const row of await rows('opening')) {
      if (row.createdAt + CHECKOUT_OPENING_MS <= now) await ctx.db.delete('billingCheckouts', row._id)
      else if (row.fingerprint === fingerprint && row.provider === checkout.provider) return { kind: 'busy' as const, retryAfter: row.createdAt + CHECKOUT_OPENING_MS - now }
    }
    const held = (await rows('open')).find(row => row.fingerprint === fingerprint && row.provider === checkout.provider && row.url && row.expiresAt > now + CHECKOUT_REUSE_MARGIN_MS)
    if (held?.url && held.checkoutId) return { kind: 'reuse' as const, url: held.url, key: held.key, checkoutId: held.checkoutId, createdAt: held.createdAt }
    await ctx.db.insert('billingCheckouts', { ...checkout, fingerprint, status: 'opening', createdAt: now, expiresAt: now + CHECKOUT_OPENING_MS })
    return { kind: 'open' as const }
  },
})

/** The checkout opened under `key` (its return id): whose it is, of what, where, and how it stands; `null` for none. */
export const checkoutOf = query({
  args: { key: v.string() },
  returns: v.union(v.null(), v.object({ provider: vBillingProvider, entityId: v.string(), productId: v.string(), status: v.string(), checkoutId: v.union(v.null(), v.string()), createdAt: v.number(), openedBy: v.union(v.null(), v.string()) })),
  handler: async (ctx, { key }) => {
    const row = await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', key)).first()
    return row ? { provider: row.provider, entityId: row.entityId, productId: row.productId, status: row.status, checkoutId: row.checkoutId ?? null, createdAt: row.createdAt, openedBy: row.openedBy ?? null } : null
  },
})

/**
 * The newest checkout `openedBy` opened for the entity at `provider`
 * that a second `createCheckout` would still return: open, with its link,
 * not lapsed, and more than the reuse margin from its expiry. What
 * `getBilling` reads as the open checkout; `null` for none.
 */
export const openCheckoutOf = query({
  args: { entityId: v.string(), provider: vBillingProvider, openedBy: v.string() },
  returns: v.union(v.null(), v.object({ productId: v.string(), url: v.string(), expiresAt: v.number() })),
  handler: async (ctx, { entityId, provider, openedBy }) => {
    const now = Date.now()
    // One person's open checkouts of one entity: a few rows, whatever the
    // entity's history, newest first.
    const rows = ctx.db.query('billingCheckouts')
      .withIndex('entityId_status_openedBy', q => q.eq('entityId', entityId).eq('status', 'open').eq('openedBy', openedBy))
      .order('desc')
    for await (const row of rows) {
      if (row.provider === provider && row.url !== undefined && row.lapsedAt === undefined && row.expiresAt > now + CHECKOUT_REUSE_MARGIN_MS) {
        return { productId: row.productId, url: row.url, expiresAt: row.expiresAt }
      }
    }
    return null
  },
})

/** Take back the `opening` row of a checkout the provider did not open. */
export const dropCheckout = mutation({
  args: { key: v.string() },
  returns: v.null(),
  handler: async (ctx, { key }) => {
    const row = await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', key)).first()
    if (row?.status === 'opening') await ctx.db.delete('billingCheckouts', row._id)
    return null
  },
})

/**
 * Record a checkout the app opened at the provider, once by its key: the
 * `opening` row {@link openCheckout} wrote, now open, or a new one. The
 * revenue view counts it, and the pipeline completes it with the order it
 * was paid by, or expires it. With `runEffects`, the outbox runner's
 * handle, a run waits for its expiry, to expire it if no provider says so.
 */
export const recordCheckout = mutation({
  args: { provider: vBillingProvider, entityId: v.string(), productId: v.string(), key: v.string(), checkoutId: v.string(), url: v.string(), expiresAt: v.union(v.null(), v.number()), openedBy: v.optional(v.string()), runEffects: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { expiresAt, runEffects, ...checkout }) => {
    const now = Date.now()
    const opened = { checkoutId: checkout.checkoutId, url: checkout.url, status: 'open' as const, expiresAt: expiresAt ?? now + CHECKOUT_TTL_MS }
    const held = await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', checkout.key)).first()
    if (held?.status === 'opening') await ctx.db.patch('billingCheckouts', held._id, opened)
    else if (!held) await ctx.db.insert('billingCheckouts', { ...checkout, fingerprint: checkout.productId, createdAt: now, ...opened })
    if (runEffects && (!held || held.status === 'opening')) await scheduleRunner(ctx, runEffects, opened.expiresAt + CHECKOUT_EXPIRY_GRACE_MS)
    return null
  },
})

/**
 * Keep an order's invoice file, once: a second read that stored its own
 * while the first was on its way gets the first's back, and deletes its own.
 * Answers the file kept; `null` for an order the records do not hold.
 */
export const keepInvoice = mutation({
  args: { provider: vBillingProvider, orderId: v.string(), file: v.string() },
  returns: vNullableString,
  handler: async (ctx, { provider, orderId, file }) => {
    const row = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).unique()
    if (!row) return null
    if (row.invoiceFile !== undefined) return row.invoiceFile
    await ctx.db.patch('billingOrders', row._id, { invoiceFile: file })
    return file
  },
})

/** The invoice files the entity's orders keep, for its erasure to delete from file storage before the orders go. */
export const invoiceFilesOf = query({
  args: { entityId: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, { entityId }) => {
    const files: string[] = []
    for await (const order of ctx.db.query('billingOrders').withIndex('entityId_paidAt', q => q.eq('entityId', entityId))) {
      if (order.invoiceFile !== undefined) files.push(order.invoiceFile)
    }
    return files
  },
})

/** A spend the meter mirror has not sent: its row, the entity that spent, and what the provider's meter is told. */
const vMirrored = v.object({ id: v.string(), entityId: v.string(), externalId: v.string(), customerId: v.string(), meterId: v.string(), name: v.string(), amount: v.number(), at: v.number(), metadata: v.optional(vUsageMetadata) })

/** The spends the meter mirror has yet to send, oldest first. */
export const unmirroredUsage = query({
  args: { limit: v.number() },
  returns: v.array(vMirrored),
  handler: async (ctx, { limit }) => {
    const rows = await ctx.db.query('billingUsage').withIndex('mirror_at', q => q.eq('mirror', 'pending')).take(Math.min(Math.max(1, limit), 500))
    // The overage alone; a row from before the mirror sent overage alone sends what it was queued with.
    return rows.map(({ _id, userId, externalId, customerId, meterId, name, amount, overage, at, metadata }) => ({ id: _id, entityId: userId, externalId, customerId: customerId ?? '', meterId, name, amount: overage ?? amount, at, ...(metadata ? { metadata } : {}) }))
  },
})

/** Mark spends the provider's meter took, or with `refused` the ones it refused for good: set aside, out of the mirror's way. */
export const markMirrored = mutation({
  args: { ids: v.array(v.id('billingUsage')), refused: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { ids, refused }) => {
    for (const id of ids) {
      const row = await ctx.db.get('billingUsage', id)
      if (row?.mirror === 'pending') await ctx.db.patch('billingUsage', row._id, { mirror: refused ? 'refused' : 'sent' })
    }
    return null
  },
})

/** How many spends past `before` the mirror has not sent, pending or refused (counted up to 1,000 each), and the oldest one's time: the drift `doctor` reports. */
export const mirrorDrift = query({
  args: { before: v.number() },
  returns: v.object({ pending: v.number(), oldestAt: v.union(v.number(), v.null()), mirrored: v.boolean() }),
  handler: async (ctx, { before }) => {
    const unsent = async (mirror: 'pending' | 'refused') => ctx.db.query('billingUsage').withIndex('mirror_at', q => q.eq('mirror', mirror).lt('at', before)).take(1000)
    const rows = [...await unsent('pending'), ...await unsent('refused')]
    // Whether any spend here is mirrored at all: none on a provider without meters.
    const mirrored = rows.length > 0
      || (await ctx.db.query('billingUsage').withIndex('mirror_at', q => q.eq('mirror', 'pending')).first()) !== null
      || (await ctx.db.query('billingUsage').withIndex('mirror_at', q => q.eq('mirror', 'sent')).first()) !== null
    const oldestAt = rows.length === 0 ? null : Math.min(...rows.map(row => row.at))
    return { pending: rows.length, oldestAt, mirrored }
  },
})

const vUsage = v.object({ meterId: v.string(), name: v.string(), amount: v.number(), externalId: v.string(), at: v.number(), metadata: v.optional(vUsageMetadata) })

/** The entity's settled spends, newest first: of one meter, within `[since, until)`. */
export const usageOf = query({
  args: { userId: v.string(), meterId: v.optional(v.string()), since: v.optional(v.number()), until: v.optional(v.number()), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(vUsage), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { userId, meterId, since, until, paginationOpts }) => {
    const from = since ?? 0
    const to = until ?? Number.MAX_SAFE_INTEGER
    const read = meterId === undefined
      ? ctx.db.query('billingUsage').withIndex('userId_at', q => q.eq('userId', userId).gte('at', from).lt('at', to))
      : ctx.db.query('billingUsage').withIndex('userId_meterId_at', q => q.eq('userId', userId).eq('meterId', meterId).gte('at', from).lt('at', to))
    const { page, isDone, continueCursor } = await read.order('desc').paginate(paginationOpts)
    return { page: page.map(({ meterId, name, amount, externalId, at, metadata }) => ({ meterId, name, amount, externalId, at, ...(metadata ? { metadata } : {}) })), isDone, continueCursor }
  },
})

/**
 * What the revenue view sums over `[since, until)`: the orders paid in it,
 * with what was refunded of them; every subscription started before it
 * ends, newest first, by when it started and ended; the checkouts opened in it and how many completed; and each
 * meter's settled spends. `truncated` names a table read past its cap, and a meter past its share.
 */
export const revenueRows = query({
  args: { since: v.number(), until: v.number(), meterIds: v.array(v.string()) },
  returns: v.object({
    orders: v.array(v.object({ paidAt: v.number(), amount: v.number(), taxAmount: v.union(v.null(), v.number()), refundedAmount: v.number(), currency: v.string(), reason: v.string() })),
    subscriptions: v.array(v.object({ createdAt: v.number(), endedAt: v.union(v.null(), v.number()), amount: v.union(v.null(), v.number()), currency: vNullableString, productId: v.string(), free: v.boolean(), status: v.string() })),
    checkouts: v.array(v.object({ createdAt: v.number(), completed: v.boolean() })),
    usage: v.array(v.object({ meterId: v.string(), at: v.number(), amount: v.number() })),
    truncated: v.array(v.string()),
  }),
  handler: async (ctx, { since, until, meterIds }) => {
    const truncated: string[] = []
    const capped = <T>(table: string, rows: T[], most = REVENUE_ROWS): T[] => {
      if (rows.length > most) truncated.push(table)
      return rows.slice(0, most)
    }
    const orders = capped('billingOrders', await ctx.db.query('billingOrders').withIndex('paidAt', q => q.gte('paidAt', since).lt('paidAt', until)).take(REVENUE_ROWS + 1))
    // Every subscription started before the window ends, newest first: past the cap, the oldest are the ones left out.
    const subscriptions = capped('billingSubscriptions', await ctx.db.query('billingSubscriptions').withIndex('createdAt', q => q.lt('createdAt', until)).order('desc').take(REVENUE_ROWS + 1))
    const checkouts = capped('billingCheckouts', await ctx.db.query('billingCheckouts').withIndex('createdAt', q => q.gte('createdAt', since).lt('createdAt', until)).take(REVENUE_ROWS + 1))
    const usage: Array<{ meterId: string, at: number, amount: number }> = []
    for (const [index, meterId] of meterIds.entries()) {
      // An even share of what is left, so a busy meter leaves the others theirs, and what one doesn't use goes to the next.
      const share = Math.floor((REVENUE_ROWS - usage.length) / (meterIds.length - index))
      const rows = capped(`billingUsage:${meterId}`, await ctx.db.query('billingUsage').withIndex('meterId_at', q => q.eq('meterId', meterId).gte('at', since).lt('at', until)).take(share + 1), share)
      usage.push(...rows.map(row => ({ meterId, at: row.at, amount: row.amount })))
    }
    return {
      orders: orders.map(row => ({ paidAt: row.paidAt, amount: row.amount, taxAmount: row.taxAmount, refundedAmount: row.refundedAmount, currency: row.currency, reason: row.reason })),
      // An extra one was refunded whole: never a customer won, nor one lost.
      subscriptions: subscriptions.filter(row => !row.extra).map(row => ({ createdAt: row.createdAt, endedAt: row.endedAt, amount: row.amount, currency: row.currency, productId: row.productId, free: row.free, status: row.status })),
      // One being opened is no checkout yet.
      checkouts: checkouts.filter(row => row.status !== 'opening').map(row => ({ createdAt: row.createdAt, completed: row.status === 'completed' })),
      usage,
      truncated,
    }
  },
})
