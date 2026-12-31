import { type Auth, createFunctionHandle, makeFunctionReference } from 'convex/server'
import { adapterCall, applyLifecycleChange, discountHolds, type LifecycleChange, type ProductView, updatedAs } from './adapter.js'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import type { BillingSubscription } from './reads.js'
import { BILLING_ACCESS, type BillingContext, resolveLimit, resolvePage } from './context.js'
import { logBackend } from '../core/log.js'
import type { CatalogDiscounts } from './discounts.js'
import type { BillingFreePlan } from './free-plan.js'
import { planOfProduct, productOfItem } from './catalog-keys.js'
import { requireUnheldPlan } from './owned.js'
import { planChangeRule, trialRunsAt } from './plan-change.js'
import type { UpdatedSubscription, RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { BillingDiscounts, SubscriptionTarget } from './types/options.js'
import type { BillingDomain } from './types/surface.js'
import { backendError } from '../core/errors.js'
import { pauseCheck, refusePaused } from '../flags/pauses.js'

/** The plan change and resume date a subscription holds now, past dates dropped, epoch ms. */
export interface SubscriptionChange {
  /** The plan the subscription switches to at `appliesAt`, `null` when none is scheduled. */
  pendingChange: { productId: string, appliesAt: number } | null
  /** When a paused subscription resumes by itself, `null` when nothing is scheduled. */
  resumesAt: number | null
}

/**
 * The longest cancellation comment the package sends: the customer's own
 * words, kept with the subscription and read back with it.
 */
export const CANCELLATION_COMMENT_MAX = 500

/** Discounts and the subscription lifecycle — every write goes to the provider, but a plan change it cannot keep for later, which the backend keeps. */
export function createSubscriptions(
  { components, adapter, catalogIds, reads, cache, requireEntity, requireProviderAccess, requireLaunched, throttle, throttleCaller, recordEvent, requireCapability }: BillingContext,
  { isFreeProduct }: Pick<BillingFreePlan, 'isFreeProduct'>,
  catalogDiscounts: CatalogDiscounts,
) {
  // The pause_checkout kill switch: a plan switch charges like a purchase.
  const paused = pauseCheck(components.backend)
  /** Whether the backend keeps the plan changes that wait for the period's end (billing/pipeline/planned.ts), as the provider keeps none. */
  const backendPlans = !adapter.capabilities.scheduledChanges

  /** The provider's discounts, asked for `what`. */
  const discountApi = (what: string) => {
    requireProviderAccess(what)
    return adapter.client().discounts
  }

  const discounts: BillingDiscounts = {
    list: async (options = {}) => {
      const all = await adapterCall('discount listing', () => discountApi('discount listing').list())
      const query = options.query?.trim().toLowerCase()
      const found = query ? all.filter(discount => [discount.key, discount.code].some(text => text?.toLowerCase().includes(query))) : all
      const page = resolvePage(options)
      const limit = resolveLimit(options.limit)
      const maxPage = Math.max(1, Math.ceil(found.length / limit))
      return {
        items: found.slice((page - 1) * limit, page * limit).map(({ id, code, key }) => ({ id, code, key })),
        pagination: { totalCount: found.length, maxPage },
        ...(page < maxPage ? { nextCursor: String(page + 1) } : {}),
      }
    },
    remove: discountId => adapterCall('discount deletion', () => discountApi('discount deletion').remove(discountId)),
  }

  // --- Scheduled changes: what the synced subscriptions table does not carry ---

  /**
   * Keep the scheduled plan change and the resume date a lifecycle answer
   * carries, for {@link withChanges}, so they read back before the
   * provider's webhook lands. Never fails the call: the provider already
   * applied the change, and the next `subscription.*` webhook records the
   * same state, so a failed write is logged and dropped.
   */
  const recordApplied = async (ctx: RunWriteCtx, userId: string, { id, pendingChange, resumesAt, updatedAt }: UpdatedSubscription): Promise<void> => {
    try {
      await ctx.runMutation(cache.recordSubscriptionChange, { subscriptionId: id, userId, pendingChange, resumesAt, modifiedAt: updatedAt })
    }
    catch (error) {
      logBackend('warn', 'billing.subscription_change_unrecorded', 'A subscription change went through, but its scheduled plan change or resume date could not be kept; the next subscription webhook records it.', error)
    }
  }

  /**
   * Subscription rows with `pendingChange` and `resumesAt` joined on, in
   * epoch ms like the rows' own times, read by the rows' own ids. `null` for
   * a subscription nothing was recorded for, and for a record that is out of
   * date: older than the synced row (the subscription moved on since), or a
   * date that has already passed (the change applied, the pause ended).
   * Where the backend keeps the records the row holds the provider's own
   * plan change and resume date, as of the provider's time: a lifecycle
   * answer recorded since stands over them, else they do. A plan change the
   * backend keeps for the provider is the row's alone, and stands until it is
   * made, taken back or overtaken, past its date too (a renewal that is
   * late).
   */
  const withChanges = async <Row extends Pick<BillingSubscription, 'id' | 'updatedAt' | 'pendingChange' | 'resumesAt'>>(ctx: RunQueryCtx, rows: Row[]): Promise<Array<Row & SubscriptionChange>> => {
    if (rows.length === 0) return []
    const recorded = new Map((await ctx.runQuery(cache.subscriptionChanges, { subscriptionIds: rows.map(row => row.id) })).map(change => [change.subscriptionId, change]))
    const now = Date.now()
    return rows.map((row) => {
      const change = recorded.get(row.id)
      const current = change && change.modifiedAt >= row.updatedAt ? change : undefined
      const wanted = current ? current.pendingChange : row.pendingChange
      const resuming = current ? current.resumesAt : row.resumesAt
      const pending = backendPlans ? row.pendingChange : wanted && wanted.appliesAt > now ? wanted : null
      return {
        ...row,
        pendingChange: pending ? { productId: pending.productId, appliesAt: pending.appliesAt } : null,
        resumesAt: resuming != null && resuming > now ? resuming : null,
      }
    })
  }

  // --- Plan changes the backend keeps, where the provider keeps none ---

  /** The outbox runner's handle, which makes a kept change when it is due. */
  const runnerHandle = () => createFunctionHandle(makeFunctionReference<'action'>(RUN_BILLING_EFFECTS_FUNCTION)).catch(() => undefined)

  /**
   * Keep a plan change for the end of the period paid for. The subscription
   * is read from the provider first, as the records may be behind a change
   * made just now: one set to cancel, or on the plan already, is refused.
   */
  const planLater = async (ctx: RunWriteCtx, subscriptionId: string, productId: string): Promise<UpdatedSubscription> => {
    const read = await adapterCall('plan change', () => adapter.client().getSubscription(subscriptionId))
    if (read.status === 'ended') throw backendError('invalid_input', { field: 'subscriptionId' }, '[nuxt-backend] changePlan: this subscription has ended.')
    if (read.productId === productId) throw backendError('invalid_input', { field: 'plan', reason: 'current_plan' }, '[nuxt-backend] changePlan: the subscription is on this plan already.')
    if (read.cancelAtPeriodEnd) throw backendError('invalid_input', { field: 'subscriptionId', reason: 'cancel_scheduled' }, '[nuxt-backend] changePlan: this subscription is set to cancel at the end of its period, so no change can wait for it.')
    if (read.currentPeriodEnd === null) throw backendError('unavailable', { service: 'billing', reason: 'provider_refused' }, `[nuxt-backend] changePlan: ${adapter.name} names no end of the paid period yet. Try again shortly.`)
    // Kept, it would be refused at every try once it is due, and the old price charged again.
    if (await adapterCall('plan change', async () => adapter.client().discountHoldsPlan?.(subscriptionId))) throw discountHolds()
    const pendingChange = { productId, appliesAt: read.currentPeriodEnd }
    const runEffects = await runnerHandle()
    await ctx.runMutation(components.backend.pipeline.planChange, { provider: adapter.name, subscriptionId, fromProductId: read.productId, ...pendingChange, ...(runEffects ? { runEffects } : {}) })
    return updatedAs(read, { pendingChange, resumesAt: read.resumesAt })
  }

  /** Take back a plan change the backend keeps: the provider never heard of it, so nothing there can refuse. */
  const dropPlanned = async (ctx: RunWriteCtx, subscription: BillingSubscription): Promise<UpdatedSubscription> => {
    const runEffects = await runnerHandle()
    await ctx.runMutation(components.backend.pipeline.dropPlannedChange, { provider: adapter.name, subscriptionId: subscription.id, ...(runEffects ? { runEffects } : {}) })
    return updatedAs(subscription, { pendingChange: null, resumesAt: subscription.resumesAt })
  }

  /** Make a lifecycle change at the provider, or in the backend where it is one the backend keeps. The answer is the subscription as the change left it. */
  const applyChange = async (ctx: RunWriteCtx, userId: string, subscription: BillingSubscription, change: LifecycleChange, operation: string): Promise<UpdatedSubscription> => {
    if (backendPlans) {
      if (change.kind === 'plan' && change.atPeriodEnd && change.productId) return planLater(ctx, subscription.id, change.productId)
      if (change.kind === 'cancel_pending') return dropPlanned(ctx, subscription)
    }
    const updated = await applyLifecycleChange(adapter, subscription.id, change, operation, subscription.currentPeriodEnd)
    // A scheduled plan change or a resume date reads back before its webhook lands.
    await recordApplied(ctx, userId, updated)
    return updated
  }

  // --- Subscription lifecycle ---

  /** The subscription, unless a provider the app no longer bills with holds it. */
  const refuseFormer = (subscription: BillingSubscription): BillingSubscription => {
    if (subscription.provider === adapter.name) return subscription
    throw backendError('invalid_input', { field: 'subscriptionId', reason: 'former_provider' }, `[nuxt-backend] Subscription ${subscription.id} is at ${subscription.provider}, and this app bills with ${adapter.name} now: cancel or change it in ${subscription.provider}'s customer portal or dashboard.`)
  }

  /**
   * The subscription a lifecycle operation acts on, read from the component's
   * synced table. Never the upstream single-subscription read: that one is a
   * `.unique()` and throws the moment an entity holds two live subscriptions,
   * which is exactly the case `multipleSubscriptions` exists for. One at a
   * former provider is refused: the provider the app bills with does not
   * know its id, so it is changed where it was bought.
   */
  const resolveSubscription = async (
    ctx: RunQueryCtx,
    userId: string,
    subscriptionId?: string,
  ): Promise<BillingSubscription> => {
    const all = await reads.subscriptions(ctx, userId)
    if (subscriptionId) {
      const found = all.find(subscription => subscription.id === subscriptionId)
      if (!found) {
        throw backendError('forbidden', { reason: 'not_owner' }, `[nuxt-backend] Subscription ${subscriptionId} is not on this billing account.`)
      }
      return refuseFormer(found)
    }
    const running = all.filter(subscription =>
      subscription.endedAt == null && subscription.status !== 'ended')
    const own = running.filter(subscription => subscription.provider === adapter.name)
    // One whose first payment never went through is not meant while another runs.
    const started = own.filter(subscription => subscription.status !== 'incomplete')
    const live = started.length > 0 ? started : own
    if (live.length === 0) {
      if (running[0]) return refuseFormer(running[0])
      throw backendError('invalid_input', { field: 'subscriptionId' }, '[nuxt-backend] No subscription to change — this billing account has none running.')
    }
    if (live.length > 1) {
      throw backendError(
        'invalid_input',
        { field: 'subscriptionId' },
        '[nuxt-backend] This billing account has several running subscriptions — pass `subscriptionId` to say which one.',
      )
    }
    return live[0]!
  }

  /**
   * The free plan is no plan to change, cancel, pause or withdraw from: a
   * checkout upgrades it, and it comes back when a paid plan ends. No
   * message of its own: the `errors.invalid_input_free_plan` label says
   * it, in the app's words.
   */
  const refuseFreePlan = async (ctx: RunQueryCtx, operation: string, subscription: BillingSubscription): Promise<void> => {
    if (!await isFreeProduct(ctx, subscription.productId)) return
    throw backendError('invalid_input', { field: 'subscriptionId', reason: 'free_plan' }, `[nuxt-backend] ${operation}: this is the free plan — upgrade it through checkout; it returns by itself when a paid plan ends.`)
  }

  /**
   * One lifecycle change at the provider, behind the shared guards: entity
   * resolved for one of its billing managers in person (a signed-out caller
   * is `unauthenticated` before anything says billing is unconfigured; a
   * member and an impersonating administrator are
   * `forbidden`), token present, rate limit checked, subscription
   * addressed, and `refuse` given the subscription to say no before the
   * provider is asked. A `purchase` (a plan switch) is refused while checkout
   * is paused, right after the caller's check.
   */
  const changeSubscription = async (
    ctx: RunWriteCtx & { auth?: Auth },
    operation: string,
    options: SubscriptionTarget,
    change: LifecycleChange | ((subscription: BillingSubscription) => LifecycleChange),
    refuse?: (subscription: BillingSubscription) => void | Promise<void>,
    purchase = false,
  ): Promise<UpdatedSubscription> => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.change)
    if (purchase) await refusePaused(paused, ctx, 'checkout')
    // A switch to a paid plan is a sale: refused until billing is launched.
    if (purchase) requireLaunched(operation)
    else requireProviderAccess(operation)
    // A cancellation is a way out: spent per caller, so no one else in the entity can drain the bucket that refuses it.
    if (operation === 'cancellation') await throttleCaller(ctx, `${operation}s`)
    else await throttle(ctx, userId, `${operation}s`)
    const subscription = await resolveSubscription(ctx, userId, options.subscriptionId)
    await refuseFreePlan(ctx, operation, subscription)
    await refuse?.(subscription)
    const wanted = typeof change === 'function' ? change(subscription) : change
    const updated = await applyChange(ctx, userId, subscription, wanted, operation)
    // The billing manager who made it acted; the webhook that follows records the provider's side.
    const productId = wanted.kind === 'plan' ? wanted.productId : undefined
    await recordEvent(ctx, userId, { type: 'billing.plan_changed', targetId: subscription.id, data: { change: wanted.kind, ...(productId ? { productId } : {}) } })
    return updated
  }

  /** What the records' own reader lends: a subscription read from the provider again, and applied. */
  const hooks: { readAgain?: (ctx: RunWriteCtx, subscriptionId: string) => Promise<void> } = {}

  /**
   * Refuse a switch the page described as a trial's (nothing charged until
   * it ends, or the first period now) once the provider says that the trial
   * is over: made then, it would charge what nobody was told. Nothing is
   * asked of the provider, and the record is read again, so the page says
   * what the switch does now.
   */
  const requireTrial = async (ctx: RunWriteCtx, subscriptionId: string): Promise<void> => {
    const read = await adapterCall('plan change', () => adapter.client().getSubscription(subscriptionId))
    if (read.status === 'trialing' && (read.trialEnd === null || read.trialEnd > Date.now())) return
    await hooks.readAgain?.(ctx, subscriptionId).catch(error => logBackend('warn', 'billing.provider_failed', 'A trial that ended could not be read again; the next subscription webhook records it.', error))
    throw backendError('invalid_input', { field: 'subscriptionId', reason: 'trial_ended' }, '[nuxt-backend] changePlan: the trial ended before this switch, so nothing was asked of the provider. Show what the switch costs now, then ask again.')
  }

  const inTrial = (subscription: BillingSubscription): boolean => subscription.status === 'trialing' || (subscription.trialEnd ?? 0) > Date.now()

  /** Whether a change of the subscription to a product waits for the end of the period paid for ({@link planChangeRule}). */
  const waitsForPeriod = async (ctx: RunQueryCtx, subscription: BillingSubscription, to: Pick<ProductView, 'interval' | 'prices'>): Promise<boolean> => {
    const current = await reads.product(ctx, subscription.productId)
    const own = to.prices.find(price => price.currency === subscription.currency?.toLowerCase())
    // Billed in a currency the catalog doesn't price (Dodo converts it): the catalog's own prices compare.
    const price = own ?? to.prices[0]
    const from = own && subscription.amount != null ? subscription : current?.prices.find(entry => entry.currency === price?.currency)
    return planChangeRule({ interval: current?.interval, amount: from?.amount, currency: from?.currency }, { interval: to.interval, amount: price?.amount, currency: price?.currency }, { trial: inTrial(subscription) }) !== null
  }

  /**
   * The subscription a billing manager's lifecycle call is about, before
   * anything is asked of the provider: the caller checked in person, the
   * subscription addressed, and the free plan refused, as
   * {@link changeSubscription} does. The cancel flow reads it to decide
   * on an offer, and the withdrawal to check its period.
   */
  const subscriptionToChange = async (ctx: RunWriteCtx & { auth?: Auth }, operation: string, options: SubscriptionTarget): Promise<{ userId: string, subscription: BillingSubscription }> => {
    const { id: userId } = await requireEntity(ctx, BILLING_ACCESS.change)
    requireProviderAccess(operation)
    const subscription = await resolveSubscription(ctx, userId, options.subscriptionId)
    await refuseFreePlan(ctx, operation, subscription)
    return { userId, subscription }
  }

  const changePlan: BillingDomain['changePlan'] = (ctx, { plan, interval, atPeriodEnd: later, subscriptionId }) => {
    let productId: string | undefined
    let atPeriodEnd = later === true
    let trial: 'keep' | 'end' | undefined
    return changeSubscription(ctx, 'plan change', { subscriptionId }, () => ({ kind: 'plan', productId, atPeriodEnd, trial }), async (subscription) => {
      productId = productOfItem(catalogIds, { plan, interval })
      if (productId === subscription.productId) {
        throw backendError('invalid_input', { field: 'plan', reason: 'current_plan' }, `[nuxt-backend] changePlan: the subscription is on \`${plan}\` already.`)
      }
      if (!adapter.capabilities.trialChanges && inTrial(subscription)) {
        throw backendError('invalid_input', { field: 'subscriptionId', reason: 'trial_running' }, `[nuxt-backend] changePlan: ${adapter.name} changes no plan while its trial runs.`)
      }
      await requireUnheld(ctx, subscription.entityId, productId, 'changePlan')
      // A product the products table has loaded: a provider product that was never synced has no interval to compare.
      const target = await reads.product(ctx, productId)
      if (!target?.interval) {
        throw backendError('invalid_input', { field: 'plan' }, '[nuxt-backend] changePlan: `plan` is no recurring plan that `npx nuxt-backend billing sync` has loaded yet.')
      }
      // A cheaper price, a monthly one after a yearly one, or no telling: at the paid period's end, asked for or not.
      atPeriodEnd ||= await waitsForPeriod(ctx, subscription, target)
      // A trial carries over to a plan whose own would still run; else the change ends it.
      if (!atPeriodEnd && inTrial(subscription)) {
        await requireTrial(ctx, subscription.id)
        trial = trialRunsAt(target.trial, subscription.createdAt, Date.now()) ? 'keep' : 'end'
      }
    }, true)
  }

  /** Refuse to go on with, or move to, a plan the entity holds for good: it would pay for what it owns. */
  const requireUnheld = async (ctx: RunQueryCtx, entityId: string, productId: string, operation: string): Promise<void> => {
    const plan = planOfProduct(catalogIds, productId)?.plan
    if (plan !== undefined) await requireUnheldPlan(ctx, { components, adapter, catalogIds }, entityId, plan, operation)
  }

  const cancelSubscription: BillingDomain['cancelSubscription'] = (ctx, options = {}) => {
    const comment = options.comment?.trim() || undefined
    const atPeriodEnd = options.atPeriodEnd !== false
    return changeSubscription(
      ctx,
      'cancellation',
      options,
      { kind: 'cancel', atPeriodEnd, reason: options.reason, comment },
      (subscription) => {
        if (comment && comment.length > CANCELLATION_COMMENT_MAX) {
          throw backendError('invalid_input', { field: 'comment' }, `[nuxt-backend] cancelSubscription: the comment is longer than ${CANCELLATION_COMMENT_MAX} characters.`)
        }
        // The provider takes one cancellation per period and refuses a second
        // (its reason went with the first): say so before it is asked, rather
        // than as a provider failure worth retrying.
        if (atPeriodEnd && subscription.cancelAtPeriodEnd) {
          throw backendError('invalid_input', { field: 'subscriptionId', reason: 'cancel_scheduled' }, '[nuxt-backend] cancelSubscription: this subscription is already set to cancel at the end of its period.')
        }
      },
    )
  }

  // A provider refuses to undo a cancellation that is not scheduled, and so
  // does this, before it is asked. Nor is a plan held for good taken up again.
  const uncancelSubscription: BillingDomain['uncancelSubscription'] = (ctx, options = {}) =>
    changeSubscription(ctx, 'uncancellation', options, { kind: 'uncancel' }, (subscription) => {
      if (!subscription.cancelAtPeriodEnd) {
        throw backendError('invalid_input', { field: 'subscriptionId', reason: 'no_cancel_scheduled' }, '[nuxt-backend] uncancelSubscription: this subscription is not set to cancel.')
      }
      return requireUnheld(ctx, subscription.entityId, subscription.productId, 'uncancelSubscription')
    })

  // A provider refuses to take back a plan change that is not scheduled: say
  // so before it is asked, from the change this package keeps for the row.
  const cancelPendingChange: BillingDomain['cancelPendingChange'] = (ctx, options = {}) =>
    changeSubscription(ctx, 'plan change cancellation', options, { kind: 'cancel_pending' }, async (subscription) => {
      const [current] = await withChanges(ctx, [subscription])
      if (!current?.pendingChange) {
        throw backendError('invalid_input', { field: 'subscriptionId', reason: 'no_change_scheduled' }, '[nuxt-backend] cancelPendingChange: no plan change is scheduled on this subscription.')
      }
    })

  const pauseSubscription: BillingDomain['pauseSubscription'] = async (ctx, options = {}) => {
    // Before anything is read: a pause the provider cannot make, or one until a date where it pauses only until resumed.
    requireCapability('pause', 'pause a subscription')
    if (options.resumesAt !== undefined) requireCapability('pause', 'pause a subscription until a date', ['until-date'])
    return changeSubscription(ctx, 'pause', options, { kind: 'pause', resumesAt: options.resumesAt?.getTime() ?? null })
  }

  /**
   * End an entity's subscription with its period, for a cancellation that
   * came without a sign-in (`cancellation.ts`): nobody's caller rights are
   * checked. The provider is asked first, so one already set to end, or a
   * run whose answer was lost, asks nothing twice. When it ends; `null`
   * for one that has ended.
   */
  const endWithPeriod = async (ctx: RunWriteCtx, entityId: string, subscription: BillingSubscription): Promise<{ endsAt: number | null } | null> => {
    requireProviderAccess('cancellation')
    const read = await adapterCall('cancellation', () => adapter.client().getSubscription(subscription.id))
    if (read.status === 'ended') return null
    if (read.cancelAtPeriodEnd) return { endsAt: read.currentPeriodEnd }
    const { endsAt, currentPeriodEnd } = await applyChange(ctx, entityId, subscription, { kind: 'cancel', atPeriodEnd: true }, 'cancellation')
    return { endsAt: endsAt ?? currentPeriodEnd }
  }

  const resumeSubscription: BillingDomain['resumeSubscription'] = (ctx, options = {}) =>
    changeSubscription(ctx, 'resume', options, ({ status }) => ({ kind: 'resume', scheduled: status !== 'paused' }))

  /**
   * Put a catalog discount on an entity's subscription, from server code
   * that decided the entity qualifies: nobody's caller rights are checked.
   * The provider takes it off from the next payment, in place of any
   * discount the subscription had; `null` removes it. The provider checks
   * its dates, its total cap and the subscription's product, but not its
   * per-customer limit: that guard is the caller's.
   */
  const applyDiscount: BillingDomain['applyDiscount'] = async (ctx, { entityId, discount, subscriptionId }) => {
    requireProviderAccess('discount change')
    const found = discount === null ? null : catalogDiscounts.discountOf(discount)
    if (discount !== null && !found) {
      throw backendError('invalid_input', { field: 'discount' }, '[nuxt-backend] applyDiscount: `discount` names no discount of the catalog — declare it in billing.catalog.ts and run `npx nuxt-backend billing sync`.')
    }
    const subscription = await resolveSubscription(ctx, entityId, subscriptionId)
    if (await isFreeProduct(ctx, subscription.productId)) {
      throw backendError('invalid_input', { field: 'subscriptionId', reason: 'free_plan' }, '[nuxt-backend] applyDiscount: this is the free plan, which nobody pays for.')
    }
    if (found && !found.productIds.includes(subscription.productId)) {
      throw backendError('invalid_input', { field: 'discount' }, `[nuxt-backend] applyDiscount: discount '${found.key}' does not apply to this subscription's plan.`)
    }
    return applyChange(ctx, entityId, subscription, { kind: 'discount', discountId: found?.id ?? null }, 'discount change')
  }

  return { hooks, discounts, applyDiscount, withChanges, waitsForPeriod, subscriptionToChange, resolveSubscription, changePlan, cancelSubscription, uncancelSubscription, cancelPendingChange, pauseSubscription, resumeSubscription, endWithPeriod }
}

export type BillingSubscriptions = ReturnType<typeof createSubscriptions>
