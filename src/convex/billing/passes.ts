import type { FunctionReference } from 'convex/server'
import { addMonths, trialPassDays } from './catalog.js'
import { BILLING_MANAGER_ROLES } from '../core/constants.js'
import { resolveBackendPaths } from '../core/paths.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import { hasAnyRole } from '../core/policy.js'
import { sha256Hex } from '../core/tokens.js'
import { passProductOf } from './catalog-keys.js'
import type { BillingContext } from './context.js'
import { notRecipient } from './gift-access.js'
import { holdsForGood } from './owned.js'
import { readEnv } from '../core/delivery.js'
import type { BillingCustomers } from './customers.js'
import type { BillingFreePlan, QueueCtx } from './free-plan.js'
import { isHeld } from './reads.js'
import { trialAddress } from './welcome.js'
import type { Gift } from './types/records.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'

// Plan passes: a plan held for a time with no card and no renewal (a plan
// gift, a referral's free months, the reverse trial), on every provider.
// The pass is the backend's own record, held by no subscription: while it
// runs, the entity's plan is the pass's (its features and quotas), and the
// credit cycle grants the plan's monthly credits from the pass's start. A
// paid plan the entity checks out meanwhile ends it as kept. The gift sweep
// tells the entity's billing managers a week before it ends (three days for
// a reverse trial), and ends it on the day: what is left of its credits
// lapses, and the entity is back on the free plan.

const DAY_MS = 24 * 60 * 60 * 1000

/** How often a reward's months are looked at again while their holder owns the plan for good. */
const OWNED_RECHECK_MS = 30 * DAY_MS

// Months count as the provider counts a monthly period (catalog.ts, shared with the plan section's pause).
export { addMonths }

/** How long a plan pass's claim holds its gift: the few writes of one claim, with room to spare. */
const CLAIM_HOLD_MS = 60 * 1000

/** The statuses a subscription holds its plan in. */

/** A referral reward of free months, as the steps below take it. */
export interface RewardInput { rewardId: string, userId: string, entityId: string, months: number }

/** One billing manager a notice goes to. */
export interface Manager { userId: string, email: string }

/** The pass an entity holds now, as the component answers it. */
export interface ActivePass { id: string, plan: string, months?: number, startedAt: number, endsAt: number, trial?: true, rewardId?: string }

/**
 * The pass an entity holds now, with its plan's product: `null` with none,
 * or one past its end date. A pass whose plan the catalog has no product
 * for (a plan renamed, or not synced) is still held, with `productId`
 * `null`: it is never ended or lapsed for that. It reads as the free plan
 * and grants no credits until the product is back; the cycle logs
 * `billing.pass_product_missing`, and `doctor` names the plan.
 */
export async function heldPass(ctx: RunQueryCtx, { components, catalogIds }: Pick<BillingContext, 'components' | 'catalogIds'>, entityId: string): Promise<(ActivePass & { productId: string | null }) | null> {
  const pass = await ctx.runQuery(components.backend.gifts.activePass, { entityId })
  return pass ? { ...pass, productId: passProductOf(catalogIds, pass.plan) ?? null } : null
}

/** The pass logic of one billing instance. */
export function createPasses(
  context: BillingContext,
  { profileOf }: Pick<BillingCustomers, 'profileOf'>,
  freePlan: Pick<BillingFreePlan, 'start' | 'queue' | 'isFreeProduct'>,
  /** Keep the handle the gift sweep wakes the app by: every pass that starts needs the sweep to tell its end and end it. */
  registerSweep: (ctx: RunWriteCtx) => Promise<void>,
) {
  const { components, config, billTo, adapter, catalogIds, reads, recordEvent } = context
  const settingsPath = resolveBackendPaths(config.paths, 'defineBackend').settings
  const gifts = components.backend.gifts
  const ledger = components.backend.ledger

  /** The plan whose trial is a reverse trial, with its length in days, if the catalog has one. */
  const trialPlan = Object.entries(adapter.catalog.plans ?? {}).flatMap(([key, plan]) => {
    const days = plan.retired ? undefined : trialPassDays(plan.trial)
    return days === undefined ? [] : [[key, days] as const]
  })[0]

  /** A plan's name as the app sells it, for a notice. */
  const planName = async (ctx: RunQueryCtx, plan: string): Promise<string> => {
    const productId = passProductOf(catalogIds, plan)
    const product = productId ? await reads.product(ctx, productId) : null
    return product?.name ?? plan
  }

  /** The entity's live paid subscription, if it holds one: a pass goes to an entity on the free plan. */
  const paidSubscription = async (ctx: RunQueryCtx, entityId: string) => {
    for (const subscription of await reads.ownSubscriptions(ctx, entityId)) {
      if (isHeld(subscription) && !await freePlan.isFreeProduct(ctx, subscription.productId)) return subscription
    }
    return null
  }

  /**
   * The entity's plan and credits written again for a pass that started or
   * ended: the credit cycle, which grants the pass's month or the free
   * plan's. One that fails is queued to run again, never failing the step
   * that recorded the pass.
   */
  const restart = async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    try {
      await freePlan.start(ctx, entityId)
    }
    catch (error) {
      logBackend('warn', 'billing.pass_cycle_failed', 'A plan pass started or ended, and the plan and credits it changes could not be written at once: they are queued to run again.', error)
      await freePlan.queue(ctx as QueueCtx, entityId)
    }
  }

  /** Why a pass claim could not hold its gift: it was refunded or addressed to someone else, or another claim, a cancellation or a dispute holds it, or it was claimed. */
  const holdRefusal = async (ctx: RunQueryCtx, giftId: string, email: string): Promise<Error> => {
    const gift = await ctx.runQuery(gifts.get, { giftId })
    if (gift?.recipientEmail !== email) return notRecipient()
    if (gift.status === 'refunded') {
      return backendError('forbidden', { reason: 'gift_refunded' }, '[nuxt-backend] claimGift: this gift was refunded, so it can\'t be received.')
    }
    return backendError('forbidden', { reason: 'gift_claimed' }, '[nuxt-backend] claimGift: this gift was claimed, or is being claimed or cancelled right now, or its payment is disputed.')
  }

  /**
   * Claim a plan pass into an entity the recipient manages. Only an entity
   * on the free plan takes it, and only one without a pass running, or the
   * plan held for good: `forbidden`, reason `already_subscribed`. The gift is held for this
   * claim first, so a second claim, the purchaser's cancellation or a refund
   * can't land half way: they wait, or are refused (`gift_claimed`). The pass
   * lasts `months` from now; its first month of the plan's credits is
   * granted at once, and each later one on the day it begins.
   */
  const claimPass = async (ctx: RunWriteCtx, gift: Gift, recipient: { userId: string, email: string }, entityId: string): Promise<void> => {
    if (!gift.plan || !gift.months || !context.freePlan || !passProductOf(catalogIds, gift.plan)) {
      throw backendError('not_ready', { reason: 'no_catalog' }, '[nuxt-backend] claimGift: this plan pass cannot be applied — the catalog has no product for its plan, or no free plan for it to return to.')
    }
    const taken = backendError('forbidden', { reason: 'already_subscribed' }, '[nuxt-backend] claimGift: this billing account already holds a plan. A pass goes to a workspace on the free plan — claim it into another, or later.')
    if (await ctx.runQuery(gifts.activePass, { entityId }) || await paidSubscription(ctx, entityId) || await holdsForGood(ctx, context, entityId, gift.plan)) throw taken
    const hold = { giftId: gift.id, userId: recipient.userId, entityId, until: Date.now() + CLAIM_HOLD_MS }
    const held = await ctx.runMutation(gifts.reservePass, { ...hold, email: recipient.email, provider: context.adapter.name })
    if (held === 'taken') throw taken
    if (held !== 'reserved') throw await holdRefusal(ctx, gift.id, recipient.email)
    // One reading of the clock for both ends: the pass lasts exactly its months.
    const startedAt = Date.now()
    const endsAt = addMonths(startedAt, gift.months)
    if (!await ctx.runMutation(gifts.startPass, { giftId: gift.id, userId: recipient.userId, entityId, until: hold.until, startedAt, endsAt })) {
      // This claim's own hold only: one that lapsed meanwhile may be another claim's now.
      await ctx.runMutation(gifts.releasePass, hold)
      throw backendError('forbidden', { reason: 'gift_claimed' }, '[nuxt-backend] claimGift: this gift was claimed, or is being claimed right now.')
    }
    await registerSweep(ctx)
    await recordEvent(ctx, entityId, { type: 'gift.pass_started', actor: { userId: recipient.userId }, targetId: gift.id, data: { plan: gift.plan, months: gift.months, endsAt } })
    await restart(ctx, entityId)
  }

  /** The people who manage an entity's billing, with the address each is written to. */
  const managersOf = async (ctx: RunQueryCtx, entityId: string): Promise<Manager[]> => {
    const findOne = components.backend.adapter.findOne as FunctionReference<'query', 'internal'>
    const userEmail = async (userId: string): Promise<Manager | null> => {
      const user = await ctx.runQuery(findOne, { model: 'user', where: [{ field: '_id', value: userId }] }) as { email?: string, banned?: boolean } | null
      return user?.email && !user.banned ? { userId, email: user.email.toLowerCase() } : null
    }
    if (billTo === 'user') return [await userEmail(entityId)].filter((manager): manager is Manager => manager !== null)
    const findMany = components.backend.adapter.findMany as FunctionReference<'query', 'internal'>
    const page = await ctx.runQuery(findMany, { model: 'member', where: [{ field: 'organizationId', value: entityId }], paginationOpts: { cursor: null, numItems: 100 } }) as { page: Array<{ userId: string, role: string }> }
    const found = await Promise.all(page.page.filter(member => hasAnyRole(member.role, BILLING_MANAGER_ROLES)).map(member => userEmail(member.userId)))
    return found.filter((manager): manager is Manager => manager !== null)
  }

  /**
   * Tell the entity's billing managers a pass ends in a week, in the app and
   * by email, with the one offer: keep the plan. The email is the package's:
   * no provider tells a workspace its gifted plan is ending.
   */
  const noticeEnding = async (ctx: RunWriteCtx, gift: Gift): Promise<void> => {
    const entityId = gift.claimedEntityId
    if (!entityId || !gift.plan || gift.passEndsAt === undefined) return
    const site = readEnv('SITE_URL')
    const plan = await planName(ctx, gift.plan)
    const profile = await profileOf(ctx, entityId)
    for (const manager of await managersOf(ctx, entityId)) {
      if (!site) break
      await config.email.sendTemplate(ctx, 'giftPassEnding', {
        email: manager.email,
        plan,
        ...(gift.reverseTrial ? { trial: true } : {}),
        ...(profile?.name ? { workspace: profile.name } : {}),
        endsAt: gift.passEndsAt,
        keepUrl: `${site}${settingsPath}`,
      }, { senderId: manager.userId, idempotencyKey: `nuxt-backend:gift-pass-ending:${gift.id}:${manager.userId}` })
    }
    await recordEvent(ctx, entityId, { type: 'gift.pass_ending', actor: null, targetId: gift.id, data: { plan: gift.plan, endsAt: gift.passEndsAt } })
    await ctx.runMutation(gifts.notePass, { giftId: gift.id, step: 'noticed' })
  }

  /**
   * A pass that is over: the entity returned to the free plan, or kept the
   * plan by paying for it. Once: what is left of its months' credits
   * lapses, and the entity's plan and credits are written again.
   */
  const finish = async (ctx: RunWriteCtx, gift: { id: string, plan?: string, claimedEntityId?: string }, outcome: 'returned' | 'kept'): Promise<void> => {
    const entityId = gift.claimedEntityId
    if (!await ctx.runMutation(gifts.notePass, { giftId: gift.id, step: 'ended' }) || !entityId) return
    await ctx.runMutation(ledger.lapsePass, { entityId, giftId: gift.id })
    if (gift.plan) await recordEvent(ctx, entityId, { type: 'gift.pass_ended', actor: null, targetId: gift.id, data: { plan: gift.plan, outcome } })
    await restart(ctx, entityId)
  }

  /** The sweep's `end_pass`: a pass whose end date came is over, the entity back on the free plan. */
  const follow = async (ctx: RunWriteCtx, gift: Gift): Promise<void> => {
    if (gift.passEndedAt !== undefined || gift.passEndsAt === undefined || gift.passEndsAt > Date.now()) return
    await finish(ctx, gift, 'returned')
  }

  /**
   * A paid subscription started or came back for the entity: a pass it
   * holds is over, the plan kept. Only once the subscription is active and
   * paid: a trial ends no pass, which keeps its months while the trial
   * runs, and is over once the trial converts. The subscription grants the
   * plan from here, and what is left of the pass's months lapses.
   */
  const paidPlanStarted = async (ctx: RunWriteCtx, entityId: string, subscription: { id: string | null, productId: string }): Promise<void> => {
    if (await freePlan.isFreeProduct(ctx, subscription.productId)) return
    const held = subscription.id === null ? undefined : (await reads.subscriptions(ctx, entityId)).find(row => row.id === subscription.id)
    if (held?.status !== 'active') return
    const pass = await ctx.runQuery(gifts.activePass, { entityId })
    if (pass) await finish(ctx, { id: pass.id, plan: pass.plan, claimedEntityId: entityId }, 'kept')
  }

  /** The entity bought a plan for good: a pass of a plan it `covers` is over, the plan kept. */
  const planOwned = async (ctx: RunWriteCtx, entityId: string, covers: (plan: string) => boolean): Promise<void> => {
    const pass = await ctx.runQuery(gifts.activePass, { entityId })
    if (pass && covers(pass.plan)) await finish(ctx, { id: pass.id, plan: pass.plan, claimedEntityId: entityId }, 'kept')
  }

  /**
   * A new entity's free plan just started: with a reverse trial in the
   * catalog, it holds the plan for the trial's length, once per address
   * (its hash, plus tags and dots taken out). Never fails the free plan:
   * a start that can't record is logged.
   */
  const startReverseTrial = async (ctx: RunWriteCtx, entityId: string, owner: { userId: string, email: string }): Promise<void> => {
    if (!trialPlan || !context.freePlan || !owner.email) return
    const [plan, days] = trialPlan
    const productId = passProductOf(catalogIds, plan)
    if (!productId) return
    try {
      const address = await sha256Hex(trialAddress(owner.email))
      if (await ctx.runQuery(gifts.trialPassTaken, { address })) return
      const endsAt = Date.now() + days * DAY_MS
      if (!await ctx.runMutation(gifts.startTrialPass, { address, userId: owner.userId, entityId, plan, productId, endsAt })) return
      await registerSweep(ctx)
      await recordEvent(ctx, entityId, { type: 'billing.trial_pass_started', actor: { userId: owner.userId }, targetId: entityId, data: { plan, endsAt } })
    }
    catch (error) {
      logBackend('error', 'billing.reverse_trial_failed', 'A new workspace stayed on the free plan: its reverse trial could not start.', error)
    }
  }

  /** What a reward's months wait for: the pass the entity holds (none, when it is this reward's own), or the end of its paid period; `null` when they start now. */
  const rewardWait = async (ctx: RunWriteCtx, entityId: string, rewardId: string): Promise<'pass' | { waitUntil: number } | null> => {
    const active = await ctx.runQuery(gifts.activePass, { entityId })
    if (active) return active.rewardId === rewardId ? 'pass' : { waitUntil: active.endsAt }
    const paid = await paidSubscription(ctx, entityId)
    if (!paid) return null
    const periodEnd = paid.currentPeriodEnd
    return { waitUntil: periodEnd !== null && periodEnd > Date.now() ? periodEnd : Date.now() + DAY_MS }
  }

  /** The plan a reward's months hold, and its product: the one the program names, else the catalog's one giftable plan. */
  const rewardPlan = (named: string | undefined): { plan: string, productId: string } => {
    const gifted = Object.entries(adapter.catalog.plans ?? {}).filter(([, plan]) => plan.gift && !plan.retired).map(([key]) => key)
    const plan = named ?? (gifted.length === 1 ? gifted[0] : undefined)
    const productId = plan ? passProductOf(catalogIds, plan) : undefined
    if (!plan || !productId || !context.freePlan) {
      throw backendError('not_ready', { reason: 'no_catalog' }, '[nuxt-backend] referral reward: free months need a plan of the catalog to hold (name it with `rewards.referrer.plan`, or offer one plan with `gift: { months }`) and a free plan to return to, then `npx nuxt-backend billing sync`.')
    }
    return { plan, productId }
  }

  /**
   * Free months for a referrer, as a pass of a plan: the plan the reward
   * names, else the one plan the catalog offers as a gift. Answers `pass`
   * (also for this reward's own pass, from a run that stopped before it was
   * noted), or when to try again: a referrer on a paid plan gets the months
   * once it is back on the free plan, one holding another pass once
   * that pass ends, and one who owns the plan for good only should that
   * purchase be refunded. The months are never stacked on a plan, nor lost.
   */
  const rewardMonths = async (ctx: RunWriteCtx, input: RewardInput & { plan?: string }): Promise<'pass' | { waitUntil: number }> => {
    const { rewardId, userId, entityId, months } = input
    const waiting = await rewardWait(ctx, entityId, rewardId)
    if (waiting) return waiting
    const { plan, productId } = rewardPlan(input.plan)
    if (await holdsForGood(ctx, context, entityId, plan)) return { waitUntil: Date.now() + OWNED_RECHECK_MS }
    const endsAt = addMonths(Date.now(), months)
    if (await ctx.runMutation(gifts.startRewardPass, { rewardId, userId, entityId, plan, months, productId, endsAt })) {
      await registerSweep(ctx)
      await restart(ctx, entityId)
      return 'pass'
    }
    // Another run recorded this reward, or the entity took a pass meanwhile: the months wait for its end.
    const now = await ctx.runQuery(gifts.activePass, { entityId })
    return now?.rewardId === rewardId ? 'pass' : { waitUntil: now?.endsAt ?? Date.now() + DAY_MS }
  }

  return { claimPass, follow, noticeEnding, paidPlanStarted, planOwned, planName, managersOf, startReverseTrial, rewardMonths }
}

/** The passes of one billing instance. */
export type BillingPasses = ReturnType<typeof createPasses>
