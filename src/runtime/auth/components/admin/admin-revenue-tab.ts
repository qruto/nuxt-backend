import { computed, useId } from 'vue'
import { minorUnitDigits, toMajorUnits } from '../../../../convex/core/money.js'
import { REVENUE_INTERVALS, type RevenueMetric, type RevenueReport } from '../../../../convex/billing/types/revenue'
import { REVENUE_WINDOWS, useRevenue } from '../../../billing/composables/use-revenue'
import { useLabels } from '../../../core/composables/use-labels'
import { formatDate, formatNumber, formatPercent } from '../../../core/utils/format'

// The Revenue view's state, headless: `AdminRevenue.vue` renders it. The
// sums of billing's records over a window, as figures, series for the
// charts, cancellations per reason and usage per meter, with money, counts
// and rates in the reader's locale.

/** One point of a chart: when its period starts, its value, and the value in words. */
export interface ChartPoint {
  at: number
  value: number
  label: string
}

/** One chart's series: its points, the largest value (the bars' scale), and its total in words. */
export interface ChartSeries {
  points: ChartPoint[]
  max: number
  total: string
}

/** The cancel flow's eight reasons, in the order the view lists them. */
const REASONS = ['too_expensive', 'missing_features', 'switched_service', 'unused', 'customer_service', 'low_quality', 'too_complex', 'other'] as const

/**
 * The Revenue view, as state.
 *
 * @internal
 */
export function useRevenueTab() {
  const revenue = useRevenue()
  const { t, errorMessage, locale, lookup } = useLabels('admin')
  const id = useId()
  const report = computed(() => revenue.report.value ?? null)

  // Amounts arrive in the smallest unit of the currency the report names
  // (the billing catalog's): shown in its main one, with the digits a small
  // amount needs.
  const money = (minor: number | null) => {
    if (minor === null) return '—'
    const currency = (report.value?.currency ?? 'usd').toUpperCase()
    const digits = minorUnitDigits(currency)
    return formatNumber(toMajorUnits(minor, currency), { style: 'currency', currency, maximumFractionDigits: Math.abs(minor) < 10 ** digits && minor !== 0 ? digits + 2 : digits }, locale.value)
  }
  const count = (value: number | null) => value === null ? '—' : formatNumber(value, undefined, locale.value)
  const rate = (value: number | null) => value === null ? '—' : formatPercent(value, 1, locale.value)
  const day = (at: number) => formatDate(at, revenue.interval.value === 'month' ? { month: 'short', year: 'numeric', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' }, locale.value)

  /** A metric's points over the periods, formatted as `format` says. */
  const series = (data: RevenueReport, metric: RevenueMetric, format: (value: number | null) => string): ChartSeries => {
    const points = data.periods.map(period => ({ at: period.at, value: period[metric] ?? 0, label: t('revenue.point', { at: day(period.at), value: format(period[metric]) }) }))
    return { points, max: Math.max(0, ...points.map(point => point.value)), total: t('revenue.total', { value: format(data.totals[metric]) }) }
  }

  const charts = computed(() => {
    const data = report.value
    if (!data) return null
    return {
      revenue: series(data, 'revenue', money),
      newSubscriptions: series(data, 'newSubscriptions', count),
      renewedSubscriptions: series(data, 'renewedSubscriptions', count),
      churnedSubscriptions: series(data, 'churnedSubscriptions', count),
      checkouts: series(data, 'checkouts', count),
      succeededCheckouts: series(data, 'succeededCheckouts', count),
    }
  })

  /** The figures over the window, each with its words. */
  const figures = computed(() => {
    const totals = report.value?.totals
    if (!totals) return []
    return [
      { key: 'mrr', label: t('revenue.mrr'), value: money(totals.monthlyRecurringRevenue) },
      { key: 'arr', label: t('revenue.arr'), value: money(totals.annualRecurringRevenue) },
      { key: 'revenue', label: t('revenue.revenue'), value: money(totals.revenue) },
      { key: 'active', label: t('revenue.activeSubscriptions'), value: count(totals.activeSubscriptions) },
      { key: 'churn', label: t('revenue.churnRate'), value: rate(totals.churnRate) },
      { key: 'ltv', label: t('revenue.lifetimeValue'), value: money(totals.lifetimeValue) },
    ]
  })

  /**
   * Cancellations per reason, the reason in the cancel flow's words; the
   * bars' scale is the largest. `null` while no reason has a count, as the
   * records hold none: the view shows no chart of zeros.
   */
  const reasons = computed(() => {
    const counts = report.value?.cancellations.reasons
    if (!counts) return null
    const rows = REASONS.map(reason => ({ reason, label: lookup(`cancelFlow.reasons.${reason}`) ?? reason, value: counts[reason], text: count(counts[reason]) }))
    const max = Math.max(0, ...rows.map(row => row.value))
    return max > 0 ? { rows, max } : null
  })

  /** Each catalog meter's usage, as a chart of its own. */
  const meters = computed(() => (report.value?.meters ?? []).map((meter) => {
    const points = meter.periods.map(period => ({ at: period.at, value: period.quantity, label: t('revenue.point', { at: day(period.at), value: count(period.quantity) }) }))
    return { meter: meter.meter, series: { points, max: Math.max(0, ...points.map(point => point.value)), total: t('revenue.meterTotal', { total: count(meter.total) }) } }
  }))

  /** Costs and margin when the report has costs; `null` otherwise, as the records hold none. */
  const costs = computed(() => {
    const totals = report.value?.totals
    if (!totals || !totals.costs) return null
    return [
      { key: 'costs', label: t('revenue.cost'), value: money(totals.costs) },
      { key: 'costPerUser', label: t('revenue.costPerUser'), value: money(totals.costPerUser) },
      { key: 'grossMargin', label: t('revenue.grossMargin'), value: `${money(totals.grossMargin)} (${rate(totals.grossMarginPercentage)})` },
    ]
  })

  return {
    id,
    t,
    errorMessage,
    revenue,
    report,
    windows: REVENUE_WINDOWS,
    intervals: REVENUE_INTERVALS,
    figures,
    charts,
    reasons,
    meters,
    costs,
    conversion: computed(() => t('revenue.conversion', { rate: rate(report.value?.totals.checkoutsConversion ?? null) })),
    saveOffers: computed(() => {
      const offers = report.value?.cancellations.saveOffers
      return offers ? t('revenue.saveOffers', { accepted: count(offers.accepted), made: count(offers.made) }) : ''
    }),
  }
}
