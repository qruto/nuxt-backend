import type { actionGeneric, Auth, internalActionGeneric, queryGeneric, RegisteredAction, RegisteredQuery, Scheduler } from 'convex/server'
import type { CancellationReason, UpdatedSubscription, RunQueryCtx, RunWriteCtx } from './base.js'
import type { CatalogInterval } from '../catalog.js'
import type { BillingLaunch } from '../launch.js'
import type { RecordBillingEvent } from '../activity.js'
import type { Refund } from '../providers/records.js'
import type { CancelFlow, CancellationRequest, CancelOutcome, AdminBilling, Withdrawal } from './lifecycle.js'
import type { RevenueInterval, AdminRevenue } from './revenue.js'
import type {
  ApplyDiscountOptions,
  BillingDiscounts,
  BillingPage,
  CancelSubscriptionOptions,
  ChangePlanOptions,
  CheckoutOptions,
  FeatureCheckOptions,
  Order,
  OrdersOptions,
  PauseSubscriptionOptions,
  RefundOrderOptions,
  SubscriptionTarget,
  UsageEvent,
  UsageOptions,
} from './options.js'
import type { Billing, Entitlements, Pricing, Quota, RefundCreditsOptions, SpendCreditsOptions, Reservation } from './records.js'
import type { BillingAccessRule, BillingEntity, BillingEntityCtx } from './setup.js'

// What billing builds, as `backend.billing`.

/** What an erasure hands billing: the account, the workspaces that go with it, and the ones it leaves. A deleted workspace's own erasure names no account. */
export interface AccountBillingErasureInput {
  userId?: string
  /** The workspaces deleted with the account, or the deleted workspace. */
  deleted: readonly string[]
  /** The workspaces the account leaves, others staying. */
  left: readonly string[]
}

/** See `billing.forgetAccount`. */
export type AccountBillingErasure = (ctx: RunWriteCtx, erasure: AccountBillingErasureInput) => Promise<void>

/** One billing entity's part of an account's export. */
export interface AccountBillingRecord {
  entityId: string
  /** Its subscriptions, as the app synced them from the provider. */
  subscriptions: unknown[]
  /** Every order of it, the newest first. */
  orders: Array<{ id: string, createdAt: string, status: string, productId: string | null, amount: number, currency: string, billingReason: string }>
}

/** See `billing.exportAccount`. */
export type AccountBillingExport = (ctx: RunQueryCtx, account: { userId: string } & Pick<AccountBillingErasureInput, 'deleted'>) => Promise<AccountBillingRecord[]>

export interface BillingDomain {
  /**
   * Every client-callable function billing gives your app: the
   * composables call each by name. Each takes and answers catalog keys,
   * never a provider's product ids, and refuses with catalog codes (see
   * `backendError`):
   *
   * - `getBilling` is the one read of the entity's billing: its plan and
   *   subscriptions, credits, open checkout, what the caller may do and
   *   what the provider can. `null` for a caller who may not read it.
   * - `getPricing` is the catalog as a pricing page shows it — plans with
   *   their monthly and yearly prices, packs with their price per credit,
   *   and a public promotion when asked for one (`discount`, its key or
   *   code) — public, so `/pricing` renders on the server for any visitor.
   * - `createCheckout` sells one item of the catalog, a plan by `plan`
   *   and `interval` or a pack by `pack`, returns only to the site
   *   (`SITE_URL` or `trustedOrigins`), refuses the metadata keys the
   *   package reads back, and takes a discount code, a public promotion by
   *   key and campaign attribution; the trial, a promotion without a code
   *   and a discount by id are `billing.checkout`'s.
   * - `createPortal` returns only to the site.
   * - `createGiftCheckout` gifts a pack of the catalog by its key, or a
   *   plan as a pass by its key and a length in months; `deliverAt` dates it.
   * - `listGifts` lists the caller's gifts, received or sent;
   *   `resendGift`, `changeGiftRecipient`, `rescheduleGift` and
   *   `cancelGift` are the purchaser's side of a gift until it is claimed
   *   (a cancel refunds the purchase, behind a recent sign-in);
   *   `runGiftSweep` is internal, woken by the component's cron.
   */
  api: {
    /** The entity's billing in one read; `null` for a caller who may not read it. */
    getBilling: RegisteredQuery<'public', Record<string, never>, Promise<Billing | null>>
    getPricing: RegisteredQuery<'public', { currency?: string, discount?: string }, Promise<Pricing>>
    createGiftCheckout: ReturnType<typeof actionGeneric>
    createCheckout: RegisteredAction<'public', Omit<CheckoutOptions, 'trial'>, Promise<{ url: string }>>
    createPortal: RegisteredAction<'public', { returnUrl?: string }, Promise<{ url: string }>>
    // Then the feature-gating and credit-balance queries,
    // `syncEntitlements` to refresh the cache after checkout or a top-up,
    // the gifts, the lifecycle and the history.
    getFeatures: ReturnType<typeof queryGeneric>
    getCredits: ReturnType<typeof queryGeneric>
    syncEntitlements: ReturnType<typeof actionGeneric>
    /**
     * Internal: put one billing entity on the catalog's free plan
     * (`{ entityId }`), once — what the free plan's queue runs. Without an
     * `entityId` it queues every existing entity, a page at a time: the
     * backfill, `npx convex run backend:startFreePlan '{}'`. Exported from
     * `backend/backend.ts`, where the queue finds it by name.
     */
    startFreePlan: ReturnType<typeof internalActionGeneric>
    /**
     * Internal: put a workspace's new owner on its customer at the
     * provider, where the provider lets one change (Polar, Stripe). Queued
     * by `transferWorkspace`.
     */
    handOverCustomer: ReturnType<typeof internalActionGeneric>
    /**
     * Internal: read every billing entity's entitlements again from the
     * provider into the cache, as `syncEntitlements` does for the caller's
     * own: after missed webhooks, say. Without an `entityId` it queues
     * every existing entity on the free plan's queue, a page at a time, and
     * answers `{ queued, more }`; with one it reads that entity's state
     * (`'synced'`, `'gone'` while an erasure deletes it, or `'unknown'` when
     * the provider does not know its customer, whose records stay as they
     * are). An app that bills entities of its own (`billTo: 'user'` and its
     * own `resolveEntity`) has none it can page: the sweep answers
     * `'custom_entities'`, and each is read by its `entityId`. It answers
     * `'another_account'`, and reads nothing, when the provider knows none of
     * the customers the records link. Run by
     * `npx nuxt-backend billing resync`; exported from `backend.ts`, where
     * each page finds it by name.
     */
    resyncEntitlements: ReturnType<typeof internalActionGeneric>
    /** The caller's gifts, `{ direction: 'received' | 'sent' }`; `null` for a caller with none to see. */
    listGifts: ReturnType<typeof queryGeneric>
    claimGift: ReturnType<typeof actionGeneric>
    resendGift: ReturnType<typeof actionGeneric>
    changeGiftRecipient: ReturnType<typeof actionGeneric>
    rescheduleGift: ReturnType<typeof actionGeneric>
    cancelGift: ReturnType<typeof actionGeneric>
    /**
     * Internal: the gift sweep. The component's cron wakes it to deliver the
     * gifts that are due, send the one reminder and follow the plan passes;
     * a gift dated for later is scheduled on it. Exported from `backend.ts`,
     * where both find it by name.
     */
    runGiftSweep: ReturnType<typeof internalActionGeneric>
    /**
     * Internal: the billing outbox's runner. The pipeline's mutation
     * schedules it by its handle after a delivery that owes the app
     * something (the activity trail, an email, a gift, the `billing:event`
     * hook), and a settled spend to mirror to the provider's meter; it
     * reschedules itself while effects are due.
     */
    runBillingEffects: ReturnType<typeof internalActionGeneric>
    /**
     * The admin console's Billing tab: the save offers the cancel flow
     * made, the EU withdrawals, the cancel page's cancellations and the
     * confirmed renewal consent proofs,
     * newest first, the latest 50 of each; `{ entityId }` for one billing
     * entity's. For administrators in person, like `refundOrder`: anyone
     * else is refused.
     */
    getAdminBilling: RegisteredQuery<'public', { entityId?: string }, Promise<AdminBilling>>
    /** Switch the caller's subscription to another plan of the catalog, by its key and interval. */
    changePlan: RegisteredAction<'public', { subscriptionId?: string, plan: string, interval?: CatalogInterval }, Promise<null>>
    /**
     * Cancel at period end (default) or revoke immediately — or answer with
     * the save offer for the reason first, where `lifecycle.saveOffers`
     * names one (`{ offer }`; `offer: false` cancels past it).
     */
    cancelSubscription: RegisteredAction<'public', { subscriptionId?: string, atPeriodEnd?: boolean, reason?: CancellationReason, comment?: string, offer?: false }, Promise<CancelOutcome>>
    /** What the cancel flow reads before it asks: whether a save offer could stand, and for which reasons; `null` for anyone who may not manage the billing. */
    getCancelFlow: RegisteredQuery<'public', { subscriptionId?: string }, Promise<CancelFlow | null>>
    /** Apply the save offer the cancel flow made, by its id. */
    acceptSaveOffer: RegisteredAction<'public', { offerId: string }, Promise<null>>
    /** The caller's purchases with an EU withdrawal period, plans and packs, newest first, for the withdrawal button; `null` for anyone who may not manage the billing. */
    getWithdrawal: RegisteredQuery<'public', Record<string, never>, Promise<{ periods: Withdrawal[] } | null>>
    /** Withdraw from a purchase inside its withdrawal period, a plan by its `subscriptionId` or a pack by its `orderId`: it ends at once, and a receipt goes out. */
    withdraw: RegisteredAction<'public', { subscriptionId?: string, orderId?: string }, Promise<{ withdrawnAt: number }>>
    /** A cancellation from the public cancel page, signed in or not: kept with its date and time, confirmed by email, and the plan behind the address ends with its period. Answers when it came, and nothing about the address. */
    requestCancellation: RegisteredAction<'public', CancellationRequest, Promise<{ receivedAt: number }>>
    /** Undo a scheduled cancellation. */
    uncancelSubscription: ReturnType<typeof actionGeneric>
    /** Undo a plan change scheduled for the next period. */
    cancelPlanChange: ReturnType<typeof actionGeneric>
    /** Pause at period end. */
    pauseSubscription: ReturnType<typeof actionGeneric>
    /** Resume a paused subscription immediately. */
    resumeSubscription: ReturnType<typeof actionGeneric>
    /** The caller's order history, from the orders the backend records. */
    listOrders: ReturnType<typeof actionGeneric>
    /** A signed invoice URL for one of the caller's orders. */
    getInvoiceUrl: ReturnType<typeof actionGeneric>
    /** The caller's metered consumption history, from the backend's credit ledger. */
    listUsageEvents: ReturnType<typeof actionGeneric>
    /** Refund an order: for administrators in person, signed in within the last ten minutes. */
    refundOrder: ReturnType<typeof actionGeneric>
    /**
     * The revenue over a window, for the admin console's Revenue view,
     * summed from the orders and subscriptions the backend records, on every
     * provider, in the catalog's currency: recurring revenue, subscriptions,
     * churn, checkouts and usage per catalog meter. What the records do not
     * hold (lifetime value, costs, margin) reads `null`, and cancellations
     * per reason read zero. Administrators in person only, the role read fresh.
     */
    getAdminRevenue: RegisteredAction<'public', { since: number, until?: number, interval?: RevenueInterval }, Promise<AdminRevenue>>
  }
  /**
   * The guarded `/billing/events` endpoint `backend.routes()` mounts:
   * fail-closed (503 while the secret is unset, 413 over the size cap,
   * 403 on bad signatures across the rotation list, 200 on redeliveries of
   * processed ids, 202 for authentic-but-unknown types) with every delivery
   * outcome recorded in the component's delivery log.
   */
  webhookHandler: (ctx: RunWriteCtx, request: Request) => Promise<Response>
  /**
   * Resolve a billing entity's full entitlement state (its customer id,
   * active plans, the catalog's features and credit grants they carry, and
   * its balances) from the records and the credit ledger.
   */
  getCustomerState: (ctx: RunQueryCtx, args: { userId: string }) => Promise<Entitlements>
  /**
   * A checkout for the caller's billing entity, from server code: a plan or
   * a pack by its catalog key, with the checks of `createCheckout`, plus
   * what only the server chooses: a `trial` of at most 30 days (or `false`
   * to remove the product's own) and a `discount` of the catalog without a
   * code. Call it from your own action, after deciding the caller qualifies.
   *
   * @example
   * ```ts
   * // A 30-day trial for people who came through a partner. The URLs are
   * // still checked against the site.
   * export const partnerCheckout = user.action({
   *   args: { origin: v.string(), successUrl: v.string() },
   *   handler: async (ctx, urls) => {
   *     if (!(await cameThroughPartner(ctx))) throw backendError('forbidden', { reason: 'permission' })
   *     return backend.billing.checkout(ctx, { plan: 'pro', ...urls, trial: { interval: 'day', count: 30 } })
   *   },
   * })
   * ```
   */
  checkout: (ctx: RunWriteCtx & { auth?: Auth }, options: CheckoutOptions) => Promise<{ url: string }>
  /**
   * A customer-portal session for the caller's billing entity, from server
   * code — what `createPortal` returns. With workspaces the
   * session is the caller's own member of the workspace's billing customer,
   * and only its owner or a billing manager gets one: anyone else is
   * `forbidden` (reason `not_billing_manager`), and so is a manager on Dodo
   * or Creem where the customer's address is somebody else's. An entity that never paid
   * is `not_ready` (reason `no_customer`). `returnUrl` must be on the
   * site's own origin or a `trustedOrigins` entry.
   *
   * @example
   * ```ts
   * export const openBilling = user.action({
   *   args: {},
   *   handler: ctx => backend.billing.portal(ctx, { returnUrl: `${process.env.SITE_URL}/app/billing` }),
   * })
   * ```
   */
  portal: (ctx: RunWriteCtx & { auth?: Auth }, options?: { returnUrl?: string }) => Promise<{ url: string }>
  /**
   * Spend prepaid credits — call from your own **server** action when a
   * metered feature is used. The billing entity (workspace or user, per
   * `billTo`) resolves from the caller's identity; pass `userId` to spend for
   * a specific entity. With a configured `meter` (or raw `meterId`), the
   * spend reserves against the cached balance atomically (strictly prepaid —
   * two concurrent spends can never both pass), then settles in the
   * deployment's credit ledger, which is the record of the spend. Where the
   * provider meters usage, the ledger mirrors the spend to its meter later,
   * one way, keyed by `externalId`: nothing waits on the provider. A failed
   * run releases the reservation and consumes nothing.
   */
  spendCredits: (ctx: RunWriteCtx & { auth?: Auth }, event: SpendCreditsOptions) => Promise<void>
  /**
   * Give credits back on a **sum** meter: a grant in the deployment's credit
   * ledger, which the balance counts at once. Count meters cannot be
   * refunded. A second refund under the same `externalId` grants nothing.
   * Nothing is sent to the provider's meter, which keeps the spend the
   * ledger mirrored.
   */
  refundCredits: (ctx: RunWriteCtx & { auth?: Auth }, event: RefundCreditsOptions) => Promise<void>
  /**
   * The reserve step of a spend, alone — for flows that run work between the
   * guard and the charge (`backend.ai.meteredAction` / streaming). Atomically
   * reserves against the cached balance (throws when insufficient) and
   * returns serializable addressing data for `billing.settleSpend` /
   * `billing.releaseSpend`. `allowRefresh: false` skips the cold-cache
   * self-heal (required from mutation contexts — the refresh fetches).
   * `hold`, in ms, keeps the reservation that long instead of ten minutes
   * (a week at most): a queued job's credits, held until it starts.
   * `apiKey` is the API key that spends, by id, where the call is not its
   * own: over the key's monthly cap it throws `quota_exceeded`.
   */
  reserveCredits: (ctx: RunWriteCtx & { auth?: Auth }, event: SpendCreditsOptions & { allowRefresh?: boolean, hold?: number, apiKey?: string }) => Promise<Reservation>
  /**
   * Finalize the spend in the deployment's own credit ledger, at
   * `finalAmount` when given (never above the reservation), and record its
   * usage. Where the provider meters usage, the ledger mirrors it to the
   * provider's meter later, one way, keyed by the reservation's
   * `externalId`. Settling at `0` hands the reservation back.
   */
  settleSpend: (ctx: RunWriteCtx, reservation: Reservation, options?: { name?: string, metadata?: Record<string, string | number | boolean>, timestamp?: Date, finalAmount?: number }) => Promise<void>
  /** Undo a reservation whose work failed — nothing is charged. */
  releaseSpend: (ctx: RunWriteCtx, reservation: Reservation) => Promise<void>
  /**
   * Resolve the caller's billing entity the way every billing function does:
   * `billing.resolveEntity` when given, else identity claims — the
   * active workspace (`billTo: 'workspace'`) or the signed-in user.
   * `null` when signed out. Any query, mutation or action context will do.
   * It checks nobody: to act for the entity, check the caller with
   * `billing.requireEntity`.
   */
  resolveEntity: (ctx: BillingEntityCtx) => Promise<BillingEntity | null>
  /**
   * The caller's billing entity, checked the way the package's own
   * functions check it, for a function of yours: signed in to a live
   * session, an account not banned, a member of the workspace that pays, whose role holds `billing:manage` for
   * `access: 'manage'` — each read fresh, once per call (`reread: true`
   * reads again) — and no impersonated session where the rule refuses one.
   * Throws the refusal:
   * `unauthenticated`, `no_workspace`, or `forbidden` with reason
   * `banned`, `not_member`, `not_billing_manager` or `impersonating`.
   *
   * @example
   * ```ts
   * // Only the billing managers of the workspace that pays set its invoice
   * // address, and only in person.
   * export const setInvoiceAddress = user.mutation({
   *   args: { address: v.string() },
   *   handler: async (ctx, { address }) => {
   *     const { id: workspaceId } = await backend.billing.requireEntity(ctx, { access: 'manage', impersonation: 'refused' })
   *     await ctx.db.insert('invoiceAddresses', { workspaceId, address })
   *   },
   * })
   * ```
   */
  requireEntity: (ctx: BillingEntityCtx, rule: BillingAccessRule) => Promise<BillingEntity>
  /**
   * Whether billing sells on this deployment yet, read once as the backend
   * loads: `{ launched: false, reason }` on a production deployment with
   * no `BILLING_ACCESS_TOKEN` (`no_access_token`) or no production catalog
   * (`no_catalog`), `{ launched: true }` everywhere else. While it is
   * not, `getPricing` answers `launched: false` and every checkout is
   * refused as `unavailable`, reason `not_launched`. For server code that
   * hides a page or a link of its own.
   *
   * @example
   * ```ts
   * export const salesOpen = query({ args: {}, handler: () => backend.billing.launch.launched })
   * ```
   */
  launch: BillingLaunch
  /**
   * Queue the catalog's free plan for one billing entity: the app's own
   * plan, with nothing at the provider, started through the backend
   * component's queue by `backend:startFreePlan`. Nothing happens for
   * an entity that holds a plan already, or when the catalog has no free
   * plan. Every workspace (or user, with `billTo: 'user'`) the auth layer
   * makes is queued — through `backend.routes()` where the auth routes
   * are mounted, by the function's name anywhere else — and a subscription
   * that ends queues it again; call it yourself for a billing entity the
   * auth layer did not make (one your own code writes, or a migration's),
   * or run the backfill, `npx convex run backend:startFreePlan '{}'`. The
   * first start of an entity brings the catalog's reverse trial and welcome
   * credits, once per person: call it before your code grants the entity
   * credits, since one that has billing state already is no longer new.
   *
   * @guarantee
   * - Runs: in the mutation or action that calls it; the start runs later, as an internal action
   * - Delivery: through the backend component's queue, up to five attempts (re-run the backfill for any it missed)
   * - Order: after the entity exists; whether it holds a plan is read from the backend's own records when the start runs
   * - When it throws: only when the queue can't be written to; the caller's work is not undone by a failed start
   * - Idempotency: safe to repeat; an entity on a plan, free or paid, is left as it is
   */
  startFreePlan: (ctx: RunWriteCtx & { scheduler: Scheduler }, entityId: string) => Promise<void>
  /**
   * Queue the free plan for a workspace or an account the auth layer just
   * made, when it is the kind of entity billing bills: what
   * `backend.routes()` connects to the auth routes.
   *
   * @internal
   */
  entityCreated: (ctx: RunWriteCtx & { scheduler: Scheduler }, entity: { kind: 'workspace' | 'user', id: string, personalOf?: string }) => Promise<void>
  /**
   * A workspace has a new owner in place of the account `from`: queue what
   * follows at the provider. What `defineBackend` connects to
   * `transferWorkspace`.
   *
   * @internal
   */
  ownerChanged: (ctx: RunWriteCtx & { scheduler: Scheduler }, change: { entityId: string, from: string }) => Promise<void>
  /**
   * Why the auth layer may not delete a workspace (or, with `billTo:
   * 'user'`, an account) now, or `null`: `paid_subscription` while it holds
   * a paid subscription set to renew. What `backend.routes()` connects
   * to the workspace delete route, which refuses it (`forbidden`).
   *
   * @internal
   */
  deletionRefusal: (ctx: RunQueryCtx, entity: { kind: 'workspace' | 'user', id: string }) => Promise<'paid_subscription' | null>
  /**
   * Record a billing event for one billing entity on the shared event
   * path, never failing the caller: what the AI kit records a credit
   * balance's crossing through.
   *
   * @internal
   */
  recordEvent: RecordBillingEvent
  /**
   * Whether the billing entity's plan grants `feature`: its catalog key
   * (the `key` in a benefit's metadata), or the benefit id of a benefit
   * that has no key — the one match `useFeatures().has()` makes, read from
   * the same entitlement cache. In any query, mutation or action. Without
   * `userId` it checks the caller's entity, and answers `false` for a
   * caller with none (signed out, no workspace, no member of it) instead of
   * refusing: for a function that shows more to a plan that has more. An
   * empty `feature` is none: `false`.
   *
   * @example
   * ```ts
   * export const report = member.query({
   *   args: {},
   *   handler: async ctx => ({
   *     totals: await totalsOf(ctx),
   *     breakdown: await backend.billing.hasFeature(ctx, 'reports') ? await breakdownOf(ctx) : null,
   *   }),
   * })
   * ```
   */
  hasFeature: (ctx: RunQueryCtx & { auth?: Auth }, feature: string, options?: FeatureCheckOptions) => Promise<boolean>
  /**
   * Refuse the call unless the billing entity's plan grants `feature`
   * (matched as `billing.hasFeature` matches it): `feature_required`,
   * whose `plans` names the catalog plans on sale that include it, and
   * `packs` the packs that sell it for good, in pricing order, for
   * `<UpgradePrompt :plans :packs>` to offer. Without
   * `userId` the caller is checked first, as `requireEntity` checks a
   * member, and refused as it refuses. An empty `feature` is refused as
   * `invalid_input` (field `feature`). The `feature: key` field of
   * `user` and `member` runs it for a whole function.
   *
   * @guarantee Reads the entitlement cache and the catalog only: no provider call, on any path.
   * @guarantee A caller who may not read the entity's billing is refused for that, never as `feature_required`.
   *
   * @example
   * ```ts
   * export const exportReport = user.action({
   *   args: {},
   *   handler: async (ctx) => {
   *     await backend.billing.requireFeature(ctx, 'reports')
   *     return await buildExport(ctx)
   *   },
   * })
   * ```
   */
  requireFeature: (ctx: RunQueryCtx & { auth?: Auth }, feature: string, options?: FeatureCheckOptions) => Promise<void>
  /**
   * The catalog plan keys the billing entity is subscribed to now (`pro`,
   * never `pro:year`), read from the entitlement cache: retired plans
   * included, products outside the catalog left out. In any query,
   * mutation or action. Without `userId` it reads the caller's entity,
   * checked as `hasFeature` checks it, and answers `[]` for a caller with
   * none instead of refusing. What a feature flag's plan targets match
   * (`defineBackend({ flags })`).
   *
   * @guarantee Reads the entitlement cache only: no provider call.
   */
  activePlans: (ctx: RunQueryCtx & { auth?: Auth }, options?: FeatureCheckOptions) => Promise<string[]>
  /**
   * How many of `quota` the billing entity's plan allows, and how many it
   * holds: the most any of its grants allows (`0` when none names it,
   * `'unlimited'` when one says so), and the count `requireQuota` and
   * `releaseQuota` keep. In any query, mutation or action. Without
   * `userId` it reads the caller's entity, and answers `{ limit: 0, used: 0 }`
   * for a caller with none instead of refusing, as `hasFeature` answers
   * `false`. A quota that counts people (members, seats, users, …) is a
   * `TypeError`: no plan here is priced per seat.
   *
   * @experimental
   * @guarantee Reads the entitlement cache and the counter only: no provider call.
   */
  getQuota: (ctx: RunQueryCtx & { auth?: Auth }, quota: string, options?: FeatureCheckOptions) => Promise<Quota>
  /**
   * Count `amount` (default 1) against the billing entity's `quota`, or
   * refuse the call when it does not fit what the plan allows:
   * `quota_exceeded`, with the `limit`, how many are `used`, the `amount`
   * asked for, and the catalog plans on sale that allow enough (`plans`, in
   * pricing order, for `<UpgradePrompt :plans>` to offer). Call it in the
   * mutation that makes the thing, before writing it: the check, the count
   * and the write are one transaction, so a refused call, or one that fails
   * after it, counts nothing, and two calls at once never overshoot the
   * limit. A quota no grant names allows none. Without `userId` the caller
   * is checked first, as `requireEntity` checks a member. Resolves with the
   * quota as it now stands.
   *
   * Refuses any context but a mutation's with a `TypeError` (an action's
   * read and write could not be one transaction, and a query writes
   * nothing); an empty `quota` or an `amount` that is not a whole number
   * above zero is `invalid_input`.
   *
   * @experimental
   * @guarantee Reads the entitlement cache, the catalog and the counter only: no provider call.
   * @guarantee Counts nothing on a refusal, and a limit is never overshot by calls at once.
   *
   * @example
   * ```ts
   * export const createProject = member.mutation({
   *   args: { name: v.string() },
   *   handler: async (ctx, { name }) => {
   *     await backend.billing.requireQuota(ctx, 'projects')
   *     return ctx.db.insert('projects', { name, workspaceId: ctx.workspace.id })
   *   },
   * })
   * ```
   */
  requireQuota: (ctx: RunWriteCtx & { auth?: Auth }, quota: string, amount?: number, options?: FeatureCheckOptions) => Promise<Quota>
  /**
   * Give back `amount` (default 1) of the billing entity's `quota`, in the
   * mutation that removes the thing: the count never goes below zero.
   * Checked like `billing.requireQuota`; resolves with the quota as it
   * now stands.
   *
   * @experimental
   *
   * @example
   * ```ts
   * export const deleteProject = member.mutation({
   *   args: { projectId: v.id('projects') },
   *   handler: async (ctx, { projectId }) => {
   *     await ctx.db.delete(projectId)
   *     await backend.billing.releaseQuota(ctx, 'projects')
   *   },
   * })
   * ```
   */
  releaseQuota: (ctx: RunWriteCtx & { auth?: Auth }, quota: string, amount?: number, options?: FeatureCheckOptions) => Promise<Quota>
  /**
   * The plans on sale whose quota allows `needed`, by catalog key, in
   * pricing order: what a `quota_exceeded` offers. File storage names
   * them when a file does not fit a catalog quota it counts itself.
   *
   * @internal
   */
  plansAllowing: (ctx: RunQueryCtx, quota: string, needed: number) => Promise<string[]>
  /**
   * Forget a billing entity: drop its cached entitlements (plans, benefits,
   * credit balances, in-flight reservations) and its quota counts. The
   * provider's customer record is untouched — this is the app-side erasure
   * step, e.g. from the `'user:deleted'` hook with the deleted user's id
   * (`billTo: 'user'`) or a dissolved workspace's id. A no-op for an
   * unknown entity.
   */
  forgetEntity: (ctx: RunWriteCtx, userId: string) => Promise<void>
  /**
   * Billing's part of an account's erasure, which `backend.account`
   * runs: the provider customer of every billing entity that goes with the
   * account (its personal workspace and any it was the only member
   * of, or the account itself with `billTo: 'user'`) is deleted and
   * anonymized at the provider, which keeps its orders for its books, and
   * its quota counts and cache are forgotten. A workspace the account
   * leaves keeps its customer, which has no members. Safe to run again: a
   * customer already gone is fine.
   */
  forgetAccount: AccountBillingErasure
  /**
   * Billing's part of an account's export, which `backend.account` runs: the
   * subscriptions and the orders of every billing entity the account
   * owns alone.
   */
  exportAccount: AccountBillingExport
  /**
   * The provider's discounts: `list` and `remove`. A discount is made by
   * declaring it in the catalog (`discounts`), then `npx nuxt-backend
   * billing sync`. Neither method checks a caller, so call them from an
   * internal function or an `admin` one.
   */
  discounts: BillingDiscounts
  /**
   * Put a catalog discount on a billing entity's subscription, by key, from
   * server code that decided the entity qualifies: a win-back offer, a
   * referral reward, a code a subscriber redeems in your own UI. The
   * provider takes it off from the next payment, replacing any discount the
   * subscription had (one at a time; `null` removes it). It checks the
   * dates, the total cap and the plan, never the per-customer limit: keep
   * your own record of who got it. A `once` discount, or one of 12 months
   * or less, covers a whole yearly payment, and a discount follows the
   * subscription across plan changes. Refused as `invalid_input`: a key
   * the catalog does not have or one that does not apply to the plan
   * (`discount`), and the free plan (`subscriptionId`, reason
   * `free_plan`). Call from an action; no client can reach it.
   *
   * @example
   * ```ts
   * export const winBack = internalAction({
   *   args: { workspaceId: v.string() },
   *   handler: (ctx, { workspaceId }) => backend.billing.applyDiscount(ctx, { entityId: workspaceId, discount: 'winback' }),
   * })
   * ```
   */
  applyDiscount: (ctx: RunWriteCtx, options: ApplyDiscountOptions) => Promise<UpdatedSubscription>
  /**
   * Switch a subscription to another plan of the catalog. A dearer price
   * starts now and settles the difference at once, or at the end of the
   * period paid for with `atPeriodEnd: true`. A switch to a price that
   * charges less, or from a yearly price to a monthly one, always waits
   * for that end: the period's credits were granted up front, so an
   * immediate switch would hand back money while they stay spent. During a
   * trial a cheaper price is taken at once. A provider that keeps no change
   * for later (`capabilities.scheduledChanges`: Creem) is asked for it by
   * your backend, about an hour before the period ends. Call from an
   * **action**; the packaged `changePlan` function does it for the caller,
   * who can't choose `atPeriodEnd`.
   */
  changePlan: (ctx: RunWriteCtx & { auth?: Auth }, options: ChangePlanOptions) => Promise<UpdatedSubscription>
  /**
   * Cancel a subscription — at period end by default, immediately with
   * `atPeriodEnd: false`. The reason and comment are the customer's own words
   * and are visible to them; the comment is trimmed and refused as
   * `invalid_input` (`comment`) over 500 characters. A period-end cancel of
   * a subscription already set to cancel is refused as `invalid_input`
   * (`subscriptionId`, reason `cancel_scheduled`) before the provider,
   * which takes one cancellation per period, is asked.
   */
  cancelSubscription: (ctx: RunWriteCtx & { auth?: Auth }, options?: CancelSubscriptionOptions) => Promise<UpdatedSubscription>
  /**
   * Undo a scheduled cancellation, putting the subscription back on renewal.
   * Refused as `invalid_input` (`subscriptionId`, reason
   * `no_cancel_scheduled`) when none is scheduled.
   */
  uncancelSubscription: (ctx: RunWriteCtx & { auth?: Auth }, options?: SubscriptionTarget) => Promise<UpdatedSubscription>
  /**
   * Undo a plan change scheduled for the start of the next period, so the
   * subscription renews on the plan it has. Refused as `invalid_input`
   * (`subscriptionId`, reason `no_change_scheduled`) when none is scheduled.
   */
  cancelPendingChange: (ctx: RunWriteCtx & { auth?: Auth }, options?: SubscriptionTarget) => Promise<UpdatedSubscription>
  /**
   * Pause a subscription at the end of the current period, optionally with an
   * automatic resume date.
   * The plan's features and credits last until the period already paid for
   * ends; after it the entity reads as on the free plan until it resumes.
   */
  pauseSubscription: (ctx: RunWriteCtx & { auth?: Auth }, options?: PauseSubscriptionOptions) => Promise<UpdatedSubscription>
  /** Resume a paused subscription immediately, starting a new billing period; a pause that has not started is taken back, at no charge. */
  resumeSubscription: (ctx: RunWriteCtx & { auth?: Auth }, options?: SubscriptionTarget) => Promise<UpdatedSubscription>
  /**
   * The billing entity's order history, from the records the backend keeps
   * of every paid order: no provider call. `null` when no access token is
   * configured.
   * The history lists charges: a subscription's order that charged nothing
   * (a free plan's cycle, a trial's start, a cycle a full discount brought
   * to nothing) is left out, while the provider's pages and `pagination`
   * still count it, so a page may list fewer than `limit`.
   */
  getOrders: (ctx: RunWriteCtx & { auth?: Auth }, options?: OrdersOptions) => Promise<BillingPage<Order> | null>
  /**
   * A URL to one of the entity's own invoices. `null` when no access token is
   * configured, and `null` while the provider is still generating the PDF (the
   * call asks for generation, then the next call returns the URL). Throws if
   * the order belongs to a different billing account.
   */
  getInvoiceUrl: (ctx: RunWriteCtx & { auth?: Auth }, orderId: string) => Promise<{ url: string } | null>
  /**
   * The billing entity's metered consumption history, read from the
   * deployment's credit ledger: each spend it settled. The ledger is the
   * record; the provider's meter receives a one-way mirror of it.
   */
  getUsageHistory: (ctx: RunWriteCtx & { auth?: Auth }, options?: UsageOptions) => Promise<BillingPage<UsageEvent> | null>
  /**
   * Refund an order: an administrator by the list `admin` names, in
   * person, signed in within the last ten minutes. Omit `amount` to
   * refund whatever is still refundable.
   *
   * Credits are **not** reversed here: the refund's delivery, through the
   * billing pipeline, records it and takes the order's credits back.
   */
  refundOrder: (ctx: RunWriteCtx & { auth?: Auth }, options: RefundOrderOptions) => Promise<Refund>
}
