import type { Auth } from 'convex/server'
import type { BillingContext } from './context.js'
import { createLedgerRevenue } from './ledger-revenue.js'
import type { RunWriteCtx } from './types/base.js'
import { REVENUE_INTERVALS, REVENUE_MAX_DAYS, type RevenueInterval, type RevenueOptions, type RevenueReport } from './types/revenue.js'
import { backendError } from '../core/errors.js'
import type { CallerRule } from '../core/policy.js'

// The Revenue view's read (analytics), summed from the records the billing
// pipeline keeps each time an administrator opens the view, with nothing
// kept of it: recurring revenue, subscriptions, churn, checkouts, usage of
// each catalog meter, and the save offers of the cancel flow's own records.

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * An administrator in person: a visit to someone's account reads nothing,
 * since the view shows the whole business, not the account visited. No
 * recent sign-in: it moves no money and changes nothing.
 */
const ADMIN_VIEW: CallerRule = { impersonation: 'refused' }

/** The start of `at`'s UTC day. */
function dayOf(at: number): number {
  return at - (((at % DAY_MS) + DAY_MS) % DAY_MS)
}

/**
 * The window a read covers, whole UTC days: from `since`'s day to
 * `until`'s (now by default, and never past it). Refuses a window that
 * ends before it starts or is longer than {@link REVENUE_MAX_DAYS}.
 */
function revenueWindow(options: RevenueOptions, now: number): { first: number, last: number, interval: RevenueInterval } {
  const interval = options.interval ?? 'day'
  if (!REVENUE_INTERVALS.includes(interval)) throw backendError('invalid_input', { field: 'interval' }, `[nuxt-backend] getAdminRevenue: interval is one of ${REVENUE_INTERVALS.join(', ')}.`)
  if (!Number.isFinite(options.since)) throw backendError('invalid_input', { field: 'since' }, '[nuxt-backend] getAdminRevenue: since is a time in epoch milliseconds.')
  const until = options.until ?? now
  if (!Number.isFinite(until)) throw backendError('invalid_input', { field: 'until' }, '[nuxt-backend] getAdminRevenue: until is a time in epoch milliseconds.')
  const first = dayOf(options.since)
  const last = dayOf(Math.min(until, now))
  if (last < first) throw backendError('invalid_input', { field: 'until' }, '[nuxt-backend] getAdminRevenue: the window ends before it starts.')
  if ((last - first) / DAY_MS + 1 > REVENUE_MAX_DAYS) throw backendError('invalid_input', { field: 'since', reason: 'too_long' }, `[nuxt-backend] getAdminRevenue: a window covers at most ${REVENUE_MAX_DAYS} days.`)
  return { first, last, interval }
}

/** The Revenue view's read: `getAdminRevenue`, for administrators. */
export function createRevenue(context: BillingContext) {
  const { requireAdmin, requireProviderAccess } = context
  const ledgerRevenue = createLedgerRevenue(context, context.adapter)

  const getRevenue = async (ctx: RunWriteCtx & { auth?: Auth }, options: RevenueOptions): Promise<RevenueReport> => {
    // Who is asking first: an administrator in person, the role read fresh.
    await requireAdmin(ctx, 'getAdminRevenue', ADMIN_VIEW)
    requireProviderAccess('revenue read')
    const window = revenueWindow(options, Date.now())
    const until = window.last + DAY_MS
    return { since: window.first, until, interval: window.interval, ...await ledgerRevenue(ctx, { since: window.first, until, interval: window.interval }) }
  }

  return { getRevenue }
}

export type BillingRevenue = ReturnType<typeof createRevenue>
