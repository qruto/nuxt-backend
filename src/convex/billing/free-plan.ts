import { type DefaultFunctionArgs, type FunctionReference, makeFunctionReference, type Scheduler } from 'convex/server'
import { START_FREE_PLAN_FUNCTION } from '../core/constants.js'
import { Workpool } from '@convex-dev/workpool'
import type { BillingContext } from './context.js'
import type { BillingCustomers, Caller } from './customers.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingEntity, EntityProfile } from './types/setup.js'
import type { BillingSubscription } from './reads.js'

// The free plan, the app's own: no subscription at the provider. Every
// billing entity starts it when it is created, through the workpool so a
// wave of sign-ups queues, and again when a paid plan ends. Its credits are
// a cycle of grants in the ledger, its features the catalog's.

/** Statuses of a subscription the entity still holds. */
const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due', 'paused'])

/** Entities the backfill reads per page. */
const BACKFILL_PAGE = 100

/**
 * The queue's retries of a start that failed: the component's five
 * attempts, spaced from two seconds rather than its quarter second.
 */
const START_RETRIES = { maxAttempts: 5, initialBackoffMs: 2000, base: 2 }

/** A context that can queue work: a mutation's or an action's. */
export type QueueCtx = RunWriteCtx & { scheduler: Scheduler }

/** What `backend:startFreePlan` takes: one entity's start (or its welcome credits), or a page of the backfill. */
type StartArgs = { entityId?: string, kind?: CreatedEntityKind, cursor?: string, welcome?: true, personalOf?: string }

/**
 * What one welcome grant did: `granted`, `granted_before` (the ledger
 * held the grant already: a retry, or a second start), `none` (the catalog
 * grants no welcome credits) or `gone` (the entity no longer exists).
 */
export type WelcomeGrant = 'granted' | 'granted_before' | 'none' | 'gone'

/** What one start did, as the internal action answers it. */
export type FreePlanStart = 'started' | 'subscribed' | 'gone' | 'not_billed' | 'no_plan'

/** The kind of billing entity the auth layer made: one billing does not bill is no entity of it. */
export type CreatedEntityKind = 'workspace' | 'user'

/** One page of the auth adapter's `findMany`. */
interface AdapterPage { page: Array<{ _id?: string, id?: string }>, isDone: boolean, continueCursor: string }

/** One page of billing entities' ids, and where the next one starts. */
export interface EntityPage { ids: string[], isDone: boolean, continueCursor: string }

/** A function of the backend's, run by name for one billing entity or one page of them. */
type EntityFunction = FunctionReference<'action', 'internal', { entityId?: string, kind?: CreatedEntityKind, cursor?: string, personalOf?: string }>

/**
 * One page of every existing billing entity, workspaces or users as
 * `billTo` bills: what a backfill over all of them reads, a page at a time
 * (`caller` names it in the error when the adapter cannot page).
 */
export async function pageBillingEntities(ctx: RunQueryCtx, { components, billTo }: Pick<BillingContext, 'components' | 'billTo'>, cursor: string | null, caller: string): Promise<EntityPage> {
  const findMany = components.backend.adapter.findMany as FunctionReference<'query', 'internal'> | undefined
  if (!findMany) throw new Error(`[nuxt-backend] ${caller} needs the backend component's adapter \`findMany\` to page the billing entities.`)
  const read = await ctx.runQuery(findMany, {
    model: billTo === 'workspace' ? 'organization' : 'user',
    paginationOpts: { cursor, numItems: BACKFILL_PAGE },
  }) as AdapterPage
  return { ids: read.page.flatMap(row => row._id ?? row.id ?? []), isDone: read.isDone, continueCursor: read.continueCursor }
}

/** A billing entity the free plan starts for, with its profile and the account behind it. */
interface FoundEntity { entity: BillingEntity, profile: EntityProfile | null, account?: Caller }

/** The free plan of one billing instance: started, recognised, and restarted when a paid plan ends. */
export function createFreePlan(
  { freePlan, billTo, reads, components, entityDeleting: deleting }: BillingContext,
  { profileOf }: Pick<BillingCustomers, 'profileOf'>,
) {
  // `startFreePlan`, by the name the app deploys it under: what the queue runs.
  const reference = makeFunctionReference<'action', StartArgs>(START_FREE_PLAN_FUNCTION) as unknown as EntityFunction
  // The same function, for an entity's welcome credits (`{ entityId, welcome }`).
  const welcomeReference = makeFunctionReference<'action', StartArgs>(START_FREE_PLAN_FUNCTION) as unknown as FunctionReference<'action', 'internal', StartArgs>
  // No `maxParallelism`: the queue is the app's, and keeps the app's own.
  const pool = components.workpool
    ? new Workpool(components.workpool, { retryActionsByDefault: true, defaultRetryBehavior: START_RETRIES })
    : null
  /**
   * Run one of billing's own actions soon: on the workpool, which retries
   * one that failed, else on the scheduler. The pool writes through
   * `runMutation`, which a mutation's and an action's context both have.
   */
  const later = async <Args extends DefaultFunctionArgs>(ctx: QueueCtx, fn: FunctionReference<'action', 'internal', Args>, args: Args): Promise<void> => {
    if (pool) await pool.enqueueAction(ctx as never, fn as FunctionReference<'action', 'internal'>, args)
    else await ctx.scheduler.runAfter(0, fn as FunctionReference<'action', 'internal'>, args)
  }
  /** Queue one entity's start. `created`: the entity was just made, as this kind, `personalOf` the account it is the personal workspace of. */
  const enqueue = (ctx: QueueCtx, entityId: string, created?: CreatedEntityKind, personalOf?: string): Promise<void> =>
    later(ctx, reference, { entityId, ...(created ? { kind: created } : {}), ...(personalOf ? { personalOf } : {}) })
  const billedKind: CreatedEntityKind = billTo === 'user' ? 'user' : 'workspace'
  /** What the free plan's start runs: the credit cycle, the welcome credits. */
  const hooks: {
    /** The welcome credits' grant, which `backend:startFreePlan` runs for `{ entityId, welcome }`. */
    welcome?: (ctx: RunWriteCtx, entityId: string) => Promise<WelcomeGrant>
    /** Queue an entity's welcome credits for its owner, once per person. */
    queueWelcome?: (ctx: RunWriteCtx, entityId: string, owner: { userId: string, email: string }) => Promise<void>
    /** Start a new entity's reverse trial, when the catalog runs one: once per person, never failing the start. */
    reverseTrial?: (ctx: RunWriteCtx, entityId: string, owner: { userId: string, email: string }) => Promise<void>
    /**
     * The start, which no provider holds: the app's own credit cycle,
     * `first` run for an entity that was just `created`, or that never
     * had billing; `personalOf` the account whose free month it takes.
     */
    localStart?: (ctx: RunWriteCtx, entityId: string, first: () => Promise<void>, created: boolean, personalOf?: string) => Promise<FreePlanStart>
  } = {}

  /**
   * Whether a product is a free plan's: the catalog's, or one whose live
   * price is $0 — a retired free plan, say, which its subscribers keep and
   * which reads as free through the subscription's product.
   */
  const isFreeProduct = async (ctx: RunQueryCtx, productId: string): Promise<boolean> => {
    if (freePlan?.productId === productId) return true
    const product = await reads.product(ctx, productId)
    return Boolean(product?.interval) && product!.prices.length > 0 && product!.prices.every(price => price.amount === 0)
  }

  /** The entity's subscriptions it still holds, as the records list them. */
  const liveSubscriptions = async (ctx: RunQueryCtx, userId: string): Promise<BillingSubscription[]> =>
    (await reads.subscriptions(ctx, userId))
      .filter(subscription => subscription.endedAt == null && LIVE_STATUSES.has(subscription.status))

  /** Whether the entity holds a paid plan now, its trial included. */
  const paysForPlan = async (ctx: RunQueryCtx, userId: string): Promise<boolean> => {
    for (const subscription of await liveSubscriptions(ctx, userId)) {
      if (!await isFreeProduct(ctx, subscription.productId)) return true
    }
    return false
  }

  /** Queue the welcome credits for one entity. Each run is the same grant under the same key, so a retry never grants twice. */
  const queueWelcome = (ctx: QueueCtx, entityId: string): Promise<void> => later(ctx, welcomeReference, { entityId, welcome: true })

  /**
   * Run one entity's welcome grant now: what a queued
   * `{ entityId, welcome }` runs. An entity that no longer exists (deleted
   * since its grant was queued) is granted nothing: `gone`.
   */
  const welcome = async (ctx: RunWriteCtx, entityId: string): Promise<WelcomeGrant> => {
    if (!hooks.welcome) return 'none'
    if (!await entityOf(ctx, entityId)) return 'gone'
    return await hooks.welcome(ctx, entityId)
  }

  /**
   * Queue the free plan for one entity, when the catalog has one: on the
   * workpool, which retries a start that failed, else on the scheduler.
   * Never throws for the caller's sake beyond the queue's own write.
   */
  const queue = async (ctx: QueueCtx, entityId: string): Promise<void> => {
    if (freePlan) await enqueue(ctx, entityId)
  }

  /**
   * The entity and what its customer needs, or `null` once it no longer
   * exists: a workspace by its profile (its owner's email), a user by their
   * account. A workspace whose owner left can't own a customer: `null` too.
   */
  const entityOf = async (ctx: RunQueryCtx, entityId: string): Promise<FoundEntity | null> => {
    if (billTo === 'workspace') {
      const profile = await profileOf(ctx, entityId)
      return profile?.owner ? { entity: { id: entityId, kind: 'workspace', email: profile.owner.email }, profile } : null
    }
    const user = await ctx.runQuery(components.backend.adapter.findOne as FunctionReference<'query', 'internal'>, { model: 'user', where: [{ field: '_id', value: entityId }] }) as { email?: string, emailVerified?: boolean, name?: string } | null
    if (!user?.email) return null
    // Nobody is signed in to a start: the account stands for itself, so an
    // earlier customer of its proven email is adopted as a checkout would.
    const account: Caller = { userId: entityId, email: user.email.toLowerCase(), emailVerified: user.emailVerified === true, ...(user.name ? { name: user.name } : {}) }
    return { entity: { id: entityId, kind: 'user', email: user.email }, profile: null, account }
  }

  /**
   * Start one entity's free plan, and the credit cycle of whatever plan it
   * holds: nothing for an entity that no longer exists, or that another
   * kind of entity is billed for. The free plan is the app's own, never a
   * subscription at the provider: its credits are a cycle of grants. The
   * first time, a reverse trial starts where the catalog runs one, and the
   * welcome credits are queued.
   *
   * `kind` is the creation's own word: the auth layer queues the start with
   * it as it makes the entity, and nothing else does. That start is the
   * first one, whatever was credited or bought before it ran (a
   * `'workspace:created'` hook's credits, a gift claimed at once). Run again by the workpool, it
   * gives nothing twice: the trial and the welcome credits are each claimed
   * once per person. A start without it (the backfill, a plan that ended,
   * the app's own call) is the first one only for an entity with no billing
   * state at all.
   */
  const start = async (ctx: RunWriteCtx, entityId: string, kind?: CreatedEntityKind, personalOf?: string): Promise<FreePlanStart> => {
    // A workspace with `billTo: 'user'`, an account without: queued by name, never billed.
    if (kind && kind !== billedKind) return 'not_billed'
    const found = await deleting(ctx, entityId) ? null : await entityOf(ctx, entityId)
    if (!found) return 'gone'
    if (!hooks.localStart) return 'no_plan'
    const owner = found.profile?.owner ?? found.account
    return await hooks.localStart(ctx, entityId, async () => {
      if (!owner) return
      // Bought before its start ran: no trial over a plan it pays for, and the person's one trial stays theirs.
      if (hooks.reverseTrial && !await paysForPlan(ctx, entityId)) await hooks.reverseTrial(ctx, entityId, { userId: owner.userId, email: owner.email })
      if (hooks.queueWelcome) await hooks.queueWelcome(ctx, entityId, { userId: owner.userId, email: owner.email })
    }, kind !== undefined, personalOf)
  }

  /**
   * Queue the free plan for every existing entity, a page at a time, each
   * page scheduling the next: the backfill for entities created before the
   * catalog had a free plan (`npx convex run backend:startFreePlan '{}'`).
   */
  const backfill = async (ctx: QueueCtx, cursor: string | null): Promise<void> => {
    if (!freePlan) return
    const read = await pageBillingEntities(ctx, { components, billTo }, cursor, START_FREE_PLAN_FUNCTION)
    for (const id of read.ids) await queue(ctx, id)
    if (!read.isDone) await ctx.scheduler.runAfter(0, reference, { cursor: read.continueCursor })
  }

  /**
   * After a subscription ended (`subscription.revoked`): back on the free
   * plan, unless the entity no longer exists or still holds another plan.
   * The revoked one is left out of the check, whatever the records still
   * say of it: the provider does not order its deliveries, and the update
   * that ends it there may come later. An entity an account's erasure is
   * deleting gets nothing back.
   */
  const restartAfterRevoke = async (ctx: QueueCtx, entityId: string, revokedId: string): Promise<void> => {
    if (!freePlan || await deleting(ctx, entityId)) return
    if ((await liveSubscriptions(ctx, entityId)).some(subscription => subscription.id !== revokedId)) return
    if (!await entityOf(ctx, entityId)) return
    await queue(ctx, entityId)
  }

  /** A new entity the auth layer made: queued as its creation's start when it is the kind billing bills. */
  const entityCreated = async (ctx: QueueCtx, entity: { kind: CreatedEntityKind, id: string, personalOf?: string }): Promise<void> => {
    if (freePlan && entity.kind === billedKind) await enqueue(ctx, entity.id, entity.kind, entity.personalOf)
  }

  /**
   * Why the auth layer may not delete an entity now, or `null`: a workspace
   * that still holds a paid subscription set to renew would go on being
   * billed with nobody left in the app to cancel it (`paid_subscription`).
   * One set to cancel at its period's end, or a free plan, is no reason.
   */
  const deletionRefusal = async (ctx: RunQueryCtx, entity: { kind: CreatedEntityKind, id: string }): Promise<'paid_subscription' | null> => {
    if (entity.kind !== billedKind) return null
    for (const subscription of await liveSubscriptions(ctx, entity.id)) {
      if (!subscription.cancelAtPeriodEnd && !await isFreeProduct(ctx, subscription.productId)) return 'paid_subscription'
    }
    return null
  }

  return { isFreeProduct, later, queue, queueWelcome, welcome, start, backfill, restartAfterRevoke, entityCreated, deletionRefusal, hooks }
}

/** The free plan of one billing instance. */
export type BillingFreePlan = ReturnType<typeof createFreePlan>
