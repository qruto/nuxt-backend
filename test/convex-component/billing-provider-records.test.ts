/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, httpActionGeneric, httpRouter, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { signDelivery } from '../fixtures/polar-fake/deliver'
import { createModels } from '../fixtures/polar-fake/models'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import { newId, stableId } from '../fixtures/polar-fake/state'
import { toWire, type WireInput } from '../fixtures/polar-fake/wire'
import type { Catalog } from '#hub/catalog'
import { setupBilling } from '#hub/billing'
import type { CatalogIds } from '#hub/billing-records'
import { setupEmail } from '#hub/email'
import { asUser, backendTest } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { catalogItem } from '../helpers/catalog-item'

// What a verified billing delivery from the fake provider keeps in the
// billing records the subscription reads come from: a subscription through
// its changes, its dates as the provider's, and a late, older delivery that
// changes nothing.

const SITE = 'http://localhost:3000'
// https: a checkout's page is refused on any other scheme.
const FAKE = 'https://127.0.0.1:4794'
const ENDPOINT = 'https://provider-records.convex.site/billing/events'
const SECRET = signingSecret()

const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: { eventName: 'credits', property: 'amount' } },
  plans: { pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 } } },
}

const PRO = stableId('product', 'pro')
const GENERATED: CatalogIds = {
  products: { pro: PRO },
  plans: { pro: { month: PRO } },
  meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
}

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'provider-records-secret-0123456789abcdefghijkl')

const components = componentsGeneric() as unknown as { backend: { records: { subscriptionsOf: FunctionReference<'query', 'internal', { entityId: string }, Array<Record<string, unknown>>> }, audit: { list: FunctionReference<'query', 'internal', Record<string, unknown>, { page: Array<{ type: string, data: unknown }> }> } } }
const billing = setupBilling(components as never, { email: setupEmail(components as never), catalog: CATALOG, products: { sandbox: { polar: GENERATED } } })

const http = httpRouter()
http.route({ path: '/billing/events', method: 'POST', handler: httpActionGeneric((ctx, request) => billing.webhookHandler(ctx as never, request)) })

const testApp = backendTest(defineSchema({}), {
  './_generated/api.js': () => Promise.resolve({}),
  './billing.js': () => Promise.resolve(billing.api),
  './http.js': () => Promise.resolve({ default: http }),
})

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake

// The first calls of a cold run compile the whole backend.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  vi.setSystemTime(new Date('2027-04-01T08:00:00Z'))
  t = testApp()
  const app = t
  fake = createPolarFake({
    baseUrl: FAKE,
    fetcher: (url, init) => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string }),
  })
  vi.stubGlobal('fetch', routeToFake(fake, FAKE))
  fake.ensureEndpoint(ENDPOINT, SECRET)
  const { ids } = await syncBillingCatalog(CATALOG, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })
  expect(ids).toEqual(GENERATED)
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

/** The entity's subscription as the records keep it, by its id. */
const stored = async (entityId: string, subscriptionId: string) =>
  (await t.query(components.backend.records.subscriptionsOf, { entityId })).find(row => row.subscriptionId === subscriptionId) ?? null

/** A delivery of the provider's, signed with the deployment's secret, of one of the fake's models: what the provider would send. */
async function deliver(type: string, wire: 'subscription', data: WireInput<'subscription'>): Promise<number> {
  const id = `msg_${newId().replaceAll('-', '')}`
  const at = new Date()
  const body = JSON.stringify({ type, timestamp: at.toISOString(), data: toWire(wire, data) })
  const response = await t.fetch('/billing/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'webhook-id': id, 'webhook-timestamp': String(Math.floor(at.getTime() / 1000)), 'webhook-signature': signDelivery(SECRET, id, at, body) },
    body,
  })
  return response.status
}

describe('a subscription', () => {
  test('is stored through its changes, and a late delivery of an older version changes nothing', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const { url } = await ada.action(makeFunctionReference<'action'>('billing:createCheckout'), { ...catalogItem('pro'), origin: SITE, successUrl: `${SITE}/billing` }) as { url: string }
    await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
    await fake.idle()
    const record = Object.values(fake.state.subscriptions)[0]!
    expect(await stored(ada.workspaceId!, record.id)).toMatchObject({
      provider: 'polar',
      subscriptionId: record.id,
      entityId: ada.workspaceId,
      customerId: record.customerId,
      productId: PRO,
      status: 'active',
      amount: 1200,
      currency: 'usd',
      cancelAtPeriodEnd: false,
      currentPeriodStart: record.currentPeriodStart,
      currentPeriodEnd: record.currentPeriodEnd,
      trialEnd: null,
      endedAt: null,
      free: false,
    })
    const before = createModels(fake.state, FAKE).subscription(record)
    // Cancelled at the period's end in the provider's portal.
    vi.setSystemTime(Date.now() + 60_000)
    await fake.handle(new Request(`${FAKE}/v1/subscriptions/${record.id}`, { method: 'PATCH', headers: { 'authorization': 'Bearer polar_oat_fake', 'content-type': 'application/json' }, body: JSON.stringify({ cancel_at_period_end: true, customer_cancellation_reason: 'too_expensive' }) }))
    await fake.idle()
    const cancelled = { cancelAtPeriodEnd: true, providerUpdatedAt: Date.now() }
    expect(await stored(ada.workspaceId!, record.id)).toMatchObject(cancelled)
    // The activity trail has the reason they gave, which a win-back email reads.
    vi.advanceTimersByTime(1000)
    await t.finishInProgressScheduledFunctions()
    const { page } = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } })
    expect(page.find(entry => entry.type === 'billing.subscription_canceled')?.data).toEqual({ productId: PRO, reason: 'too_expensive' })
    // The version from before the cancellation, redelivered late.
    expect(await deliver('subscription.updated', 'subscription', before)).toBe(200)
    expect(await stored(ada.workspaceId!, record.id)).toMatchObject(cancelled)
  })
})
