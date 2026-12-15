import type { GenericDataModel, GenericQueryCtx } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { backendError } from '../core/errors.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingCustomers } from './customers.js'
import type { BillingFreePlan, QueueCtx } from './free-plan.js'
import { benefitKindOf, type BillingEntitlements } from './entitlements.js'
import type { BillingHistory } from './history.js'
import type { BillingLifecycleOps } from './lifecycle.js'
import { heldPass } from './passes.js'
import type { BillingQuotas } from './quotas.js'
import type { BillingRevenue } from './revenue.js'
import { REVENUE_INTERVALS } from './types/revenue.js'
import type { BillingSubscriptions } from './subscriptions.js'
import type { Billing, CreditBalance, EntitlementMeter, PlanPass, OpenCheckout } from './types/records.js'
import { type HeldSubscription, planOfProduct, productOfItem, subscriptionOf } from './catalog-keys.js'
import type { RunWriteCtx } from './types/base.js'
import { vBilling, vBillingConsole, vCancellationReason as vReason, vCredits, vFeatures, vInterval, vOrdersPage, vRefundRecord, vRevenueReport, vUsagePage } from './validators.js'

/** A save offer on the wire (types/lifecycle.ts `SaveOffer`). */
const vSaveOffer = v.union(
  v.object({ id: v.string(), reason: vReason, kind: v.literal('pause'), months: v.number(), resumesAt: v.number(), plan: v.union(v.string(), v.null()) }),
  v.object({ id: v.string(), reason: vReason, kind: v.literal('downgrade'), plan: v.string(), appliesAt: v.union(v.number(), v.null()) }),
  v.object({
    id: v.string(),
    reason: vReason,
    kind: v.literal('discount'),
    discount: v.string(),
    name: v.string(),
    percentOff: v.optional(v.number()),
    amountOff: v.optional(v.record(v.string(), v.number())),
    duration: v.union(v.literal('once'), v.literal('forever'), v.literal('repeating')),
    months: v.optional(v.number()),
  }),
)

/** Statuses that count as a live entitlement for the current-subscription reads. */
const LIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due', 'paused'])

/** Why a plan change to a catalog plan was refused, by the reason the domain gave: in the caller's words, the plan's key. */
const PLAN_REFUSALS: Record<string, string> = {
  current_plan: 'the subscription is on it already',
  free_plan: 'it is the free plan, which a paid plan returns to when it ends',
  retired: 'it is retired: its subscribers keep it, but nobody switches to it',
}

/**
 * A refusal on `productId` from the domain's plan change, as the caller
 * sent it: on `plan`, with the domain's `reason`, naming the plan by its
 * key and never the provider's product id. Any other error as it is.
 */
function planRefusal(error: unknown, plan: string, interval: string | undefined): unknown {
  const data = error instanceof ConvexError ? error.data as { code?: unknown, field?: unknown, reason?: unknown } : null
  if (data?.code !== 'invalid_input' || data.field !== 'productId') return error
  const reason = typeof data.reason === 'string' ? data.reason : undefined
  const why = (reason && PLAN_REFUSALS[reason]) ?? 'it is no recurring plan of the catalog that `billing sync` has loaded'
  const named = `\`${plan.slice(0, 100)}\`${interval ? ` (${interval})` : ''}`
  return backendError('invalid_input', { field: 'plan', ...(reason ? { reason } : {}) }, `[nuxt-backend] changePlan: no switch to the plan ${named}: ${why}.`)
}

/** Who may call billing's functions, as their policies say: the entity's billing read by anyone in it, changed by its managers in person. */
const READ = { access: 'user', entity: 'read' } as const
const RECORDS = { access: 'user', entity: 'manage' } as const
const MANAGE = { access: 'user', entity: 'manage', sensitive: true } as const

/** The registered queries and actions `setupBilling` hands the app in `billing.api`. */
export function createBillingFunctions(
  { components, config, adapter, products, catalogIds, creditMeters, meterNameById, capabilities, reads, cache, allowedEntity, requireEntity, throttleCaller, fn }: BillingContext,
  { refreshEntitlements }: BillingEntitlements,
  { withChanges, updateSubscription, uncancelSubscription, cancelPendingChange, pauseSubscription, resumeSubscription }: BillingSubscriptions,
  { getOrders, getInvoiceUrl, getUsageHistory, refundOrder }: BillingHistory,
  { portal }: BillingCustomers,
  { readQuotas }: Pick<BillingQuotas, 'readQuotas'>,
  freePlan: Pick<BillingFreePlan, 'start' | 'welcome' | 'backfill' | 'isFreeProduct'>,
  lifecycle: BillingLifecycleOps,
  { getRevenue }: BillingRevenue,
  /** Read a returned checkout from the provider, and apply its order once it is paid (ledger-events.ts). */
  finishCheckout: (ctx: RunWriteCtx, entityId: string, key: string, callerId?: string) => Promise<void>,
) {
  /**
   * Subscription rows marked `free: true` when on a free plan's product
   * (the catalog's, or a retired one at $0): what `useBilling().isFree`
   * and the pricing table read, since the free plan is a subscription too.
   */
  const markFree = async <Row extends { id?: string, productId: string }>(ctx: GenericQueryCtx<GenericDataModel>, rows: Row[]): Promise<Array<Row & { free?: true }>> =>
    Promise.all(rows.map(async row => await freePlan.isFreeProduct(ctx, row.productId) ? { ...row, free: true as const } : row))

  /**
   * A plan pass the entity holds, read as its subscription: the plan,
   * gifted until its end date, with no card and no renewal (`pass`), so it
   * reads as that plan held, not as the free plan. `null` with none.
   */
  const passSubscription = async (ctx: GenericQueryCtx<GenericDataModel>, entityId: string) => {
    const pass = await heldPass(ctx, { components, catalogIds }, entityId)
    const product = pass?.productId ? await reads.product(ctx, pass.productId) : null
    if (!pass?.productId || !product) return null
    const startedAt = new Date(pass.startedAt).toISOString()
    const endsAt = new Date(pass.endsAt).toISOString()
    const productKey = products ? Object.keys(products).find(key => products[key] === pass.productId) : undefined
    const gifted: PlanPass = { plan: pass.plan, ...(pass.months === undefined ? {} : { months: pass.months }), startedAt: pass.startedAt, endsAt: pass.endsAt, ...(pass.trial ? { trial: true as const } : {}) }
    return {
      id: `pass:${pass.id}`,
      customerId: entityId,
      createdAt: startedAt,
      modifiedAt: null,
      amount: 0,
      currency: null,
      recurringInterval: product.recurringInterval,
      status: 'active' as const,
      currentPeriodStart: startedAt,
      currentPeriodEnd: endsAt,
      cancelAtPeriodEnd: false,
      startedAt,
      endedAt: null,
      endsAt,
      productId: pass.productId,
      checkoutId: null,
      metadata: {},
      trialStart: null,
      trialEnd: null,
      pendingChange: null,
      resumesAt: null,
      product,
      productKey,
      pass: gifted,
    }
  }

  // --- Ready-made reactive functions (re-exported by the consumer's billing.ts) ---

  // The reactive reads answer `null` for whoever may not read the entity's
  // billing: signed out, no member of the workspace any more (read fresh,
  // not from the token), or no entity at all.
  const resolveUserId = async (ctx: GenericQueryCtx<GenericDataModel>): Promise<string | null> =>
    (await allowedEntity(ctx, BILLING_ACCESS.read))?.userId ?? null

  /** The caller's entitlement snapshot row, or `null` for a caller who may not read it. */
  const resolveUserRow = async (ctx: GenericQueryCtx<GenericDataModel>) => {
    const userId = await resolveUserId(ctx)
    if (!userId) return null
    return { userId, row: await ctx.runQuery(cache.getByUser, { userId }) }
  }

  /**
   * The entity's live subscriptions, the current one first, each with its
   * plan change, resume date and free-plan mark joined on; a plan pass read
   * as one where no subscription runs. In single-subscription mode the one
   * not ended (none for a trial past its end); with `multipleSubscriptions`
   * every live one. `paused` counts as live, so a paused plan never reads
   * as the free plan.
   */
  const liveSubscriptions = async (ctx: GenericQueryCtx<GenericDataModel>, userId: string): Promise<HeldSubscription[]> => {
    if (!config.multipleSubscriptions) {
      const current = await reads.current(ctx, userId)
      if (current) return markFree(ctx, await withChanges(ctx, [current])) as Promise<HeldSubscription[]>
    }
    else {
      const now = new Date().toISOString()
      // The records lag the trial-end transition: a trial past its end is
      // not live here either, so both modes agree on what is subscribed.
      const live = (await reads.subscriptions(ctx, userId)).filter(subscription =>
        subscription.endedAt == null
        && LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)
        && !(subscription.status === 'trialing' && subscription.trialEnd != null && subscription.trialEnd <= now))
      if (live.length > 0) return markFree(ctx, await withChanges(ctx, live)) as Promise<HeldSubscription[]>
    }
    const pass = await passSubscription(ctx, userId)
    return pass ? [pass] : []
  }

  /** The entity's balances on the meters the catalog names, by name. */
  const creditBalances = (meters: EntitlementMeter[]): CreditBalance[] => meters.flatMap((meter) => {
    const name = meterNameById.get(meter.meterId)
    if (name === undefined) return []
    const unit = creditMeters[name]?.unit
    return [{
      meter: name,
      balance: meter.balance,
      ...(unit ? { unit } : {}),
      ...(meter.cycleEnd === undefined ? {} : { cycleEnd: meter.cycleEnd }),
      ...(meter.rollover === undefined ? {} : { rollover: meter.rollover }),
    }]
  })

  /** The newest checkout `openedBy` opened for the entity and could still pay through, by catalog key. */
  const openCheckout = async (ctx: GenericQueryCtx<GenericDataModel>, userId: string, openedBy: string): Promise<OpenCheckout | null> => {
    const open = await ctx.runQuery(components.backend.records.openCheckoutOf, { entityId: userId, provider: adapter.name, openedBy })
    if (!open) return null
    const plan = planOfProduct(catalogIds, open.productId)
    const pack = plan ? undefined : Object.entries(products ?? {}).find(([key, id]) => id === open.productId && catalogIds?.packs?.includes(key))?.[0]
    return { ...(plan ? { plan: plan.plan, interval: plan.interval } : {}), ...(pack ? { pack } : {}), url: open.url, expiresAt: open.expiresAt }
  }

  // The one read a client makes of the entity's billing: its plan and
  // subscriptions in catalog keys, its credits and open checkout, what the
  // caller may do and what the provider can. `null` for whoever may not
  // read the entity's billing: signed out, no member of the workspace any
  // more (read fresh, not from the token), or no entity at all. A
  // claimless caller reads `null` rather than a throw, since reactive
  // clients subscribe during every auth handshake and reconnect.
  const getBilling = fn.query('getBilling', {
    policy: READ,
    args: {},
    returns: v.union(v.null(), vBilling),
    handler: async (ctx): Promise<Billing | null> => {
      const userId = await resolveUserId(ctx)
      if (!userId) return null
      const subscriptions = (await liveSubscriptions(ctx, userId)).map(row => subscriptionOf(catalogIds, row))
      const subscription = subscriptions[0] ?? null
      const row = await ctx.runQuery(cache.getByUser, { userId })
      // The open checkout's link is a way to pay: only for a manager in
      // person (as `createCheckout` requires), and only the one they opened.
      const buyer = await allowedEntity(ctx, BILLING_ACCESS.checkout)
      const caller = buyer ? (await ctx.auth.getUserIdentity())?.subject : undefined
      return {
        provider: adapter.name,
        capabilities,
        canManage: (await allowedEntity(ctx, BILLING_ACCESS.portal)) !== null,
        saveOffers: Object.values(config.lifecycle?.saveOffers ?? {}).some(Boolean),
        softOptIn: Object.values(config.email.preferences?.topics ?? {}).some(topic => topic.softOptIn === true),
        plan: subscription?.plan ?? catalogIds?.free ?? null,
        subscription,
        subscriptions,
        pass: subscription?.pass ?? null,
        credits: creditBalances(row?.meters ?? []),
        checkout: caller ? await openCheckout(ctx, userId, caller) : null,
      }
    },
  })

  const getFeatures = fn.query('getFeatures', {
    policy: READ,
    args: {},
    returns: v.union(v.null(), vFeatures),
    handler: async (ctx) => {
      const resolved = await resolveUserRow(ctx)
      if (!resolved) return null
      const benefits = resolved.row?.benefits ?? []
      // Join live benefit metadata at read time: a `benefit.updated` webhook
      // patches one snapshot row and every subscriber updates reactively.
      const benefitIds = [...new Set(benefits.map(benefit => benefit.benefitId))]
      const snapshots = benefitIds.length > 0
        ? await ctx.runQuery(cache.getBenefitMetadata, { benefitIds })
        : []
      const snapshotById = new Map(snapshots.map(s => [s.benefitId, s]))
      // Each benefit in neutral words (`kind`) and by its name at the
      // provider, joined live like its metadata.
      const live = benefits.map((benefit) => {
        const snapshot = snapshotById.get(benefit.benefitId)
        return {
          ...benefit,
          kind: benefitKindOf(benefit.type),
          ...(snapshot?.description === undefined ? {} : { name: snapshot.description }),
          metadata: snapshot?.metadata ?? benefit.metadata,
        }
      })
      return {
        plans: resolved.row?.activeProductIds ?? [],
        benefits: live,
        // What the plan allows of each quota and how many are held: every
        // quota the catalog declares, and every one a grant names.
        quotas: await readQuotas(ctx, resolved.userId, live),
      }
    },
  })

  const getCredits = fn.query('getCredits', {
    policy: READ,
    args: {},
    returns: v.union(v.null(), vCredits),
    handler: async (ctx) => {
      const resolved = await resolveUserRow(ctx)
      if (!resolved) return null
      // Meters carry their configured friendly name so
      // `useCredits({ meter: 'credits' })` resolves without the client ever
      // seeing provider ids.
      //
      // Configured meters come first. The provider reports every meter a
      // customer has ever been credited on — a retired one from an earlier
      // catalog included — and a client asking for "the balance" (no meter
      // name) takes the first. Ordering here means that is always a meter
      // this app declares, whatever order the provider lists them in.
      // And the unit the catalog names, which the packaged labels say.
      const meters = (resolved.row?.meters ?? []).map((meter) => {
        const name = meterNameById.get(meter.meterId)
        const unit = name === undefined ? undefined : creditMeters[name]?.unit
        return { ...meter, name, ...(unit ? { unit } : {}) }
      })
      return {
        meters: [...meters.filter(meter => meter.name !== undefined), ...meters.filter(meter => meter.name === undefined)],
      }
    },
  })

  // The admin console's Billing tab: the save offers, the EU
  // withdrawals and the renewal consent proofs, newest first, all of them
  // or one billing entity's. For an administrator in person, like every
  // `admin` function: anyone else is refused in words.
  const getAdminBilling = fn.query('getAdminBilling', {
    policy: { access: 'admin' },
    args: { entityId: v.optional(v.string()) },
    returns: vBillingConsole,
    handler: (ctx, { entityId }) => lifecycle.consoleOf(ctx, entityId?.trim() ? entityId.trim().slice(0, 200) : undefined),
  })

  // `checkoutId` is the checkout a return came back from (the client's
  // checkout-return plugin passes it): a gift bought there is settled first.
  const syncEntitlements = fn.action('syncEntitlements', {
    policy: READ,
    args: { checkoutId: v.optional(v.string()) },
    returns: v.null(),
    handler: async (ctx, { checkoutId }) => {
      const { userId } = await requireEntity(ctx, BILLING_ACCESS.read)
      // Guard the live provider fan-out (a returning checkout is read there), per
      // caller: any member may sync, and must not drain the bucket the entity's
      // managers spend on their plan's changes and ways out.
      await throttleCaller(ctx, 'entitlement syncs')
      // The return reads the checkout, and applies its order once it is paid.
      // Found by its key, and the caller's if they opened it: a gift bought for their own workspace settles with a team one active.
      if (checkoutId) await finishCheckout(ctx, userId, checkoutId.slice(0, 200), (await ctx.auth.getUserIdentity())?.subject)
      await refreshEntitlements(ctx, userId)
      return null
    },
  })

  // The free plan's queue runs this for each billing entity (registerBackendRoutes
  // queues it as a workspace, or a user, is created; the auth layer queues it
  // by name, with the entity's `kind`, where billing is not connected; a
  // revoked subscription queues it again). Internal.
  // Without `entityId` it is the backfill: `npx convex run
  // billing:startFreePlan '{}'` queues the free plan for every existing
  // entity, a page at a time.
  const startFreePlan = fn.action('startFreePlan', {
    policy: { access: 'internal' },
    returns: v.union(v.null(), ...(['started', 'subscribed', 'gone', 'not_billed', 'no_plan', 'not_configured', 'granted', 'granted_before', 'none'] as const).map(outcome => v.literal(outcome))),
    args: { entityId: v.optional(v.string()), kind: v.optional(v.union(v.literal('workspace'), v.literal('user'))), cursor: v.optional(v.string()), welcome: v.optional(v.union(v.literal(true), v.literal('check'))) },
    handler: async (ctx, { entityId, kind, cursor, welcome }) => {
      // `welcome`: the entity's welcome credits alone (`true`), queued after its first start, or the check that follows them.
      if (entityId !== undefined) return welcome ? await freePlan.welcome(ctx, entityId, welcome) : await freePlan.start(ctx, entityId, kind)
      await freePlan.backfill(ctx as unknown as QueueCtx, cursor ?? null)
      return null
    },
  })

  // --- Ready-made subscription-lifecycle / order actions ---
  //
  // Registered so `useBilling()` reaches them by name. Each one resolves the
  // billing entity itself, so a client can only ever act on its own
  // subscription — the ids never come from the caller except as a filter
  // checked against that entity — and only a billing manager of it, in
  // person: a member and an impersonating administrator are
  // refused (BILLING_ACCESS.change).

  const subscriptionTargetArgs = { subscriptionId: v.optional(v.string()) }

  // The customer portal, through the package boundary: refused by catalog
  // code, and sending the customer back only to the site.
  const createPortal = fn.action('createPortal', {
    policy: MANAGE,
    args: { returnUrl: v.optional(v.string()) },
    returns: v.object({ url: v.string() }),
    handler: (ctx, { returnUrl }) => portal(ctx, { returnUrl }),
  })

  // A switch to another plan of the catalog, by its key and interval: the
  // server finds the provider's product.
  const changePlan = fn.action('changePlan', {
    policy: MANAGE,
    returns: v.null(),
    args: {
      ...subscriptionTargetArgs,
      plan: v.string(),
      interval: v.optional(vInterval),
      // Deliberately narrower than `ProrationBehavior`: see
      // {@link ClientProrationBehavior}. `next_period` / `reset` would let any
      // signed-in customer take an immediate upgrade that is not invoiced
      // until the next cycle, so they never come off the wire.
      proration: v.optional(v.union(v.literal('invoice'), v.literal('prorate'))),
    },
    handler: async (ctx, { plan, interval, ...args }) => {
      // Who is asking first: a caller who may not change the plan learns nothing of the catalog's keys.
      await requireEntity(ctx, BILLING_ACCESS.change)
      // The domain method names the product id it was given; the caller sent a plan, so a refusal names `plan`.
      await updateSubscription(ctx, { ...args, productId: productOfItem(catalogIds, { plan, interval }) }).catch((error: unknown) => {
        throw planRefusal(error, plan, interval)
      })
      return null
    },
  })

  const cancelSubscriptionFn = fn.action('cancelSubscription', {
    policy: MANAGE,
    // A way out: a drained `write` never keeps a plan running.
    limit: false,
    args: {
      ...subscriptionTargetArgs,
      atPeriodEnd: v.optional(v.boolean()),
      reason: v.optional(vReason),
      comment: v.optional(v.string()),
      // `false`: cancel now, past any save offer the reason has.
      offer: v.optional(v.literal(false)),
    },
    returns: v.union(
      v.object({ offer: vSaveOffer }),
      v.object({ canceled: v.literal(true), endsAt: v.union(v.number(), v.null()) }),
    ),
    // Cancelling takes one step: the save offer for the reason, where
    // `setupBilling({ lifecycle: { saveOffers } })` names one, else the
    // cancellation (lifecycle.ts).
    handler: (ctx, args) => lifecycle.cancel(ctx, args),
  })

  // What the cancel flow reads before it asks: whether a save offer could
  // stand, and for which reasons, by the rules `cancelSubscription` applies.
  // Without one, the flow's "Continue" reads "Cancel my plan" and confirms.
  const getCancelFlow = fn.query('getCancelFlow', {
    policy: MANAGE,
    args: subscriptionTargetArgs,
    returns: v.union(v.null(), v.object({ offers: v.boolean(), reasons: v.array(vReason) })),
    handler: (ctx, args) => lifecycle.getCancelFlow(ctx, args),
  })

  // The cancel flow's offer, taken: the server finds what it made by the id.
  const acceptSaveOfferFn = fn.action('acceptSaveOffer', {
    policy: MANAGE,
    args: { offerId: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
      await lifecycle.acceptOffer(ctx, args)
      return null
    },
  })

  // The withdrawal button's read: a purchase inside its 14 days, for a billing manager.
  const getWithdrawal = fn.query('getWithdrawal', {
    policy: MANAGE,
    args: {},
    returns: v.union(v.null(), v.object({ period: v.union(v.null(), v.object({ subscriptionId: v.string(), plan: v.union(v.string(), v.null()), startedAt: v.number(), endsAt: v.number() })) })),
    handler: ctx => lifecycle.getWithdrawal(ctx),
  })

  const withdrawFn = fn.action('withdraw', {
    policy: MANAGE,
    // The EU withdrawal, a way out: a drained `write` never stands in its way.
    limit: false,
    args: subscriptionTargetArgs,
    returns: v.object({ withdrawnAt: v.number() }),
    handler: (ctx, args) => lifecycle.withdraw(ctx, args),
  })

  const uncancelSubscriptionFn = fn.action('uncancelSubscription', {
    policy: MANAGE,
    args: subscriptionTargetArgs,
    returns: v.null(),
    handler: async (ctx, args) => {
      await uncancelSubscription(ctx, args)
      return null
    },
  })

  const cancelPlanChange = fn.action('cancelPlanChange', {
    policy: MANAGE,
    args: subscriptionTargetArgs,
    returns: v.null(),
    handler: async (ctx, args) => {
      await cancelPendingChange(ctx, args)
      return null
    },
  })

  const pauseSubscriptionFn = fn.action('pauseSubscription', {
    policy: MANAGE,
    returns: v.null(),
    // Epoch milliseconds on the wire — Convex has no date value.
    args: { ...subscriptionTargetArgs, resumesAt: v.optional(v.number()) },
    handler: async (ctx, args) => {
      await pauseSubscription(ctx, {
        subscriptionId: args.subscriptionId,
        resumesAt: args.resumesAt === undefined ? undefined : new Date(args.resumesAt),
      })
      return null
    },
  })

  const resumeSubscriptionFn = fn.action('resumeSubscription', {
    policy: MANAGE,
    args: subscriptionTargetArgs,
    returns: v.null(),
    handler: async (ctx, args) => {
      await resumeSubscription(ctx, args)
      return null
    },
  })

  const listOrders = fn.action('listOrders', {
    policy: RECORDS,
    returns: v.union(v.null(), vOrdersPage),
    args: {
      limit: v.optional(v.number()),
      cursor: v.optional(v.string()),
      page: v.optional(v.number()),
    },
    handler: (ctx, args) => getOrders(ctx, args),
  })

  const getInvoiceUrlFn = fn.action('getInvoiceUrl', {
    policy: RECORDS,
    args: { orderId: v.string() },
    returns: v.union(v.null(), v.object({ url: v.string() })),
    handler: (ctx, { orderId }) => getInvoiceUrl(ctx, orderId),
  })

  const listUsageEvents = fn.action('listUsageEvents', {
    policy: READ,
    returns: v.union(v.null(), vUsagePage),
    args: {
      meter: v.optional(v.string()),
      limit: v.optional(v.number()),
      cursor: v.optional(v.string()),
      page: v.optional(v.number()),
      // Epoch milliseconds on the wire — Convex has no date value.
      startTimestamp: v.optional(v.number()),
      endTimestamp: v.optional(v.number()),
    },
    handler: (ctx, args) => getUsageHistory(ctx, {
      ...args,
      startTimestamp: args.startTimestamp === undefined ? undefined : new Date(args.startTimestamp),
      endTimestamp: args.endTimestamp === undefined ? undefined : new Date(args.endTimestamp),
    }),
  })

  const refundOrderFn = fn.action('refundOrder', {
    policy: { access: 'admin', recentSignIn: true },
    returns: vRefundRecord,
    args: {
      orderId: v.string(),
      amount: v.optional(v.number()),
      reason: v.union(
        v.literal('duplicate'),
        v.literal('fraudulent'),
        v.literal('customer_request'),
        v.literal('service_disruption'),
        v.literal('satisfaction_guarantee'),
        v.literal('other'),
      ),
      revokeBenefits: v.optional(v.boolean()),
    },
    handler: (ctx, args) => refundOrder(ctx, args),
  })

  // The Revenue view's read (analytics): the records billing keeps, summed
  // over a window, for an administrator in person.
  const getAdminRevenue = fn.action('getAdminRevenue', {
    policy: { access: 'admin' },
    returns: vRevenueReport,
    args: {
      since: v.number(),
      until: v.optional(v.number()),
      interval: v.optional(v.union(...REVENUE_INTERVALS.map(interval => v.literal(interval)))),
    },
    handler: (ctx, args) => getRevenue(ctx, args),
  })

  return {
    createPortal,
    getBilling,
    getFeatures,
    getCredits,
    getAdminBilling,
    syncEntitlements,
    startFreePlan,
    changePlan,
    cancelSubscriptionFn,
    getCancelFlow,
    acceptSaveOfferFn,
    getWithdrawal,
    withdrawFn,
    uncancelSubscriptionFn,
    cancelPlanChange,
    pauseSubscriptionFn,
    resumeSubscriptionFn,
    listOrders,
    getInvoiceUrlFn,
    listUsageEvents,
    refundOrderFn,
    getAdminRevenue,
  }
}
