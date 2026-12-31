import type { ComponentApi } from '../../components/backend/_generated/component.js'
import type { Auth, FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import type { Catalog, CatalogInterval } from '../catalog.js'
import type { ProviderOrder, Refund, ProviderSubscription } from '../providers/records.js'
import type { BillingProviderName } from '../providers/types.js'
import type { ProgramCaller } from '../../core/caller.js'
import type { CallerRule } from '../../core/policy.js'
import type { Email } from '../../email/index.js'
import type { EmailPreferences } from '../../email/preferences/index.js'
import type { BillingAudit } from '../activity.js'
import type { WebhookLogRefs } from '../../core/webhook-guard.js'
import type { BillingRateLimiter, RunQueryCtx, RunWriteCtx } from './base.js'
import type { BillingLifecycle } from './lifecycle.js'
import type { BackendPaths } from '../../core/paths.js'
import type {
  CatalogIds,
  CachedEntitlements,
  CreditMeterConfig,
  EntitlementBenefit,
  EntitlementMeter,
  Gift,
  GiftTask,
  SettleOutcome,
} from './records.js'

/** A save offer's terms as the component keeps them. */
export interface SaveOfferTerms {
  kind: 'pause' | 'downgrade' | 'discount'
  months?: number
  resumesAt?: number
  plan?: string
  productId?: string
  discount?: string
}

// What billing is built from: the component handles and the configuration.

/**
 * The component handles billing reads from your generated `components`
 * object. Pass the whole object — each key is picked structurally:
 *
 * - `backend` — the package's all-in-one component: `billing` is the reactive
 *   entitlement cache, `gifts` the gift-purchase records, `email` (optional)
 *   delivers gift notifications, `adapter` reads the workspace members and
 *   the roles every call is checked against, fresh, and `planStarts` is the
 *   queue the free plan starts through.
 */
export interface BillingComponents {
  backend: {
    /**
     * The queue the free plan starts through: a wave of sign-ups makes a few
     * provider requests at a time, and a refused one is retried.
     */
    planStarts: { enqueue: unknown }
    /**
     * The auth tables' adapter: a member's role and an account's role are
     * read through `findOne`; the free plan's backfill pages the workspaces
     * (or the users) through `findMany`.
     */
    adapter: { findOne: unknown, findMany?: unknown }
    // Component functions always surface to the parent app as `internal`
    // references in the generated `ComponentApi`, regardless of how they are
    // registered inside the component.
    billing: {
      getByUser: FunctionReference<'query', 'internal', { userId: string }, CachedEntitlements | null>
      upsert: FunctionReference<'mutation', 'internal', {
        userId: string
        customerId?: string
        activeProductIds: string[]
        benefits: EntitlementBenefit[]
        meters: EntitlementMeter[]
      }, null>
      userByCustomer: FunctionReference<'query', 'internal', { customerId: string }, string | null>
      /** Who stands behind a workspace entity: its name, whether it is personal, its owner and the workspaces that owner owns; `null` for anything else. */
      entityProfile: FunctionReference<'query', 'internal', { entityId: string }, EntityProfile | null>
      /** Hold the owner's one trial for this entity's checkout, or say no when it is spent or held for another entity. */
      claimTrial: FunctionReference<'mutation', 'internal', { ownerUserId: string, entityId: string, holdMs: number }, boolean>
      /** What `claimTrial` would answer now, holding nothing. */
      trialLeft: FunctionReference<'query', 'internal', { ownerUserId: string, entityId: string, holdMs: number }, boolean>
      /** Record that a subscription of this entity started its owner's trial. */
      markTrialUsed: FunctionReference<'mutation', 'internal', { ownerUserId: string, entityId: string, subscriptionId: string, productId: string, startedAt: number }, boolean>
      claimWelcome: FunctionReference<'mutation', 'internal', { address: string, previous?: string[], entityId: string }, boolean>
      /** Take a month of the free plan for a workspace: `false` when another personal workspace of the same person had it. */
      claimFreeMonth: FunctionReference<'mutation', 'internal', { entityId: string, month: string, personalOf?: string }, boolean>
      /**
       * Count one discount-code attempt for an entity before the provider is
       * asked, in a fixed window of at most `max`: the window's start, or the
       * wait once `max` are counted.
       */
      reserveDiscountCode: FunctionReference<'mutation', 'internal', { userId: string, max: number, windowMs: number }, { reserved: true, windowStart: number } | { reserved: false, retryAfter: number }>
      /** Give back an attempt `reserveDiscountCode` counted, in the window it was counted in. */
      releaseDiscountCode: FunctionReference<'mutation', 'internal', { userId: string, windowStart: number }, null>
      debit: FunctionReference<'mutation', 'internal', {
        userId: string
        meterId: string
        amount: number
        externalId: string
        allowOverage?: boolean
        hold?: number
        apiKey?: string
      }, { ok: boolean, balance: number, reason?: 'no-row' | 'no-meter' | 'insufficient' | 'key-cap', cap?: { limit: number, used: number } }>
      /** Close a spend once: its hold's rest handed back and its usage recorded, in one transaction. */
      finalize: FunctionReference<'mutation', 'internal', { userId: string, externalId: string, finalAmount?: number, apiKey?: string, spend?: { meterId: string, name: string, amount: number, at?: number, metadata?: Record<string, string | number | boolean>, mirror?: { provider: BillingProviderName, runner: string } } }, SettleOutcome>
      release: FunctionReference<'mutation', 'internal', { userId: string, externalId: string, keep?: number }, null>
      /** Delete one entity's entitlement cache row (account erasure). */
      deleteByUser: FunctionReference<'mutation', 'internal', { userId: string }, null>
      /** Record a subscription's scheduled plan change and resume date (epoch ms), unless a newer state is stored. */
      recordSubscriptionChange: FunctionReference<'mutation', 'internal', {
        subscriptionId: string
        userId: string
        pendingChange: { productId: string, appliesAt: number } | null
        resumesAt: number | null
        modifiedAt: number
      }, null>
      /** The recorded plan changes and resume dates (epoch ms) of these subscriptions, with the provider time each was recorded at. */
      subscriptionChanges: FunctionReference<'query', 'internal', { subscriptionIds: string[] }, Array<{
        subscriptionId: string
        pendingChange: { productId: string, appliesAt: number } | null
        resumesAt: number | null
        modifiedAt: number
      }>>
    }
    /** The referral program: what the first paid checkout and the order webhooks ask of it. */
    referrals: {
      offerFor: FunctionReference<'query', 'internal', { userId: string }, { id: string, discount?: string, trialDays?: number } | null>
      holdOffer: FunctionReference<'mutation', 'internal', { userId: string, entityId: string, holdMs: number }, boolean>
      orderPaid: FunctionReference<'mutation', 'internal', { ownerId: string, entityId: string, orderId: string }, { id: string, holdUntil: number } | null>
      orderRefunded: FunctionReference<'mutation', 'internal', { orderId: string }, string | null>
    }
    gifts: {
      create: FunctionReference<'mutation', 'internal', {
        recipientEmail: string
        purchaserUserId: string
        purchaserEntityId?: string
        purchaserName?: string
        pack?: string
        plan?: string
        months?: number
        deliverAt?: number
        productIds: string[]
        giftProductId?: string
        packCredits?: { meter: string, units: number, rollover: boolean }
        message?: string
      }, string>
      markPaid: FunctionReference<'mutation', 'internal', { giftId: string, billingOrderId?: string, amount?: number, currency?: string, provider?: BillingProviderName }, null>
      markNotified: FunctionReference<'mutation', 'internal', { giftId: string }, boolean>
      startClaim: FunctionReference<'mutation', 'internal', { giftId: string, userId: string, entityId: string, email: string, provider: BillingProviderName }, boolean>
      reservePass: FunctionReference<'mutation', 'internal', { giftId: string, userId: string, entityId: string, until: number, email: string, provider: BillingProviderName }, 'reserved' | 'busy' | 'taken' | 'closed'>
      releasePass: FunctionReference<'mutation', 'internal', { giftId: string, userId: string, entityId: string, until: number }, null>
      beginCancel: FunctionReference<'mutation', 'internal', { giftId: string, until: number }, boolean>
      pauseCancel: FunctionReference<'mutation', 'internal', { giftId: string, until: number }, null>
      refuseCancel: FunctionReference<'mutation', 'internal', { giftId: string, until: number }, null>
      markClaimed: FunctionReference<'mutation', 'internal', { giftId: string, userId: string, entityId: string }, null>
      markRefunded: FunctionReference<'mutation', 'internal', { giftId: string }, boolean>
      listByEmail: FunctionReference<'query', 'internal', { email: string, status?: 'paid' | 'claimed' }, Gift[]>
      countBought: FunctionReference<'query', 'internal', { purchaserUserId: string, since: number, pendingSince: number, excludeGiftId?: string }, { count: number, oldest: number | null }>
      get: FunctionReference<'query', 'internal', { giftId: string }, Gift | null>
      getByOrder: FunctionReference<'query', 'internal', { billingOrderId: string }, Gift | null>
      personalEntity: FunctionReference<'query', 'internal', { userId: string, orOwned?: boolean }, string | null>
      listByPurchaser: FunctionReference<'query', 'internal', { purchaserUserId: string }, Gift[]>
      countToAddress: FunctionReference<'query', 'internal', { email: string, since: number, pendingSince: number, excludeGiftId?: string }, number>
      markDelivered: FunctionReference<'mutation', 'internal', { giftId: string }, boolean>
      noteNotice: FunctionReference<'mutation', 'internal', { giftId: string, reminder?: boolean }, null>
      setRecipient: FunctionReference<'mutation', 'internal', { giftId: string, recipientEmail: string }, boolean>
      setDeliverAt: FunctionReference<'mutation', 'internal', { giftId: string, deliverAt: number }, boolean>
      startPass: FunctionReference<'mutation', 'internal', { giftId: string, userId: string, entityId: string, until: number, startedAt: number, endsAt: number }, boolean>
      notePass: FunctionReference<'mutation', 'internal', { giftId: string, step: 'noticed' | 'ended' }, boolean>
      activePass: FunctionReference<'query', 'internal', { entityId: string }, { id: string, plan: string, months?: number, startedAt: number, endsAt: number, trial?: true, rewardId?: string } | null>
      startTrialPass: FunctionReference<'mutation', 'internal', { address: string, userId: string, entityId: string, plan: string, productId: string, endsAt: number }, boolean>
      startRewardPass: FunctionReference<'mutation', 'internal', { rewardId: string, userId: string, entityId: string, plan: string, months: number, productId: string, endsAt: number }, boolean>
      trialPassTaken: FunctionReference<'query', 'internal', { address: string }, boolean>
      due: FunctionReference<'query', 'internal', { now: number, limit?: number }, { tasks: GiftTask[], more: boolean }>
      registerSweep: FunctionReference<'mutation', 'internal', { wake: string }, null>
    }
    webhooks: WebhookLogRefs
    /** The billing lifecycle's records: save offers, consent proofs, once-marks and withdrawals. */
    subscriptions: {
      recordOffer: FunctionReference<'mutation', 'internal', { entityId: string, subscriptionId: string, reason: string, offer: SaveOfferTerms, since: number }, string | null>
      lastOffer: FunctionReference<'query', 'internal', { entityId: string, since: number }, number | null>
      takeOffer: FunctionReference<'mutation', 'internal', { offerId: string, entityId: string }, { id: string, entityId: string, subscriptionId: string, reason: string, offer: SaveOfferTerms, madeAt: number, acceptedAt?: number } | null>
      releaseOffer: FunctionReference<'mutation', 'internal', { offerId: string }, null>
      /** The save offers made in a window, and how many were accepted: the Revenue view's count (analytics). */
      offerCounts: FunctionReference<'query', 'internal', { since: number, until: number }, { made: number, accepted: number, truncated: boolean }>
      recordConsent: FunctionReference<'mutation', 'internal', { checkoutId: string, entityId: string, userId?: string, productId: string, amount: number, currency: string, interval: string, intervalCount: number, termsVersion?: string, startConsent?: string }, null>
      confirmConsent: FunctionReference<'mutation', 'internal', { checkoutId: string, subscriptionId: string, at: number, provider?: BillingProviderName }, boolean>
      purchasedAt: FunctionReference<'query', 'internal', { subscriptionId: string }, number | null>
      isMarked: FunctionReference<'query', 'internal', { key: string, every?: number }, boolean>
      markOnce: FunctionReference<'mutation', 'internal', { key: string, every?: number }, boolean>
      recordWithdrawal: FunctionReference<'mutation', 'internal', { entityId: string, subscriptionId: string, userId: string, productId: string, at: number }, boolean>
      dropWithdrawal: FunctionReference<'mutation', 'internal', { subscriptionId: string }, null>
      settleWithdrawal: FunctionReference<'mutation', 'internal', { provider: BillingProviderName, subscriptionId: string, since: number, period: { start: number, end: number | null }, currency: string, trial: boolean }, { due: number | null, currency: string, orders: Array<{ orderId: string, amount: number, whole: boolean }> } | null>
      refundLeft: FunctionReference<'mutation', 'internal', { provider: BillingProviderName }, null>
      withdrawablePacks: FunctionReference<'query', 'internal', { entityId: string, provider: BillingProviderName, orderId?: string }, Array<{ orderId: string, productId: string | null, paidAt: number, currency: string, metadata: Record<string, string>, credits: { total: number, unused: number }, owns: boolean, dueAtOnce: number | null, due: number | null }>>
      withdrawPack: FunctionReference<'mutation', 'internal', { entityId: string, provider: BillingProviderName, orderId: string, userId: string, askedAtOnce: boolean }, { at: number, productId: string, owned: boolean, due: number | null, currency: string, orders: Array<{ orderId: string, amount: number, whole: boolean }> } | null>
      withdrawalOf: FunctionReference<'query', 'internal', { subscriptionId: string }, { at: number, userId: string } | null>
      lifecycleConsole: FunctionReference<'query', 'internal', { entityId?: string }, {
        saveOffers: Array<{ id: string, entityId: string, subscriptionId: string, reason: string, offer: SaveOfferTerms, madeAt: number, acceptedAt?: number }>
        withdrawals: Array<{ entityId: string, subscriptionId?: string, orderId?: string, userId: string, productId: string, at: number, refund?: { amount: number | null, currency: string, status: 'open' | 'pending' | 'sent' | 'none' } }>
        consents: Array<{ entityId: string, subscriptionId?: string, productId: string, amount: number, currency: string, interval: string, intervalCount: number, termsVersion?: string, startConsent?: string, userId?: string, consentedAt: number }>
      }>
    }
    /** The consent ledger: the terms version a renewal's consent proof names. */
    consents: {
      latest: FunctionReference<'query', 'internal', { userId: string, kind: string }, { kind: string, version: string, granted: boolean, at: number } | null>
    }
    /**
     * The billing pipeline: the mutation a verified delivery runs, and the
     * outbox of what each change owes the app.
     */
    pipeline: ComponentApi['pipeline']
    /** The cancellations declared on the cancel page. */
    cancellations: ComponentApi['cancellations']
    /**
     * The records the pipeline keeps where the backend keeps them
     * (`BILLING_PROVIDER` stripe, dodo or creem): subscriptions, customers,
     * orders, checkouts and usage, as the app reads them.
     */
    records: ComponentApi['records']
    /** Who may manage a workspace's billing, whichever role gives it. */
    roles: ComponentApi['roles']
    /** The credit ledger of those providers: grants, their lapse and their reversal. */
    ledger: ComponentApi['ledger']
    /** The packs billing entities own for good: a feature or a plan one payment bought. */
    packs: ComponentApi['packs']
    /**
     * The plan quotas' counts: what each billing entity claimed of a quota,
     * beside what the storage module keeps under a quota key, so a quota
     * shows one number (`billing.getQuota`, `requireQuota`, `releaseQuota`).
     */
    quotas: ComponentApi['quotas']
    /**
     * Export and erasure: a billing entity an account's erasure is
     * deleting starts no free plan again.
     */
    account: {
      isDeleting: FunctionReference<'query', 'internal', { entityId: string }, boolean>
    }
  }
}

/**
 * A workspace entity as billing reads it: its name, whether it is personal,
 * and its owner, whose one trial counts across every workspace they own.
 */
export interface EntityProfile {
  name: string
  owner: { userId: string, email: string, name: string, emailVerified: boolean } | null
  ownedEntityIds: string[]
}

/** What billing sends its email through: the backend's own email. */
export type BillingEmail = Pick<Email, 'sendTemplate'> & {
  /** The soft opt-in a paid checkout joins its customer to (`defineBackend({ email: { topics: { <key>: { softOptIn: true } } } })`). */
  preferences?: Pick<EmailPreferences, 'softOptIn' | 'topics'>
}

/**
 * Who a billing operation runs for: the entity that owns the subscription and
 * the credits — a workspace, or a user with `billTo: 'user'` — and the email
 * the provider customer is created with.
 */
export interface BillingEntity {
  id: string
  kind: 'user' | 'workspace'
  email: string
}

/**
 * Who a billing call is for, as each of the package's own functions names
 * it, and as `billing.requireEntity` takes it from your own:
 *
 * - `access: 'member'` — any member of the workspace that pays: reading
 *   the plan, the features, the credits and the usage, and spending credits;
 * - `access: 'manage'` — the billing managers, who hold `billing:manage` there:
 *   checkout, the portal, the plan's lifecycle, orders and invoices.
 *
 * Membership and the workspace role are read fresh from the member table
 * once per call, and so is the account (a banned one is refused).
 * `impersonation: 'refused'` (see {@link CallerRule}) also refuses a
 * session an administrator opened as the caller. An API key may do what
 * `access: 'member'` covers, for the workspace it works in, and never what
 * `'manage'` does.
 */
export interface BillingAccessRule extends CallerRule {
  access: 'member' | 'manage'
  /**
   * Read the member table and the account again even when this call
   * already did: after the same call changed the caller's membership or role.
   */
  reread?: boolean
}

/**
 * The context `billing.resolveEntity` receives: the caller's
 * auth, and `runQuery` to read the app's own tables. Queries, mutations and
 * actions all provide both, so one resolver serves the reactive reads and the
 * provider calls alike. `auth` is always there; an internal call with no
 * caller has a `null` identity, and so has a call by an API key, which
 * `program` names.
 */
export interface BillingEntityCtx {
  auth: Auth
  runQuery: RunQueryCtx['runQuery']
  /** The API key that calls: its `workspace`, and `userId`, the account that made it. */
  program?: Pick<ProgramCaller, 'kind' | 'id' | 'workspace' | 'userId'>
}

/**
 * Billing configuration: every option the `billing` key takes, and
 * what the backend passes beside them.
 * The access token and webhook secret default to the
 * `BILLING_ACCESS_TOKEN` / `BILLING_WEBHOOK_SECRET` env vars, and the
 * provider environment follows `BACKEND_ENVIRONMENT` (the provider's
 * production on `production`, its sandbox everywhere else), so it needs no env plumbing.
 *
 * The billing entity resolves from identity claims out of the box — the
 * active workspace (`billTo: 'workspace'`, the default) or the signed-in
 * user (`billTo: 'user'`) — so `billing.resolveEntity` is an
 * override, not required wiring.
 */

/**
 * What the app's `billing:event` hook hears, once per change of the billing
 * records, after the package acted on it, with the object as the records
 * hold it now: `subscription.updated` for every change of a subscription,
 * and an order paid, refunded (or its refund failed) or disputed (opened,
 * won or lost). `change` names what changed (`subscription.renewed`,
 * `order.dispute_won`, …). An order paid before any read named its
 * product (a Creem transaction names none) is heard as `order.paid` once
 * its product is read, `change` `order.named`. A change can be heard more than once, after a
 * throw: `id` is the same each time, and another for every change, so
 * key what the hook starts on `event.id`.
 */
export type BillingEvent = (
  | { type: 'subscription.updated', subscription: ProviderSubscription }
  | { type: 'order.paid', order: ProviderOrder }
  | { type: 'order.refunded' | 'order.disputed', refund: Refund, order: ProviderOrder | null }
) & {
  /** The change's own id: the same however often the hook hears it, and another for each change (two renewals of a subscription are two). */
  id: string
  change: string
  provider: BillingProviderName
  entityId: string
}

/** The `billing:event` hook: what it returns is awaited and dropped, and a throw, or a run longer than two minutes, runs it again later. */
export type BillingEventHook = (ctx: RunWriteCtx, event: BillingEvent) => unknown

export interface SetupBillingConfig {
  /**
   * The hooks billing calls: `billing:event` after each change of the
   * records, on every provider. `defineBackend` passes its
   * `hooks` here.
   */
  hooks?: { 'billing:event'?: BillingEventHook }
  /**
   * The backend's email. A gift's recipient hears of it through its `gift`
   * template once the purchase is paid; restyle it with
   * `defineBackend({ email: { templates: { gift } } })`. Checked when billing
   * is built, so a missing one fails the deploy instead of the first paid
   * gift.
   */
  email: BillingEmail
  /**
   * The backend's activity trail: billing records
   * its events through it — a checkout opened, the plan changed, a webhook's
   * subscription, order, refund and benefit, a gift, a credit balance at its
   * mark — so they reach the `'event:recorded'` hook too. Without it they are recorded on
   * the component's own trail. A free plan's own events record nothing.
   */
  audit?: BillingAudit
  /**
   * The app's paths, from the `backend/config.generated.ts` the Nuxt module
   * writes from nuxt.config: the plan-pass and renewal emails link billing managers
   * to `{SITE_URL}{paths.settings}` (`pages.settings`, `/settings` by default).
   */
  paths?: Partial<BackendPaths>
  /** Provider access token. Defaults to the required `BILLING_ACCESS_TOKEN` env var. */
  accessToken?: string
  /** Webhook signature secret. Defaults to the required `BILLING_WEBHOOK_SECRET` env var. */
  webhookSecret?: string
  /**
   * Origins, besides `SITE_URL`'s, a checkout, a gift checkout or the
   * customer portal may send the buyer back to (`['https://app.example.com']`)
   * — a second domain the app is served from, say. Every other return or
   * embed URL is refused as `invalid_input`. On a
   * `development` `BACKEND_ENVIRONMENT` local origins are
   * trusted too: loopback on any port, and `.localhost` names over https.
   */
  trustedOrigins?: string[]
  /**
   * Who owns subscriptions and credits: the active workspace (`'workspace'`,
   * the default — members share the workspace's plan and credits) or the
   * individual user (`'user'`, for B2C apps without shared billing). With
   * `'workspace'` the entity is a workspace, and every call checks the
   * caller's membership and role in it, read fresh from the member table:
   * members read and spend, whoever's role holds `billing:manage` (its owner
   * and admins do) also buys and manages (see {@link BillingAccessRule}). With `'user'` the caller manages their own
   * billing, or whatever entity your `resolveEntity` returns for them.
   */
  billTo?: 'workspace' | 'user'
  /**
   * Resolve the billing entity yourself, in place of the identity claims
   * `billTo` reads. One resolver for every context: the reactive reads
   * (`getBilling`, `getFeatures`, `getCredits`), checkout and
   * the portal, spends and the subscription lifecycle. It is called with
   * every context, signed in or not, so it must return `null` when
   * `ctx.auth.getUserIdentity()` does and no `ctx.program` calls: reads
   * then answer `null`, and provider operations refuse. `ctx.program` is
   * the API key a call is made by: answer who pays for its `workspace`.
   * With `billTo: 'workspace'` what it returns must be a workspace the
   * caller belongs to: every billing call, the gifts included, reads their
   * membership and role in it fresh; an entity of your own (a team in your
   * own tables) goes with `billTo: 'user'`, where your resolver is the
   * check. When a call checks its caller it hands the resolver its
   * {@link BillingAccessRule} too: refuse a caller who may not have that
   * access by throwing a refusal (`backendError('forbidden', { reason:
   * 'not_billing_manager' })`), which the reads answer as `null`, or by
   * returning `null`. Treat a missing rule as the strictest case: refuse
   * anything but `access: 'member'` to a caller who may only read.
   * `billing.resolveEntity`, which checks nobody, passes none.
   *
   * @guarantee
   * - Runs: in every billing function's ctx: a query, a mutation or an action
   * - Delivery: on every billing call, the reads included
   * - Order: before the call reads or writes anything
   * - When it throws: a refusal it throws answers the reads with `null` and refuses the rest
   * - Idempotency: a read only; return `null` when there is no identity
   */
  resolveEntity?: (ctx: BillingEntityCtx, rule?: BillingAccessRule) => Promise<BillingEntity | null>
  /**
   * The backend's one rate limiter, which `defineBackend` passes: every
   * write of billing's spends the shared `write` limit, keyed by the
   * caller, and the functions that reach the live provider
   * (`syncEntitlements`, checkout, the subscription lifecycle, order
   * history and invoices) spend `billingSync` too, keyed by the billing
   * entity, so a caller can't loop one to amplify the provider fan-out.
   * `createGiftCheckout` spends it keyed by the purchaser. Without one,
   * nothing is throttled.
   */
  rateLimiter?: BillingRateLimiter
  /**
   * Let one billing entity hold several live subscriptions at once (a plan
   * plus add-ons, say): `getBilling` then lists every live one in
   * `subscriptions`, the current one first, and `subscriptionId` is the
   * way lifecycle actions pick their target.
   */
  multipleSubscriptions?: boolean
  /** The app-wide roles that run billing's admin functions (the Billing and Revenue views, `refundOrder`, the referrals console), read fresh: `admin.adminRoles`, which `defineBackend` passes. Default `['admin']`. */
  adminRoles?: readonly string[]
  /** The accounts that run billing's admin functions by id, whatever their role: `admin.adminUserIds`, which `defineBackend` passes. */
  adminUserIds?: readonly string[]
  /**
   * Decide who may receive a gift, before `createGiftCheckout` opens the
   * purchaser's checkout. For example, allow only addresses on your own domain,
   * or only sandbox addresses on a public demo. It adds to the package's own
   * rules, which always hold: no gift to the purchaser's own address, an
   * earlier paid order of the purchaser's first, and `billing.giftLimit`.
   * Return `true` to allow, or a refusal whose `message` `createGiftCheckout`
   * throws as a `ConvexError`, so it reaches the purchaser even where
   * production redacts other errors (default: "This address can't receive
   * gifts."). Called with the action ctx, so it can read your own tables;
   * `recipientEmail` is lower-cased, and `purchaserEntityId` is the billing
   * entity that pays.
   *
   * @guarantee
   * - Runs: in `createGiftCheckout`'s action ctx, after the package's own gift rules
   * - Delivery: once per gift checkout
   * - Order: before the purchaser's checkout opens
   * - When it throws: the error fails the gift checkout; return a refusal instead, whose message reaches the purchaser as `forbidden`, reason `gift_refused`
   * - Idempotency: a read only
   */
  canGift?: (
    ctx: GenericActionCtx<GenericDataModel>,
    input: { recipientEmail: string, purchaserUserId: string, purchaserEntityId: string },
  ) => Promise<true | { allowed: false, message?: string }> | true | { allowed: false, message?: string }
  /**
   * How many gifts one purchaser may buy: `rate` paid gifts per `period`,
   * in milliseconds (default 10 in 30 days). A stolen card that can buy gifts for
   * strangers is a way to cash it out, and a claimed gift can't be taken
   * back, so the cap holds whatever rate limiter the app passes. A further
   * purchase is `rate_limited` (`limit: 'gifts'`).
   */
  giftLimit?: { rate?: number, period?: number }
  /**
   * Pick a server-side discount for a plan's checkout: the key of a
   * catalog discount, or `null` for none. It runs on every checkout of a
   * catalog plan that names no discount of its own (no `discount`,
   * `discountCode` or `discountId`), from `<PricingTable>`,
   * `useBilling().checkout` and `billing.checkout` alike: the place to give
   * a cohort its price, such as founder pricing for accounts made before a
   * launch. It decides who qualifies; the provider still checks the
   * discount's dates, caps and per-customer limit, and one it no longer
   * redeems (ended, used up) is dropped: the checkout opens again without
   * it, at the regular price. A discount that applies to none of the
   * checkout's products is never sent. A key the catalog does not have
   * throws, naming it. `userId` is the person checking out, `entityId` the
   * billing entity that pays (the workspace, with `billTo: 'workspace'`).
   *
   * @guarantee
   * - Runs: in the checkout's action ctx, after the caller and every input are checked
   * - Delivery: once per checkout of a catalog plan that names no discount of its own
   * - Order: before the provider checkout is created
   * - When it throws: the checkout fails with the error
   * - Idempotency: a read only
   */
  checkoutDiscount?: (
    ctx: GenericActionCtx<GenericDataModel>,
    input: { userId: string, entityId: string, plan: string, interval: CatalogInterval, productId: string },
  ) => Promise<string | null | undefined> | string | null | undefined
  /**
   * Named credit meters: spend by friendly name (`spendCredits({ meter:
   * 'credits' })`, `useCredits({ meter: 'credits' })`) instead of provider
   * meter ids.
   * Usually read from the catalog's meters by `products`; explicit entries here win.
   */
  credits?: Record<string, CreditMeterConfig>
  /**
   * The catalog, `billing.catalog.ts`'s default export (`defineCatalog`):
   * the one source of what billing sells on every provider, its plans,
   * packs, meters, features, quotas and credit grants.
   */
  catalog?: Catalog
  /**
   * The provider's id of each catalog product, by billing environment and
   * then by provider, as `nuxt-backend billing sync` writes them
   * (`backend/billing.generated.ts`'s `products`). The deployment reads
   * its own billing environment's, for the provider `BILLING_PROVIDER`
   * names (Polar when it names none): one deployment may switch providers,
   * and each sells with its own ids.
   *
   * @example
   * ```ts
   * import catalog from './billing.catalog'
   * import { products } from './billing.generated'
   *
   * defineBackend({ ...config, billing: { catalog, products } })
   * ```
   */
  products?: Partial<Record<'sandbox' | 'production', Partial<Record<BillingProviderName, CatalogIds | undefined>> | undefined>>
  /**
   * The billing lifecycle beyond the provider's own: save offers
   * by cancellation reason for the cancel flow, the abandoned-checkout
   * hand-off, the annual renewal reminder for short cycles, the EU
   * withdrawal button, and the cancel page of German law. Each is off until
   * named.
   *
   * @example
   * ```ts
   * defineBackend({
   *   billing: {
   *     catalog,
   *     lifecycle: {
   *       saveOffers: { too_expensive: { discount: 'stay30' }, unused: { pause: { months: 2 } } },
   *       abandonedCheckout: true,
   *       renewalReminders: true,
   *       withdrawal: true,
   *     },
   *   },
   * })
   * ```
   */
  lifecycle?: BillingLifecycle
}
