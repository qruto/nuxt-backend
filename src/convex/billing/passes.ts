import type { FunctionReference } from 'convex/server'
import { notOffered } from './adapter.js'
import { addMonths } from './catalog.js'
import { BILLING_MANAGER_ROLES } from '../core/constants.js'
import { resolveBackendPaths } from '../core/paths.js'
import { hasAnyRole } from '../core/policy.js'
import type { BillingContext } from './context.js'
import { readEnv } from '../core/delivery.js'
import type { BillingCustomers } from './customers.js'
import type { GiftRecord } from './types/records.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'

// Plan passes: a plan held for a time with no card and no renewal (a plan
// gift, a referral's free months, the reverse trial). A pass the records
// hold runs until its end date: the gift sweep tells the workspace's
// billing managers a week before, and ends it on the day.

// Months count as the provider counts a monthly period (catalog.ts, shared with the plan section's pause).
export { addMonths }

/**
 * From when a pass's return to the free plan may be booked: once its last
 * monthly cycle from `startedAt` began (an hour in, so the provider has
 * turned the cycle over), or at once when its first cycle is its last. A
 * return booked a cycle earlier would end the pass a cycle early, since the
 * provider applies it at the end of the period it is booked in.
 */
export function returnFrom(startedAt: number, endsAt: number): number {
  let cycles = 0
  while (addMonths(startedAt, cycles + 1) < endsAt) cycles++
  return cycles === 0 ? startedAt : addMonths(startedAt, cycles) + 60 * 60 * 1000
}

/** A referral reward of free months, as the steps below take it. */
export interface RewardInput { rewardId: string, userId: string, entityId: string, months: number }

/** One billing manager a notice goes to. */
export interface Manager { userId: string, email: string }

/** The pass logic of one `setupBilling` call. */
export function createPasses(
  { components, config, billTo, adapter, catalogIds, reads, recordEvent }: BillingContext,
  { profileOf }: Pick<BillingCustomers, 'profileOf'>,
) {
  const settingsPath = resolveBackendPaths(config.paths, 'setupBilling').settings
  const gifts = components.backend.gifts

  /** The plan a pass product belongs to, by its catalog key. */
  const planOfPass = (productId: string): string | undefined =>
    Object.entries(catalogIds?.passes ?? {}).find(([, entry]) => entry.pass === productId)?.[0]

  /** A plan's name as the app sells it, for a notice. */
  const planName = async (ctx: RunQueryCtx, plan: string): Promise<string> => {
    const productId = catalogIds?.plans?.[plan]?.month ?? Object.values(catalogIds?.plans?.[plan] ?? {})[0]
    const product = productId ? await reads.product(ctx, productId) : null
    return product?.name ?? plan
  }

  /** A plan pass claimed from a gift: not offered by the provider's billing yet. */
  const claimPass = async (): Promise<void> => {
    throw notOffered(adapter.name, 'a plan as a gift')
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
  const noticeEnding = async (ctx: RunWriteCtx, gift: GiftRecord): Promise<void> => {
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

  /** A pass that is over: the entity returned to the free plan, or kept the plan by paying for it. */
  const finish = async (ctx: RunWriteCtx, gift: GiftRecord, outcome: 'returned' | 'kept'): Promise<void> => {
    const taken = await ctx.runMutation(gifts.notePass, { giftId: gift.id, step: 'ended' })
    if (taken && gift.claimedEntityId && gift.plan) {
      await recordEvent(ctx, gift.claimedEntityId, { type: 'gift.pass_ended', actor: null, targetId: gift.id, data: { plan: gift.plan, outcome } })
    }
  }

  /**
   * Follow a pass for one sweep step: its return is the records' own, so
   * `schedule_return` only notes it, and `end_pass` ends the pass on its
   * end date.
   */
  const follow = async (ctx: RunWriteCtx, gift: GiftRecord, step: 'schedule_return' | 'end_pass'): Promise<void> => {
    if (gift.passEndedAt !== undefined) return
    if (step === 'schedule_return') {
      await ctx.runMutation(gifts.notePass, { giftId: gift.id, step: 'return_scheduled' })
      return
    }
    await finish(ctx, gift, 'returned')
  }

  /** Free months for a referrer: not offered by the provider's billing yet. */
  const rewardMonths = async (_ctx: RunWriteCtx, _input: RewardInput & { email: string, plan?: string, target?: number, remember: (endsAt: number) => Promise<void> }): Promise<'extended' | 'pass' | { waitUntil: number }> => {
    throw notOffered(adapter.name, 'free months of a plan as a reward')
  }

  return { claimPass, follow, noticeEnding, planOfPass, planName, managersOf, rewardMonths }
}

/** The passes of one `setupBilling` call. */
export type BillingPasses = ReturnType<typeof createPasses>
