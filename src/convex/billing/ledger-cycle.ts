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

/** The month an instant falls in, `YYYY-MM` in UTC: the free plan's key. */
function monthOf(at: number): string {
  return new Date(at).toISOString().slice(0, 7)
}

/** The first instant of the month after `at`'s, in UTC. */
function nextMonth(at: number): number {
  const date = new Date(at)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

/**
 * `months` whole months after `anchor`, in UTC, at the same time of day.
 * A day the month lacks becomes its last: a year started on 31 January
 * steps through 28 (or 29) February and 31 March, as the providers bill.
 */
export function addMonths(anchor: number, months: number): number {
  const date = new Date(anchor)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + months
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate()
  return Date.UTC(year, month, Math.min(date.getUTCDate(), last), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), date.getUTCMilliseconds())
}

/**
 * The month of a subscription's period that `at` falls in: whole months
 * stepped from the period's start, the last one cut at the period's end.
 * `null` outside the period: before it starts, or once it ended and its
 * renewal has not landed (the renewal's delivery starts the cycle again).
 * A year holds twelve, whatever day it started on.
 */
export function monthOfPeriod(periodStart: number, periodEnd: number | null, at: number): { start: number, end: number } | null {
  if (at < periodStart || (periodEnd !== null && at >= periodEnd)) return null
  const from = new Date(periodStart)
  const to = new Date(at)
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth()
  while (months > 0 && addMonths(periodStart, months) > at) months--
  while (addMonths(periodStart, months + 1) <= at) months++
  const end = addMonths(periodStart, months + 1)
  return { start: addMonths(periodStart, months), end: periodEnd === null ? end : Math.min(end, periodEnd) }
}

/** One month the cycle grants: the plan's credits, the grant's key and the month's bounds, and for a subscription's month the order that pays for it. */
type CycleMonth = NonNullable<ReturnType<typeof monthOfPlan>> & { externalId: string, start: number, end: number, paidBy?: { subscriptionId: string, since: number } }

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
  const monthlyCredits = async (ctx: RunWriteCtx, entityId: string, now: number): Promise<CycleMonth[]> => {
    const live = (await reads.subscriptions(ctx, entityId)).filter(subscription => subscription.endedAt == null && LIVE_STATUSES.has(subscription.status))
    if (live.length === 0) {
      const free = context.catalogIds?.free ? monthOfPlan(productOf(freePlan?.productId)) : null
      return free ? [{ ...free, externalId: `cycle:${entityId}:${free.key}:${monthOf(now)}`, start: Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1), end: nextMonth(now) }] : []
    }
    return live.filter(subscription => subscription.status !== 'past_due' && monthlyCycleOf(productOf(subscription.productId))).flatMap((subscription) => {
      const month = monthOfPlan(productOf(subscription.productId))
      const periodStart = Date.parse(subscription.currentPeriodStart)
      const periodEnd = subscription.currentPeriodEnd ? Date.parse(subscription.currentPeriodEnd) : null
      const window = month && Number.isFinite(periodStart) ? monthOfPeriod(periodStart, periodEnd !== null && Number.isFinite(periodEnd) ? periodEnd : null, now) : null
      // Keyed by the subscription and the month's start: the same month whenever the cycle runs, and a new one only where the period moved.
      return month && window ? [{ ...month, ...window, externalId: `cycle:${subscription.id}:${window.start}`, paidBy: { subscriptionId: subscription.id, since: periodStart - DAY_MS } }] : []
    })
  }

  /**
   * One month of the cycle for one entity, once per month by its key: the
   * free plan's calendar month, or a yearly plan's month of its own period
   * (`cycle:<subscriptionId>:<month start>`). The next month is scheduled
   * before the grants, at the earliest month's end, so a run that stops
   * between them still has a successor; a run that grants nothing new (a
   * second chain for the same entity meets the same keys) takes its
   * successor back. Answers what the free plan's start answers: `started` the first
   * time (`first` runs then: the welcome credits), else `subscribed`.
   */
  const cycle = async (ctx: RunWriteCtx, entityId: string, first: () => Promise<void>): Promise<FreePlanStart> => {
    const isNew = (await ctx.runQuery(cache.getByUser, { userId: entityId })) === null
    await refreshEntitlements(ctx, entityId)
    if (isNew) await first()
    const now = Date.now()
    const months = await monthlyCredits(ctx, entityId, now)
    if (months.length > 0) {
      const { scheduler } = ctx as QueueCtx
      const successor = await scheduler.runAt(Math.min(...months.map(month => month.end)), cycleReference, { entityId })
      let granted = false
      for (const month of months) {
        const grant = await ctx.runMutation(ledger.grantCredits, {
          userId: entityId,
          meterId: month.meter,
          amount: month.units,
          externalId: month.externalId,
          source: 'plan',
          rollover: month.rollover,
          cycleStart: month.start,
          cycleEnd: month.end,
          // Each plan's month lapses the months before it, never another live plan's of this one.
          keep: months.map(each => each.externalId),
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
