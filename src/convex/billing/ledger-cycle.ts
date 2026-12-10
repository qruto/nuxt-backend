import { makeFunctionReference } from 'convex/server'
import { planCreditUnits } from './catalog.js'
import { START_FREE_PLAN_FUNCTION } from '../core/constants.js'
import { type BillingAdapter, type CatalogProduct, catalogProductOf } from './adapter.js'
import type { BillingContext } from './context.js'
import type { DeliveryCatalog } from './pipeline/route.js'
import type { FreePlanStart, QueueCtx } from './free-plan.js'
import type { RunWriteCtx } from './types/base.js'

// The credit cycle the provider does not run where the backend keeps the
// records (Stripe, Dodo, Creem): the free plan's monthly allowance, and a
// yearly plan's month on a monthly meter cycle, granted a month at a time
// on the scheduler through the credit ledger. Every other plan's credits
// and every pack's come with their paid order, which the billing pipeline
// grants from the catalog this module hands it.

/** The statuses a subscription grants its plan in. */
const LIVE_STATUSES = new Set(['active', 'trialing', 'past_due', 'paused'])

const DAY_MS = 24 * 60 * 60 * 1000

/** The month an instant falls in, `YYYY-MM` in UTC: the cycle's key. */
function monthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7)
}

/** The first instant of the month after `at`'s, in UTC. */
function nextMonth(at: number): number {
  const date = new Date(at)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

/** A yearly plan whose credits renew monthly: the cycle grants its months, its order grants none. */
export function monthlyCycleOf(product: CatalogProduct): boolean {
  return product?.kind === 'plan' && product.interval === 'year' && product.plan.meterCycle === 'month' && !!product.plan.credits && !product.plan.credits.once
}

/** The month of credits one plan grants, with its key; `null` for none. */
function monthOfPlan(product: CatalogProduct) {
  const credits = product?.kind === 'plan' ? product.plan.credits : undefined
  const units = credits && !credits.once ? planCreditUnits(credits, 'month') : 0
  return units && product ? { key: product.key, meter: credits!.meter, units, rollover: credits!.rollover ?? false } : null
}

/**
 * What the billing pipeline is told of the catalog: the free plan's
 * product, and what each provider product's paid order grants. A yearly
 * plan on a monthly meter cycle grants nothing with its order: the cycle
 * grants its months. A pack's credits keep unless the catalog says not.
 */
export function deliveryCatalogOf(adapter: BillingAdapter, freeProductId: string | undefined): DeliveryCatalog {
  return { free: freeProductId ? [freeProductId] : [], credits: [...planCredits(adapter), ...packCredits(adapter)] }
}

/** What each plan price's paid order grants: none for a plan whose credits come once, or by the monthly cycle. */
function planCredits(adapter: BillingAdapter): DeliveryCatalog['credits'] {
  return Object.entries(adapter.ids.plans ?? {}).flatMap(([key, prices]) => {
    const plan = adapter.config.definition.plans?.[key]
    const grant = plan?.credits
    if (!plan || !grant || grant.once) return []
    return (Object.entries(prices ?? {}) as Array<['month' | 'year', string | undefined]>).flatMap(([interval, productId]) => {
      const units = productId && !monthlyCycleOf({ kind: 'plan', key, plan, interval }) ? planCreditUnits(grant, interval) : 0
      return units ? [{ productId: productId!, meterId: grant.meter, units, source: 'plan' as const, rollover: grant.rollover ?? false }] : []
    })
  })
}

/** What each pack's paid order grants: its credits, which keep unless the catalog says not. */
function packCredits(adapter: BillingAdapter): DeliveryCatalog['credits'] {
  return (adapter.ids.packs ?? []).flatMap((key) => {
    const productId = adapter.ids.products?.[key]
    const pack = adapter.config.definition.packs?.[key]
    return productId && pack ? [{ productId, meterId: pack.credits.meter, units: pack.credits.units, source: 'pack' as const, rollover: pack.credits.rollover ?? true }] : []
  })
}

export function createLedgerCycle(context: BillingContext, adapter: BillingAdapter, refreshEntitlements: (ctx: RunWriteCtx, entityId: string) => Promise<void>) {
  const { reads, components, cache, freePlan } = context
  const ledger = components.backend.ledger
  const { definition } = adapter.config
  const cycleReference = makeFunctionReference<'action', { entityId?: string }>(START_FREE_PLAN_FUNCTION)
  const productOf = (productId: string | null | undefined): CatalogProduct => catalogProductOf(definition, adapter.ids, productId)

  /**
   * The plan credits a month of the cycle grants the entity, one per plan
   * by its key: each live yearly plan's on a monthly meter cycle, or the
   * free plan's while it holds no subscription. A past-due plan grants
   * none until a charge recovers it. A yearly plan's month is paid for by
   * its subscription's order of this period, which the grant reads as it
   * lands.
   */
  const monthlyCredits = async (ctx: RunWriteCtx, entityId: string): Promise<Array<NonNullable<ReturnType<typeof monthOfPlan>> & { paidBy?: { subscriptionId: string, since: number } }>> => {
    const live = (await reads.subscriptions(ctx, entityId)).filter(subscription => subscription.endedAt == null && LIVE_STATUSES.has(subscription.status))
    if (live.length === 0) {
      const free = context.catalogIds?.free ? monthOfPlan(productOf(freePlan?.productId)) : null
      return free ? [free] : []
    }
    return live.filter(subscription => subscription.status !== 'past_due' && monthlyCycleOf(productOf(subscription.productId))).flatMap((subscription) => {
      const month = monthOfPlan(productOf(subscription.productId))
      const start = Date.parse(subscription.currentPeriodStart)
      const since = (Number.isFinite(start) && start <= Date.now() ? start : Date.now()) - DAY_MS
      return month ? [{ ...month, paidBy: { subscriptionId: subscription.id, since } }] : []
    })
  }

  /**
   * One month of the cycle for one entity, once per month by its key. The
   * next month is scheduled before the grants, so a run that stops between
   * them still has a successor; a run that grants nothing new (a second
   * chain for the same entity meets the same keys) takes its successor
   * back. Answers what the free plan's start answers: `started` the first
   * time (`first` runs then: the welcome credits), else `subscribed`.
   */
  const cycle = async (ctx: RunWriteCtx, entityId: string, first: () => Promise<void>): Promise<FreePlanStart> => {
    const isNew = (await ctx.runQuery(cache.getByUser, { userId: entityId })) === null
    await refreshEntitlements(ctx, entityId)
    if (isNew) await first()
    const months = await monthlyCredits(ctx, entityId)
    if (months.length > 0) {
      const now = Date.now()
      const { scheduler } = ctx as QueueCtx
      const successor = await scheduler.runAt(nextMonth(now), cycleReference, { entityId })
      const cycleStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1)
      const keyOf = (month: { key: string }) => `cycle:${entityId}:${month.key}:${monthOf(now)}`
      let granted = false
      for (const month of months) {
        const grant = await ctx.runMutation(ledger.grantCredits, {
          userId: entityId,
          meterId: month.meter,
          amount: month.units,
          externalId: keyOf(month),
          source: 'plan',
          rollover: month.rollover,
          cycleStart,
          cycleEnd: nextMonth(now),
          // Each plan's month lapses the months before it, never another live plan's of this one.
          keep: months.map(keyOf),
          ...(month.paidBy ? { paidBy: month.paidBy } : {}),
        })
        granted ||= grant.granted
      }
      if (!granted) await scheduler.cancel(successor)
    }
    return isNew ? 'started' : 'subscribed'
  }

  /** Start the cycle for a subscription now on a yearly plan with a monthly meter cycle. */
  const startCycle = async (ctx: QueueCtx, entityId: string, productId: string): Promise<void> => {
    if (monthlyCycleOf(productOf(productId))) await ctx.scheduler.runAfter(0, cycleReference, { entityId })
  }

  return { cycle, startCycle }
}
