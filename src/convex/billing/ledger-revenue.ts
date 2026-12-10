import type { BillingAdapter } from './adapter.js'
import type { BillingContext } from './context.js'
import type { CancellationReason, RunQueryCtx } from './types/base.js'
import { REVENUE_METRICS, type MeterUsage, type RevenueInterval, type RevenueMetric, type RevenueReport, type RevenueValues } from './types/revenue.js'
import { logBackend } from '../core/log.js'

// The Revenue view where the backend keeps the records (Stripe, Dodo,
// Creem): the same report as Polar's metrics, summed from the records the
// billing pipeline wrote, in the catalog's currency. What the records do
// not hold (lifetime value, costs, margin, cancellations by the provider's
// reason) reads `null`, as a metric the provider failed on does.

const DAY_MS = 24 * 60 * 60 * 1000

const METRICS = Object.keys(REVENUE_METRICS) as RevenueMetric[]

const REASONS: readonly CancellationReason[] = ['customer_service', 'low_quality', 'missing_features', 'switched_service', 'too_complex', 'too_expensive', 'unused', 'other']

/** The records the window sums: `revenueRows`' answer. */
interface RevenueRows {
  orders: Array<{ paidAt: number, amount: number, taxAmount: number | null, refundedAmount: number, currency: string, reason: string }>
  subscriptions: Array<{ createdAt: number, endedAt: number | null, amount: number | null, currency: string | null, productId: string, free: boolean, status: string }>
  checkouts: Array<{ createdAt: number, completed: boolean }>
  usage: Array<{ meterId: string, at: number, amount: number }>
  truncated: string[]
}

/** The start of the period `at` falls in: its UTC day, its ISO week (from Monday) or its month. */
export function periodStartOf(at: number, interval: RevenueInterval): number {
  const day = at - (((at % DAY_MS) + DAY_MS) % DAY_MS)
  if (interval === 'day') return day
  if (interval === 'week') return day - ((new Date(day).getUTCDay() + 6) % 7) * DAY_MS
  const date = new Date(day)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
}

/** The start of the period after the one starting at `start`. */
function nextPeriod(start: number, interval: RevenueInterval): number {
  if (interval === 'day') return start + DAY_MS
  if (interval === 'week') return start + 7 * DAY_MS
  const date = new Date(start)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

/** Every metric `null`: what the records do not say. */
function emptyValues(): RevenueValues {
  return Object.fromEntries(METRICS.map(metric => [metric, null])) as RevenueValues
}

/** A share, `null` with nothing to share. */
const rate = (part: number, whole: number): number | null => whole > 0 ? part / whole : null

/**
 * The report of one window, from its records: each period's money (orders
 * paid in it, less tax and refunds for the net), subscriptions (started,
 * renewed, ended, and those live at its end, with their recurring revenue)
 * and checkouts. `monthly` is what a subscription's amount is a month of:
 * a yearly plan's twelfth.
 */
export function revenueOf(rows: RevenueRows, window: { since: number, until: number, interval: RevenueInterval }, currency: string, monthly: (productId: string, amount: number) => number): Pick<RevenueReport, 'totals' | 'periods'> {
  const paid = rows.subscriptions.filter(row => !row.free && row.status !== 'incomplete')
  const live = (at: number) => paid.filter(row => row.createdAt < at && (row.endedAt === null || row.endedAt >= at))
  const recurring = (at: number) => live(at).reduce((sum, row) => sum + (row.amount !== null && row.currency?.toLowerCase() === currency ? monthly(row.productId, row.amount) : 0), 0)
  const values = (from: number, to: number): RevenueValues => {
    const orders = rows.orders.filter(row => row.paidAt >= from && row.paidAt < to && row.currency.toLowerCase() === currency)
    const started = paid.filter(row => row.createdAt >= from && row.createdAt < to).length
    const churned = paid.filter(row => row.endedAt !== null && row.endedAt >= from && row.endedAt < to).length
    const checkouts = rows.checkouts.filter(row => row.createdAt >= from && row.createdAt < to)
    const succeeded = checkouts.filter(row => row.completed).length
    const mrr = recurring(to)
    return {
      ...emptyValues(),
      monthlyRecurringRevenue: mrr,
      annualRecurringRevenue: mrr * 12,
      revenue: orders.reduce((sum, row) => sum + row.amount, 0),
      netRevenue: orders.reduce((sum, row) => sum + row.amount - (row.taxAmount ?? 0) - row.refundedAmount, 0),
      activeSubscriptions: live(to).length,
      newSubscriptions: started,
      renewedSubscriptions: orders.filter(row => row.reason === 'subscription_cycle').length,
      churnedSubscriptions: churned,
      churnRate: rate(churned, live(from).length),
      checkouts: checkouts.length,
      succeededCheckouts: succeeded,
      checkoutsConversion: rate(succeeded, checkouts.length),
    }
  }
  const periods: RevenueReport['periods'] = []
  for (let at = periodStartOf(window.since, window.interval); at < window.until; at = nextPeriod(at, window.interval)) {
    periods.push({ at, ...values(Math.max(at, window.since), Math.min(nextPeriod(at, window.interval), window.until)) })
  }
  return { totals: values(window.since, window.until), periods }
}

/** What each meter consumed, per period, from the usage the records keep. */
export function usageOf(rows: RevenueRows['usage'], meters: Array<[string, string]>, window: { since: number, until: number, interval: RevenueInterval }): MeterUsage[] {
  return meters.map(([meter, meterId]) => {
    const spends = rows.filter(row => row.meterId === meterId)
    const periods: MeterUsage['periods'] = []
    for (let at = periodStartOf(window.since, window.interval); at < window.until; at = nextPeriod(at, window.interval)) {
      const to = nextPeriod(at, window.interval)
      periods.push({ at, quantity: spends.filter(row => row.at >= at && row.at < to).reduce((sum, row) => sum + row.amount, 0) })
    }
    return { meter, total: spends.reduce((sum, row) => sum + row.amount, 0), periods }
  })
}

/** The revenue read of one billing setup whose records the backend keeps. */
export function createLedgerRevenue({ components, creditMeters }: BillingContext, adapter: BillingAdapter) {
  const currency = (adapter.config.definition.currency ?? 'usd').toLowerCase()
  const yearly = new Set(adapter.products.filter(product => product.recurringInterval === 'year').map(product => product.id))
  const monthly = (productId: string, amount: number) => yearly.has(productId) ? amount / 12 : amount
  return async (ctx: RunQueryCtx, window: { since: number, until: number, interval: RevenueInterval }): Promise<Omit<RevenueReport, 'since' | 'until' | 'interval'>> => {
    const meters = Object.entries(creditMeters).flatMap(([meter, config]) => config.meterId ? [[meter, config.meterId] as [string, string]] : [])
    const [rows, saveOffers] = await Promise.all([
      ctx.runQuery(components.backend.records.revenueRows, { since: window.since, until: window.until, meterIds: meters.map(([, meterId]) => meterId) }),
      ctx.runQuery(components.backend.subscriptions.offerCounts, { since: window.since, until: window.until }),
    ])
    if (rows.truncated.length > 0) logBackend('warn', 'billing.revenue_metrics_missing', `The revenue view read past its cap of records on ${rows.truncated.join(', ')}: its sums leave the rest out.`, { tables: rows.truncated })
    return {
      ...revenueOf(rows, window, currency, monthly),
      cancellations: { reasons: Object.fromEntries(REASONS.map(reason => [reason, 0])) as Record<CancellationReason, number>, saveOffers },
      meters: usageOf(rows.usage, meters, window),
      ...(rows.truncated.length > 0 ? { capped: true } : {}),
    }
  }
}
