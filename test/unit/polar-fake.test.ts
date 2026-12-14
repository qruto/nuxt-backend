import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readBillingOrganizationState, syncBillingCatalog } from '../../src/cli/billing'
import * as polarApi from '../../src/cli/billing/polar-api'
import { applyProviderChanges, planSettingChanges, providerClient, readProviderEndpoint, readProviderOrganization } from '../../src/cli/billing/settings'
import { fakePolar, polarCall } from '../fixtures/polar-fake/client'
import { createPolarFake, type PolarFake } from '../fixtures/polar-fake/server'
import { newWebhookSecret, stableId } from '../fixtures/polar-fake/state'
import type { BillingCatalog } from '#hub/catalog'
import { verifyWebhookSignature } from '../../src/convex/core/webhook-signatures'
import { polarEvent } from '../../src/convex/billing/providers/polar/read'

// The drift check: every provider call the package makes — the CLI's
// through its fetch client (src/cli/billing/polar-api.ts), the backend's
// through its adapter — made through that client against the fake
// provider, each answer read the way the package reads it. Every call
// the CLI imports must be made here and answered (a call made through
// the client module counts once its answer is `ok`), and every webhook the
// fake provider posts must verify and parse the way the deployment's
// `/billing/events` route reads it.

/** The CLI's calls that answered, by name: the client module, wrapped. */
const { called } = vi.hoisted(() => ({ called: new Set<string>() }))

vi.mock('../../src/cli/billing/polar-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/cli/billing/polar-api')>()
  const plumbing = new Set(['polarClient', 'polarRequest'])
  return Object.fromEntries(Object.entries(actual).map(([name, value]) => [name, typeof value !== 'function' || plumbing.has(name)
    ? value
    : async (...args: unknown[]) => {
      const result = await (value as (...input: unknown[]) => Promise<{ ok: boolean }>)(...args)
      if (result.ok) called.add(name)
      return result
    }]))
})

const BASE = 'http://127.0.0.1:4747'
const ENDPOINT = 'http://127.0.0.1:3211/billing/events'
const root = join(import.meta.dirname, '../..')

const catalog: BillingCatalog = {
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: {
    pro: { name: 'Pro', prices: { month: 2900 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], quotas: { projects: 3 } },
    team: { name: 'Team', prices: { month: 9900 }, features: ['priority'] },
  },
  packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
  features: { priority: { description: 'Priority support' } },
  quotas: { projects: { description: 'Projects' } },
  customFields: { company: { type: 'text', name: 'Company' } },
}

/** Every source file under `dir` (relative to the repository). */
function sourceFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) return entry.name === '_generated' ? [] : sourceFiles(path)
    return /\.(?:ts|vue)$/.test(entry.name) ? [path] : []
  })
}

const CLIENT_MODULE = String.raw`['"](?:\.{1,2}\/)+(?:[\w-]+\/)*polar-api(?:\.js)?['"]`

/**
 * The names a source imports from the CLI's client module for their value
 * (aliased and multi-line imports too): static imports but `import type`
 * and `type` specifiers, and destructured dynamic `import()`s.
 */
function importedProviderCalls(source: string): string[] {
  const statics = [...source.matchAll(new RegExp(String.raw`\bimport\s+(type\s+)?\{([^}]*)\}\s*from\s*${CLIENT_MODULE}`, 'g'))]
    .filter(match => !match[1])
    .map(match => match[2]!)
  const dynamics = [...source.matchAll(new RegExp(String.raw`\{([^}]*)\}\s*=\s*await\s+import\(\s*${CLIENT_MODULE}\s*\)`, 'g'))].map(match => match[1]!)
  return [...statics, ...dynamics]
    .flatMap(list => list.split(','))
    .map(specifier => specifier.trim())
    .filter(specifier => specifier && !/^type\s/.test(specifier))
    .map(specifier => specifier.split(/\s+as\s+|\s*:\s*/)[0]!)
}

/** Every provider call the package imports from the CLI's client (the CLI and the MCP server): what this suite must call. */
function providerCalls(): string[] {
  const names = sourceFiles('src')
    .filter(file => !file.endsWith('/polar-api.ts'))
    .flatMap(file => importedProviderCalls(readFileSync(join(root, file), 'utf8')))
  const calls = (name: string) => typeof (polarApi as Record<string, unknown>)[name] === 'function' && name !== 'polarClient' && name !== 'polarRequest'
  return [...new Set(names)].filter(calls).sort()
}

let fake: PolarFake
let deliveries: Array<{ url: string, headers: Headers, body: string }>

/** The value of a call that must answer. */
function ok<T>(name: string, result: polarApi.PolarResult<T>): T {
  if (!result.ok) throw new Error(`${name} failed: ${result.error.message}`)
  return result.value
}

/** How the provider refused a call: its status and its error code. */
const refusal = (result: polarApi.PolarResult<unknown>) => (result.ok ? null : result.error as Error & { statusCode?: number, code?: string })

beforeEach(() => {
  called.clear()
  const sink: typeof deliveries = []
  deliveries = sink
  fake = createPolarFake({
    baseUrl: BASE,
    fetcher: async (url, init) => {
      sink.push({ url, headers: new Headers(init.headers), body: String(init.body) })
      return new Response('Accepted', { status: 202 })
    },
  })
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fake.handle(new Request(input, init)))
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

async function sync() {
  return syncBillingCatalog(catalog, { rootDir: root, environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {}, webhookUrl: ENDPOINT })
}

/** Pay a checkout on its page, as a person would. */
async function pay(url: string) {
  const response = await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': BASE } }))
  expect(response.status).toBe(303)
  return response.headers.get('location')
}

interface Row { id: string, [field: string]: unknown }
interface Page<Item = Row> { items: Item[] }
interface Checkout { id: string, url: string, clientSecret: string, totalAmount: number, currency: string }
interface Grant { benefitId: string, benefitType: string, properties: Record<string, unknown> }
interface State { activeSubscriptions: Array<{ id: string, productId: string }>, activeMeters: Row[], grantedBenefits: Grant[] }
interface Order { id: string, billingReason: string, metadata: Record<string, string>, isInvoiceGenerated: boolean }

/** A customer, a checkout and its payment: the subscription the tests below start from. */
async function subscribe(productId: string, externalId: string) {
  await polarCall('POST', 'customers/', { email: 'ada@example.com', externalId })
  await pay(ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [productId], externalCustomerId: externalId })).url)
}

describe('the drift check\'s reading of the sources', () => {
  it('counts aliased, multi-line and dynamic imports from the client, and never a type-only one', () => {
    const source = [
      'import type { Product } from \'./polar-api\'',
      'import {\n  productsList as listProducts,\n  type PolarClient,\n} from \'../cli/billing/polar-api\'',
      'import { POLAR_API_URLS } from \'./polar-api\'',
      'import { metersList } from \'./meters\'',
      'const { refundsCreate } = await import(\'./billing/polar-api\')',
    ].join('\n')
    expect(importedProviderCalls(source)).toEqual(['productsList', 'POLAR_API_URLS', 'refundsCreate'])
  })
})

describe('the fake provider through the fetch client', () => {
  it('answers every provider call the package makes, in the shapes the package reads', async () => {
    const cli = fakePolar()
    // The CLI's catalog sync and doctor read, through their own clients.
    const synced = await sync()
    expect(synced.ids.products.pro).toBe(stableId('product', 'pro'))
    expect(synced.ids.meters.credits?.meterId).toBe(stableId('meter', 'credits'))
    expect(synced.ids).not.toHaveProperty('gifts')
    expect(synced.webhook).toMatchObject({ created: true, secret: expect.stringMatching(/^whsec_/) })
    expect((await sync()).log.filter(entry => entry.action === 'created')).toEqual([])
    // A plan's quotas changed: the sync pushes them to the benefit carrying them.
    const raised = await syncBillingCatalog({ ...catalog, plans: { ...catalog.plans, pro: { ...catalog.plans!.pro!, quotas: { projects: 4 } } } }, { rootDir: root, environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
    expect(raised.log).toContainEqual(expect.objectContaining({ action: 'updated', kind: 'benefit', key: 'pro-quotas' }))
    const organization = await readBillingOrganizationState({ accessToken: 'polar_oat_fake', environment: 'sandbox' })
    expect(organization).toMatchObject({ preventTrialAbuse: true, checkoutLinks: [] })
    // doctor --fix at the provider: the settings turned on, the endpoint back on with every event, then env rotate's reset.
    const fixing = providerClient('polar_oat_fake', 'sandbox')
    const settings = (await readProviderOrganization(fixing))!
    const endpoint = (await readProviderEndpoint(fixing, ENDPOINT))!
    await applyProviderChanges(fixing, { organization: settings, endpoint: { ...endpoint, enabled: false, events: [] } }, [
      ...planSettingChanges({ plans: { pro: { name: 'Pro', price: { month: 900 }, trial: { days: 7 } } } } as never, { ...settings, subscriptionSettings: { ...settings.subscriptionSettings, preventTrialAbuse: false } }),
      { key: 'webhook-enabled', finding: 'billing-webhook-enabled', description: '' },
      { key: 'webhook-events', finding: 'billing-webhook-events', description: '' },
    ])
    expect((await readProviderOrganization(fixing))!.customerEmailSettings).toMatchObject({ subscriptionPastDue: true, subscriptionTrialConversionReminder: true })
    const reset = ok('secret reset', await polarApi.webhooksResetWebhookEndpointSecret(fixing, { id: endpoint.id }))
    expect(reset.secret).not.toBe(synced.webhook!.secret)
    const pack = synced.ids.products.credits500!
    ok('product update', await polarApi.productsUpdate(cli, { id: pack, productUpdate: { prices: [{ amountType: 'fixed', priceAmount: 2000 }] } }))

    // Customers: a team keyed by its entity, its owner a member, a portal session for the owner.
    const team = ok('customer create', await polarCall<Row>('POST', 'customers/', { type: 'team', externalId: 'org_1', name: 'Acme', owner: { email: 'ada@example.com', name: 'Ada', externalId: 'user_1' }, metadata: { userId: 'org_1' } }))
    expect((await polarCall('POST', 'customers/', { type: 'team', externalId: 'org_1', name: 'Again' })).ok).toBe(false)
    expect(ok('customer read', await polarCall<Row>('GET', 'customers/external/org_1')).id).toBe(team.id)
    expect((await polarCall('GET', 'customers/external/nobody')).ok).toBe(false)
    // The CLI's own reads of it: by id (doctor's mappings), and listed (the MCP server).
    expect(ok('customer get', await polarApi.customersGet(cli, { id: team.id }))).toMatchObject({ id: team.id, externalId: 'org_1', createdAt: expect.any(String) })
    ok('customer create', await polarCall('POST', 'customers/', { email: 'solo@example.com', metadata: {} }))
    expect(ok('customer list', await polarCall<Page>('GET', 'customers/', undefined, { email: 'SOLO@example.com', limit: 1 })).items).toHaveLength(1)
    expect(ok('customer list', await polarApi.customersList(cli, { query: 'solo', limit: 20 })).result.items.map(customer => customer.email)).toEqual(['solo@example.com'])
    ok('customer update', await polarCall('PATCH', `customers/${team.id}`, { metadata: { userId: 'org_1', tier: 'gold' } }))
    const [owner] = ok('member list', await polarCall<Page>('GET', 'members/', undefined, { customer_id: team.id, limit: 100 })).items
    expect(owner).toMatchObject({ role: 'owner', externalId: 'user_1' })
    const session = ok('portal session', await polarCall<{ customerPortalUrl: string }>('POST', 'customer-sessions/', { customerId: team.id, memberId: owner!.id, returnUrl: 'http://localhost:3000/settings' }))
    expect(session.customerPortalUrl).toMatch(`${BASE}/portal/`)

    // A paid checkout: the subscription, its features, and the events the deployment reads.
    const checkout = ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [synced.ids.products.pro!], externalCustomerId: 'org_1', successUrl: 'http://localhost:3000/billing?checkout_id={CHECKOUT_ID}', allowDiscountCodes: true, metadata: { utm_source: 'news' } }))
    expect(checkout.url).toBe(`${BASE}/checkout/${checkout.id}`)
    expect(await pay(checkout.url)).toBe(`http://localhost:3000/billing?checkout_id=${checkout.id}`)
    const state = ok('customer state', await polarCall<State>('GET', 'customers/external/org_1/state'))
    expect(state.activeSubscriptions.map(entry => entry.productId)).toEqual([synced.ids.products.pro])
    // No provider credits: the credit ledger grants them, and the meter counts what it mirrors.
    expect(state.activeMeters).toEqual([])
    // The plan's feature and the benefit carrying its quotas are both feature flags.
    expect(state.grantedBenefits.map(grant => grant.benefitType).sort()).toEqual(['feature_flag', 'feature_flag'])
    const keys = await Promise.all(state.grantedBenefits.map(async grant => ok('benefit read', await polarCall<{ metadata: { key: string } }>('GET', `benefits/${grant.benefitId}`)).metadata.key))
    expect(keys.sort()).toEqual(['priority', 'pro-quotas'])
    // The MCP server's subscriptions, live ones by customer.
    expect(ok('subscription list', await polarApi.subscriptionsList(cli, { customerId: team.id, active: true, limit: 20 })).result.items).toMatchObject([{ productId: synced.ids.products.pro, status: 'active', cancelAtPeriodEnd: false }])
    expect(ok('subscription list', await polarApi.subscriptionsList(cli, { customerId: team.id, active: false, limit: 20 })).result.items).toEqual([])

    // Usage: ingested once per external id, counted against the meter.
    const usage = { name: 'credits', externalCustomerId: 'org_1', metadata: { amount: 3 }, externalId: 'spend-1' }
    expect(ok('event ingest', await polarCall('POST', 'events/ingest', { events: [usage] }))).toEqual({ inserted: 1, duplicates: 0 })
    expect(ok('event ingest', await polarCall('POST', 'events/ingest', { events: [usage] }))).toEqual({ inserted: 0, duplicates: 1 })
    expect(ok('customer state', await polarCall<State>('GET', 'customers/external/org_1/state')).activeMeters[0]).toMatchObject({ meterId: synced.ids.meters.credits!.meterId, creditedUnits: 0, consumedUnits: 3 })
    const events = ok('event list', await polarCall<Page>('GET', 'events/', undefined, { external_customer_id: 'org_1', meter_id: synced.ids.meters.credits!.meterId, page: 1, limit: 10, sorting: '-timestamp' }))
    expect(events.items).toHaveLength(1)
    // The MCP server's events, by name, their metadata as sent.
    expect(ok('event list', await polarApi.eventsList(cli, { name: 'credits', limit: 20 })).result.items).toMatchObject([{ name: 'credits', externalCustomerId: 'org_1', metadata: { amount: 3 } }])
    // The admin console's Revenue view: the meter's quantities, and the metrics over a window.
    const today = new Date().toISOString().slice(0, 10)
    const quantities = ok('meter quantities', await polarApi.metersQuantities(cli, { id: synced.ids.meters.credits!.meterId, startTimestamp: new Date(Date.now() - 86_400_000), endTimestamp: new Date(Date.now() + 1000), interval: 'day' }))
    expect(quantities.total).toBe(3)
    const metrics = ok('metrics', await polarCall<{ periods: unknown[], totals: { monthlyRecurringRevenue: number } }>('GET', 'metrics/', undefined, { start_date: today, end_date: today, interval: 'day', metrics: ['monthly_recurring_revenue', 'checkouts'] }))
    expect(metrics.periods).toHaveLength(1)
    expect(metrics.totals.monthlyRecurringRevenue).toBeGreaterThan(0)
    expect(ok('metric limits', await polarCall<{ minDate: string }>('GET', 'metrics/limits')).minDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    // A discount code applied on the checkout through its client secret; an unknown one refused.
    ok('discount create', await polarApi.discountsCreate(cli, { type: 'percentage', basisPoints: 1000, duration: 'once', name: 'Launch', code: 'SAVE10' }))
    const packCheckout = ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [pack], externalCustomerId: 'org_1', allowDiscountCodes: true }))
    const applied = ok('checkout update', await polarCall<Checkout>('PATCH', `checkouts/client/${packCheckout.clientSecret}`, { discountCode: 'save10' }))
    expect(applied.totalAmount).toBe(1800)
    expect(refusal(await polarCall('PATCH', `checkouts/client/${packCheckout.clientSecret}`, { discountCode: 'NOPE' }))?.statusCode).toBe(422)

    // A code-free, single-use 100% discount: a $0 checkout the server confirms, then used up.
    const gift = ok('discount create', await polarApi.discountsCreate(cli, { type: 'percentage', basisPoints: 10_000, duration: 'once', maxRedemptions: 1, products: [pack], name: 'gift-1', metadata: { giftId: 'gift-1' } }))
    const claim = ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [pack], externalCustomerId: 'org_1', discountId: gift.id, allowDiscountCodes: false, metadata: { giftId: 'gift-1', phase: 'claim' } }))
    expect(claim.totalAmount).toBe(0)
    expect(ok('checkout confirm', await polarCall<{ status: string }>('POST', `checkouts/client/${claim.clientSecret}/confirm`, {})).status).toBe('confirmed')
    expect(ok('discount read', await polarCall<{ redemptionsCount: number }>('GET', `discounts/${gift.id}`)).redemptionsCount).toBe(1)
    expect((await polarCall('POST', 'checkouts/', { products: [pack], externalCustomerId: 'org_1', discountId: gift.id })).ok).toBe(false)
    expect((await polarCall('POST', `checkouts/client/${packCheckout.clientSecret}/confirm`, {})).ok).toBe(false)
    expect(ok('discount list', await polarCall<Page>('GET', 'discounts/', undefined, { query: 'gift-1', limit: 10 })).items.map(entry => entry.id)).toEqual([gift.id])
    expect(ok('discount list', await polarApi.discountsList(cli, { limit: 100 })).result.items.map(entry => entry.id)).toContain(gift.id)
    ok('discount update', await polarApi.discountsUpdate(cli, { id: gift.id, discountUpdate: { endsAt: new Date() } }))
    expect(ok('discount delete', await polarCall('DELETE', `discounts/${gift.id}`))).toBeUndefined()
    expect((await polarCall('GET', `discounts/${gift.id}`)).ok).toBe(false)

    // Orders and their invoice: asked for once, then there.
    const orders = ok('order list', await polarCall<Page<Order & Row>>('GET', 'orders/', undefined, { external_customer_id: ['org_1'], limit: 10, sorting: '-created_at' })).items
    expect(orders.map(order => order.billingReason).sort()).toEqual(['purchase', 'subscription_create'])
    const claimOrder = orders.find(order => order.metadata.phase === 'claim')!
    expect(claimOrder).toMatchObject({ netAmount: 0, discountId: gift.id, customer: { externalId: 'org_1' } })
    const order = orders.find(entry => entry.billingReason === 'subscription_create')!
    expect(ok('order read', await polarCall<Order>('GET', `orders/${order.id}`)).isInvoiceGenerated).toBe(false)
    expect((await polarCall('GET', `orders/${order.id}/invoice`)).ok).toBe(false)
    ok('invoice generation', await polarCall('POST', `orders/${order.id}/invoice`))
    expect(ok('invoice read', await polarCall<{ url: string }>('GET', `orders/${order.id}/invoice`)).url).toBe(`${BASE}/invoices/${order.id}`)

    // A refund that revokes what the claim granted.
    const refund = ok('refund create', await polarCall('POST', 'refunds/', { orderId: order.id, reason: 'customer_request', amount: 1000, revokeBenefits: false }))
    expect(refund).toMatchObject({ amount: 1000, status: 'succeeded' })
    expect(ok('order read', await polarCall('GET', `orders/${order.id}`))).toMatchObject({ status: 'partially_refunded', refundableAmount: 1900 })
    // As the provider does: a subscription's order refunds money, never its benefits.
    expect((await polarCall('POST', 'refunds/', { orderId: order.id, reason: 'customer_request', amount: 100, revokeBenefits: true })).ok).toBe(false)
    expect(fake.state.orders[order.id]).toMatchObject({ refundedAmount: 1000 })

    // The subscription lifecycle: a plan change, a cancellation undone, a revocation.
    const subscriptionId = state.activeSubscriptions[0]!.id
    const update = (body: Record<string, unknown>) => polarCall<Row>('PATCH', `subscriptions/${subscriptionId}`, body)
    expect(ok('subscription update', await update({ productId: synced.ids.products.team! })).productId).toBe(synced.ids.products.team)
    expect(ok('subscription update', await update({ cancelAtPeriodEnd: true, customerCancellationReason: 'too_expensive' }))).toMatchObject({ cancelAtPeriodEnd: true, customerCancellationReason: 'too_expensive' })
    expect(ok('subscription update', await update({ cancelAtPeriodEnd: false })).cancelAtPeriodEnd).toBe(false)
    expect(ok('subscription update', await update({ revoke: true })).status).toBe('canceled')
    expect((await update({ cancelAtPeriodEnd: true })).ok).toBe(false)

    // The free plan, subscribed to without a checkout, and a pack priced in a second currency.
    const widened = await syncBillingCatalog({
      ...catalog,
      plans: { ...catalog.plans, free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 10 } } },
      packs: { credits500: { ...catalog.packs!.credits500!, price: { usd: 2000, eur: 1800 } } },
    }, { rootDir: root, environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
    expect(widened.ids).toMatchObject({ free: 'free', currency: 'usd' })
    expect(widened.log).toContainEqual(expect.objectContaining({ action: 'updated', key: 'credits500', note: 'adds its price in eur' }))
    const free = widened.ids.plans!.free!.month!
    ok('customer create', await polarCall('POST', 'customers/', { type: 'team', externalId: 'org_2', name: 'Free', owner: { email: 'grace@example.com', name: 'Grace', externalId: 'user_2' }, metadata: { userId: 'org_2' } }))
    // Never a paid product, and once per customer: the second is refused.
    expect((await polarCall('POST', 'subscriptions/', { productId: synced.ids.products.pro!, externalCustomerId: 'org_2' })).ok).toBe(false)
    const freeSubscription = ok('subscription create', await polarCall<Row>('POST', 'subscriptions/', { productId: free, externalCustomerId: 'org_2' }))
    expect(freeSubscription).toMatchObject({ status: 'active', amount: 0, productId: free })
    // A subscription read by id, as a plan pass is followed; one the provider does not know is not found.
    expect(ok('subscription read', await polarCall<Row>('GET', `subscriptions/${freeSubscription.id}`)).productId).toBe(free)
    expect((await polarCall('GET', 'subscriptions/sub_unknown')).ok).toBe(false)
    expect((await polarCall('POST', 'subscriptions/', { productId: free, externalCustomerId: 'org_2' })).ok).toBe(false)
    // The free plan's credits are the credit ledger's too: the provider credits nothing.
    expect(ok('customer state', await polarCall<State>('GET', 'customers/external/org_2/state')).activeMeters).toEqual([])
    // A checkout in the second currency pays its price there, and upgrades the free plan in place.
    const euros = ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [pack], externalCustomerId: 'org_2', currency: 'eur' }))
    expect(euros).toMatchObject({ totalAmount: 1800, currency: 'eur' })
    expect((await polarCall('POST', 'checkouts/', { products: [synced.ids.products.pro!], externalCustomerId: 'org_2', currency: 'gbp' })).ok).toBe(false)
    const upgrade = ok('checkout create', await polarCall<Checkout>('POST', 'checkouts/', { products: [synced.ids.products.pro!], externalCustomerId: 'org_2', subscriptionId: freeSubscription.id }))
    await pay(upgrade.url)
    expect(fake.state.subscriptions[freeSubscription.id]).toMatchObject({ productId: synced.ids.products.pro, amount: 2900, status: 'active' })
    // Only a free subscription is upgraded through a checkout.
    expect((await polarCall('POST', 'checkouts/', { products: [synced.ids.products.team!], externalCustomerId: 'org_2', subscriptionId: freeSubscription.id })).ok).toBe(false)

    // An account's erasure: its member leaves a team that stays, and the
    // customer of a workspace that goes with it is deleted and anonymized,
    // its plan revoked with the deletion already on it, then reads as gone.
    ok('member removal', await polarCall('DELETE', 'customers/external/org_1/members/user_1'))
    expect(ok('member list', await polarCall<Page>('GET', 'members/', undefined, { customer_id: team.id, limit: 100 })).items).toEqual([])
    expect((await polarCall('DELETE', 'customers/external/org_1/members/user_1')).ok).toBe(false)
    deliveries.length = 0
    ok('customer erasure', await polarCall('DELETE', 'customers/external/org_2', undefined, { anonymize: true }))
    expect(fake.state.subscriptions[freeSubscription.id]).toMatchObject({ status: 'canceled' })
    expect((await polarCall('GET', 'customers/external/org_2')).ok).toBe(false)
    expect((await polarCall('DELETE', 'customers/external/org_2', undefined, { anonymize: true })).ok).toBe(false)
    await fake.idle()
    const revoked = deliveries.map(delivery => JSON.parse(delivery.body) as { type: string, data: { customer?: { deleted_at?: string | null, name?: string | null } } }).find(event => event.type === 'subscription.revoked')
    expect(revoked?.data.customer).toMatchObject({ deleted_at: expect.any(String), name: null })

    // A replay: the provider sends the same event again, under the same id, signed afresh.
    const first = deliveries.at(-1)!
    deliveries.length = 0
    ok('redelivery', await polarCall('POST', `webhooks/events/${first.headers.get('webhook-id')!}/redeliver`))
    await fake.idle()
    expect(deliveries.map(delivery => [delivery.headers.get('webhook-id'), delivery.body])).toEqual([[first.headers.get('webhook-id'), first.body]])
    expect((await polarCall('POST', 'webhooks/events/msg_never_sent/redeliver')).ok).toBe(false)
    // The MCP server's delivery log: newest first, the event each carried and how it was answered.
    expect(ok('delivery list', await polarApi.webhooksListWebhookDeliveries(cli, { limit: 1 })).result.items).toMatchObject([{ succeeded: true, httpCode: 202, createdAt: expect.any(String), webhookEvent: { type: JSON.parse(first.body).type } }])

    // A customer no external id keys (an earlier release's) is deleted by its own id.
    const unkeyed = ok('customer create', await polarCall<Row>('POST', 'customers/', { email: 'legacy@example.com', name: 'Legacy' }))
    ok('customer erasure', await polarCall('DELETE', `customers/${unkeyed.id}`, undefined, { anonymize: true }))
    expect(fake.state.customers[unkeyed.id]).toMatchObject({ name: null, deletedAt: expect.any(Number) })
    expect((await polarCall('DELETE', `customers/${unkeyed.id}`)).ok).toBe(false)

    // The MCP server's product list, archived ones left out.
    expect(ok('product list', await polarApi.productsList(cli, { isArchived: false, limit: 100 })).result.items.map(product => product.id)).toEqual(expect.arrayContaining([synced.ids.products.pro, pack]))

    // Every provider call the CLI imports was made, and answered.
    expect([...called].sort()).toEqual(expect.arrayContaining(providerCalls()))
    expect(providerCalls().length).toBeGreaterThanOrEqual(25)
  })

  it('posts every event signed for the endpoint, in the shape the deployment\'s webhook route verifies and parses', async () => {
    // As `nuxt-backend dev` does: the deployment's endpoint first, with its own secret.
    const secret = newWebhookSecret()
    fake.ensureEndpoint(ENDPOINT, secret)
    const synced = await sync()
    expect(synced.webhook).toMatchObject({ created: false, secret })
    await subscribe(synced.ids.products.pro!, 'user_1')
    await fake.idle()
    const types = deliveries.map((delivery) => {
      expect(delivery.url).toBe(ENDPOINT)
      // What `/billing/events` does first: the one verifier checks the Standard Webhooks signature.
      expect(verifyWebhookSignature([secret], delivery.body, delivery.headers)).toBe(true)
      return (JSON.parse(delivery.body) as { type: string }).type
    })
    expect(types).toEqual(expect.arrayContaining(['product.created', 'product.updated', 'benefit.created', 'customer.created', 'checkout.created', 'checkout.updated', 'order.created', 'subscription.created', 'benefit_grant.created', 'order.paid', 'subscription.active', 'customer.state_changed']))
    // The provider's own order: the subscription before the payment, the state change last.
    expect(types.indexOf('subscription.created')).toBeLessThan(types.indexOf('order.paid'))
    expect(types.at(-1)).toBe('customer.state_changed')
  })

  it('grants the provider\'s native benefits, with what each grant holds in customer state and its webhooks', async () => {
    const secret = newWebhookSecret()
    fake.ensureEndpoint(ENDPOINT, secret)
    const synced = await sync()
    const create = async (body: Record<string, unknown>) => ok('benefit create', await polarCall<Row>('POST', 'benefits/', body))
    const native = [
      await create({ type: 'license_keys', description: 'Desktop license', properties: { prefix: 'APP' } }),
      await create({ type: 'downloadables', description: 'Templates', properties: { files: ['file_1', 'file_2'] } }),
      await create({ type: 'discord', description: 'Community', properties: { guildToken: 'guild-token', roleId: 'role_1', kickMember: false } }),
      await create({ type: 'github_repository', description: 'Source access', properties: { repositoryOwner: 'acme', repositoryName: 'app', permission: 'pull' } }),
    ]
    // A list by id, as a read of a few benefits makes it.
    expect(ok('benefit list', await polarCall<Page>('GET', 'benefits/', undefined, { id: native.map(benefit => benefit.id) })).items).toHaveLength(4)
    const pro = synced.ids.products.pro!
    ok('product benefits', await polarApi.productsUpdateBenefits(fakePolar(), { id: pro, productBenefitsUpdate: { benefits: [...fake.state.products[pro]!.benefitIds, ...native.map(benefit => benefit.id)] } }))
    await subscribe(pro, 'user_1')
    await fake.idle()
    const grants = ok('customer state', await polarCall<State>('GET', 'customers/external/user_1/state')).grantedBenefits
    const held = (type: string) => grants.find(grant => grant.benefitType === type)!.properties
    // A license key shows masked, as the provider displays it; the whole key stays at the provider.
    expect(held('license_keys')).toMatchObject({ licenseKeyId: expect.any(String), displayKey: expect.stringMatching(/^\*{4}-[0-9A-F]{6}$/) })
    expect(held('downloadables')).toEqual({ files: ['file_1', 'file_2'] })
    expect(held('discord')).toMatchObject({ roleId: 'role_1' })
    expect(held('github_repository')).toEqual({ repositoryOwner: 'acme', repositoryName: 'app', permission: 'pull' })
    // Each grant's webhook verifies and parses as the deployment reads it.
    const granted = deliveries
      .map((delivery) => {
        expect(verifyWebhookSignature([secret], delivery.body, delivery.headers)).toBe(true)
        return JSON.parse(delivery.body) as { type: string, data: unknown }
      })
      .filter(event => event.type === 'benefit_grant.created')
      .map(event => (event.data as { benefit: { type: string } }).benefit.type)
    expect(granted).toEqual(expect.arrayContaining(['license_keys', 'downloadables', 'discord', 'github_repository']))
  })

  it('keeps the provider\'s subscription rules: one cancellation, a change cleared only when scheduled, a failed payment and a pause', async () => {
    const synced = await sync()
    await subscribe(synced.ids.products.pro!, 'user_1')
    const [subscription] = Object.values(fake.state.subscriptions)
    const id = subscription!.id
    const update = (body: Record<string, unknown>) => polarCall<Row>('PATCH', `subscriptions/${id}`, body)
    const clock = async (action: string) => (await (await fake.handle(new Request(`${BASE}/_fake/clock`, { method: 'POST', body: JSON.stringify({ action }) }))).json()) as { changed: number }

    // Uncanceled only once set to cancel; canceled once, its reason with it.
    expect(refusal(await update({ cancelAtPeriodEnd: false }))?.statusCode).toBe(409)
    expect(ok('subscription update', await update({ cancelAtPeriodEnd: true, customerCancellationReason: 'unused', customerCancellationComment: 'Busy month' }))).toMatchObject({ customerCancellationReason: 'unused', customerCancellationComment: 'Busy month' })
    expect(refusal(await update({ cancelAtPeriodEnd: true, customerCancellationReason: 'too_expensive' }))).toMatchObject({ statusCode: 403, code: 'AlreadyCanceledSubscription' })
    expect(ok('subscription update', await update({ cancelAtPeriodEnd: false }))).toMatchObject({ cancelAtPeriodEnd: false, customerCancellationReason: null })

    // A scheduled change clears; with none scheduled the provider refuses.
    expect(refusal(await update({ pendingUpdate: null }))).toMatchObject({ statusCode: 422 })
    expect(ok('subscription update', await update({ productId: synced.ids.products.team!, prorationBehavior: 'next_period' })).pendingUpdate).toMatchObject({ productId: synced.ids.products.team })
    expect(ok('subscription update', await update({ pendingUpdate: null })).pendingUpdate).toBeNull()

    // A failed payment leaves it past due until the next renewal pays.
    expect(await clock('fail-payment')).toEqual({ changed: 1 })
    expect(fake.state.subscriptions[id]!.status).toBe('past_due')
    expect(await clock('renew')).toEqual({ changed: 1 })
    expect(fake.state.subscriptions[id]!.status).toBe('active')

    // Paused at the period's end, then resumed on a new, charged period.
    ok('subscription update', await update({ pauseAtPeriodEnd: true }))
    await clock('renew')
    expect(fake.state.subscriptions[id]!.status).toBe('paused')
    const charged = Object.keys(fake.state.orders).length
    expect(ok('subscription update', await update({ resume: true })).status).toBe('active')
    expect(Object.keys(fake.state.orders)).toHaveLength(charged + 1)
  })

  it('raises a chargeback on a paid order and settles it, as Polar sends and answers disputes', async () => {
    const secret = newWebhookSecret()
    fake.ensureEndpoint(ENDPOINT, secret)
    const synced = await sync()
    await subscribe(synced.ids.products.pro!, 'user_1')
    const [order] = Object.values(fake.state.orders)
    const control = async (fields: Record<string, unknown>) => (await fake.handle(new Request(`${BASE}/_fake/dispute`, { method: 'POST', body: JSON.stringify(fields) }))).json() as Promise<{ id: string }>
    await fake.idle()
    deliveries.length = 0

    const { id } = await control({ order: order!.id, status: 'early_warning' })
    expect(ok('dispute read', await polarCall('GET', `disputes/${id}`))).toMatchObject({ id, orderId: order!.id, status: 'early_warning', amount: 2900, closed: false, customer: { externalId: 'user_1' } })
    await control({ dispute: id, status: 'prevented' })
    await fake.idle()
    const sent = deliveries.map((delivery) => {
      expect(verifyWebhookSignature([secret], delivery.body, delivery.headers)).toBe(true)
      return JSON.parse(delivery.body) as { type: string, data: Record<string, unknown> }
    })
    expect(sent.map(event => event.type)).toEqual(['dispute.created', 'refund.created', 'dispute.updated', 'order.updated'])
    // Prevented: Polar refunded the order first, a refund that carries the dispute.
    expect(sent[1]!.data).toMatchObject({ reason: 'dispute_prevention', dispute: { id, status: 'prevented' } })
    expect(fake.state.orders[order!.id]).toMatchObject({ status: 'refunded', refundedAmount: 2900 })
    // What the package reads of each: one dispute, opened and then lost to the prevention, under its own id.
    expect(sent.slice(0, 3).map(event => polarEvent(event))).toMatchObject([
      { type: 'order.disputed', refund: { id, kind: 'dispute', status: 'pending', amount: 2900 } },
      { type: 'order.disputed', refund: { id, kind: 'dispute', status: 'succeeded' } },
      { type: 'order.disputed', refund: { id, kind: 'dispute', status: 'succeeded' } },
    ])
    // A closed dispute moves no more; an id the fake does not know is the provider's 404.
    expect((await fake.handle(new Request(`${BASE}/_fake/dispute`, { method: 'POST', body: JSON.stringify({ dispute: id, status: 'won' }) }))).status).toBe(422)
    expect((await polarCall('GET', 'disputes/no-such-dispute')).ok).toBe(false)
  })

  it('answers an id it does not know as the provider does, and a path it does not serve by name', async () => {
    expect(refusal(await polarCall('GET', 'orders/no-such-order'))).toMatchObject({ statusCode: 404, code: 'ResourceNotFound' })
    const unknown = await fake.handle(new Request(`${BASE}/v1/payouts/`, { headers: { authorization: 'Bearer x' } }))
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ detail: 'The fake provider does not implement GET /v1/payouts.' })
  })
})
