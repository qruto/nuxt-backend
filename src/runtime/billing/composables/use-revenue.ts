import type { FunctionReference } from 'convex/server'
import { type ComputedRef, ref, type Ref, watch } from 'vue'
import type { RevenueInterval, AdminRevenue } from '../../../convex/billing/types/revenue'
import type { BackendError } from '../../core/utils/backend-error'
import { useBackendNamespace } from '../../core/utils/namespace'
import { useWindowedRead, windowStart } from '../../core/utils/windowed-read'

/** The windows the Revenue view offers, in days; the first is the default. */
export const REVENUE_WINDOWS = [30, 90, 365] as const

/** One of {@link REVENUE_WINDOWS}. */
export type RevenueWindow = typeof REVENUE_WINDOWS[number]

/** The function the Revenue view reads. */
export interface RevenueApiRefs {
  getAdminRevenue?: FunctionReference<'action', 'public', { since: number, until?: number, interval?: RevenueInterval }, AdminRevenue>
}

export interface UseRevenueOptions {
  /** Override the injected `api.backend`. */
  api?: RevenueApiRefs
  /** The window to open on, in days. Default 30. */
  days?: RevenueWindow
  /** How the periods are cut. Default: by day for 30 days, by week for 90, by month for a year. */
  interval?: RevenueInterval
}

export interface UseRevenueReturn {
  /** The window in days: set it to read another. */
  days: Ref<RevenueWindow>
  /** How the periods are cut: set it to read again. */
  interval: Ref<RevenueInterval>
  /** The sums of billing's records over the window, as of the last read; `undefined` until one answered. */
  report: ComputedRef<AdminRevenue | undefined>
  /** `true` while a read is on its way. */
  isLoading: ComputedRef<boolean>
  /** `true` once the first read has landed without an error, telling "nothing yet" from "nothing". */
  isReady: ComputedRef<boolean>
  /** Why the last read failed, else `null`: `forbidden` for a caller who is no administrator, `unavailable` when billing is not configured. */
  error: ComputedRef<BackendError | null>
  /** Read the window again. */
  refresh: () => Promise<void>
}

/** The interval that suits a window: days for a month, weeks for a quarter, months for a year. */
export function revenueInterval(days: RevenueWindow): RevenueInterval {
  return days <= 30 ? 'day' : days <= 90 ? 'week' : 'month'
}

/**
 * The admin console's Revenue view, as data: the records billing keeps,
 * summed over the last 30, 90 or 365 days, through `getAdminRevenue`,
 * which answers administrators in person only. A read, not a
 * subscription: it runs when the view opens, when the window or the
 * interval changes and on `refresh()`.
 *
 * @internal
 */
export function useRevenue(options: UseRevenueOptions = {}): UseRevenueReturn {
  const api = useBackendNamespace<RevenueApiRefs>('billing', 'useRevenue', options.api)
  const days = ref<RevenueWindow>(options.days ?? REVENUE_WINDOWS[0])
  const interval = ref<RevenueInterval>(options.interval ?? revenueInterval(days.value))
  // A new window takes the interval that suits it, before the read below asks for it.
  watch(days, (value) => {
    interval.value = revenueInterval(value)
  })
  const action = api.getAdminRevenue
  const { data: report, signedOut: _, ...read } = useWindowedRead(action && (convex => convex.action(action, { since: windowStart(days.value), interval: interval.value })), [days, interval])

  return { days, interval, report, ...read }
}
