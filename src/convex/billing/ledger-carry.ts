import type { BillingAdapter } from './adapter.js'
import type { BillingContext } from './context.js'
import { logBackend } from '../core/log.js'
import { type createLedgerCycle, DAY_MS, grantsAt } from './ledger-cycle.js'
import { LIVE_STATUSES } from './reads.js'
import type { DeliveryCatalog } from './pipeline/route.js'
import type { RunWriteCtx } from './types/base.js'

// On Polar, 0.6 cached a credit balance under Polar's own meter id; the
// ledger keeps it under the catalog's key. `billing resync` moves each
// balance across: only there are the entity's subscriptions and orders, which
// say what of it is the plan's, and the ids `billing sync` wrote, which say
// what meter it is, known together.

/** Carries the credits 0.6 kept under the provider's meter ids onto the catalog's meters. */
export function createMeterCarry({ reads, components, cache, creditMeters }: BillingContext, adapter: BillingAdapter, catalog: DeliveryCatalog, cycle: Pick<ReturnType<typeof createLedgerCycle>, 'monthlyCredits' | 'wakeAt'>) {
  const known = Object.values(creditMeters).map(meter => meter.meterId)

  /** The open period of each plan the entity is on, in what it grants: a month of the app's own cycle, or the period an order pays for. */
  const openPeriods = async (ctx: RunWriteCtx, entityId: string, now: number) => {
    const months = (await cycle.monthlyCredits(ctx, entityId, now)).map(({ meter, units, rollover, start, end, externalId, paidBy }) => ({ meter, plan: { units, rollover, cycleStart: start, cycleEnd: end, externalId, ...(paidBy ? { paidBy } : {}) } }))
    const paid = (await reads.subscriptions(ctx, entityId))
      .filter(subscription => subscription.endedAt == null && LIVE_STATUSES.has(subscription.status) && grantsAt(subscription, now))
      .flatMap(({ id, productId, currentPeriodStart, currentPeriodEnd }) => catalog.credits
        .filter(credit => credit.source === 'plan' && credit.productId === productId)
        .map(({ meterId, units, rollover }) => ({ meter: meterId, plan: { units, rollover, cycleStart: currentPeriodStart, ...(currentPeriodEnd === null ? {} : { cycleEnd: currentPeriodEnd }), paidBy: { subscriptionId: id, since: currentPeriodStart - DAY_MS } } })))
    return { months, periods: [...months, ...paid] }
  }

  /** Move an entity's 0.6 balances onto the catalog's meters. An entity that has none left is not written. */
  return async (ctx: RunWriteCtx, entityId: string): Promise<void> => {
    const row = await ctx.runQuery(cache.getByUser, { userId: entityId })
    if (!row || row.meters.every(meter => known.includes(meter.meterId))) return
    const { months, periods } = await openPeriods(ctx, entityId, Date.now())
    const carry = [...adapter.meterKeys].map(([from, to]) => ({
      from,
      to,
      plans: periods.filter(period => period.meter === to).map(period => period.plan),
      packs: catalog.credits.filter(credit => credit.source === 'pack' && credit.meterId === to).map(({ productId, units, rollover }) => ({ productId, units, rollover })),
    }))
    const { carried, left } = await ctx.runMutation(components.backend.ledger.carryMeters, { provider: adapter.name, userId: entityId, carry, known })
    // A month that counts as granted starts no chain of its own: the next one is asked for here.
    if (carried && months.length > 0) await cycle.wakeAt(ctx as Parameters<typeof cycle.wakeAt>[0], entityId, Math.min(...months.map(month => month.plan.cycleEnd)))
    if (left.length > 0) logBackend('warn', 'billing.meter_left', `Billing entity ${entityId} holds credits on a meter that is not in the catalog (${left.join(', ')}): they stay there, and nothing spends them. Grant them again on a meter of the catalog if they are owed.`)
  }
}
