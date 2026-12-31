import { makeFunctionReference } from 'convex/server'
import { addMonths, isOwnedPack, planCreditUnits } from './catalog.js'
import { START_FREE_PLAN_FUNCTION } from '../core/constants.js'
import { type BillingAdapter, type CatalogProduct, catalogProductOf, catalogProductsById } from './adapter.js'
import type { BillingContext } from './context.js'
import type { DeliveryCatalog } from './pipeline/route.js'
import { isHeld } from './reads.js'
import { logBackend } from '../core/log.js'
import { ownedPlans } from './owned.js'
import { heldPass } from './passes.js'
import type { FreePlanStart, QueueCtx } from './free-plan.js'
import type { RunWriteCtx } from './types/base.js'

// The credit cycle the provider does not run where the backend keeps the
// records (every provider): the free plan's monthly allowance, a plan
// pass's months, and a yearly plan's month on a monthly meter cycle, granted a month at a time
// on the scheduler through the credit ledger. Every other plan's credits
// and every pack's come with their paid order, which the billing pipeline
// grants from the catalog this module hands it.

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
 * The month of a subscription's period that `at` falls in: whole months
 * stepped from the period's start, the last one cut at the period's end.
 * `null` outside the period: before it starts, or once it ended and its
 * renewal has not landed (the renewal's delivery starts the cycle again).
 * A year holds twelve, whatever day it started on: a tail shorter than a
 * day past the last month (Dodo's `next_billing_date` lands seconds after
 * the anniversary) is that month's, never a thirteenth.
 */
export function monthOfPeriod(periodStart: number, periodEnd: number | null, at: number): { start: number, end: number } | null {
  if (at < periodStart || (periodEnd !== null && at >= periodEnd)) return null
  const from = new Date(periodStart)
  const to = new Date(at)
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth()
  while (months > 0 && addMonths(periodStart, months) > at) months--
  while (addMonths(periodStart, months + 1) <= at) months++
  if (periodEnd === null) return { start: addMonths(periodStart, months), end: addMonths(periodStart, months + 1) }
  // In the tail itself: the month before it.
  if (months > 0 && periodEnd - addMonths(periodStart, months) < DAY_MS) months--
  const end = addMonths(periodStart, months + 1)
  return { start: addMonths(periodStart, months), end: periodEnd - end < DAY_MS ? periodEnd : Math.min(end, periodEnd) }
}

/** How often the cycle looks again for the product of a pass's plan the catalog lost. */
const PRODUCT_RECHECK_MS = 24 * 60 * 60_000

/**
 * One month the cycle grants: the plan's credits, the grant's key and the
 * month's bounds, and for a subscription's month the order that pays for
 * it.
 */
type CycleMonth = NonNullable<ReturnType<typeof monthOfPlan>> & { externalId: string, start: number, end: number, paidBy?: { subscriptionId: string, since: number, trialEnd?: number }, pass?: string, owned?: string }

/** The ledger grant of one month of the cycle: what it is paid by, and the pass or the owned pack it is for, where it has them. */
function monthGrant(entityId: string, month: CycleMonth, keep: string[]) {
  return {
    userId: entityId,
    meterId: month.meter,
    amount: month.units,
    externalId: month.externalId,
    source: 'plan' as const,
    rollover: month.rollover,
    cycleStart: month.start,
    cycleEnd: month.end,
    keep,
    ...(month.paidBy ? { paidBy: month.paidBy } : {}),
    ...(month.pass ? { pass: month.pass } : {}),
    ...(month.owned ? { owned: month.owned } : {}),
  }
}

/** Whether a subscription grants its plan's credits at `now`: a paused one only until the period it paid for ends, when its features drop to the free plan's, and none with no paid period (an unpaid one on Stripe): the features' own rule (`keepsPlan`). */
function grantsAt(subscription: { status: string, currentPeriodEnd: number | null }, now: number): boolean {
  return subscription.status !== 'paused' || (subscription.currentPeriodEnd !== null && subscription.currentPeriodEnd > now)
}

/** A yearly plan whose credits renew monthly: the cycle grants its months, its order grants none. */
function monthlyCycleOf(product: CatalogProduct): boolean {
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
 * product, and what each provider product's paid order grants, an id the
 * catalog no longer sells (an old Stripe price) included. A yearly plan on
 * a monthly meter cycle grants nothing with its order: the cycle grants
 * its months. A trial of any other yearly plan grants one month
 * (`monthUnits`). A plan whose credits come once grants none by its order
 * either. A pack's credits keep unless the catalog says not. A pack that
 * sells a feature or a plan for good is `owned` by whoever pays for it.
 */
export function deliveryCatalogOf(adapter: BillingAdapter, freeProductId: string | undefined): DeliveryCatalog {
  const sold = catalogProductsById(adapter.catalog, adapter.ids)
  const credits = sold.flatMap(([productId, product]): DeliveryCatalog['credits'] => {
    if (product.kind === 'pack') {
      const pack = adapter.catalog.packs?.[product.key]?.credits
      return pack ? [{ productId, meterId: pack.meter, units: pack.units, source: 'pack', rollover: pack.rollover ?? true }] : []
    }
    const grant = product.plan.credits
    const units = grant && !grant.once && !monthlyCycleOf(product) ? planCreditUnits(grant, product.interval) : 0
    return units ? [{ productId, meterId: grant!.meter, units, ...(product.interval === 'year' ? { monthUnits: planCreditUnits(grant!, 'month') ?? Math.ceil(units / 12) } : {}), source: 'plan', rollover: grant!.rollover ?? false }] : []
  })
  const owned = sold.flatMap(([productId, { kind, key }]) => {
    const pack = kind === 'pack' ? adapter.catalog.packs?.[key] : undefined
    return pack && isOwnedPack(pack) ? [{ productId, pack: key }] : []
  })
  return { free: freeProductId ? [freeProductId] : [], credits, owned }
}

export function createLedgerCycle(context: BillingContext, adapter: BillingAdapter, refreshEntitlements: (ctx: RunWriteCtx, entityId: string) => Promise<void>) {
  const { billTo, reads, components, cache, freePlan } = context
  const ledger = components.backend.ledger
  const definition = adapter.catalog
  const cycleReference = makeFunctionReference<'action', { entityId?: string, personalOf?: string }>(START_FREE_PLAN_FUNCTION)
  const productOf = (productId: string | null | undefined): CatalogProduct => catalogProductOf(definition, adapter.ids, productId)

  /** What the next run for an entity is told: whose personal workspace it was made as, when a start said so. */
  const nextRun = (entityId: string, personalOf: string | undefined) => ({ entityId, ...(personalOf ? { personalOf } : {}) })

  /**
   * The months of the plans an entity holds for good, one per plan, stepped
   * from the day it was bought with no end; `null` when it holds none. Keyed
   * by the owned pack, and by when a refund that failed gave it back: what
   * was left of the month lapsed as the money went, so it is granted anew.
   */
  const ownedMonths = async (ctx: RunWriteCtx, entityId: string, now: number): Promise<CycleMonth[] | null> => {
    const plans = await ownedPlans(ctx, context, entityId)
    if (plans.length === 0) return null
    return plans.flatMap(({ id, productId, at, restoredAt }) => {
      const month = monthOfPlan(productOf(productId))
      // Read no earlier than its start: the provider dates the payment, by its own clock.
      const window = monthOfPeriod(at, null, Math.max(now, at))
      return month && window ? [{ ...month, ...window, externalId: `owned:${id}:${restoredAt ?? at}:${window.start}`, owned: id }] : []
    })
  }

  /**
   * An entity's month with no subscription that grants: its pass's month,
   * else that of a plan it holds for good, else the free plan's (what is left of an ended pass lapsing first). A
   * personal workspace gets none in a month another one of the same person
   * had, and looks again when the next month starts.
   */
  const unsubscribedMonth = async (ctx: RunWriteCtx, entityId: string, now: number, personalOf?: string): Promise<CycleMonth[]> => {
    const pass = await heldPass(ctx, context, entityId)
    if (pass?.productId === null) {
      // Never lapsed for a product the catalog lost: the pass runs on, and the cycle looks again daily, to grant once the product is back.
      // Two chains that meet again there dedupe as any do: the one that grants nothing new takes its successor back.
      await (ctx as QueueCtx).scheduler.runAt(Math.min(now + PRODUCT_RECHECK_MS, pass.endsAt), cycleReference, nextRun(entityId, personalOf))
      logBackend('warn', 'billing.pass_product_missing', `A plan pass holds plan \`${pass.plan}\`, which the catalog has no product for: the pass runs on to its end date, with the free plan's features and no plan credits until \`npx nuxt-backend billing sync\` makes the product.`)
      return []
    }
    if (pass) {
      const month = monthOfPlan(productOf(pass.productId))
      // Read no earlier than its start: the mutation that recorded it may stamp a moment after this run's clock.
      const window = monthOfPeriod(pass.startedAt, pass.endsAt, Math.max(now, pass.startedAt))
      // A pass whose plan grants no credits: the free plan's are not granted beside it either.
      return month && window ? [{ ...month, ...window, externalId: `pass:${pass.id}:${window.start}`, pass: pass.id }] : []
    }
    // A pass that reached its end date: its credits lapse with it, before the gift sweep records the end.
    await ctx.runMutation(ledger.lapsePass, { entityId })
    const owned = await ownedMonths(ctx, entityId, now)
    if (owned) return owned
    const free = context.catalogIds?.free ? monthOfPlan(productOf(freePlan?.productId)) : null
    if (!free) return []
    if (billTo === 'workspace' && !await ctx.runMutation(cache.claimFreeMonth, { month: monthOf(now), ...nextRun(entityId, personalOf) })) {
      await (ctx as QueueCtx).scheduler.runAt(nextMonth(now), cycleReference, nextRun(entityId, personalOf))
      return []
    }
    return [{ ...free, externalId: `cycle:${entityId}:${free.key}:${monthOf(now)}`, start: Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1), end: nextMonth(now) }]
  }

  /**
   * The plan credits a month of the cycle grants the entity, one per plan
   * by its key: each live yearly plan's on a monthly meter cycle, or the
   * plan of a pass it holds, else a plan it holds for good ({@link ownedMonths}), else the free plan's, while it holds no
   * subscription that grants (a paused one stops at its period's end). A
   * pass's months are stepped from its start and cut at its end, keyed
   * `pass:<giftId>:<month start>`. A past-due plan grants none until a charge
   * recovers it. A yearly plan's month is paid for by its subscription's
   * order of this period, which the grant reads as it lands: a renewed
   * period grants nothing until that order is there, whose own delivery
   * runs the cycle again ({@link startCycle}).
   */
  const monthlyCredits = async (ctx: RunWriteCtx, entityId: string, now: number, personalOf?: string): Promise<CycleMonth[]> => {
    const held = (await reads.subscriptions(ctx, entityId)).filter(isHeld)
    // A paused plan past the period it paid for: its own credits lapse now, whatever the free plan grants in their place.
    for (const paused of held.filter(subscription => !grantsAt(subscription, now))) {
      await ctx.runMutation(ledger.lapseSubscription, { provider: adapter.name, entityId, subscriptionId: paused.id })
    }
    const live = held.filter(subscription => grantsAt(subscription, now))
    if (live.length === 0) return unsubscribedMonth(ctx, entityId, now, personalOf)
    return live.filter(subscription => subscription.status !== 'past_due' && monthlyCycleOf(productOf(subscription.productId))).flatMap((subscription) => {
      const month = monthOfPlan(productOf(subscription.productId))
      const periodStart = subscription.currentPeriodStart
      const window = month ? monthOfPeriod(periodStart, subscription.currentPeriodEnd, now) : null
      // Keyed by the subscription, the plan and the month's start: the same month whenever the cycle runs, a new one where the period moved,
      // and one per plan of a period, so a plan change adds the new plan's difference once (a price change keeps Stripe's period start).
      return month && window
        ? [{ ...month, ...window, externalId: `cycle:${subscription.id}:${month.key}:${window.start}`, paidBy: { subscriptionId: subscription.id, since: periodStart - DAY_MS, ...(subscription.status === 'trialing' || subscription.trialEnd === null ? {} : { trialEnd: subscription.trialEnd }) } }]
        : []
    })
  }

  /**
   * One month of the cycle for one entity, once per month by its key: the
   * free plan's calendar month, or a yearly plan's month of its own period
   * (`cycle:<subscriptionId>:<plan>:<month start>`). A plan's open grant
   * that takes a new month's key carries the chain on as a grant would.
   * The next month is scheduled before the grants, at the earliest month's end, so a run that stops
   * between them still has a successor; a run that grants nothing new (a
   * second chain for the same entity meets the same keys) takes its
   * successor back. Answers what the free plan's start answers: `started` the first
   * time (`first` runs then: the reverse trial and the welcome credits),
   * else `subscribed`. The first time is the start of an entity just
   * `created`, whose row a grant or a balance read may have made already,
   * or that of one with no row at all.
   */
  const cycle = async (ctx: RunWriteCtx, entityId: string, first: () => Promise<void>, created = false, personalOf?: string): Promise<FreePlanStart> => {
    const isNew = created || (await ctx.runQuery(cache.getByUser, { userId: entityId })) === null
    // First, so a reverse trial it starts is the plan the cache is written with.
    if (isNew) await first()
    await refreshEntitlements(ctx, entityId)
    const now = Date.now()
    const months = await monthlyCredits(ctx, entityId, now, personalOf)
    if (months.length > 0) {
      const { scheduler } = ctx as QueueCtx
      const successor = await scheduler.runAt(Math.min(...months.map(month => month.end)), cycleReference, nextRun(entityId, personalOf))
      let granted = false
      for (const month of months) {
        // Each plan's month lapses the months before it, never another live plan's of this one.
        const grant = await ctx.runMutation(ledger.grantCredits, monthGrant(entityId, month, months.map(each => each.externalId)))
        granted ||= grant.granted || grant.adopted === true
      }
      if (!granted) await scheduler.cancel(successor)
    }
    return isNew ? 'started' : 'subscribed'
  }

  /** Start the cycle for a subscription now on a yearly plan with a monthly meter cycle, or whose period was just paid. */
  const startCycle = async (ctx: QueueCtx, entityId: string, productId: string): Promise<void> => {
    if (monthlyCycleOf(productOf(productId))) await ctx.scheduler.runAfter(0, cycleReference, { entityId })
  }

  /** Run the cycle at `at` for the entity, at once where that is past: its plan written again when a paused plan's paid period ends, which a provider can say after the fact. */
  const wakeAt = async (ctx: QueueCtx, entityId: string, at: number): Promise<void> => {
    await ctx.scheduler.runAt(Math.max(at, Date.now()), cycleReference, { entityId })
  }

  return { cycle, startCycle, wakeAt }
}
