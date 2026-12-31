import type { FunctionHandle } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { subscriptionEffects, wakeAtOf } from '../../billing/pipeline/apply.js'
import type { ApplyDeliveryArgs, Effect, LedgerMove, OrderRow, Refetch, RefundRow, SubscriptionRow } from '../../billing/pipeline/apply.js'
import { type DeliveryStore, type DeliveryWrites, planDelivery } from '../../billing/pipeline/deliver.js'
import { isPlannedDue, plannedRetryAt, plannedRunAt } from '../../billing/pipeline/planned.js'
import type { BillingProviderName } from '../../billing/providers/types.js'
import { logBackend } from '../../core/log.js'
import type { WebhookNote } from '../../core/webhook-notes.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { type MutationCtx, mutation, query, type QueryCtx } from './_generated/server.js'
import { needsAttention } from './alerts.js'
import { changeWithin, chargeAnew, grantCreditsIn, isOvertaken, lapseSubscriptionIn, payAnew, planGrantLeft, replacedAt, resumePlanGrant, reversedOf, takeBack } from './ledger.js'
import { ownPackIn, settleOwnedPacks } from './packs.js'
import { billingEffectFields, vBillingProvider } from './schema.js'
import { confirmConsentIn } from './subscriptions.js'
import { claimOf, logDelivery } from './webhooks.js'

// The one mutation a verified billing delivery runs through
// (pipeline/apply.ts `ApplyDeliveryArgs`): in one transaction it checks the
// claim, decides with `planDelivery` over the billing tables, and writes
// the rows, the customers' links, the ledger moves, the effects and the
// claim, or, when an event asks for a read first, nothing at all. The HTTP
// action reads what it asks for from the provider and calls it again.

const vPendingChange = v.union(v.null(), v.object({ productId: v.string(), appliesAt: v.number() }))
const vNullableNumber = v.union(v.null(), v.number())
const vNullableString = v.union(v.null(), v.string())

/** A subscription as an adapter reads one (providers/records.ts `ProviderSubscription`). */
const vSubscription = v.object({
  id: v.string(),
  customerId: v.string(),
  entityId: vNullableString,
  checkoutKey: v.optional(v.string()),
  resubscribedFrom: v.optional(v.string()),
  productId: v.string(),
  status: v.union(v.literal('incomplete'), v.literal('trialing'), v.literal('active'), v.literal('past_due'), v.literal('paused'), v.literal('ended')),
  cancelAtPeriodEnd: v.boolean(),
  startedAt: v.optional(v.number()),
  cancellationReason: v.optional(v.string()),
  currentPeriodStart: v.number(),
  currentPeriodEnd: vNullableNumber,
  trialEnd: vNullableNumber,
  endedAt: vNullableNumber,
  amount: vNullableNumber,
  currency: vNullableString,
  pendingChange: vPendingChange,
  resumesAt: vNullableNumber,
  updatedAt: vNullableNumber,
})

/** A paid order as an adapter reads one (`ProviderOrder`). */
const vOrder = v.object({
  id: v.string(),
  customerId: v.string(),
  entityId: vNullableString,
  checkoutKey: v.optional(v.string()),
  productId: vNullableString,
  subscriptionId: vNullableString,
  checkoutId: vNullableString,
  reason: v.union(v.literal('purchase'), v.literal('subscription_create'), v.literal('subscription_cycle'), v.literal('subscription_update')),
  amount: v.number(),
  taxAmount: vNullableNumber,
  currency: v.string(),
  invoiceNumber: vNullableString,
  periodStart: vNullableNumber,
  periodEnd: vNullableNumber,
  paidAt: v.number(),
  metadata: v.record(v.string(), v.string()),
  updatedAt: vNullableNumber,
})

/** A refund or a dispute as an adapter reads one (`Refund`). */
const vRefund = v.object({
  id: v.string(),
  kind: v.union(v.literal('refund'), v.literal('dispute')),
  orderId: vNullableString,
  status: v.union(v.literal('pending'), v.literal('succeeded'), v.literal('failed')),
  amount: v.number(),
  currency: v.string(),
  reason: vNullableString,
  createdAt: v.number(),
  updatedAt: vNullableNumber,
})

const stated = { provider: vBillingProvider, version: v.number(), source: v.union(v.literal('delivery'), v.literal('read')), free: v.optional(v.boolean()) }
const vSubscriptionState = v.object({ type: v.literal('subscription.updated'), subscription: vSubscription, entityId: vNullableString, ...stated })

/** A state of a delivery, or the provider's answer to a refetch (`ApplicableEvent`). */
const vApplicableEvent = v.union(
  vSubscriptionState,
  v.object({ type: v.literal('order.paid'), order: vOrder, entityId: vNullableString, history: v.optional(v.boolean()), subscription: v.optional(v.object({ subscription: vSubscription, entityId: vNullableString, ...stated })), ...stated }),
  v.object({ type: v.union(v.literal('order.refunded'), v.literal('order.disputed')), refund: vRefund, ...stated }),
)

/** One event of a delivery (`DeliveredEvent`). */
const vDeliveredEvent = v.union(
  vApplicableEvent,
  v.object({ type: v.literal('customer.deleted'), provider: vBillingProvider, customerId: v.string() }),
  v.object({ type: v.literal('checkout.expired'), provider: vBillingProvider, checkoutId: v.string(), amount: v.optional(v.union(v.null(), v.number())) }),
  v.object({ type: v.literal('checkout.completed'), provider: vBillingProvider, checkoutId: v.string(), orderId: vNullableString, subscriptionId: v.optional(vNullableString) }),
  v.object({ type: v.literal('refetch'), provider: vBillingProvider, kind: v.union(v.literal('subscription'), v.literal('order'), v.literal('refund')), id: v.string(), productId: v.optional(v.string()) }),
)

/** What a product grants when its order is paid: the catalog's credits, resolved by the app. */
const vProductCredits = v.object({
  productId: v.string(),
  meterId: v.string(),
  units: v.number(),
  /** A yearly plan's month, which is all its trial grants. */
  monthUnits: v.optional(v.number()),
  /** A plan's period, which the next period's grant replaces, or a pack's, which stays. */
  source: v.union(v.literal('plan'), v.literal('pack')),
  rollover: v.boolean(),
})

/** A product whose paid order is owned from then on: the pack that sells a feature or a plan for good, by its catalog key. */
const vOwnedProduct = v.object({ productId: v.string(), pack: v.string() })

const vOutcome = v.union(v.literal('applied'), v.literal('unchanged'), v.literal('stale'), v.literal('final'), v.literal('free'), v.literal('refetch'), v.literal('refused'))

/** The mutation's answer (`ApplyDeliveryResult`). */
const vApplyDeliveryResult = v.object({
  duplicate: v.boolean(),
  outcomes: v.array(vOutcome),
  effects: v.number(),
  refetch: v.array(v.object({ kind: v.union(v.literal('subscription'), v.literal('order'), v.literal('refund')), id: v.string() })),
  claimed: v.boolean(),
})

/** The catalog as the mutation reads it: the free products, and what each product's paid order grants. */
type Catalog = { free: string[], credits: Array<Infer<typeof vProductCredits>>, owned: Array<Infer<typeof vOwnedProduct>> }

/** A billing entity the app's own records hold: a user, a workspace, or one a provider's customer was linked to before. `null` for none. */
async function entityKind(ctx: { db: QueryCtx['db'] }, entityId: string): Promise<'user' | 'workspace' | null> {
  const user = ctx.db.normalizeId('user', entityId)
  if (user && await ctx.db.get('user', user)) return 'user'
  const workspace = ctx.db.normalizeId('organization', entityId)
  if (workspace && await ctx.db.get('organization', workspace)) return 'workspace'
  const linked = await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId)).first()
  return linked?.kind ?? null
}

/** Strip a document to its row: the fields `planDelivery` compares. */
function rowOf<Row>(doc: Record<string, unknown> | null, drop: readonly string[]): Row | null {
  if (!doc) return null
  const row: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(doc)) if (!key.startsWith('_') && !drop.includes(key)) row[key] = value
  return row as Row
}

/** A subscription's row, by the provider's id. */
const subscriptionDoc = (ctx: { db: QueryCtx['db'] }, provider: BillingProviderName, id: string) => ctx.db.query('billingSubscriptions').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', id)).unique()

/** The plan change the backend keeps for a subscription; `null` for none. */
const plannedDoc = (ctx: { db: QueryCtx['db'] }, provider: BillingProviderName, id: string) => ctx.db.query('billingPlannedChanges').withIndex('provider_subscriptionId', q => q.eq('provider', provider).eq('subscriptionId', id)).unique()

/** The subscription table's own fields, which no state of the provider's holds. */
const SUBSCRIPTION_OWN_FIELDS = ['createdAt', 'wakeAt', 'extra'] as const

/** The billing tables of one provider, as `planDelivery` reads them. */
function tableStore(ctx: { db: QueryCtx['db'] }, provider: BillingProviderName, kinds: Map<string, 'user' | 'workspace'>): DeliveryStore {
  const subscription = (id: string) => subscriptionDoc(ctx, provider, id)
  const order = (id: string) => ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', id)).unique()
  const refund = (id: string) => ctx.db.query('billingReversals').withIndex('provider_refundId', q => q.eq('provider', provider).eq('refundId', id)).unique()
  return {
    claimed: async deliveryId => await claimOf(ctx, 'billing', deliveryId) !== null,
    subscription: async id => rowOf<SubscriptionRow>(await subscription(id), SUBSCRIPTION_OWN_FIELDS),
    planned: id => plannedDoc(ctx, provider, id),
    order: async id => rowOf<OrderRow>(await order(id), ['refundsRefused', 'invoiceFile', 'openedBy']),
    refund: async id => rowOf<RefundRow>(await refund(id), ['requestedBy']),
    heldRefunds: async (orderId) => {
      const held = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
      return held.flatMap(row => row.entityId === null ? [rowOf<RefundRow>(row, ['requestedBy'])!] : [])
    },
    linked: async (customerId) => {
      const links = await ctx.db.query('billingCustomers').withIndex('provider_customerId', q => q.eq('provider', provider).eq('customerId', customerId)).collect()
      return links.map(link => link.entityId)
    },
    opened: async (checkoutKey) => {
      const checkout = await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', checkoutKey)).first()
      return checkout?.provider === provider ? checkout.entityId : null
    },
    credited: async (orderId, entityIds) => {
      for (const entityId of entityIds) if (await ctx.db.query('billingCreditGrants').withIndex('userId_orderId', q => q.eq('userId', entityId).eq('orderId', orderId)).first()) return entityId
      return null
    },
    holds: async (entityId) => {
      const kind = await entityKind(ctx, entityId)
      if (kind) kinds.set(entityId, kind)
      return kind !== null
    },
    effectHeld: async effectId => await ctx.db.query('billingEffects').withIndex('effectId', q => q.eq('effectId', effectId)).first() !== null,
  }
}

/**
 * Who opened an order's checkout, as the order is first stored. A renewal's
 * metadata repeats the checkout's, so it names who opened that one years
 * before: no longer, once that account was erased.
 */
async function openerOf(ctx: MutationCtx, metadata: OrderRow['metadata']): Promise<{ metadata: OrderRow['metadata'], openedBy?: string }> {
  const { openedBy, ...rest } = metadata
  if (openedBy === undefined) return { metadata }
  const opener = ctx.db.normalizeId('user', openedBy)
  return opener && !await ctx.db.get('user', opener) ? { metadata: rest } : { metadata, openedBy }
}

/** The `providerUpdatedAt` of a refund the app asked for and no delivery has brought yet: older than any of the provider's. */
export const NOT_DELIVERED = 0

/**
 * The row an administrator's request left for a refund seen for the first
 * time (records.ts `askRefund`): the one of its order and its amount, which
 * a provider that adds the tax itself may round by one. Where the two are in
 * different currencies (an order stored in its product's, refunded in the
 * buyer's), the amounts say nothing, and the order takes one ask at a time.
 * The row says who asked. `null` for a refund made at the provider, and for
 * a dispute.
 */
async function refundAsked(ctx: MutationCtx, { provider, orderId, kind, amount, currency }: RefundRow): Promise<Doc<'billingReversals'> | null> {
  if (orderId === null || kind !== 'refund') return null
  const rows = await ctx.db.query('billingReversals').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', orderId)).collect()
  return rows.find(row => row.providerUpdatedAt === NOT_DELIVERED && (row.currency !== currency || Math.abs(row.amount - amount) <= 1)) ?? null
}

/** Write the rows in place of the stored ones, keeping the tables' own fields (`createdAt`, `requestedBy`; rule 21). */
async function writeRows(ctx: MutationCtx, provider: BillingProviderName, writes: DeliveryWrites, said: Said | null, now: number): Promise<number | null> {
  let wake: number | null = null
  for (const row of writes.subscriptions) {
    const at = await writeSubscription(ctx, provider, row, said, now)
    if (at !== undefined) wake = Math.min(wake ?? at, at)
  }
  for (const row of writes.orders) {
    const stored = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', row.orderId)).unique()
    await (stored ? ctx.db.patch('billingOrders', stored._id, row) : ctx.db.insert('billingOrders', { ...row, ...await openerOf(ctx, row.metadata) }))
    if (row.checkoutId !== null && stored?.checkoutId !== row.checkoutId) await completeCheckout(ctx, provider, row.checkoutId, row.orderId, now)
  }
  for (const row of writes.refunds) {
    const stored = await ctx.db.query('billingReversals').withIndex('provider_refundId', q => q.eq('provider', provider).eq('refundId', row.refundId)).unique() ?? await refundAsked(ctx, row)
    await (stored ? ctx.db.patch('billingReversals', stored._id, row) : ctx.db.insert('billingReversals', row))
  }
  return wake
}

/** The checkout an order was paid through, completed: what the revenue view counts as converted. */
async function completeCheckout(ctx: MutationCtx, provider: BillingProviderName, checkoutId: string, orderId: string | null, now: number): Promise<void> {
  const checkout = await ctx.db.query('billingCheckouts').withIndex('provider_checkoutId', q => q.eq('provider', provider).eq('checkoutId', checkoutId)).first()
  if (checkout && checkout.status !== 'completed') await ctx.db.patch('billingCheckouts', checkout._id, { status: 'completed', completedAt: now, ...(orderId === null ? {} : { orderId }) })
}

/** A subscription's row, with the time it next changes on its own (`wakeAt`), whether it is an `extra` one, and `createdAt`: when it started, or first sight where the provider names no start. Answers when the runner looks at it next: then, or for the plan change the backend keeps for it. */
async function writeSubscription(ctx: MutationCtx, provider: BillingProviderName, row: SubscriptionRow, said: Said | null, now: number): Promise<number | undefined> {
  const stored = await subscriptionDoc(ctx, provider, row.subscriptionId)
  const wakeAt = wakeAtOf(row, now) ?? undefined
  const extra = await extraOf(ctx, stored, row, said, now)
  const createdAt = Math.min(stored?.createdAt ?? now, row.startedAt ?? now)
  if (stored) await ctx.db.patch('billingSubscriptions', stored._id, { ...row, createdAt, wakeAt, extra })
  else await ctx.db.insert('billingSubscriptions', { ...row, createdAt, ...(wakeAt === undefined ? {} : { wakeAt }), ...(extra === undefined ? {} : { extra }) })
  const times = [wakeAt, await settlePlanned(ctx, provider, stored, row)].filter(at => at !== undefined)
  return times.length > 0 ? Math.min(...times) : undefined
}

/**
 * Bring the plan change the backend keeps for a subscription to the state
 * just written, whose `pendingChange` says what is left of it: gone once
 * it was made or overtaken, waiting while the subscription is paused, and
 * moved to the end of the period it is in now. A period that ended before
 * the change was made charged the old price again: that is logged, and told
 * to the administrators. Answers when the runner looks at it next.
 */
async function settlePlanned(ctx: MutationCtx, provider: BillingProviderName, before: Doc<'billingSubscriptions'> | null, row: SubscriptionRow): Promise<number | undefined> {
  const planned = await plannedDoc(ctx, provider, row.subscriptionId)
  if (!planned) return undefined
  if (row.pendingChange === null) {
    await ctx.db.delete('billingPlannedChanges', planned._id)
    return undefined
  }
  const { appliesAt } = row.pendingChange
  if (appliesAt > planned.appliesAt && before?.status !== 'paused') {
    logBackend('error', 'billing.plan_change_missed', `Subscription ${row.subscriptionId} at ${provider} renewed before its scheduled plan change was made, so it was charged the old price once more. The change waits for the end of the new period, ${new Date(appliesAt).toISOString()}. The \`billing.plan_change_retry\` lines before this one say what failed. Refund the difference if the person asks.`)
    await needsAttention(ctx, 'billing_effect', `A subscription at ${provider} renewed at its old price, before its scheduled plan change was made. The \`billing.plan_change_missed\` line of the log names it: the change now waits for the end of the new period.`)
  }
  const kept = appliesAt === planned.appliesAt ? planned.runAt : undefined
  const runAt = row.status === 'paused' ? undefined : kept ?? plannedRunAt(appliesAt)
  await ctx.db.patch('billingPlannedChanges', planned._id, { appliesAt, runAt })
  return runAt
}

/** Write the plan change a subscription's row carries, where the backend is who changed it: its effects go into the outbox, as a delivery's would, and the runner is due at `at`. The row's version stays the provider's own. */
async function writePending(ctx: MutationCtx, stored: Doc<'billingSubscriptions'>, pendingChange: SubscriptionRow['pendingChange'], runEffects: string | undefined, at: number): Promise<void> {
  const now = Date.now()
  const row = rowOf<SubscriptionRow>(stored, SUBSCRIPTION_OWN_FIELDS)!
  const effects = subscriptionEffects(row, { ...row, pendingChange }, now)
  await ctx.db.patch('billingSubscriptions', stored._id, { pendingChange })
  await writeEffects(ctx, effects, now)
  if (runEffects) await scheduleRunner(ctx, runEffects, effects.length > 0 ? now : at)
}

/**
 * Keep a plan change for the end of the period paid for, at a provider that
 * keeps none for later: in place of the one kept before, read back on the
 * subscription at once, and made by the outbox runner shortly before
 * `appliesAt`. `fromProductId` and `appliesAt` are the provider's, read
 * just now: the row may be behind them.
 */
export const planChange = mutation({
  args: { provider: vBillingProvider, subscriptionId: v.string(), fromProductId: v.string(), productId: v.string(), appliesAt: v.number(), runEffects: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { runEffects, ...change }) => {
    const { provider, subscriptionId, productId, appliesAt } = change
    const stored = await subscriptionDoc(ctx, provider, subscriptionId)
    if (!stored || stored.status === 'ended') throw new Error('[nuxt-backend] pipeline.planChange: no running subscription holds this id.')
    const runAt = plannedRunAt(appliesAt)
    const planned = await plannedDoc(ctx, provider, subscriptionId)
    if (planned) await ctx.db.patch('billingPlannedChanges', planned._id, { ...change, runAt })
    else await ctx.db.insert('billingPlannedChanges', { ...change, entityId: stored.entityId, runAt })
    await writePending(ctx, stored, { productId, appliesAt }, runEffects, runAt)
    return null
  },
})

/** Take back the plan change the backend keeps for a subscription. Nothing is asked of the provider, which never heard of it. Answers whether there was one. */
export const dropPlannedChange = mutation({
  args: { provider: vBillingProvider, subscriptionId: v.string(), runEffects: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { provider, subscriptionId, runEffects }) => {
    const planned = await plannedDoc(ctx, provider, subscriptionId)
    if (!planned) return false
    await ctx.db.delete('billingPlannedChanges', planned._id)
    const stored = await subscriptionDoc(ctx, provider, subscriptionId)
    if (stored) await writePending(ctx, stored, null, runEffects, Date.now())
    return true
  },
})

/**
 * Take the plan changes of `provider` to look at now, the earliest first.
 * Each is held until its next try, so a second run finds none of them, and
 * a run that dies leaves it due again.
 */
export const claimPlannedChanges = mutation({
  args: { provider: vBillingProvider, limit: v.optional(v.number()) },
  returns: v.array(v.object({ subscriptionId: v.string() })),
  handler: async (ctx, { provider, limit = 20 }) => {
    const now = Date.now()
    const due = await ctx.db.query('billingPlannedChanges').withIndex('provider_runAt', q => q.eq('provider', provider).gt('runAt', 0).lte('runAt', now)).take(Math.min(Math.max(Math.trunc(limit), 1), 50))
    for (const planned of due) await ctx.db.patch('billingPlannedChanges', planned._id, { runAt: plannedRetryAt(planned.appliesAt, now) })
    return due.map(({ subscriptionId }) => ({ subscriptionId }))
  },
})

/** The product a subscription is to be moved to now, as the records stand once it was read from the provider: `null` for a change taken back or overtaken meanwhile, one that waits, and one whose period is over. */
export const plannedChangeDue = query({
  args: { provider: vBillingProvider, subscriptionId: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { provider, subscriptionId }) => {
    const [planned, stored] = [await plannedDoc(ctx, provider, subscriptionId), await subscriptionDoc(ctx, provider, subscriptionId)]
    return planned && stored && isPlannedDue(planned, stored, Date.now()) ? planned.productId : null
  },
})

/** How long before a subscription's start the checkout it came from can have opened: a day, the longest a provider's page is known to live, and an hour for its delivery. */
const CHECKOUT_WINDOW_MS = 25 * 60 * 60 * 1000
/** How far a provider's clock may run behind the deployment's. */
const CHECKOUT_CLOCK_MS = 5 * 60 * 1000

/** Whether a checkout opened at `createdAt` can have started a subscription at `startedAt`. */
export const opensStart = (createdAt: number, startedAt: number): boolean => createdAt > startedAt - CHECKOUT_WINDOW_MS && createdAt <= startedAt + CHECKOUT_CLOCK_MS

/** How late a new subscription's first delivery may come and still end it as an extra one: a provider sends one again for up to three days. */
const EXTRA_WITHIN_MS = 3 * 86_400_000

/** What a delivery says, and the subscriptions it writes: what a second plan is judged by. */
interface Said extends Pick<ApplyDeliveryArgs, 'events' | 'reads' | 'unreadable'> {
  written: SubscriptionRow[]
}

/** Where a subscription was sold: the app's `checkout`, or the provider's portal, where the buyer took the ended subscription `resubscribedFrom` again. Neither for one made in the provider's dashboard or by a payment link. */
interface Sold {
  checkout?: Doc<'billingCheckouts'> | null
  resubscribedFrom?: string
}

/** Where a subscription of the delivery was sold, by what it carries. */
async function soldBy(ctx: MutationCtx, { events, reads = [] }: Said, subscriptionId: string): Promise<Sold> {
  const states = [...reads, ...events].flatMap(event => event.type === 'subscription.updated' ? [event.subscription] : event.type === 'order.paid' && event.subscription ? [event.subscription.subscription] : [])
  const { checkoutKey: key, resubscribedFrom } = states.find(state => state.id === subscriptionId && (state.checkoutKey ?? state.resubscribedFrom) !== undefined) ?? {}
  // The key a portal copied is the ended subscription's.
  if (resubscribedFrom !== undefined) return { resubscribedFrom }
  return key === undefined ? {} : { checkout: await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', key)).first() }
}

/** Whether a subscription that started then may still be ended as an extra one. */
const startedNow = (row: SubscriptionRow, now: number): boolean => (row.startedAt ?? now) >= now - EXTRA_WITHIN_MS

/** Whether a checkout started this subscription, now: opened for its entity shortly before the start, and not the start of another one, whose id a change of plan replaced. */
async function startedBy(ctx: MutationCtx, checkout: Doc<'billingCheckouts'>, row: SubscriptionRow, now: number): Promise<boolean> {
  const startedAt = row.startedAt ?? now
  if (checkout.provider !== row.provider || checkout.entityId !== row.entityId || !startedNow(row, now) || !opensStart(checkout.createdAt, startedAt)) return false
  const { orderId, subscriptionId = row.subscriptionId } = checkout
  if (subscriptionId !== row.subscriptionId) return false
  const order = orderId === undefined ? null : await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', row.provider).eq('orderId', orderId)).unique()
  return !order?.subscriptionId || order.subscriptionId === row.subscriptionId
}

/**
 * The plans that make a subscription that starts an extra one: its entity's
 * paid ones, running at the provider already, where the app sells one plan.
 * Two checkouts opened side by side were both paid, or the buyer took an
 * ended plan again in the provider's portal, which knows no such rule. An
 * extra one never gives the plan or its credits, and its effects cancel and
 * refund it: so the provider is asked about the others first
 * ({@link unheard}), as the end of one may not have arrived yet. One
 * made in the provider's dashboard on purpose is never extra, nor one beside
 * a trial or a plan whose payment fails: the buyer may mean it to take that
 * one's place. The subscription taken again is over, whether or not its end
 * has arrived.
 */
async function plansBeside(ctx: MutationCtx, { checkout, resubscribedFrom }: Sold, row: SubscriptionRow, written: SubscriptionRow[], now: number): Promise<string[]> {
  if ((!checkout && !resubscribedFrom) || row.free || row.status === 'ended') return []
  const running = await ctx.db.query('billingSubscriptions').withIndex('entityId_endedAt', q => q.eq('entityId', row.entityId).eq('endedAt', null)).collect()
  const beside = running.filter(each => each.provider === row.provider && each.subscriptionId !== row.subscriptionId && each.subscriptionId !== resubscribedFrom && !each.free && !each.extra).filter((each) => {
    // As this delivery writes it, whichever of the two is written first.
    const { status } = written.find(({ subscriptionId }) => subscriptionId === each.subscriptionId) ?? each
    return status === 'active' || status === 'paused'
  })
  if (beside.length === 0 || !await (checkout ? startedBy(ctx, checkout, row, now) : startedNow(row, now))) return []
  return beside.map(each => each.subscriptionId)
}

/** Whether a subscription only starts: until its first charge, it is judged. */
const isStarting = async (ctx: MutationCtx, stored: Doc<'billingSubscriptions'> | null, subscriptionId: string): Promise<boolean> =>
  stored === null || (stored.status === 'incomplete' && !await ctx.db.query('billingOrders').withIndex('subscriptionId_paidAt', q => q.eq('subscriptionId', subscriptionId)).first())

/** What to read before a delivery is written: the plans that would make a subscription of it an extra one ({@link plansBeside}), but for those read for it already, or whose read failed for good. */
async function unheard(ctx: MutationCtx, provider: BillingProviderName, said: Said | null, now: number): Promise<Refetch[]> {
  if (!said) return []
  const { reads = [], unreadable = [] } = said
  const heard = new Set([
    ...reads.flatMap(read => read.type === 'subscription.updated' ? [read.subscription.id] : []),
    ...unreadable.flatMap(event => event.kind === 'subscription' ? [event.objectId] : []),
  ])
  const ids = new Set<string>()
  for (const row of said.written) {
    if (!await isStarting(ctx, await subscriptionDoc(ctx, provider, row.subscriptionId), row.subscriptionId)) continue
    for (const id of await plansBeside(ctx, await soldBy(ctx, said, row.subscriptionId), row, said.written, now)) if (!heard.has(id)) ids.add(id)
  }
  return [...ids].map(id => ({ kind: 'subscription', id }))
}

/** Whether a subscription's row is an extra one's ({@link plansBeside}): judged as it starts and kept from then on. `said` is `null` where nothing is judged (several plans allowed, a rebuild). */
async function extraOf(ctx: MutationCtx, stored: Doc<'billingSubscriptions'> | null, row: SubscriptionRow, said: Said | null, now: number): Promise<true | undefined> {
  if (!said || !await isStarting(ctx, stored, row.subscriptionId)) return stored?.extra
  const sold = await soldBy(ctx, said, row.subscriptionId)
  if (sold.checkout?.entityId === row.entityId && sold.checkout.subscriptionId === undefined) await ctx.db.patch('billingCheckouts', sold.checkout._id, { subscriptionId: row.subscriptionId })
  return (await plansBeside(ctx, sold, row, said.written, now)).length > 0 || undefined
}

/** How long a subscription read at its `wakeAt` that the provider has not moved on yet waits for the next read. */
const WAKE_RETRY_MS = 60 * 60_000
/** How long after its change was due a subscription the provider never moved on is read: then it waits for a delivery. */
const WAKE_GIVE_UP_MS = 3 * 86_400_000

/** The subscriptions of `provider` due to change on their own by now (a trial's end, a pause's), the earliest first: what the outbox runner reads. */
export const dueWakes = query({
  args: { provider: vBillingProvider, limit: v.optional(v.number()) },
  returns: v.array(v.object({ subscriptionId: v.string(), wakeAt: v.number() })),
  handler: async (ctx, { provider, limit = 20 }) => {
    // The provider's own rows alone: one a provider switch left behind is never read, and never stands before them.
    const rows = await ctx.db.query('billingSubscriptions').withIndex('provider_wakeAt', q => q.eq('provider', provider).gt('wakeAt', 0).lte('wakeAt', Date.now())).take(Math.min(Math.max(Math.trunc(limit), 1), 50))
    return rows.map(row => ({ subscriptionId: row.subscriptionId, wakeAt: row.wakeAt! }))
  },
})

/**
 * A subscription read at its `wakeAt` (`at`) that still wakes then, or
 * earlier: the provider has not moved it on yet, or the read failed. Its
 * next read waits an hour, so the runner does not read it on every run.
 */
export const deferWake = mutation({
  args: { provider: vBillingProvider, subscriptionId: v.string(), at: v.number() },
  returns: v.null(),
  handler: async (ctx, { provider, subscriptionId, at }) => {
    const row = await subscriptionDoc(ctx, provider, subscriptionId)
    // Moved on already (the read wrote a later time, or none).
    if (row?.wakeAt === undefined || row.wakeAt > at) return null
    const now = Date.now()
    // What the row itself says is due: nothing more (a pause's paid period is over, and it waits to be resumed), or a change the provider is late with.
    const due = wakeAtOf(rowOf<SubscriptionRow>(row, SUBSCRIPTION_OWN_FIELDS)!, now)
    const wakeAt = due === null || now - due > WAKE_GIVE_UP_MS ? undefined : Math.max(due, now + WAKE_RETRY_MS)
    await ctx.db.patch('billingSubscriptions', row._id, { wakeAt })
    return null
  },
})

const DAY_MS = 86_400_000

/** The grants an order paid for, of its entity. */
function orderGrants(ctx: MutationCtx, entityId: string, orderId: string) {
  return ctx.db.query('billingCreditGrants').withIndex('userId_orderId', q => q.eq('userId', entityId).eq('orderId', orderId)).collect()
}

/** The order the grant of a ledger move names: its credits are keyed by the provider and the order. */
const grantKey = (provider: BillingProviderName, orderId: string, meterId: string): string => `order:${provider}:${orderId}:${meterId}`

/**
 * Move the credit ledger as a delivery's changes ask (`LedgerMove`), in the
 * same transaction. A plan's grant replaces the meter's open plan grant, or
 * adds the difference for a change of plan inside the period; a refund takes
 * back the order's grants in the share of what was paid, a dispute all of them, and either gives them back when it fails or is won,
 * down to what the order's other refunds hold. Answers how many credits a
 * refund or a dispute gave back.
 */
async function moveLedger(ctx: MutationCtx, provider: BillingProviderName, catalog: Catalog, { entityId, move }: { entityId: string, move: LedgerMove }): Promise<number> {
  if (move.kind === 'order.revoke' || move.kind === 'order.restore') return moveOrderGrants(ctx, provider, entityId, move)
  if (move.kind === 'order.grant') {
    if (!await isExtra(ctx, provider, move.subscriptionId)) await grantOrder(ctx, provider, catalog, entityId, move)
  }
  else await lapseSubscriptionIn(ctx, provider, entityId, move.subscriptionId)
  return 0
}

/** Grant a plan's credits for the subscription's period: the difference for a change of plan inside it ({@link changeWithin}), else whole, or as the plan was left in time still paid for ({@link planGrantLeft}); nothing for a charge that lands after the next plan's. */
async function grantPlan(ctx: MutationCtx, order: Doc<'billingOrders'> | null, grant: Parameters<typeof grantCreditsIn>[1] & { subscriptionId: string }): Promise<void> {
  const within = order && grant.cycleStart !== undefined && grant.cycleEnd !== undefined
    ? await changeWithin(ctx, order, { ...grant, allowance: grant.amount, period: { start: grant.cycleStart, end: grant.cycleEnd } })
    : null
  if (within) {
    await grantCreditsIn(ctx, { ...grant, within })
    return
  }
  if (order && await isOvertaken(ctx, order, grant)) return
  const returnsTo = order && grant.cycleStart !== undefined ? await planGrantLeft(ctx, order, { ...grant, periodStart: grant.cycleStart }) : null
  if (!returnsTo) await grantCreditsIn(ctx, grant)
  else if (returnsTo.grant.closed === undefined) await resumePlanGrant(ctx, returnsTo.grant, grant)
  // Kept under the order that paid for it, whose refund takes it back: the first one, unless this charge pays for the plan anew.
  else await grantCreditsIn(ctx, { ...grant, ...(returnsTo.anew ? {} : { orderId: returnsTo.grant.orderId }), returnsTo })
}

/** Whether a subscription is an extra one ({@link plansBeside}), which grants nothing. */
async function isExtra(ctx: MutationCtx, provider: BillingProviderName, subscriptionId: string | null): Promise<boolean> {
  if (subscriptionId === null) return false
  return (await subscriptionDoc(ctx, provider, subscriptionId))?.extra === true
}

/** Record what a paid order's pack sells for good, the feature or the plan, as the entity's. A gift's is its claimer's, once claimed. */
async function ownPacks(ctx: MutationCtx, catalog: Catalog, entityId: string, productId: string | null, order: Doc<'billingOrders'> | null): Promise<void> {
  if (!order || order.metadata.giftId !== undefined) return
  for (const { pack } of catalog.owned.filter(entry => entry.productId === productId)) {
    await ownPackIn(ctx, { entityId, pack, at: order.paidAt, provider: order.provider, orderId: order.orderId })
  }
}

/** Grant what the catalog says a paid order's product buys: a plan's credits for the subscription's period, or what was left of them when the plan comes back in it, and a pack's for good, with the feature or the plan it sells. */
async function grantOrder(ctx: MutationCtx, provider: BillingProviderName, catalog: Catalog, entityId: string, move: Extract<LedgerMove, { kind: 'order.grant' }>): Promise<void> {
  const period = move.periodStart === null ? {} : { cycleStart: move.periodStart, ...(move.periodEnd === null ? {} : { cycleEnd: move.periodEnd }) }
  // A gift's purchase grants its pack to nobody until the gift is claimed; one that bought no gift is granted by the gift's handler (billing/ledger-gifts.ts).
  const order = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', move.orderId)).unique()
  const gift = order?.metadata.giftId !== undefined
  const unitsOf = ({ units, monthUnits = units }: Catalog['credits'][number]) => move.trial ? Math.min(units, monthUnits) : units
  for (const credit of catalog.credits.filter(entry => entry.productId === move.productId && unitsOf(entry) > 0 && !(gift && entry.source === 'pack'))) {
    const grant = { userId: entityId, meterId: credit.meterId, amount: unitsOf(credit), externalId: grantKey(provider, move.orderId, credit.meterId), source: credit.source, rollover: credit.rollover, provider, orderId: move.orderId, ...(move.trial ? { trial: true } : {}), ...period }
    if (credit.source === 'plan' && move.subscriptionId) await grantPlan(ctx, order, { ...grant, subscriptionId: move.subscriptionId })
    else await grantCreditsIn(ctx, grant)
  }
  await ownPacks(ctx, catalog, entityId, move.productId, order)
  if (move.subscriptionId !== null && move.periodStart !== null) {
    // An order that lands after a change replaced its period pays for no month of the new one.
    const until = order ? await replacedAt(ctx, order) : null
    await payMonths(ctx, entityId, move.subscriptionId, move.orderId, move.periodStart, until ?? move.periodEnd)
  }
}

/**
 * Name an order that lands after the months it pays for as their payer: a
 * yearly plan's months the cycle granted in its period before the order
 * was recorded, so a refund or a dispute of it takes them back. A day's
 * slack before the period, as the cycle reads it.
 */
async function payMonths(ctx: MutationCtx, entityId: string, subscriptionId: string, orderId: string, periodStart: number, periodEnd: number | null): Promise<void> {
  // The subscription's grants in the period alone: a yearly plan's twelve months at most, and a day's slack.
  const months = ctx.db.query('billingCreditGrants').withIndex('subscriptionId_at', q => q.eq('subscriptionId', subscriptionId).gte('at', periodStart - DAY_MS).lt('at', periodEnd ?? Number.MAX_SAFE_INTEGER))
  for await (const grant of months) {
    if (grant.userId === entityId && grant.source === 'plan' && grant.orderId === undefined && grant.closed === undefined) await ctx.db.patch('billingCreditGrants', grant._id, { orderId })
  }
}

/** Bring what is taken back of each grant of an order, and the packs it bought for good, to what its refunds and disputes hold now, the one that moved counted. A plan's open grant that a later charge pays for anew ({@link chargeAnew}) stays, under that charge. Answers how many credits went back to the balance. */
async function moveOrderGrants(ctx: MutationCtx, provider: BillingProviderName, entityId: string, move: Extract<LedgerMove, { kind: 'order.revoke' | 'order.restore' }>): Promise<number> {
  const order = await ctx.db.query('billingOrders').withIndex('provider_orderId', q => q.eq('provider', provider).eq('orderId', move.orderId)).unique()
  if (!order) return 0
  await settleOwnedPacks(ctx, order)
  const reversed = await reversedOf(ctx, order)
  const anew = move.kind === 'order.revoke' ? await chargeAnew(ctx, order) : null
  // The meters that charge granted on itself need nothing of this order's.
  const own = new Set(anew ? (await orderGrants(ctx, entityId, anew.orderId)).map(grant => grant.meterId) : [])
  let taken = 0
  for (const grant of await orderGrants(ctx, entityId, move.orderId)) {
    const stays = anew && grant.source === 'plan' && grant.closed === undefined && !own.has(grant.meterId)
    taken += stays ? await payAnew(ctx, grant, anew) : await takeBack(ctx, grant, reversed, move.kind === 'order.restore')
  }
  return Math.max(0, -taken)
}

/**
 * Make every ledger move a delivery owes. Answers its effects, a failed
 * refund's with how many credits it gave back (`credits`): only the ledger
 * knows, and the refund's log line says it.
 */
async function settleLedger(ctx: MutationCtx, provider: BillingProviderName, catalog: Catalog, writes: { ledger: Array<{ entityId: string, move: LedgerMove }>, effects: Effect[] }): Promise<Effect[]> {
  const returned = new Map<string | undefined, number>()
  for (const owed of writes.ledger) {
    const credits = await moveLedger(ctx, provider, catalog, owed)
    if (owed.move.kind === 'order.restore') returned.set(owed.move.refundId, credits)
  }
  return writes.effects.map(effect => effect.kind === 'order.refund_failed' ? { ...effect, data: { ...effect.data, credits: returned.get(effect.refundId) ?? 0 } } : effect)
}

/** Insert the delivery's new effects into the outbox, each once by its id. */
async function writeEffects(ctx: MutationCtx, effects: Effect[], now: number): Promise<void> {
  for (const effect of effects) {
    const { id, ...rest } = effect
    await ctx.db.insert('billingEffects', { effectId: id, ...rest, status: 'pending', attempts: 0, nextAttemptAt: now, createdAt: now })
  }
}

/**
 * What the delivery's events say of a customer or a checkout: a customer
 * deleted at the provider, a checkout that expired unpaid, or one paid that
 * its order does not name. Answers how many effects it wrote: an abandoned
 * checkout's, unless `quiet`.
 */
async function writeNotices(ctx: MutationCtx, provider: BillingProviderName, events: ApplyDeliveryArgs['events'], now: number, quiet: boolean): Promise<number> {
  let written = 0
  for (const event of events) {
    if (event.type === 'customer.deleted') await deleteCustomerLink(ctx, provider, event.customerId, now)
    if (event.type === 'checkout.expired') written += Number(await expireCheckoutById(ctx, provider, event.checkoutId, now, quiet, event.amount ?? null))
    if (event.type !== 'checkout.completed') continue
    await completeCheckout(ctx, provider, event.checkoutId, event.orderId, now)
    // Its charge names no checkout, so nothing else confirms the renewal consent it showed.
    if (event.subscriptionId) await confirmConsentIn(ctx, { checkoutId: event.checkoutId, subscriptionId: event.subscriptionId, at: now, provider })
  }
  return written
}

/** A customer the provider deleted: its link to each entity marked, once. */
async function deleteCustomerLink(ctx: MutationCtx, provider: BillingProviderName, customerId: string, now: number): Promise<void> {
  const links = await ctx.db.query('billingCustomers').withIndex('provider_customerId', q => q.eq('provider', provider).eq('customerId', customerId)).collect()
  for (const link of links) if (link.deletedAt === undefined) await ctx.db.patch('billingCustomers', link._id, { deletedAt: now })
}

/** The checkout the provider said expired, by its id: {@link expireCheckout}, when the app opened it. */
async function expireCheckoutById(ctx: MutationCtx, provider: BillingProviderName, checkoutId: string, now: number, quiet: boolean, amount: number | null): Promise<boolean> {
  const checkout = await ctx.db.query('billingCheckouts').withIndex('provider_checkoutId', q => q.eq('provider', provider).eq('checkoutId', checkoutId)).first()
  return checkout ? expireCheckout(ctx, checkout, now, quiet, amount) : false
}

/** How long past its expiry a checkout no provider said expired is held open: its paid order's delivery may still be on the way. */
export const CHECKOUT_EXPIRY_GRACE_MS = 15 * 60_000

/** The outbox id of a checkout's abandonment, by the checkout's key. */
export const abandonedEffectId = (key: string): string => `checkout.abandoned:${key}`

/**
 * Mark an open checkout expired, and put its abandonment into the outbox
 * (`checkout.abandoned`, once by its key, with what it would have charged
 * where the provider said: `amount`), unless `quiet`, it charged nothing (a
 * code made it free), or the entity completed a checkout of the same
 * product since it opened: a buyer who opened a second one and paid it
 * abandoned nothing. Answers whether it wrote the effect.
 */
async function expireCheckout(ctx: MutationCtx, checkout: Doc<'billingCheckouts'>, now: number, quiet: boolean, amount: number | null): Promise<boolean> {
  if (checkout.status !== 'open') return false
  await ctx.db.patch('billingCheckouts', checkout._id, { status: 'expired' })
  const paid = await ctx.db.query('billingCheckouts').withIndex('entityId_productId_status', q => q.eq('entityId', checkout.entityId).eq('productId', checkout.productId).eq('status', 'completed')).order('desc').first()
  const effectId = abandonedEffectId(checkout.key)
  if (quiet || amount === 0 || (paid && paid._creationTime > checkout._creationTime) || await ctx.db.query('billingEffects').withIndex('effectId', q => q.eq('effectId', effectId)).first()) return false
  await ctx.db.insert('billingEffects', { effectId, kind: 'checkout.abandoned', provider: checkout.provider, entityId: checkout.entityId, data: { checkoutId: checkout.checkoutId ?? null, productId: checkout.productId, openedBy: checkout.openedBy ?? null, amount }, status: 'pending', attempts: 0, nextAttemptAt: now, createdAt: now })
  return true
}

/** How long a checkout being opened holds the same one back: a provider call's worst case. Past it, the attempt is taken as lost (its action crashed), and its `opening` row goes. */
export const CHECKOUT_OPENING_MS = 30_000
/** How long a checkout whose provider could not be read waits for the next read. */
const CHECKOUT_RECHECK_MS = 60 * 60_000
/** How long past its expiry a checkout the provider could never be asked about is held: then it is called abandoned unread. */
const CHECKOUT_GIVE_UP_MS = 3 * 86_400_000
/** How many open checkouts one run of the sweep hands back to be read: the rest wait for the next run, which the runner schedules at once. */
const CHECKOUT_READS = 20

/**
 * The outbox runner's sweep of the checkouts, before it leases: the
 * `opening` rows of attempts that never finished, deleted by age; the open
 * checkouts past their expiry and its grace (Dodo and Creem send no event
 * that one expired), a batch at a time. Those of another provider (a
 * provider switch left them) are expired quietly, as no one can ask about
 * them now; those of `provider` the provider could not be read about
 * {@link CHECKOUT_GIVE_UP_MS} past their expiry are called abandoned unread. The rest of
 * `provider`'s are answered, for the runner to ask the provider how each
 * stands before it is called abandoned ({@link settleCheckout}): a buyer
 * who paid where no order named the checkout abandoned nothing.
 */
export const sweepCheckouts = mutation({
  args: { provider: vBillingProvider },
  returns: v.object({ expired: v.number(), due: v.array(v.object({ key: v.string(), checkoutId: v.string(), entityId: v.string(), productId: v.string(), createdAt: v.number() })) }),
  handler: async (ctx, { provider }) => {
    const now = Date.now()
    for (const row of await ctx.db.query('billingCheckouts').withIndex('status_expiresAt', q => q.eq('status', 'opening').lte('expiresAt', now)).take(100)) {
      if (row.createdAt + CHECKOUT_OPENING_MS <= now) await ctx.db.delete('billingCheckouts', row._id)
    }
    const rows = await ctx.db.query('billingCheckouts').withIndex('status_expiresAt', q => q.eq('status', 'open').lte('expiresAt', now - CHECKOUT_EXPIRY_GRACE_MS)).take(100)
    let expired = 0
    const due: Array<{ key: string, checkoutId: string, entityId: string, productId: string, createdAt: number }> = []
    for (const row of rows) {
      if (row.provider !== provider || !row.checkoutId) await expireCheckout(ctx, row, now, true, null)
      else if ((row.lapsedAt ?? row.expiresAt) + CHECKOUT_GIVE_UP_MS <= now) expired += Number(await expireCheckout(ctx, row, now, false, null))
      else if (due.length < CHECKOUT_READS) due.push({ key: row.key, checkoutId: row.checkoutId, entityId: row.entityId, productId: row.productId, createdAt: row.createdAt })
    }
    return { expired, due }
  },
})

/**
 * What the provider said of an open checkout (`key`), when the sweep, a
 * return or a reuse asked: `completed` (by `orderId`, where it said),
 * `expired` (abandoned, unless `quiet` or it charged nothing: `amount`),
 * `processing` (paid, its payment not settled yet: asked again in an hour,
 * and never given up on by the sweep), or `unread`: the provider could not
 * be asked, and it is asked again in an hour. Answers whether it wrote an abandonment.
 */
export const settleCheckout = mutation({
  args: { provider: vBillingProvider, key: v.string(), status: v.union(v.literal('completed'), v.literal('expired'), v.literal('processing'), v.literal('unread')), orderId: v.optional(vNullableString), amount: v.optional(v.union(v.null(), v.number())), quiet: v.optional(v.boolean()) },
  returns: v.boolean(),
  handler: async (ctx, { provider, key, status, orderId, amount, quiet }) => {
    const row = await ctx.db.query('billingCheckouts').withIndex('key', q => q.eq('key', key)).first()
    if (row?.provider !== provider || row.status !== 'open') return false
    const now = Date.now()
    if (status === 'completed') {
      await ctx.db.patch('billingCheckouts', row._id, { status: 'completed', completedAt: now, ...(orderId ? { orderId } : {}) })
      return false
    }
    if (status === 'expired') return expireCheckout(ctx, row, now, quiet === true, amount ?? null)
    // Past the sweep's reach until the next read, and never handed out again meanwhile: a reuse asks the provider first.
    await ctx.db.patch('billingCheckouts', row._id, { expiresAt: now + CHECKOUT_RECHECK_MS - CHECKOUT_EXPIRY_GRACE_MS, lapsedAt: status === 'processing' ? now : row.lapsedAt ?? row.expiresAt })
    return false
  },
})

/**
 * Apply a verified billing delivery: `ApplyDeliveryArgs` in,
 * `ApplyDeliveryResult` out (pipeline/apply.ts). `type` is the provider's
 * event name for the delivery log; `catalog` is what the app's catalog says
 * of the products; `runEffects` the handle of the app's outbox runner,
 * scheduled when effects went into the outbox.
 */
export const applyDelivery = mutation({
  args: {
    provider: vBillingProvider,
    deliveryId: v.string(),
    receivedAt: v.number(),
    type: v.optional(v.string()),
    events: v.array(vDeliveredEvent),
    reads: v.optional(v.array(vApplicableEvent)),
    unreadable: v.optional(v.array(v.object({ providerType: v.string(), objectId: vNullableString, kind: v.optional(v.union(v.literal('subscription'), v.literal('order'), v.literal('refund'))) }))),
    catalog: v.object({ free: v.array(v.string()), credits: v.array(vProductCredits), owned: v.array(vOwnedProduct) }),
    runEffects: v.optional(v.string()),
    /** A rebuild (`billing resync`): the rows and the ledger are written, and nothing goes into the outbox, as nothing happened that the app has not heard. */
    quiet: v.optional(v.boolean()),
    /** The app sells one plan at a time (no `multipleSubscriptions`): a second one bought beside a paid one is ended ({@link plansBeside}). */
    onePlan: v.optional(v.boolean()),
  },
  returns: vApplyDeliveryResult,
  handler: async (ctx, { provider, type, catalog, runEffects, quiet, onePlan, ...delivery }) => {
    const kinds = new Map<string, 'user' | 'workspace'>()
    const free = new Set(catalog.free)
    const { result, writes } = await planDelivery(tableStore(ctx, provider, kinds), { service: 'billing', provider, ...delivery }, productId => free.has(productId))
    if (!writes) return result
    const now = Date.now()
    const said = onePlan && !quiet ? { ...delivery, written: writes.subscriptions } : null
    const refetch = await unheard(ctx, provider, said, now)
    if (refetch.length > 0) return { ...result, effects: 0, refetch, claimed: false }
    const wake = await writeRows(ctx, provider, writes, said, now)
    for (const { customerId, entityId } of writes.links) await ctx.db.insert('billingCustomers', { provider, customerId, entityId, kind: kinds.get(entityId) ?? 'user', createdAt: now })
    const effects = await settleLedger(ctx, provider, catalog, writes)
    if (!quiet) await writeEffects(ctx, effects, now)
    const noticed = await writeNotices(ctx, provider, delivery.events, now, quiet === true)
    if (!quiet && writes.effects.length + noticed > 0 && runEffects) await scheduleRunner(ctx, runEffects, now)
    // A subscription that changes on its own later (a trial's end) is read then: the runner waits for it.
    if (wake !== null && runEffects) await scheduleRunner(ctx, runEffects, wake)
    if (!quiet && await paidForNothing(ctx, delivery, result.outcomes)) {
      await needsAttention(ctx, 'billing_delivery', `Someone paid at ${provider} and got nothing: the app could not tell whose order it is, or could not read it. Find it in the admin console's Webhooks tab, then give them what they bought, or refund it at ${provider}.`)
    }
    await noteDelivery(ctx, { sender: provider, deliveryId: delivery.deliveryId, type }, deliveryNote(result.outcomes, writes), now)
    return result
  },
})

/** Keep a delivery that wrote in the delivery log, and say so in the app's own log when it was refused. */
async function noteDelivery(ctx: MutationCtx, { sender, deliveryId, type }: { sender: BillingProviderName, deliveryId: string, type: string | undefined }, noted: ReturnType<typeof deliveryNote>, now: number): Promise<void> {
  if (noted.outcome === 'refused') {
    logBackend('warn', 'billing.delivery_refused', `A delivery from ${sender} (${type ?? 'billing'}, ${deliveryId}) was refused: the app's records do not show which billing entity it is for, so nobody got anything. If it was sold through a payment link or in the dashboard, refund it there, and open the checkout from the app instead. For an account deleted since, nothing is left to do.`)
  }
  await logDelivery(ctx, { service: 'billing', sender, deliveryId, ...(type === undefined ? {} : { type }), ...noted }, now)
}

/** Whether a delivery was a paid order that gave nobody anything: refused, though not for an entity deleted since, or unreadable. */
async function paidForNothing(ctx: MutationCtx, { events, reads = [], unreadable = [] }: Pick<ApplyDeliveryArgs, 'events' | 'reads' | 'unreadable'>, outcomes: string[]): Promise<boolean> {
  if (unreadable.some(event => event.kind === 'order')) return true
  const refused = events.some((event, index) => outcomes[index] === 'refused' && (event.type === 'order.paid' || (event.type === 'refetch' && event.kind === 'order')))
  if (!refused) return false
  for (const event of [...events, ...reads]) {
    if (event.type !== 'order.paid' || event.order.amount <= 0) continue
    const { entityId } = event
    if (!entityId || !await ctx.db.query('billingDeletions').withIndex('entityId', q => q.eq('entityId', entityId)).first()) return true
  }
  return false
}

/**
 * What the delivery log records of a delivery that wrote: `ok`, its claim;
 * `unreadable`, with the objects it could not read in a field of their
 * own; `refused` (S15). Neither of the last two is a claim. Notes are
 * codes (S9).
 */
function deliveryNote(outcomes: string[], writes: DeliveryWrites): { outcome: 'ok' | 'unreadable' | 'refused', note?: WebhookNote, objects?: string } {
  if (writes.unreadable.length > 0) {
    return { outcome: 'unreadable', note: 'unreadable_object', objects: writes.unreadable.map(event => `${event.providerType} ${event.objectId ?? '(no id)'}`).join(', ') }
  }
  if (outcomes.includes('refused')) return { outcome: 'refused', note: 'entity_refused' }
  return { outcome: 'ok' }
}

/**
 * The billing deliveries the adapter could not read since `since`, newest
 * first, with the objects they named: the doctor's finding (rule 18). One
 * sent again and read since is left out, and one that failed twice is
 * listed once. The log keeps 30 days.
 */
export const unreadableDeliveries = query({
  args: { since: v.number(), limit: v.optional(v.number()) },
  returns: v.array(v.object({ deliveryId: v.string(), type: v.optional(v.string()), objects: v.string(), receivedAt: v.number() })),
  handler: async (ctx, { since, limit = 50 }) => {
    const rows = await ctx.db
      .query('webhookDeliveries')
      .withIndex('service_outcome_receivedAt', q => q.eq('service', 'billing').eq('outcome', 'unreadable').gte('receivedAt', since))
      .order('desc')
      .take(Math.min(Math.max(Math.trunc(limit), 1), 200))
    const open = await Promise.all(rows.map(async (row, index) => rows.findIndex(({ deliveryId }) => deliveryId === row.deliveryId) === index && await claimOf(ctx, 'billing', row.deliveryId) === null))
    return rows.filter((_row, index) => open[index]).map(row => ({ deliveryId: row.deliveryId, ...(row.type === undefined ? {} : { type: row.type }), objects: row.objects ?? '', receivedAt: row.receivedAt }))
  },
})

/**
 * When a failed effect runs again, by the attempts it took so far: 30 s,
 * 2 min, 10 min, 1 h. The fifth failed attempt leaves it `failed` for the
 * doctor, about 1 h 13 min after its first: {@link retryFailedEffects} puts
 * it back.
 */
const BACKOFF_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000]

/** How often the outbox runs an effect before it is marked `failed`. */
const EFFECT_ATTEMPTS = BACKOFF_MS.length + 1

/** Leave an effect `failed`, for the doctor, and tell the administrators. */
async function failEffect(ctx: MutationCtx, id: Id<'billingEffects'>, errorCode: string): Promise<void> {
  await needsAttention(ctx, 'billing_effect', 'Something a payment owed (an email, a grant, your `billing:event` hook) failed five times and waits. The `billing.effect_failed` lines of the log say why: fix it, then run `npx nuxt-backend doctor --fix`.')
  await ctx.db.patch('billingEffects', id, { status: 'failed', leaseUntil: undefined, errorCode })
}

/** How long a runner holds what it leased: an action's own limit. Past it, a runner that died has let go and another takes the effects. */
const LEASE_MS = 10 * 60_000

const vEffectRow = v.object({
  ...billingEffectFields,
  done: v.array(v.string()),
  attempts: v.number(),
  createdAt: v.number(),
})

/**
 * Lease a batch of the outbox: the pending effects due now, oldest due
 * first, each held by this runner until `leaseUntil`. A leased effect is
 * not due again until the lease runs out, so a second runner skips it; the
 * runner settles each one under the lease it took. Taking it counts the
 * attempt, so a run that dies before it settles is counted too: an effect
 * whose lease ran out on its last attempt is left `failed` here.
 */
export const leaseEffects = mutation({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ leaseUntil: v.number(), effects: v.array(vEffectRow) }),
  handler: async (ctx, { limit = 50 }) => {
    const now = Date.now()
    const leaseUntil = now + LEASE_MS
    const rows = await ctx.db
      .query('billingEffects')
      .withIndex('status_nextAttemptAt', q => q.eq('status', 'pending').lte('nextAttemptAt', now))
      .take(Math.min(Math.max(Math.trunc(limit), 1), 100))
    const due = rows.filter(row => row.attempts < EFFECT_ATTEMPTS)
    for (const row of rows) {
      if (row.attempts < EFFECT_ATTEMPTS) await ctx.db.patch('billingEffects', row._id, { attempts: row.attempts + 1, leaseUntil, nextAttemptAt: leaseUntil })
      else await failEffect(ctx, row._id, 'timed_out')
    }
    const effects = due.map(({ effectId, kind, provider, entityId, subscriptionId, orderId, refundId, data, attempts, createdAt, done = [] }) => ({
      effectId, kind, provider, entityId, data, attempts: attempts + 1, createdAt, done,
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      ...(orderId === undefined ? {} : { orderId }),
      ...(refundId === undefined ? {} : { refundId }),
    }))
    return { leaseUntil, effects }
  },
})

/**
 * Settle one run of a leased effect: `done`, or why it failed, the next
 * attempt due after {@link BACKOFF_MS}, and `failed` once
 * {@link EFFECT_ATTEMPTS} ran. Answers whether it is still pending. An
 * effect no longer held under `leaseUntil` (settled, or taken by another
 * runner once the lease ran out) is left as it is.
 */
export const settleEffect = mutation({
  args: { effectId: v.string(), leaseUntil: v.number(), errorCode: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { effectId, leaseUntil, errorCode }) => {
    const row = await ctx.db.query('billingEffects').withIndex('effectId', q => q.eq('effectId', effectId)).first()
    if (!row || row.status !== 'pending' || row.leaseUntil !== leaseUntil) return false
    const now = Date.now()
    if (errorCode === undefined) {
      await ctx.db.patch('billingEffects', row._id, { status: 'done', leaseUntil: undefined, errorCode: undefined, doneAt: now })
      return false
    }
    const failed = row.attempts >= EFFECT_ATTEMPTS
    if (failed) await failEffect(ctx, row._id, errorCode)
    else await ctx.db.patch('billingEffects', row._id, { leaseUntil: undefined, errorCode, nextAttemptAt: now + BACKOFF_MS[Math.max(row.attempts - 1, 0)]! })
    return !failed
  },
})

/**
 * Put a batch of the effects that ran out of tries back to pending, as if
 * new: due now, their attempts counted from 0, oldest first. The steps that
 * finished stay noted, so each resumes at the one that failed. Answers how
 * many it put back, and whether more may wait: the caller asks again, then
 * runs the runner (`runBillingEffects`), which works the outbox down and
 * schedules itself. Nothing else runs a failed effect: `nuxt-backend
 * doctor --fix` calls this once the cause is fixed.
 */
export const retryFailedEffects = mutation({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ retried: v.number(), more: v.boolean() }),
  handler: async (ctx, { limit = 100 }) => {
    const batch = Math.min(Math.max(Math.trunc(limit), 1), 100)
    const now = Date.now()
    const rows = await ctx.db.query('billingEffects').withIndex('status_nextAttemptAt', q => q.eq('status', 'failed')).take(batch)
    for (const row of rows) await ctx.db.patch('billingEffects', row._id, { status: 'pending', attempts: 0, nextAttemptAt: now, leaseUntil: undefined, errorCode: undefined })
    return { retried: rows.length, more: rows.length === batch }
  },
})

/**
 * Note a step of a leased effect's handlers as finished, so a retry of the
 * effect skips it. A step under a lease no longer held is not noted: the
 * runner that holds the effect now runs it as its own.
 */
export const markEffectStep = mutation({
  args: { effectId: v.string(), leaseUntil: v.number(), step: v.string() },
  returns: v.null(),
  handler: async (ctx, { effectId, leaseUntil, step }) => {
    const row = await ctx.db.query('billingEffects').withIndex('effectId', q => q.eq('effectId', effectId)).first()
    if (!row || row.status !== 'pending' || row.leaseUntil !== leaseUntil) return null
    const done = row.done ?? []
    if (!done.includes(step)) await ctx.db.patch('billingEffects', row._id, { done: [...done, step] })
    return null
  },
})

/**
 * Run the outbox runner at `at`, or keep the run already waiting when it is
 * due no later: one chain of runs, whoever asks. A waiting run due later is
 * canceled for this one; a run that already started is no waiting run, so
 * a delivery during it schedules the next.
 */
export async function scheduleRunner(ctx: MutationCtx, handle: string, at: number): Promise<void> {
  const marker = await ctx.db.query('billingEffectRunners').first()
  const waiting = marker ? await ctx.db.system.get('_scheduled_functions', marker.scheduledId) : null
  if (marker && waiting?.state.kind === 'pending') {
    if (marker.at <= at) return
    await ctx.scheduler.cancel(marker.scheduledId)
  }
  const scheduledId = await ctx.scheduler.runAt(Math.max(at, Date.now()), handle as FunctionHandle<'action'>, {})
  if (marker) await ctx.db.patch('billingEffectRunners', marker._id, { scheduledId, at, handle })
  else await ctx.db.insert('billingEffectRunners', { scheduledId, at, handle })
}

/**
 * Start the outbox runner again when its chain of runs broke: an action runs
 * at most once, so a run the platform dropped, or one that threw before it
 * scheduled the next, would leave paid orders' effects waiting for the next
 * delivery. The hourly maintenance asks. One read where billing never ran;
 * nothing starts while a run waits or works, nor while no effect is due.
 */
export async function reviveRunner(ctx: MutationCtx, now: number): Promise<void> {
  const marker = await ctx.db.query('billingEffectRunners').first()
  if (!marker?.handle) return
  const run = (await ctx.db.system.get('_scheduled_functions', marker.scheduledId))?.state.kind
  if (run === 'pending' || run === 'inProgress') return
  const due = () => ctx.db.query('billingEffects').withIndex('status_nextAttemptAt', q => q.eq('status', 'pending').lte('nextAttemptAt', now)).first()
  if (run === 'failed' || await due()) await scheduleRunner(ctx, marker.handle, now)
}

/** Schedule the outbox runner (`handle`) at `at`, unless a run already waits for that time or sooner: what a runner asks once it is done. */
export const scheduleEffectRunner = mutation({
  args: { handle: v.string(), at: v.number() },
  returns: v.null(),
  handler: async (ctx, { handle, at }) => {
    await scheduleRunner(ctx, handle, at)
    return null
  },
})

/**
 * When the next pending effect is due, or `null` with none: when the runner
 * is to run again. A leased effect counts at its lease's end: a runner that
 * died lets it go then, and the one chain of runs ({@link scheduleRunner})
 * takes it up; a runner that lives settles it before.
 */
export const nextEffectAt = query({
  args: { provider: vBillingProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { provider }) => {
    const next = await ctx.db.query('billingEffects').withIndex('status_nextAttemptAt', q => q.eq('status', 'pending')).first()
    // An open checkout is the runner's to expire past its grace: the first one due among those not yet expired.
    const open = await ctx.db.query('billingCheckouts').withIndex('status_expiresAt', q => q.eq('status', 'open')).first()
    // And a subscription of the provider's due to change on its own, read then: another provider's is never read (see `dueWakes`).
    const waking = await ctx.db.query('billingSubscriptions').withIndex('provider_wakeAt', q => q.eq('provider', provider).gt('wakeAt', 0)).first()
    // And a plan change the backend keeps for one of its subscriptions, made before the period ends.
    const planned = await ctx.db.query('billingPlannedChanges').withIndex('provider_runAt', q => q.eq('provider', provider).gt('runAt', 0)).first()
    const times = [next?.nextAttemptAt, open && open.expiresAt + CHECKOUT_EXPIRY_GRACE_MS, waking?.wakeAt, planned?.runAt].filter((at): at is number => typeof at === 'number')
    return times.length > 0 ? Math.min(...times) : null
  },
})
