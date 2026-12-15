import type { Auth } from 'convex/server'
import { grantedQuotas, isSeatLikeQuota, quotaLimit } from './catalog.js'
import { backendError } from '../core/errors.js'
import type { BillingContext } from './context.js'
import { liveGrants } from './features.js'
import type { BillingPricing } from './pricing.js'
import type { RunQueryCtx } from './types/base.js'
import type { FeatureCheckOptions } from './types/options.js'
import type { QuotaUsage } from './types/records.js'
import type { BillingDomain } from './types/surface.js'

/** A granted benefit as a quota read takes it: its metadata, live where the cache has a snapshot. */
type QuotaBenefit = { metadata?: Readonly<Record<string, unknown>> | null }

/** A record's own entry, never one its prototype lends (`constructor`, `toString`): a key a caller may have sent. */
const ownEntry = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined

/**
 * A quota's name as a gate takes it: a string that is not about people,
 * else a mistake in the app's code. An empty one is no quota at all.
 */
function checkedQuota(quota: unknown, what: string): string {
  if (typeof quota !== 'string') {
    throw new TypeError(`[nuxt-backend] ${what}: the quota is its catalog key, a string, not ${JSON.stringify(quota) ?? String(quota)}.`)
  }
  if (isSeatLikeQuota(quota)) {
    throw new TypeError(`[nuxt-backend] ${what}: '${quota}' counts people, and a plan here is never priced per seat. Count what people make (projects, sites, boards) instead.`)
  }
  return quota
}

/** How many a claim or a release counts: a whole number above zero, which a caller may have sent. */
function checkedAmount(amount: unknown, what: string): number {
  if (typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0) return amount
  throw backendError('invalid_input', { field: 'amount' }, `[nuxt-backend] ${what}: the amount is a whole number above zero, not ${JSON.stringify(amount) ?? String(amount)}.`)
}

/**
 * Plan quotas on the server: what the billing entity's plan allows of each,
 * read from the entitlement cache the billing webhooks keep fresh (never a
 * live provider read), and how many it holds, counted in the backend
 * component (components/backend/quotas.ts) by the mutation that makes or
 * removes the thing. The limit is the most any grant allows, so a plan and
 * an add-on never add up, and a quota no grant names allows none: a gate
 * fails closed.
 *
 * A quota counts claims, not the rows of one table the package knows, so
 * one table serves every quota of every app, keyed by entity and quota. A
 * check and a claim are one component mutation in the caller's
 * transaction, so two claims at once conflict and one retries against the
 * count the other left, and a limit is never overshot.
 *
 * A thing another module counts (the files storage keeps, by the quota key
 * it registered) is added to the claims, so a quota shows one number
 * whoever counts it.
 */
export function createQuotas(
  { components, cache, catalogIds, billTo, requireEntity, allowedEntity }: BillingContext,
  { readPricing }: Pick<BillingPricing, 'readPricing'>,
) {
  const counts = components.backend.quotas
  const holder = billTo === 'workspace' ? 'workspace' : 'account'

  /** What the entity holds of each quota: its own claims, and what storage keeps under a key. */
  const holdingsOf = async (ctx: RunQueryCtx, entityId: string): Promise<{ claimed: Record<string, number>, stored: Record<string, number> }> =>
    await ctx.runQuery(counts.usage, { userId: entityId })

  /** One quota's count: the claims and what storage keeps under its key. */
  const usedIn = (holdings: { claimed: Record<string, number>, stored: Record<string, number> }, key: string): number =>
    (ownEntry(holdings.claimed, key) ?? 0) + (ownEntry(holdings.stored, key) ?? 0)

  /** The limits the entity's cached grants allow, each benefit's metadata read live. */
  const limitsOf = async (ctx: RunQueryCtx, entityId: string): Promise<Map<string, number>> =>
    grantedQuotas(await liveGrants(ctx, cache, entityId))

  /** The quotas a read reports: every one the catalog declares, every one a grant names, and every one storage counts. */
  const reportedKeys = (limits: Map<string, number>, stored: Record<string, number>): string[] =>
    [...new Set([...Object.keys(catalogIds?.quotas ?? {}), ...limits.keys(), ...Object.keys(stored)])].filter(key => !isSeatLikeQuota(key))

  /** A quota as a read answers it: its limit, its count, and what it counts when the catalog says. */
  const usageOf = (key: string, limit: number, used: number): QuotaUsage => {
    const description = ownEntry(catalogIds?.quotas, key)
    return { limit: quotaLimit(limit), used, ...(description === undefined ? {} : { description }) }
  }

  /**
   * Every quota of an entity whose granted benefits (with their live
   * metadata) are already read: what `getFeatures` answers beside them.
   */
  const readQuotas = async (ctx: RunQueryCtx, entityId: string, benefits: QuotaBenefit[]): Promise<Record<string, QuotaUsage>> => {
    const limits = grantedQuotas(benefits)
    const holdings = await holdingsOf(ctx, entityId)
    return Object.fromEntries(reportedKeys(limits, holdings.stored).map(key => [key, usageOf(key, limits.get(key) ?? 0, usedIn(holdings, key))]))
  }

  /** The plans on sale whose quota fits `needed`, by catalog key, in pricing order. */
  const plansAllowing = async (ctx: RunQueryCtx, quota: string, needed: number): Promise<string[]> =>
    (await readPricing(ctx)).plans
      .filter((plan) => {
        const limit = ownEntry(plan.quotas, quota)
        return !plan.retired && (limit === 'unlimited' || (limit ?? 0) >= needed)
      })
      .map(plan => plan.key)

  /** The entity a check is for: the one the server named, else the caller's, checked as a member. */
  const entityFor = async (ctx: RunQueryCtx & { auth?: Auth }, options: FeatureCheckOptions): Promise<string> =>
    options.userId ?? (await requireEntity(ctx, { access: 'member' })).userId

  /**
   * Refuse any context but a mutation's: an action's read and write could
   * not be one transaction, and a query writes nothing.
   */
  const refuseAction = (ctx: object, what: string): void => {
    if ('runAction' in ctx || !('runMutation' in ctx)) {
      throw new TypeError(`[nuxt-backend] ${what} counts in the mutation that makes or removes the thing, where the check and the count are one transaction. Call it there, not in an action or a query.`)
    }
  }

  const getQuota: BillingDomain['getQuota'] = async (ctx, quota, options = {}) => {
    const key = checkedQuota(quota, 'getQuota')
    const entityId = options.userId ?? (await allowedEntity(ctx, { access: 'member' }))?.userId
    if (key === '' || !entityId) return usageOf(key, 0, 0)
    const limit = (await limitsOf(ctx, entityId)).get(key) ?? 0
    return usageOf(key, limit, usedIn(await holdingsOf(ctx, entityId), key))
  }

  const requireQuota: BillingDomain['requireQuota'] = async (ctx, quota, amount = 1, options = {}) => {
    refuseAction(ctx, 'requireQuota')
    const key = checkedQuota(quota, 'requireQuota')
    if (key === '') throw backendError('invalid_input', { field: 'quota' }, '[nuxt-backend] requireQuota: name the quota, by its catalog key.')
    const count = checkedAmount(amount, 'requireQuota')
    const entityId = await entityFor(ctx, options)
    const limit = (await limitsOf(ctx, entityId)).get(key) ?? 0
    // What another module counts under the key (storage's files) holds room too.
    const { used, claimed } = await ctx.runMutation(counts.claim, { userId: entityId, key, amount: count, limit })
    if (!claimed) {
      const plans = await plansAllowing(ctx, key, used + count)
      throw backendError(
        'quota_exceeded',
        { quota: key, limit, used, amount: count, plans },
        `[nuxt-backend] This ${holder}'s plan allows ${limit} ${key} and ${used} ${used === 1 ? 'is' : 'are'} used, so ${count} more ${count === 1 ? 'does' : 'do'} not fit${plans.length > 0 ? `; ${plans.join(', ')} ${plans.length === 1 ? 'allows' : 'allow'} enough` : ', and no plan on sale allows enough'}.`,
      )
    }
    return usageOf(key, limit, used + count)
  }

  const releaseQuota: BillingDomain['releaseQuota'] = async (ctx, quota, amount = 1, options = {}) => {
    refuseAction(ctx, 'releaseQuota')
    const key = checkedQuota(quota, 'releaseQuota')
    if (key === '') throw backendError('invalid_input', { field: 'quota' }, '[nuxt-backend] releaseQuota: name the quota, by its catalog key.')
    const count = checkedAmount(amount, 'releaseQuota')
    const entityId = await entityFor(ctx, options)
    const used = await ctx.runMutation(counts.release, { userId: entityId, key, amount: count })
    const limit = (await limitsOf(ctx, entityId)).get(key) ?? 0
    return usageOf(key, limit, used)
  }

  return { getQuota, requireQuota, releaseQuota, readQuotas, plansAllowing }
}

export type BillingQuotas = ReturnType<typeof createQuotas>
