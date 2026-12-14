import { backendError } from '../core/errors.js'
import type { CatalogInterval } from './catalog.js'
import type { BillingCatalogIds, PlanChange, Subscription } from './types/records.js'

// A provider's product ids and the catalog's keys, both ways: what the
// public functions take and answer is the key, what the provider is asked
// is the id.

/** A product's catalog plan and the interval it prices, `null` for one the catalog does not name. */
export function planOfProduct(ids: BillingCatalogIds | undefined, productId: string): { plan: string, interval: CatalogInterval } | null {
  for (const [plan, prices] of Object.entries(ids?.plans ?? {})) {
    for (const [interval, id] of Object.entries(prices ?? {})) if (id === productId) return { plan, interval: interval as CatalogInterval }
  }
  // A price the catalog no longer sells keeps the key it sold (`pro:year`).
  const sold = ids?.superseded?.[productId]
  if (!sold || ids?.packs?.includes(sold)) return null
  const [plan, interval = 'month'] = sold.split(':')
  return { plan: plan!, interval: interval as CatalogInterval }
}

/** What a public function names to buy or move to: a plan at an interval, or a credit pack. */
export interface CatalogItem {
  plan?: string
  interval?: CatalogInterval
  pack?: string
}

/** No catalog at all: the app sells nothing yet, which is `not_ready`, not the buyer's mistake. */
export function noCatalog() {
  return backendError(
    'not_ready',
    { reason: 'no_catalog' },
    '[nuxt-backend] Billing has no catalog to sell yet — declare plans and packs in billing.catalog.ts and run `npx nuxt-backend billing sync` (or pass setupBilling\'s `products`).',
  )
}

/** A key or product the catalog does not sell here, refused on `field`, saying how a catalog item comes to sell. */
export function outsideCatalog(field: string) {
  return backendError(
    'invalid_input',
    { field },
    `[nuxt-backend] Billing: \`${field}\` names a product outside the app's catalog — a plan or pack of billing.catalog.ts sells once \`npx nuxt-backend billing sync\` has written its id for the provider BILLING_PROVIDER names (Polar when it names none) and the environment billed.`,
  )
}

/**
 * The provider's product for a catalog key: a plan's price at `interval`
 * (its monthly one when none is named, else its only one), or a pack.
 * Refused as `invalid_input` on the field it names for a key the catalog
 * does not sell here: the free plan (`free_plan`) and a retired one
 * (`retired`) included.
 */
export function productOfItem(ids: BillingCatalogIds | undefined, item: CatalogItem): string {
  if (Object.keys(ids?.products ?? {}).length === 0) throw noCatalog()
  return item.pack === undefined ? planProduct(ids, item.plan, item.interval) : packProduct(ids, item.pack, item.plan)
}

function packProduct(ids: BillingCatalogIds | undefined, pack: string, plan: string | undefined): string {
  const id = plan === undefined && ids?.packs?.includes(pack) ? ids.products?.[pack] : undefined
  if (!id) throw outsideCatalog('pack')
  return id
}

/** A plan's price at `interval`: the one named, else its monthly one, else its only one. */
function priceOf(prices: Partial<Record<CatalogInterval, string>>, interval: CatalogInterval | undefined): string | undefined {
  if (interval) return prices[interval]
  const priced = Object.values(prices)
  return prices.month ?? (priced.length === 1 ? priced[0] : undefined)
}

/** Refuse a plan nobody checks out or switches to: the free plan, which everyone is on, and a retired one. */
function refuseUnsold(ids: BillingCatalogIds | undefined, plan: string): void {
  if (plan === ids?.free) throw backendError('invalid_input', { field: 'plan', reason: 'free_plan' }, '[nuxt-backend] Billing: `plan` names the free plan — every billing account is on it already and returns to it when a paid plan ends; nobody checks it out or switches to it.')
  if (ids?.retired?.includes(plan)) throw backendError('invalid_input', { field: 'plan', reason: 'retired' }, '[nuxt-backend] Billing: `plan` names a retired plan — its subscribers keep it, but nobody new checks out or switches to it.')
}

function planProduct(ids: BillingCatalogIds | undefined, plan: string | undefined, interval: CatalogInterval | undefined): string {
  if (plan !== undefined) refuseUnsold(ids, plan)
  const prices = plan === undefined ? undefined : ids?.plans?.[plan]
  if (!prices) throw outsideCatalog('plan')
  const id = priceOf(prices, interval)
  if (!id) throw backendError('invalid_input', { field: 'interval' }, `[nuxt-backend] Billing: the plan \`${plan}\` has no ${interval ?? 'single'} price.`)
  return id
}

/** A subscription row as the billing reads hold one: its product, dates as ISO strings, the plan change and pass joined on. */
export interface HeldSubscription {
  id: string
  productId: string
  status: string
  cancelAtPeriodEnd: boolean
  createdAt: string
  currentPeriodStart: string
  currentPeriodEnd: string | null
  trialEnd: string | null
  endedAt: string | null
  amount: number | null
  currency: string | null
  pendingChange?: { productId: string, appliesAt: string } | null
  resumesAt?: string | null
  free?: true
  pass?: Subscription['pass']
}

const ms = (at: string | null | undefined): number | null => (at == null ? null : Date.parse(at))

/** A held subscription in the package's own words: its plan by catalog key, times in epoch ms, `ended` for over. */
export function subscriptionOf(ids: BillingCatalogIds | undefined, row: HeldSubscription): Subscription {
  const key = planOfProduct(ids, row.productId)
  const change = row.pendingChange ? planOfProduct(ids, row.pendingChange.productId) : null
  const pendingChange: PlanChange | null = row.pendingChange
    ? { plan: change?.plan ?? row.pendingChange.productId, interval: change?.interval ?? null, appliesAt: Date.parse(row.pendingChange.appliesAt) }
    : null
  return {
    id: row.id,
    plan: key?.plan ?? row.pass?.plan ?? row.productId,
    interval: row.free ? null : key?.interval ?? null,
    status: row.status === 'canceled' ? 'ended' : row.status as Subscription['status'],
    cancelAtPeriodEnd: row.cancelAtPeriodEnd,
    startedAt: Date.parse(row.createdAt),
    currentPeriodStart: Date.parse(row.currentPeriodStart),
    currentPeriodEnd: ms(row.currentPeriodEnd),
    trialEnd: ms(row.trialEnd),
    endedAt: ms(row.endedAt),
    resumesAt: ms(row.resumesAt),
    amount: row.amount,
    currency: row.currency,
    pendingChange,
    ...(row.free ? { free: true as const } : {}),
    ...(row.pass ? { pass: row.pass } : {}),
  }
}
