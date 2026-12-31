/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { Catalog } from '#hub/catalog'
import { getBackendError } from '#hub/errors'
import { BILLING_CAPABILITIES } from '../../src/convex/billing/providers/capabilities'
import { CUSTOMER_BY_ADDRESS } from '../../src/convex/billing/providers/types'
import { consentMetadata, PLAN_CONSENT } from '../../src/convex/billing/consent'
import type { Order } from '../../src/convex/billing/types/options'
import type { BillingEvent, SetupBillingConfig } from '../../src/convex/billing/types/setup'
import type { BillingDomain } from '../../src/convex/billing/types/surface'
import type { Billing, Discount } from '#hub/billing-records'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { seedRecordCustomer, seedSubscription } from '../helpers/billing-records'
import { registrationBackend } from '../helpers/registration-backend'

// The flows every adapter provider must carry the same way, through the
// billing pipeline (the route, its one mutation and the outbox runner), run
// against a fake of one provider's API and its signed webhooks: the free plan, a
// checkout, a subscription and its charge filling the plan, a pack bought,
// refunded and disputed, the portal, a cancellation taken back and ended,
// a pause, the invoice and the admin's refund. Each provider's suite
// (billing-commerce-<provider>) gives its fake, its event payloads and what
// its API was asked.

const SITE = 'http://localhost:3000'

export const CATALOG: Catalog = {
  currency: 'usd',
  meters: { credits: {} },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 30 } },
    pro: { name: 'Pro', prices: { month: 1200, year: 12000 }, meterCycle: 'month', credits: { meter: 'credits', units: 400 }, features: ['priority_queue'], quotas: { projects: 10 }, gift: { months: [1] } },
    basic: { name: 'Basic', prices: { year: 6000 }, meterCycle: 'month', credits: { meter: 'credits', units: 100 }, trial: { interval: 'day', count: 7 } },
  },
  packs: {
    credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } },
    export4k: { name: '4K export', price: 900, features: ['export_4k'] },
    lifetime: { name: 'Pro for good', price: 24900, plan: 'pro' },
  },
  features: { priority_queue: { description: 'Your strips start drawing first' }, export_4k: { description: 'Save in 4K' } },
  quotas: { projects: { description: 'Projects' } },
}

/** A public promotion as `billing sync` leaves it in the generated map, for one product. */
export const promotions = (productId: string): Record<string, Discount> => ({ launch: { id: 'disc_launch', name: 'Launch', code: 'LAUNCH', percentOff: 20, duration: 'once', productIds: [productId] } })

/** Polar's own id of the catalog's `credits` meter. */
export const POLAR_METER = '7d1e5b0c-6f4a-4b3d-9c2e-a1b2c3d4e5f6'

/** One call the fake API took. */
/** One request to a fake API: `key` is its idempotency key, where it sent one. */
export interface FakeCall { method: string, path: string, query: URLSearchParams, body: Record<string, unknown>, key?: string }

/** A provider's fake API: what it was asked, the subscriptions it holds by id, and its other objects (orders, refunds, disputes) by id. */
export interface FakeApi {
  calls: FakeCall[]
  subscriptions: Record<string, Record<string, unknown>>
  objects: Record<string, Record<string, unknown>>
  /** The address of the one customer it has, where a customer is known by it: Ada's. */
  address: string
}

/** A webhook event, before it is wrapped and signed. */
export interface FakeEvent { type: string, object: Record<string, unknown> }

/** A pack of the catalog, by its key: credits, a feature for good, and a plan for good. */
export type SoldPack = 'credits100' | 'export4k' | 'lifetime'

/** What each pack costs, in cents. */
export const PACK_PRICES: Record<SoldPack, number> = { credits100: 500, export4k: 900, lifetime: 24900 }

/** What one provider's suite gives the shared flows. */
export interface ProviderFixture {
  name: 'polar' | 'stripe' | 'dodo' | 'creem'
  /** The path a checkout is created at, where it is not `checkouts` (Stripe's `checkout/sessions`). */
  checkoutPath?: string
  /** The catalog keys' provider ids. */
  ids: Record<'pro' | 'pro:year' | 'basic:year' | SoldPack, string>
  /** Stub `fetch` with the provider's API. */
  fake: () => FakeApi
  /** Hold an event's object where the fake API answers it, as the provider holds it once it sends the event. */
  hold: (event: FakeEvent, api: FakeApi) => void
  /** The delivery `/billing/events` takes: its body and signed headers. */
  delivery: (event: FakeEvent, id: string) => Promise<{ body: string, headers: Record<string, string> }>
  events: {
    /** The entity's subscription to the monthly Pro price, as the API and the webhooks carry it. */
    subscription: (entityId: string, fields?: Record<string, unknown>) => Record<string, unknown>
    /** The same, to a yearly price: Pro's, or Basic's. */
    yearly: (entityId: string, plan?: 'pro' | 'basic') => Record<string, unknown>
    /** The subscription renewed: its period now ends at `periodEnd` (epoch ms). */
    renewed: (subscription: Record<string, unknown>, periodEnd: number) => Record<string, unknown>
    created: (subscription: Record<string, unknown>) => FakeEvent
    updated: (subscription: Record<string, unknown>) => FakeEvent
    ended: (subscription: Record<string, unknown>) => FakeEvent
    /** The subscription's paid charge, an order of `orderId`. */
    charge: (subscription: Record<string, unknown>, orderId: string) => FakeEvent
    /** A paid pack, of 100 credits unless named, its checkout's metadata beside the entity (a gift's `giftId`). */
    pack: (entityId: string, orderId: string, metadata?: Record<string, string>, pack?: SoldPack) => FakeEvent
    refund: (orderId: string, refundId: string) => FakeEvent
    dispute: (orderId: string) => FakeEvent
    /** That dispute closed, won or lost. Creem sends no outcome. */
    disputeClosed?: (orderId: string, outcome: 'won' | 'lost') => FakeEvent
  }
  /** What a plan checkout's payment sends: its charge, naming the checkout where the provider's does (Dodo), and the checkout's own event where it does not (Creem). */
  checkoutPaid: (subscription: Record<string, unknown>, orderId: string) => FakeEvent[]
  /** Hold the provider's answer for the checkout the app opened last, paid by `orderId` (held already), as a return reads it. */
  paidCheckout: (api: FakeApi, orderId: string) => void
  /** The checkout the API was asked for: its product and the entity in its metadata. */
  checkoutOf: (call: FakeCall) => { productId: unknown, entityId: unknown }
  portalUrl: string
  /** The call a cancellation at the period's end makes, a take-back, an immediate one, and a pause. */
  lifecycle: { cancel: (call: FakeCall) => boolean, uncancel: (call: FakeCall) => boolean, cancelNow: (call: FakeCall) => boolean, pause: (call: FakeCall) => boolean }
  /** Whether the provider answers an invoice through its API. */
  invoices: boolean
  /** What an admin's refund of `order_plan_1` asks the provider's API for, `false` where it has none. */
  refunds: false | Record<string, unknown>
  /**
   * A month of Pro as a gift, where the suite's billing holds its purchase
   * product (`billing sync` writes it as `passes`): the product, and the
   * paid order of it for the gift's purchaser.
   */
  passGift?: { productId: string, paid: (entityId: string, orderId: string, giftId: string) => FakeEvent }
}

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

const SCAFFOLD = '../fixtures/registration/backend/'
const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = backendTest(defineSchema({}), { ...scaffold, [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}) })

/**
 * The steps a paid order runs through (`consent`, `referral`, `gift`) and
 * the app's hook (`hook`), each made to throw at its next run, once, by
 * naming it here; `ran` records each step the wrapped module went on to run.
 * The suites' mocks of the lifecycle, referral and gift modules wrap the
 * steps with {@link step}.
 */
export const tripwires = { armed: new Set<string>(), ran: [] as string[], /** The orders whose soft opt-in was asked for. */ optIns: [] as unknown[] }

/** The templates the suite's billing sent, with their data. */
const sentEmails: Array<{ name: string, data: unknown }> = []

/** The subscription changes the app's `billing:event` hook heard, in the suites that record them here. */
export const heardChanges: string[] = []

/** The app's email, each template it sends recorded in {@link sentEmails}. */
export function recordEmails(email: SetupBillingConfig['email']): SetupBillingConfig['email'] {
  return { ...email, sendTemplate: async (ctx, name, data, options) => {
    sentEmails.push({ name, data })
    return email.sendTemplate(ctx, name, data, options)
  } }
}

/** Throw once when `name` is armed. */
export function trip(name: string): void {
  if (tripwires.armed.delete(name)) throw new Error(`${name} failed once`)
}

/** `run`, thrown once first when `name` is armed, and recorded when it runs. */
export function step<Args extends unknown[], R>(name: string, run: (...args: Args) => Promise<R>): (...args: Args) => Promise<R> {
  return async (...args) => {
    trip(name)
    tripwires.ran.push(name)
    return run(...args)
  }
}

/** The metadata a checkout the app opened for the entity leaves on what it sells, where the provider knows a customer by the address (Dodo, Creem): the suite's `signUp` opens one for each workspace. */
export const soldTo = (entityId: string): Record<string, string> => ({ entity_id: entityId, checkout_key: `key_${entityId}` })

/** Answer `value` as the providers answer JSON. */
export const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } })

/**
 * A form body as nested values, as Stripe reads one: `a[b][0][c]=1` is
 * `{ a: { b: [{ c: '1' }] } }`. Every value stays a string.
 */
function formBody(form: URLSearchParams): Record<string, unknown> {
  const root: Record<string, unknown> = {}
  for (const [key, value] of form) {
    const [head, ...rest] = key.split('[').map(part => part.replace(/\]$/, ''))
    let node: Record<string, unknown> = root
    const path = [head!, ...rest]
    path.forEach((part, index) => {
      if (index === path.length - 1) {
        node[part] = value
        return
      }
      node[part] ??= /^\d+$/.test(path[index + 1]!) ? [] : {}
      node = node[part] as Record<string, unknown>
    })
  }
  return root
}

/** A request's body as the fake reads it: JSON, or a form. */
function bodyOf(body: RequestInit['body']): Record<string, unknown> {
  if (body instanceof URLSearchParams) return formBody(body)
  if (typeof body !== 'string') return {}
  return body.trimStart().startsWith('{') ? JSON.parse(body) as Record<string, unknown> : formBody(new URLSearchParams(body))
}

/** Stub `fetch` for one host: each call recorded, then answered by `answer`, a 404 when it answers nothing. */
export function stubApi(host: string, prefix: string, answer: (call: FakeCall, state: FakeApi) => Response | undefined): FakeApi {
  const state: FakeApi = { calls: [], subscriptions: {}, objects: {}, address: 'ada@example.com' }
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host !== host) throw new Error(`unexpected fetch to ${url.host}`)
    const key = new Headers(init.headers).get('idempotency-key') ?? undefined
    const call: FakeCall = { method: init.method ?? 'GET', path: url.pathname.slice(prefix.length).replace(/\/$/, ''), query: url.searchParams, body: bodyOf(init.body), ...(key ? { key } : {}) }
    state.calls.push(call)
    return answer(call, state) ?? new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404 })
  })
  return state
}

/** The shared flows, against `fixture`'s provider. `built` is where the suite's mocked `setupBilling` keeps what it built. */
export function commerceSuite(fixture: ProviderFixture, built: { billing: BillingDomain | undefined, heard?: BillingEvent[] }) {
  let t: TestConvex<ReturnType<typeof defineSchema>>
  let api: FakeApi
  type Caller = Awaited<ReturnType<typeof asUser>>
  const { events } = fixture
  const CHECKOUTS = fixture.checkoutPath ?? 'checkouts'
  /** Whether the provider pauses a subscription at all (Stripe's Managed Payments does not). */
  const pauses = BILLING_CAPABILITIES[fixture.name].pause !== 'none'
  /** A pause as the provider takes one: until a date two months on where it pauses only until one (Polar, Dodo), else until resumed. */
  const pause = () => BILLING_CAPABILITIES[fixture.name].pause === 'until-date' ? { resumesAt: Date.now() + 60 * 24 * 3600 * 1000 } : {}
  /** The order a refund call takes back: Dodo's `payment_id`, Stripe's `payment_intent`, Polar's `order_id`, Creem's `transaction_id`. */
  const refundedOrder = (call: FakeCall) => call.body.payment_id ?? call.body.payment_intent ?? call.body.order_id ?? call.body.transaction_id

  /**
   * Deliver an event, the provider holding its object as it says first, and
   * run the outbox it filled. A `late` one arrives after the provider moved
   * on: its object is not what the provider holds.
   */
  const deliver = async (event: FakeEvent, id = `evt_${crypto.randomUUID()}`, late = false) => {
    if (!late) fixture.hold(event, api)
    const { body, headers } = await fixture.delivery(event, id)
    const answer = await t.fetch('/billing/events', { method: 'POST', body, headers })
    await t.action(internalFn('backend:runBillingEffects'), {})
    return answer
  }
  const spend = (caller: Caller, times: number) => t.run(async (ctx) => {
    for (let spent = 0; spent < times; spent++) await built.billing!.spendCredits(ctx as never, { userId: caller.workspaceId!, meter: 'credits', name: 'credits' })
  })
  const credits = async (caller: Caller) => ((await caller.query(fn<'query'>('backend:getCredits'), {})) as { meters: Array<{ name?: string, balance: number }> } | null)?.meters.find(meter => meter.name === 'credits')?.balance
  const features = (caller: Caller) => caller.query(fn<'query'>('backend:getFeatures'), {}) as Promise<{ plans: string[], benefits: Array<{ metadata?: Record<string, unknown> }>, quotas: Record<string, { limit: number | 'unlimited' }> } | null>
  const current = async (caller: Caller) => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.subscription ?? null
  /** Run what the deliveries scheduled to run now (the credit cycle), never what waits for a later month. */
  const runScheduledNow = async () => {
    vi.advanceTimersByTime(1)
    await t.finishInProgressScheduledFunctions()
  }
  // `null` for a call that went through; a failure that is no backend refusal fails the test.
  const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => {
    const refused = getBackendError(error)
    if (!refused) throw error
    return refused
  })

  /** The paid order's activity entries and notifications, as Ada's workspace and inbox hold them. */
  const orderTrail = async (caller: Caller, orderId: string) => {
    const audit = (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: caller.workspaceId!, viewerId: caller.userId }, paginationOpts: { numItems: 100, cursor: null } }))
      .page.filter(entry => entry.type === 'billing.order_paid' && entry.targetId === orderId).length
    const inbox = (await t.query(components.backend.notifications.list, { userId: caller.userId, paginationOpts: { numItems: 100, cursor: null } }))
      .page.filter(entry => entry.type === 'billing.order_paid' && entry.targetId === orderId).length
    return { audit, inbox }
  }
  /** The checkouts the app asked the provider to open. */
  const opened = () => api.calls.filter(call => call.path === CHECKOUTS && call.method === 'POST')
  /** The return id the app put on the last checkout's success URL. */
  const lastReturnId = () => /checkout_return=([\w-]+)/.exec(JSON.stringify(opened().at(-1)!.body))?.[1]
  /** The abandoned checkouts Ada's workspace's activity holds. */
  const abandoned = async (caller: Caller) => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: caller.workspaceId!, viewerId: caller.userId }, paginationOpts: { numItems: 100, cursor: null } }))
    .page.filter(entry => entry.type === 'billing.checkout_abandoned').length
  /** A day and more on (past a checkout's lifetime and its grace), the outbox run twice: what a day of runs sees. */
  const dayLater = async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3600_000 })
    try {
      await t.action(internalFn('backend:runBillingEffects'), {})
      await t.action(internalFn('backend:runBillingEffects'), {})
    }
    finally {
      vi.useRealTimers()
    }
  }
  /** Past the first retry's backoff (30 s), short of the second's, the outbox run again. */
  const retry = async () => {
    vi.setSystemTime(Date.now() + 60_000)
    await t.action(internalFn('backend:runBillingEffects'), {})
  }

  /** How often a subscription was cancelled at once at the provider. */
  const cancelled = (id: string) => api.calls.filter(call => call.path.startsWith(`subscriptions/${id}`) && (call.method === 'DELETE' || call.path.endsWith('/cancel') || call.body.status === 'cancelled' || call.body.revoke === true)).length
  /** The subscription moved to another yearly plan, its period kept: only the fields that name the plan (and Creem's version) change. */
  const onPlan = (subscription: Record<string, unknown>, plan: 'pro' | 'basic') => {
    const named = events.yearly(String((subscription.metadata as Record<string, unknown>).entity_id), plan)
    const fields = ['product_id', 'product', 'recurring_pre_tax_amount', 'updated_at', 'items'].filter(key => key in named)
    return { ...subscription, ...Object.fromEntries(fields.map(key => [key, named[key]])) }
  }
  /** A signed-in user. Their workspace paid a checkout of the app's before: the fakes' events carry its key ({@link soldTo}). */
  const signUp = async (options: Parameters<typeof asUser>[1]): Promise<Caller> => {
    const user = await asUser(t, options)
    if (user.workspaceId && CUSTOMER_BY_ADDRESS.has(fixture.name)) {
      const key = soldTo(user.workspaceId).checkout_key!
      await t.mutation(components.backend.records.recordCheckout, { provider: fixture.name, entityId: user.workspaceId, productId: 'earlier', key, checkoutId: `earlier_${key}`, url: SITE, expiresAt: null })
      await t.mutation(components.backend.pipeline.settleCheckout, { provider: fixture.name, key, status: 'completed' })
    }
    return user
  }
  /** Ada on the free plan. */
  const freeAda = async () => {
    const ada = await signUp({ email: 'ada@example.com' })
    expect(await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })).toBe('started')
    return ada
  }
  /** Ada subscribed to Pro, its first charge paid. */
  /** A subscription left at its first payment, with no period yet: Dodo `pending`, else `incomplete`. */
  const unpaidSubscription = (ada: { workspaceId?: string | null }) => fixture.name === 'dodo'
    ? { ...events.subscription(ada.workspaceId!), subscription_id: 'sub_unpaid', status: 'pending', next_billing_date: null }
    : { ...events.subscription(ada.workspaceId!), id: 'sub_unpaid', status: 'incomplete', current_period_start_date: null, current_period_end_date: null }

  const subscribedAda = async () => {
    const ada = await freeAda()
    const subscription = events.subscription(ada.workspaceId!)
    api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
    expect((await deliver(events.created(subscription))).status).toBe(200)
    expect((await deliver(events.charge(subscription, 'order_plan_1'))).status).toBe(200)
    return { ada, subscription }
  }

  beforeAll(async () => {
    for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
    // Loaded once, before any function runs: defineBackend builds the one billing every packaged function reads.
    const backend = await registrationBackend<{ billing: unknown }>()
    expect(built.billing).toBeDefined()
    expect(backend.billing).toBe(built.billing)
  })

  afterAll(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  beforeEach(async () => {
    built.heard?.splice(0)
    sentEmails.splice(0)
    heardChanges.splice(0)
    t = testApp()
    api = fixture.fake()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe(`billing on ${fixture.name} (BILLING_PROVIDER=${fixture.name})`, { timeout: 30_000 }, () => {
    test('prices the catalog by the provider ids the app named, and starts the free plan without asking the provider', async () => {
      const ada = await freeAda()
      const pricing = await ada.query(fn<'query'>('backend:getPricing'), {}) as { plans: Array<{ key: string, prices: Record<string, { productId?: string }> }>, packs: Array<{ productId: string }> }
      const pro = pricing.plans.find(plan => plan.key === 'pro')
      expect([pro?.prices.month?.productId, pro?.prices.year?.productId]).toEqual([fixture.ids.pro, fixture.ids['pro:year']])
      expect(pricing.packs.map(pack => pack.productId)).toEqual([fixture.ids.credits100, fixture.ids.export4k, fixture.ids.lifetime])
      expect(await current(ada)).toBeNull()
      expect(await credits(ada)).toBe(30)
      expect(api.calls).toEqual([])
    })

    test('refuses a claim a buyer wrote: another workspace\'s id, with no key, a made-up one or the buyer\'s own, reaches neither workspace', async () => {
      const { ada } = await subscribedAda()
      const bob = await signUp({ email: 'bob@example.com' })
      expect(await t.action(internalFn('backend:startFreePlan'), { entityId: bob.workspaceId! })).toBe('started')
      await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
      const idKey = fixture.name === 'dodo' ? 'subscription_id' : 'id'
      const before = [await credits(ada), await credits(bob)]
      // Ada's customer pays through a link of her own making: a public Dodo or Creem payment link takes metadata from its address.
      for (const [index, checkoutKey] of [undefined, 'made-up', lastReturnId()!].entries()) {
        const metadata = { entity_id: bob.workspaceId!, ...(checkoutKey ? { checkout_key: checkoutKey } : {}) }
        const forged = events.subscription(bob.workspaceId!, { [idKey]: `sub_forged_${index}`, metadata })
        await deliver(events.created(forged))
        await deliver(events.charge(forged, `order_forged_${index}`))
        await deliver(events.pack(bob.workspaceId!, `order_forged_pack_${index}`, metadata))
      }
      expect([await credits(ada), await credits(bob)]).toEqual(before)
      expect([(await current(ada))?.plan, await current(bob)]).toEqual(['pro', null])
      // Nor does it take, end or cancel what Ada holds under Bob's name.
      const stolen = events.ended({ ...events.subscription(bob.workspaceId!), metadata: { entity_id: bob.workspaceId! } })
      await deliver(stolen, undefined, true)
      expect(await current(ada)).toMatchObject({ plan: 'pro', status: 'active' })
    })

    test('opens a checkout for one catalog product with the entity in its metadata', async () => {
      const ada = await freeAda()
      const { url } = await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` }) as { url: string }
      expect(url).toMatch(/^https:\/\//)
      expect(fixture.checkoutOf(opened()[0]!)).toEqual({ productId: fixture.ids.pro, entityId: ada.workspaceId })
      expect(await refusal(ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` }))).toMatchObject({ code: 'invalid_input', data: { field: 'pack' } })
    })

    test('puts a promotion of the catalog on the checkout by its key, and refuses it for a plan it is not for', async () => {
      const ada = await freeAda()
      const checkout = (item: Record<string, string>) => ada.action(fn<'action'>('backend:createCheckout'), { ...item, discount: 'launch', origin: SITE, successUrl: `${SITE}/billing` })
      await checkout({ plan: 'pro' })
      // Dodo's and Creem's checkouts take the discount's code, read from it; the others its id.
      expect(JSON.stringify(opened().at(-1)!.body)).toContain(['dodo', 'creem'].includes(fixture.name) ? 'LAUNCH' : 'disc_launch')
      expect(await refusal(checkout({ plan: 'pro', interval: 'year' }))).toMatchObject({ code: 'invalid_input', data: { field: 'discount', reason: 'discount_refused' } })
      expect(opened()).toHaveLength(1)
    })

    test.runIf(fixture.name === 'creem')('puts the owner\'s one trial on the checkout, held for it, and none on the next', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'basic', interval: 'year', origin: SITE, successUrl: `${SITE}/billing` })
      expect(opened().map(call => call.body.trial_period_days)).toEqual([7])
      // Held for Ada's workspace: another of hers can't claim it meanwhile.
      expect(await t.mutation(components.backend.billing.claimTrial, { ownerUserId: ada.userId, entityId: 'workspace_other', holdMs: 60_000 })).toBe(false)
    })

    /** A trial that never ran: a card declined at the checkout, as each provider holds the subscription after. */
    const declinedTrial = (entityId: string): Record<string, unknown> => {
      const end = Date.now() + 7 * 24 * 3600_000
      return {
        polar: () => events.subscription(entityId, { status: 'incomplete_expired', trial_end: new Date(end).toISOString(), ended_at: new Date().toISOString() }),
        stripe: () => events.subscription(entityId, { status: 'incomplete_expired', trial_end: Math.floor(end / 1000), ended_at: Math.floor(Date.now() / 1000) }),
        dodo: () => events.subscription(entityId, { status: 'failed', trial_period_days: 7, previous_billing_date: new Date(Date.now() - 60_000).toISOString(), next_billing_date: new Date(end).toISOString() }),
        creem: () => events.subscription(entityId, { status: 'canceled', canceled_at: new Date().toISOString() }),
      }[fixture.name]()
    }
    /** A trial that runs now. */
    const runningTrial = (entityId: string): Record<string, unknown> => {
      const end = Date.now() + 7 * 24 * 3600_000 - 60_000
      return {
        polar: () => events.subscription(entityId, { status: 'trialing', trial_end: new Date(end).toISOString() }),
        stripe: () => events.subscription(entityId, { status: 'trialing', trial_end: Math.floor(end / 1000) }),
        dodo: () => events.subscription(entityId, { trial_period_days: 7, next_billing_date: new Date(end).toISOString() }),
        creem: () => events.subscription(entityId, { status: 'trialing', current_period_end_date: new Date(end).toISOString() }),
      }[fixture.name]()
    }
    test('ends an extra trial of a second checkout at the provider, and keeps the first', async () => {
      const ada = await freeAda()
      const second = await secondWorkspaceOf(ada)
      // Both opened before either is finished: the second one's hold is out by then.
      expect(await trialAsked(ada)).toBe(true)
      vi.setSystemTime(Date.now() + 25 * 60 * 60_000)
      expect(await trialAsked(second)).toBe(true)
      const { checkout_key } = opened().at(-1)!.body.metadata as Record<string, string>
      const subscriptionId = (trial: Record<string, unknown>) => String(trial.id ?? trial.subscription_id)
      /** A running trial of Basic, the plan both checkouts were for. */
      const basicTrial = (entityId: string, id: string): Record<string, unknown> => {
        const [trial, { product_id, product, items }] = [runningTrial(entityId), events.yearly(entityId, 'basic')]
        return { ...trial, ...Object.fromEntries(Object.entries({ product_id, product, items }).filter(([, value]) => value !== undefined)), ...(trial.subscription_id ? { subscription_id: id } : { id }) }
      }
      const first = basicTrial(ada.workspaceId!, 'sub_first')
      // The second workspace has a customer of its own at the provider.
      const payer = (first.customer_id ?? (first.customer as { id?: string }).id ?? (first.customer as { customer_id?: string }).customer_id ?? first.customer) as string
      const extra = JSON.parse(JSON.stringify(basicTrial(second.workspaceId!, 'sub_extra')).replaceAll(payer, `${payer}_second`)) as Record<string, unknown>
      if (checkout_key) Object.assign(extra.metadata as object, { checkout_key })
      for (const trial of [first, extra]) {
        api.subscriptions[subscriptionId(trial)] = trial
        expect((await deliver(events.created(trial))).status).toBe(200)
      }
      expect([cancelled('sub_first'), cancelled('sub_extra')]).toEqual([0, 1])
      expect((await deliver(events.ended(extra))).status).toBe(200)
      expect([await current(ada), await current(second)]).toMatchObject([{ status: 'trialing' }, null])
    })

    describe('a second plan paid from a checkout opened before the first one was', () => {
      /** The plan a checkout sold, as the provider starts it under `id`. */
      const sold = (caller: Caller, interval: 'month' | 'year', id: string, checkoutKey?: string) => {
        const subscription = interval === 'month' ? events.subscription(caller.workspaceId!) : events.yearly(caller.workspaceId!)
        const metadata = { ...subscription.metadata as object, checkout_key: checkoutKey }
        if (checkoutKey === undefined) delete metadata.checkout_key
        return { ...subscription, [fixture.name === 'dodo' ? 'subscription_id' : 'id']: id, metadata }
      }
      /** Ada with a monthly Pro checkout and a yearly one open side by side, the monthly one paid: both checkouts' keys. */
      const paidFirst = async () => {
        const ada = await freeAda()
        for (const interval of ['month', 'year']) await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', interval, origin: SITE, successUrl: `${SITE}/billing` })
        const keys = opened().map(call => (call.body.metadata as { checkout_key: string }).checkout_key)
        expect(new Set(keys).size).toBe(2)
        const first = sold(ada, 'month', 'sub_first', keys[0])
        await deliver(events.created(first))
        await deliver(events.charge(first, 'order_first'))
        expect(await credits(ada)).toBe(400)
        return { ada, first, keys }
      }
      const refunded = () => api.calls.filter(call => call.path === 'refunds' && call.method === 'POST')
      const inbox = async (ada: Caller) => (await t.query(components.backend.notifications.list, { userId: ada.userId, paginationOpts: { numItems: 100, cursor: null } })).page
      /** What Ada's inbox says of the billing since the first plan's own news. */
      const told = async (ada: Caller) => (await inbox(ada)).filter(entry => entry.targetId?.includes('second') || entry.type === 'billing.extra_subscription_ended').map(entry => entry.type)
      const trail = async (ada: Caller) => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type === 'billing.extra_subscription_ended')

      test.each(['subscription first', 'charge first'] as const)('is cancelled at once and refunded whole, once, and gives nothing: %s', async (order) => {
        const { ada, keys } = await paidFirst()
        const second = sold(ada, 'year', 'sub_second', keys[1])
        fixture.hold(events.created(second), api)
        const sent = [events.created(second), events.charge(second, 'order_second')]
        for (const event of order === 'charge first' ? sent.reverse() : sent) expect((await deliver(event)).status).toBe(200)
        expect([cancelled('sub_first'), cancelled('sub_second')]).toEqual([0, 1])
        expect(refunded().map(refundedOrder)).toEqual([expect.stringContaining('order_second')])
        expect(await credits(ada)).toBe(400)
        expect(await current(ada)).toMatchObject({ id: 'sub_first', status: 'active' })
        // One word to its person, and one entry on the trail, with what goes back.
        expect(await told(ada)).toEqual(['billing.extra_subscription_ended'])
        expect(await trail(ada)).toMatchObject([{ targetId: 'sub_second', data: { amount: expect.any(Number), currency: 'usd' } }])
        // Its deliveries again, and its end: nothing more is asked or said, and the first plan stays.
        await deliver(events.charge(second, 'order_second'))
        await deliver(events.ended(second))
        expect([cancelled('sub_second'), refunded().length, (await told(ada)).length]).toEqual([1, 1, 1])
        expect([await credits(ada), (await current(ada))?.id]).toEqual([400, 'sub_first'])
      })

      test('is refunded once the provider takes the refund, and its person told only then', async () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          const { ada, keys } = await paidFirst()
          const second = sold(ada, 'year', 'sub_second', keys[1])
          api.objects.refundAnswer = { status: 'failed' }
          await deliver(events.created(second))
          await deliver(events.charge(second, 'order_second'))
          expect([cancelled('sub_second'), refunded().length, await told(ada)]).toEqual([1, 1, []])
          delete api.objects.refundAnswer
          await retry()
          expect([cancelled('sub_second'), refunded().length, await told(ada)]).toEqual([1, 2, ['billing.extra_subscription_ended']])
        }
        finally {
          vi.useRealTimers()
        }
      })

      test('is the plan that runs where the first one is over at the provider, whose end arrives later and is no news', async () => {
        const { ada, first, keys } = await paidFirst()
        const second = sold(ada, 'year', 'sub_second', keys[1])
        for (const event of [events.ended(first), events.created(second)]) fixture.hold(event, api)
        for (const event of [events.created(second), events.charge(second, 'order_second'), events.ended(first)]) expect((await deliver(event)).status).toBe(200)
        expect([cancelled('sub_first'), cancelled('sub_second'), refunded().length]).toEqual([0, 0, 0])
        expect(await current(ada)).toMatchObject({ id: 'sub_second', status: 'active' })
        const news = async () => (await inbox(ada)).filter(entry => entry.type === 'billing.subscription_revoked').map(entry => entry.targetId)
        expect(await news()).toEqual([])
        // The end of the one that runs is.
        await deliver(events.ended(second))
        expect(await news()).toEqual([expect.stringContaining('sub_second')])
      })

      test('stays when no checkout of the app\'s sold it, or it took the first one\'s place', async () => {
        const { ada, keys } = await paidFirst()
        // Made in the provider's dashboard for a customer the app knows: with no key.
        if (!CUSTOMER_BY_ADDRESS.has(fixture.name)) await deliver(events.created(sold(ada, 'year', 'sub_dashboard')))
        await deliver(events.created(sold(ada, 'year', 'sub_replaced', keys[0])))
        expect([cancelled('sub_dashboard'), cancelled('sub_replaced'), await told(ada)]).toEqual([0, 0, []])
      })

      if (fixture.name === 'creem') {
        // The payment run of 2026-12-29: a person took an ended plan again in Creem's portal beside the one that ran, and paid for both.
        test('taken again in Creem\'s portal is cancelled and refunded beside a plan that runs, and is a plan like any other, with neither box ticked, once none does', async () => {
          const { ada, first, keys } = await paidFirst()
          const again = (id: string) => {
            const plan = sold(ada, 'year', id, keys[1])
            // Creem copies the ended subscription's metadata, and names it.
            return { ...plan, metadata: { ...plan.metadata, digitalConsentAt: '2026-01-01T00:00:00.000Z', digitalConsentVersion: '2026-01-01', emailOptOut: 'false', resubscribed_from_subscription_id: 'sub_before' } }
          }
          await deliver(events.created(sold(ada, 'year', 'sub_before', keys[1])))
          await deliver(events.ended(sold(ada, 'year', 'sub_before', keys[1])))
          const second = again('sub_second')
          fixture.hold(events.created(second), api)
          await deliver(events.charge(second, 'order_second'))
          expect([cancelled('sub_first'), cancelled('sub_second')]).toEqual([0, 1])
          expect(refunded().map(refundedOrder)).toEqual([expect.stringContaining('order_second')])
          expect([await credits(ada), (await current(ada))?.id]).toEqual([400, 'sub_first'])
          await deliver(events.ended(second))
          await deliver(events.ended(first))
          const third = again('sub_third')
          fixture.hold(events.created(third), api)
          await deliver(events.charge(third, 'order_third'))
          expect([cancelled('sub_third'), (await current(ada))?.id]).toEqual([0, 'sub_third'])
          const { order } = await t.query(components.backend.records.effectRecords, { provider: 'creem', orderId: 'order_third' })
          expect(order?.metadata).toMatchObject({ checkout_key: keys[1] })
          // The boxes of the first checkout: Creem's portal showed neither.
          expect(Object.keys(order!.metadata).filter(key => key.startsWith('digitalConsent') || key === 'emailOptOut')).toEqual([])
        })
      }
    })

    test('tells the provider what a switch does to a running trial: kept for a plan whose own trial would still run, ended with a first payment for one without', async () => {
      const ada = await freeAda()
      const trial = runningTrial(ada.workspaceId!)
      api.subscriptions[String(trial.id ?? trial.subscription_id)] = trial
      expect((await deliver(events.created(trial))).status).toBe(200)
      const asked = api.calls.length
      if (!BILLING_CAPABILITIES[fixture.name].trialChanges) {
        // Creem refuses any change until the trial is over: so does the app, before it asks, whichever way the price goes.
        for (const price of [{ plan: 'pro', interval: 'year' }, { plan: 'basic', interval: 'year' }]) expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), price))).toMatchObject({ data: { field: 'subscriptionId', reason: 'trial_running' } })
        expect(api.calls).toHaveLength(asked)
        return
      }
      const switched = async (price: { plan: string, interval: 'month' | 'year' }) => {
        const held = structuredClone(trial)
        const before = api.calls.length
        expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), price))).toBeNull()
        // The trial as it was, for the next switch.
        Object.assign(trial, held)
        return api.calls.slice(before).find(call => call.method !== 'GET')!.body
      }
      const [kept, ended] = [await switched({ plan: 'basic', interval: 'year' }), await switched({ plan: 'pro', interval: 'year' })]
      const said = {
        // Polar's products hold their trials: it keeps one by itself.
        polar: [{ proration_behavior: 'invoice' }, { proration_behavior: 'invoice', trial_end: 'now' }],
        stripe: [{ trial_end: String(trial.trial_end) }, { trial_end: 'now' }],
        dodo: [{ proration_billing_mode: 'do_not_bill', effective_at: 'immediately' }, { proration_billing_mode: 'full_immediately', effective_at: 'immediately' }],
      }[fixture.name as 'polar' | 'stripe' | 'dodo']
      expect([kept, ended]).toMatchObject(said)
      if (fixture.name === 'polar') expect(kept).not.toHaveProperty('trial_end')
    })

    test.runIf(BILLING_CAPABILITIES[fixture.name].trialChanges)('refuses a switch the page called free once the trial is over at the provider: nothing is asked of it, and the page reads the plan as it is', async () => {
      const ada = await freeAda()
      const trial = runningTrial(ada.workspaceId!)
      const id = String(trial.id ?? trial.subscription_id)
      api.subscriptions[id] = trial
      expect((await deliver(events.created(trial))).status).toBe(200)
      expect(await current(ada)).toMatchObject({ status: 'trialing' })
      // Over at the provider, its webhook still on the way.
      const [now, month] = [Date.now(), 30 * 86_400_000]
      const over = { polar: { status: 'active', trial_end: new Date(now - 60_000).toISOString() }, stripe: { status: 'active', trial_end: Math.floor(now / 1000) - 60 }, dodo: { trial_period_days: 0, next_billing_date: new Date(now + month).toISOString() }, creem: {} }[fixture.name]
      api.subscriptions[id] = { ...trial, ...over }
      const before = api.calls.length
      expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), { plan: 'basic', interval: 'year' }))).toMatchObject({ data: { field: 'subscriptionId', reason: 'trial_ended' } })
      expect(api.calls.slice(before).filter(call => call.method !== 'GET')).toEqual([])
      expect(await current(ada)).toMatchObject({ status: 'active', plan: 'pro' })
    })

    // Polar calls the plan active before it charges the card, and the trial's order of nothing names the day the trial was to end on.
    test('a yearly plan whose trial is ended early grants its month once the first charge went through', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const [day, now] = [86_400_000, Date.now()]
        const at = now + 2 * day
        const says = (status: string, end: number) => ({ polar: { status, trial_end: new Date(end).toISOString() }, stripe: { status, trial_end: end / 1000 }, dodo: { trial_period_days: 7 }, creem: { status } }[fixture.name])
        const trial = { ...events.renewed(events.yearly(ada.workspaceId!, 'basic'), now + 7 * day), ...says('trialing', now + 7 * day) }
        const deliverAs = async (state: Record<string, unknown>) => {
          api.subscriptions[String(state.id ?? state.subscription_id)] = state
          expect((await deliver(events.updated(state))).status).toBe(200)
          await runScheduledNow()
        }
        const charge = async (event: FakeEvent) => {
          expect((await deliver(event)).status).toBe(200)
          await runScheduledNow()
        }
        await deliverAs(trial)
        expect(await current(ada)).toMatchObject({ status: 'trialing' })
        await charge(JSON.parse(JSON.stringify(events.charge(trial, 'order_trial')).replace(/"((?:total_|net_|refundable_)?amount(?:_paid)?)":\d+/g, '"$1":0')) as FakeEvent)
        expect(await credits(ada)).toBe(100)
        await spend(ada, 3)
        vi.setSystemTime(at)
        const year = { ...events.renewed(events.renewed(trial, at), at + 365 * day), ...says('active', at) }
        await deliverAs(year)
        expect(await current(ada)).toMatchObject({ status: 'active' })
        expect(await credits(ada)).toBe(97)
        await charge(events.charge(year, 'order_first'))
        expect(await credits(ada)).toBe(100)
      }
      finally {
        vi.useRealTimers()
      }
    })

    /** A second workspace of a person's own, with them in it. */
    const secondWorkspaceOf = async (person: Caller): Promise<Caller> => {
      const workspaceId = await seedWorkspace(t, { name: 'Second' })
      await t.mutation((components.backend as unknown as { adapter: { create: FunctionReference<'mutation', 'internal'> } }).adapter.create, { input: { model: 'member', data: { organizationId: workspaceId, userId: person.userId, role: 'owner', createdAt: Date.now() } } } as never)
      const inIt = t.withIdentity({ subject: person.userId, issuer: process.env.CONVEX_SITE_URL ?? 'https://convex.test', email: person.email, emailVerified: true, activeOrganizationId: workspaceId, sessionId: person.sessionId, authTime: Date.now() })
      return Object.assign(inIt, { userId: person.userId, email: person.email, workspaceId, sessionId: person.sessionId }) as Caller
    }
    const canTrial = async (caller: Caller) => ((await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing | null)?.canTrial
    /** Open a checkout of Basic, which has a 7-day trial, and say whether the provider was asked for it. */
    const trialAsked = async (caller: Caller) => {
      await caller.action(fn<'action'>('backend:createCheckout'), { plan: 'basic', interval: 'year', origin: SITE, successUrl: `${SITE}/billing` })
      return /"trial_period_days":"?7|"allow_trial":true/.test(JSON.stringify(opened().at(-1)!.body))
    }

    test('a declined card leaves the owner\'s one trial, delivered or read by a resync: the page offers it still, and the checkout has it', async () => {
      const ada = await freeAda()
      expect(await canTrial(ada)).toBe(true)
      const declined = declinedTrial(ada.workspaceId!)
      expect((await deliver(events.updated(declined))).status).toBe(200)
      expect(await t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.workspaceId! })).toBe('synced')
      expect(await current(ada)).toBeNull()
      expect(await canTrial(ada)).toBe(true)
      expect(await trialAsked(ada)).toBe(true)
    })

    test('a trial that ran uses the owner\'s one, though it was cancelled before its first charge: the page offers none in any workspace of theirs, and the checkout has none', async () => {
      const ada = await freeAda()
      const second = await secondWorkspaceOf(ada)
      expect(await canTrial(second)).toBe(true)
      const trial = runningTrial(ada.workspaceId!)
      expect((await deliver(events.created(trial))).status).toBe(200)
      expect(await current(ada)).toMatchObject({ status: 'trialing' })
      expect([await canTrial(ada), await canTrial(second)]).toEqual([false, false])
      expect((await deliver(events.ended(trial))).status).toBe(200)
      expect(await current(ada)).toBeNull()
      expect([await canTrial(ada), await canTrial(second)]).toEqual([false, false])
      expect([await trialAsked(ada), await trialAsked(second)]).toEqual([false, false])
    })

    test('offers no trial on a paid plan, nor after one the records alone know of, as a resync reads it back', async () => {
      const ada = await freeAda()
      const second = await secondWorkspaceOf(ada)
      const paid = events.subscription(ada.workspaceId!)
      expect((await deliver(events.created(paid))).status).toBe(200)
      expect(await current(ada)).toMatchObject({ status: 'active', trialEnd: null })
      expect([await canTrial(ada), await canTrial(second)]).toEqual([false, true])
      const ended = Date.now() - 60_000
      await seedSubscription(t, second.workspaceId!, { subscriptionId: 'sub_before', customerId: 'cus_before', productId: 'prod_before', status: 'ended', trialEnd: ended, endedAt: ended, currentPeriodEnd: null, activated: false })
      expect((await deliver(events.ended(paid))).status).toBe(200)
      expect([await canTrial(ada), await canTrial(second)]).toEqual([false, false])
    })

    test('reading whether a trial is left holds none: a checkout does, and the owner\'s other workspace reads so', async () => {
      const ada = await freeAda()
      const second = await secondWorkspaceOf(ada)
      expect([await canTrial(ada), await canTrial(ada), await canTrial(second)]).toEqual([true, true, true])
      expect(await trialAsked(second)).toBe(true)
      // Held for the second one's checkout: its own page offers it still, the first's none, as its checkout would have none.
      expect([await canTrial(second), await canTrial(ada)]).toEqual([true, false])
      expect(await trialAsked(ada)).toBe(false)
    })

    test('hands the open checkout out again for the same product and terms, opens another for new terms, and keeps the consent a plan checkout showed', async () => {
      const ada = await freeAda()
      const open = (extra: Record<string, unknown> = {}) => ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing`, ...extra }) as Promise<{ url: string }>
      const asked = opened
      const first = await open()
      // A second click, a second tab: the same checkout, the provider asked once.
      expect((await open()).url).toBe(first.url)
      expect(asked()).toHaveLength(1)
      await open({ locale: 'fr' })
      expect(asked()).toHaveLength(2)
      // The plan checkout's renewal consent was kept as it was made: its subscription confirms it.
      const checkoutId = { polar: 'chk_1', stripe: 'cs_1', dodo: 'cks_1', creem: 'ch_1' }[fixture.name]
      expect(await t.mutation(components.backend.subscriptions.confirmConsent, { checkoutId, subscriptionId: 'sub_consent', at: Date.now() })).toBe(true)
    })

    test('holds a checkout back while the same one is being opened, and opens it again once a failed attempt is dropped or lost', async () => {
      const row = { provider: fixture.name, entityId: 'workspace_open', productId: fixture.ids.pro, fingerprint: 'terms' }
      const openCheckout = (key: string) => t.mutation(components.backend.records.openCheckout, { ...row, key })
      expect(await openCheckout('key_1')).toEqual({ kind: 'open' })
      expect(await openCheckout('key_2')).toMatchObject({ kind: 'busy', retryAfter: expect.any(Number) })
      // Other terms are another checkout.
      expect(await t.mutation(components.backend.records.openCheckout, { ...row, fingerprint: 'other', key: 'key_3' })).toEqual({ kind: 'open' })
      await t.mutation(components.backend.records.dropCheckout, { key: 'key_1' })
      expect(await openCheckout('key_4')).toEqual({ kind: 'open' })
      await t.mutation(components.backend.records.recordCheckout, { provider: fixture.name, entityId: row.entityId, productId: row.productId, key: 'key_4', checkoutId: 'chk_4', url: 'https://checkout.example/chk_4', expiresAt: Date.now() + 60 * 60 * 1000 })
      expect(await openCheckout('key_5')).toEqual({ kind: 'reuse', url: 'https://checkout.example/chk_4', key: 'key_4', checkoutId: 'chk_4', createdAt: expect.any(Number) })
      // An attempt that never came back holds nothing past its 30 seconds.
      vi.useFakeTimers({ now: Date.now() + 31_000, toFake: ['Date'] })
      try {
        expect(await t.mutation(components.backend.records.openCheckout, { ...row, fingerprint: 'other', key: 'key_6' })).toEqual({ kind: 'open' })
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('applies a paid checkout\'s plan when the buyer comes back, before its webhooks, and once; another entity\'s return reads nothing', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` })
      const returnId = /checkout_return=([\w-]+)/.exec(JSON.stringify(opened().at(-1)!.body))?.[1]
      expect(returnId).toEqual(expect.any(String))
      // Paid at the provider; its webhooks not sent yet.
      const subscription = events.subscription(ada.workspaceId!)
      fixture.hold(events.created(subscription), api)
      fixture.hold(events.charge(subscription, 'order_return_1'), api)
      fixture.paidCheckout(api, 'order_return_1')
      const bob = await signUp({ email: 'bob@example.com' })
      const asked = api.calls.length
      await bob.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: returnId })
      expect(api.calls.length).toBe(asked)
      expect((await current(ada))?.plan).not.toBe('pro')
      await ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: returnId })
      await t.action(internalFn('backend:runBillingEffects'), {})
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active' })
      const granted = await credits(ada)
      // The webhooks arrive after it: nothing is granted twice.
      await deliver(events.created(subscription))
      await deliver(events.charge(subscription, 'order_return_1'))
      expect(await credits(ada)).toBe(granted)
      expect(await orderTrail(ada, 'order_return_1')).toEqual({ audit: 1, inbox: 1 })
    })

    test('marks a checkout left unpaid past its expiry abandoned, once', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
      await t.action(internalFn('backend:runBillingEffects'), {})
      expect(await abandoned(ada)).toBe(0)
      // Past its day and the grace a late order's delivery gets: no provider here says a checkout expired, and the provider says it is not paid.
      await dayLater()
      expect(await abandoned(ada)).toBe(1)
    })

    // A3b2a review: Creem's charge of a subscription names no checkout, and its checkout.completed was ignored, so a paying subscriber was told they abandoned it.
    test('never calls a paid plan\'s checkout abandoned: its charge, or the checkout\'s own event, completes it', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` })
      const key = lastReturnId()!
      const subscription = events.subscription(ada.workspaceId!)
      await deliver(events.created(subscription))
      for (const event of fixture.checkoutPaid(subscription, 'order_plan_checkout')) await deliver(event)
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active' })
      expect(await t.query(components.backend.records.checkoutOf, { key })).toMatchObject({ status: 'completed' })
      // The proof of the renewal's consent is confirmed too: one that is not is deleted two days on.
      await t.action(internalFn('backend:runBillingEffects'), {})
      expect(await t.query(components.backend.subscriptions.consents, { entityId: ada.workspaceId! })).toEqual([expect.objectContaining({ subscriptionId: (await current(ada))!.id, amount: 1200 })])
      await dayLater()
      expect(await abandoned(ada)).toBe(0)
    })

    test('leaves a returned checkout open while the provider does not answer for its subscription, and applies it at the next return', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` })
      const key = lastReturnId()!
      const subscription = events.subscription(ada.workspaceId!)
      fixture.hold(events.created(subscription), api)
      for (const event of fixture.checkoutPaid(subscription, 'order_unread')) fixture.hold(event, api)
      fixture.paidCheckout(api, 'order_unread')
      const back = () => ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: key })
      const answer = globalThis.fetch
      vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) =>
        (init.method ?? 'GET') === 'GET' && new URL(String(input)).pathname.includes('subscriptions') ? new Response('{}', { status: 503 }) : answer(input, init))
      try {
        await back()
      }
      finally {
        vi.stubGlobal('fetch', answer)
      }
      expect(await t.query(components.backend.records.checkoutOf, { key })).toMatchObject({ status: 'open' })
      await back()
      expect(await t.query(components.backend.records.checkoutOf, { key })).toMatchObject({ status: 'completed' })
      expect(await current(ada)).toMatchObject({ plan: 'pro' })
    })

    // A3b2a review: a reuse handed a paid checkout's page out again, and the sweep called one abandoned without asking.
    // A3b2a re-review: the reuse completed the paid one without applying its order: its return skipped it, and its credits waited on the webhook.
    test('asks the provider before it hands a checkout out again or calls it abandoned: one paid is neither, and its order is applied', async () => {
      const ada = await freeAda()
      const before = (await credits(ada))!
      const open = () => ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
      await open()
      const first = lastReturnId()!
      // Paid at the provider, its webhook not here yet.
      const pack = events.pack(ada.workspaceId!, 'pi_reused')
      fixture.hold(pack, api)
      fixture.paidCheckout(api, 'pi_reused')
      await open()
      expect(opened()).toHaveLength(2)
      expect(await t.query(components.backend.records.checkoutOf, { key: first })).toMatchObject({ status: 'completed' })
      await t.action(internalFn('backend:runBillingEffects'), {})
      expect(await credits(ada)).toBe(before + 100)
      // Its return, and its webhook after, grant nothing more.
      await ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: first })
      await deliver(pack)
      expect(await credits(ada)).toBe(before + 100)
      expect(await orderTrail(ada, 'pi_reused')).toEqual({ audit: 1, inbox: 1 })
      // The second one, as the fake answers every checkout, is paid too: the sweep asks, and completes it.
      const second = lastReturnId()!
      await dayLater()
      expect(await t.query(components.backend.records.checkoutOf, { key: second })).toMatchObject({ status: 'completed' })
      expect(await abandoned(ada)).toBe(0)
    })

    // A3b2a re-review: a reuse whose checkout was paid opened another without holding its place when a second tab had opened one meanwhile.
    test('hands out the checkout another tab opened while it asked about a paid one, and opens no third', async () => {
      const ada = await freeAda()
      const open = () => ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` }) as Promise<{ url: string }>
      await open()
      fixture.hold(events.pack(ada.workspaceId!, 'pi_raced'), api)
      fixture.paidCheckout(api, 'pi_raced')
      // While the first click asks about the paid one, a second tab finds it paid too and opens the next; that one is not paid.
      const answer = globalThis.fetch
      let second: Promise<{ url: string }> | undefined
      vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
        const read = (init.method ?? 'GET') === 'GET' && new URL(String(input)).pathname.includes('checkout')
        const response = await answer(input, init)
        if (read && !second) {
          second = open()
          await second
          delete api.objects.checkout
        }
        return response
      })
      try {
        const first = await open()
        expect(first.url).toBe((await second!).url)
        expect(opened()).toHaveLength(2)
      }
      finally {
        vi.stubGlobal('fetch', answer)
      }
    })

    // A3b2b review: the reuse applied the plan another tab paid for, then opened a second plan checkout, as nothing was held when it checked.
    test('refuses a second plan checkout once a reuse finds the first one paid: the plan it applied is held', async () => {
      const ada = await freeAda()
      const subscribe = () => ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing` })
      await subscribe()
      // Tab 1 paid for Pro at the provider; its webhook is not here yet. Tab 2 clicks Subscribe Pro.
      const subscription = events.subscription(ada.workspaceId!)
      fixture.hold(events.created(subscription), api)
      fixture.hold(events.charge(subscription, 'order_plan_tab'), api)
      fixture.paidCheckout(api, 'order_plan_tab')
      await expect(subscribe()).rejects.toThrow(/already holds a subscription/)
      expect(opened()).toHaveLength(1)
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active' })
    })

    // A3b2a re-review: the filled-in product went to any order the checkout's read named, an older charge of a plan changed since among them.
    test('takes nothing from a checkout for an order that is not its own charge: an older one keeps what it reads', async () => {
      const { ada, subscription } = await subscribedAda()
      fixture.hold(events.charge(subscription, 'order_older'), api)
      // A later charge since: the older one is no longer the subscription's last (Creem reads no product for it then).
      fixture.hold(events.charge(subscription, 'order_newer'), api)
      // An hour on, a pack's checkout, which the provider answers with that older charge.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3600_000 })
      try {
        await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
        const key = lastReturnId()!
        fixture.paidCheckout(api, 'order_older')
        await ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: key })
        await t.action(internalFn('backend:runBillingEffects'), {})
      }
      finally {
        vi.useRealTimers()
      }
      const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string, productId: string | null }> }
      expect(orders.items.find(order => order.id === 'order_older')?.productId).not.toBe(fixture.ids.credits100)
    })

    // A3b2a review: a Creem transaction names no product, so a buyer back before the webhook had the pack's order recorded with nothing granted, for good.
    test('grants a pack when its buyer comes back before its webhook, though the provider\'s order names no product; the webhook after it grants nothing more', async () => {
      const { ada } = await subscribedAda()
      const before = (await credits(ada))!
      await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
      const key = lastReturnId()!
      const pack = events.pack(ada.workspaceId!, 'pi_pack_return')
      fixture.hold(pack, api)
      fixture.paidCheckout(api, 'pi_pack_return')
      await ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: key })
      await t.action(internalFn('backend:runBillingEffects'), {})
      expect(await credits(ada)).toBe(before + 100)
      await deliver(pack)
      expect(await credits(ada)).toBe(before + 100)
      expect(await orderTrail(ada, 'pi_pack_return')).toEqual({ audit: 1, inbox: 1 })
    })

    test('fills the plan from the subscription and its charge, once however often the charge arrives', async () => {
      const { ada, subscription } = await subscribedAda()
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active', cancelAtPeriodEnd: false })
      const granted = await features(ada)
      expect(granted?.plans).toEqual([fixture.ids.pro])
      expect(granted?.benefits.map(benefit => benefit.metadata?.key)).toContain('priority_queue')
      expect(granted?.quotas.projects?.limit).toBe(10)
      // The free month's 30 lapsed as the plan's 400 landed.
      expect(await credits(ada)).toBe(400)
      await deliver(events.charge(subscription, 'order_plan_1'))
      expect(await credits(ada)).toBe(400)
      // A monthly plan's credits come with its invoices: the cycle grants it none.
      expect(await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })).toBe('subscribed')
      expect(await credits(ada)).toBe(400)
      const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Order[] }
      expect(orders.items).toMatchObject([{ id: 'order_plan_1', amount: 1200 }])
    })

    if (built.heard) {
      test('tells the app\'s `billing:event` hook each change once, with the object as the records hold it', async () => {
        const { ada, subscription } = await subscribedAda()
        await deliver(events.charge(subscription, 'order_plan_1'))
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
        await deliver(events.refund('pi_pack_1', 'refund_1'))
        await deliver(events.dispute('order_plan_1'))
        await deliver(events.ended(subscription))
        expect(built.heard!.map(event => [event.type, event.change])).toEqual([
          ['subscription.updated', 'subscription.created'],
          ['order.paid', 'order.paid'],
          ['order.paid', 'order.paid'],
          ['order.refunded', 'order.refunded'],
          ['order.disputed', 'order.disputed'],
          ['subscription.updated', 'subscription.ended'],
        ])
        expect(built.heard![0]).toMatchObject({ provider: fixture.name, entityId: ada.workspaceId, subscription: { productId: fixture.ids.pro, status: 'active' } })
        expect(built.heard![1]).toMatchObject({ order: { id: 'order_plan_1', amount: 1200 } })
        expect(built.heard![3]).toMatchObject({ refund: { orderId: 'pi_pack_1', kind: 'refund', status: 'succeeded' }, order: { id: 'pi_pack_1', amount: 500 } })
      })
    }

    if (built.heard) {
      describe('a retry of the outbox', () => {
        beforeEach(() => {
          vi.useFakeTimers({ toFake: ['Date'] })
          tripwires.armed.clear()
          tripwires.ran.splice(0)
          onTestFinished(() => {
            vi.useRealTimers()
          })
        })

        test('gives each change its own `event.id`: two renewals of one subscription are two ids', async () => {
          const day = 24 * 3600 * 1000
          const { subscription } = await subscribedAda()
          vi.setSystemTime(Date.now() + 31 * day)
          const first = events.renewed(subscription, Date.now() + 30 * day)
          await deliver(events.updated(first))
          vi.setSystemTime(Date.now() + 31 * day)
          await deliver(events.updated(events.renewed(first, Date.now() + 30 * day)))
          const renewals = built.heard!.filter(event => event.change === 'subscription.renewed')
          expect(renewals).toHaveLength(2)
          expect(renewals[0]!.id).not.toBe(renewals[1]!.id)
        })

        test('runs a hook that threw again with the same `event.id`, and none of the steps before it: one activity entry, one notification', async () => {
          const { ada } = await subscribedAda()
          tripwires.ran.splice(0)
          tripwires.armed.add('hook')
          await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
          const heard = () => built.heard!.filter(event => event.type === 'order.paid' && event.order.id === 'pi_pack_1')
          expect(heard()).toHaveLength(1)
          await retry()
          expect(heard()).toHaveLength(2)
          expect(heard()[1]!.id).toBe(heard()[0]!.id)
          expect(await orderTrail(ada, 'pi_pack_1')).toEqual({ audit: 1, inbox: 1 })
          expect(tripwires.ran.filter(name => name === 'consent' || name === 'referral')).toEqual(['consent', 'referral'])
          expect(await credits(ada)).toBe(500)
        })

        test.each(['consent', 'referral'])('resumes a paid order at its %s step that threw: each step and the hook once, one activity entry, one notification', async (failing) => {
          const { ada } = await subscribedAda()
          built.heard!.splice(0)
          tripwires.ran.splice(0)
          tripwires.armed.add(failing)
          await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
          expect(built.heard).toEqual([])
          await retry()
          expect(tripwires.ran).toEqual(['consent', 'referral'])
          expect(built.heard!.map(event => event.type)).toEqual(['order.paid'])
          expect(await orderTrail(ada, 'pi_pack_1')).toEqual({ audit: 1, inbox: 1 })
        })
      })
    }

    test('`billing resync` reads a subscription the records lack back from the provider, so the plan holds; the app hears nothing again', async () => {
      const ada = await freeAda()
      const subscription = events.subscription(ada.workspaceId!)
      // At the provider alone: no row of it in the records, nor of its customer.
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
      built.heard?.splice(0)
      for (let run = 0; run < 2; run++) {
        expect(await t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.workspaceId! })).toBe('synced')
        expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active' })
        expect((await features(ada))?.plans).toEqual([fixture.ids.pro])
      }
      expect(built.heard ?? []).toEqual([])
      expect(await t.query(components.backend.pipeline.nextEffectAt, { provider: fixture.name })).toBeNull()
    })

    test('`billing resync` with a key of another account reads nothing, and a customer the provider does not know keeps their plan', async () => {
      const ada = await freeAda()
      const subscription = events.subscription(ada.workspaceId!)
      await deliver(events.created(subscription))
      const before = await current(ada)
      expect(before).toMatchObject({ plan: 'pro' })
      const links = () => t.query(components.backend.records.linkedCustomers, { provider: fixture.name, limit: 10 })
      const linked = await links()
      expect(linked).toHaveLength(1)

      const held = api.subscriptions
      api.subscriptions = {}
      api.objects.otherAccount = { id: 'an account without these customers' }
      expect(await t.action(internalFn('backend:resyncEntitlements'), {})).toBe('another_account')
      expect(await t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.workspaceId! })).toBe('unknown')
      expect(await current(ada)).toEqual(before)
      expect(await links()).toEqual(linked)

      api.subscriptions = held
      delete api.objects.otherAccount
      expect(await t.action(internalFn('backend:resyncEntitlements'), {})).toMatchObject({ queued: expect.any(Number) })
    })

    if (fixture.name !== 'polar') {
      test('`billing resync` reads a subscription and its order back by the customer the records link, where the provider finds none for the entity', async () => {
        const ada = await freeAda()
        const subscription = events.subscription(ada.workspaceId!)
        fixture.hold(events.created(subscription), api)
        fixture.hold(events.charge(subscription, 'order_lost'), api)
        api.objects.linkedOnly = { id: 'a customer that names no entity' }
        const { customer } = subscription as { customer: string | { customer_id?: string, id?: string } }
        await seedRecordCustomer(t, ada.workspaceId!, (typeof customer === 'string' ? customer : customer.customer_id ?? customer.id)!, fixture.name)
        const held = await credits(ada)

        expect(await t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.workspaceId! })).toBe('synced')
        expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active' })
        const { items } = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Order[] }
        expect(items).toMatchObject([{ id: 'order_lost', amount: 1200 }])
        // Read back as history: an order's credits are granted when it is delivered.
        expect(await credits(ada)).toBe(held)
      })
    }

    // Creem and Dodo know a customer by the address: what one person pays for two workspaces is one customer's.
    if (CUSTOMER_BY_ADDRESS.has(fixture.name)) {
      const idKey = fixture.name === 'dodo' ? 'subscription_id' : 'id'
      /** The caller opens a checkout, and the provider puts its metadata on what is paid. */
      const metadataOf = async (caller: Caller, asked: { plan: string } | { pack: string }) => {
        await caller.action(fn<'action'>('backend:createCheckout'), { ...asked, origin: SITE, successUrl: `${SITE}/billing` })
        return opened().at(-1)!.body.metadata as Record<string, string>
      }
      /** The caller's workspace erased with their account, as the account's own erasure asks billing. */
      const erase = async (caller: Caller) => {
        const actionCtx = { runQuery: (ref: FunctionReference<'query'>, args: Record<string, unknown>) => t.query(ref, args), runMutation: (ref: FunctionReference<'mutation'>, args: Record<string, unknown>) => t.mutation(ref, args), runAction: (ref: FunctionReference<'action'>, args: Record<string, unknown>) => t.action(ref, args) }
        await built.billing!.forgetAccount(actionCtx as never, { userId: caller.userId, deleted: [caller.workspaceId!], left: [] })
      }
      const ordersOf = async (caller: Caller) => (await caller.action(fn<'action'>('backend:listOrders'), {}) as { items: Order[] }).items.map(order => order.id).sort()

      describe('a customer the provider sends for the first time', () => {
        /** Ada's first subscription, through a checkout of the app's: held at the provider with its charge, none of it delivered. */
        const firstPlan = async (ada: Caller, id = 'first') => {
          const subscription = events.subscription(ada.workspaceId!, { [idKey]: `sub_${id}`, metadata: await metadataOf(ada, { plan: 'pro' }) })
          const [created, charge] = [events.created(subscription), events.charge(subscription, `order_${id}`)]
          for (const event of [created, charge]) fixture.hold(event, api)
          fixture.paidCheckout(api, `order_${id}`)
          return { created, charge, comesBack: () => ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: lastReturnId() }) }
        }

        test.each(['subscription first', 'order first', 'return page first'] as const)('gives the workspace the plan its checkout sold, whatever comes first: %s', async (order) => {
          const ada = await freeAda()
          const { created, charge, comesBack } = await firstPlan(ada)
          const [first, ...rest] = { 'subscription first': [created, charge], 'order first': [charge, created], 'return page first': [null, charge, created] }[order]
          if (first) expect((await deliver(first)).status).toBe(200)
          else await comesBack()
          expect(await current(ada)).toMatchObject({ plan: 'pro', status: 'active' })
          for (const event of rest) expect((await deliver(event!)).status).toBe(200)
          expect([await credits(ada), await ordersOf(ada)]).toEqual([400, ['order_first']])
        })

        test.each(['webhook first', 'return page first'] as const)('grants the pack its checkout sold, whatever comes first: %s', async (order) => {
          const ada = await freeAda()
          const pack = events.pack(ada.workspaceId!, 'order_pack', await metadataOf(ada, { pack: 'credits100' }))
          if (order === 'return page first') {
            fixture.hold(pack, api)
            fixture.paidCheckout(api, 'order_pack')
            await ada.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: lastReturnId() })
            expect(await credits(ada)).toBe(130)
          }
          expect((await deliver(pack)).status).toBe(200)
          expect([await credits(ada), await ordersOf(ada)]).toEqual([130, ['order_pack']])
        })

        // Creem finds the customer by the address. Dodo's checkout makes one that names no entity, which only its webhook or its return brings.
        test.runIf(fixture.name === 'creem')('`billing resync` reads back a plan whose deliveries were all lost, and leaves out what a payment link sold, logged', async () => {
          const ada = await freeAda()
          api.objects.listed = { id: 'every order' }
          const resync = () => t.action(internalFn('backend:resyncEntitlements'), { entityId: ada.workspaceId! })
          const linked = events.subscription(ada.workspaceId!, { id: 'sub_link', metadata: { entity_id: ada.workspaceId! } })
          fixture.hold(events.charge(linked, 'order_link'), api)
          vi.mocked(console.warn).mockClear()
          expect(await resync()).toBe('synced')
          expect(await current(ada)).toBeNull()
          expect(vi.mocked(console.warn).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.order_unclaimed'))).toEqual([expect.stringContaining('order_link')])
          delete api.subscriptions.sub_link
          delete api.objects.order_link
          await firstPlan(ada)
          expect(await resync()).toBe('synced')
          expect(await current(ada)).toMatchObject({ plan: 'pro', status: 'active' })
          expect(await ordersOf(ada)).toEqual(['order_first'])
        })

        test('refuses what a payment link sold, with no key or a made-up one, says what to do, and still takes the workspace\'s own purchase after it', async () => {
          const ada = await freeAda()
          for (const [index, key] of [undefined, 'made-up'].entries()) {
            vi.mocked(console.warn).mockClear()
            const metadata = { entity_id: ada.workspaceId!, ...(key ? { checkout_key: key } : {}) }
            const forged = events.subscription(ada.workspaceId!, { [idKey]: `sub_link_${index}`, metadata })
            const pack = events.pack(ada.workspaceId!, `order_link_pack_${index}`)
            for (const event of [events.created(forged), events.charge(forged, `order_link_${index}`), { ...pack, object: { ...pack.object, metadata } }]) expect((await deliver(event)).status).toBe(202)
            const lines = vi.mocked(console.warn).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.delivery_refused'))
            expect(lines).toHaveLength(3)
            expect(lines[0]).toContain('open the checkout from the app')
          }
          expect([await current(ada), await credits(ada), await ordersOf(ada)]).toEqual([null, 30, []])
          const { created, charge } = await firstPlan(ada)
          for (const event of [created, charge]) expect((await deliver(event)).status).toBe(200)
          expect(await current(ada)).toMatchObject({ plan: 'pro', status: 'active' })
        })

        test('leaves what an erased account paid for refused, and gives the account that comes back what it buys', async () => {
          const ada = await freeAda()
          const old = await firstPlan(ada)
          for (const event of [old.created, old.charge]) await deliver(event)
          await erase(ada)
          expect((await deliver(old.charge)).status).toBe(202)
          const again = await signUp({ email: 'ada+again@example.com' })
          expect(await t.action(internalFn('backend:startFreePlan'), { entityId: again.workspaceId! })).toBe('started')
          const { created, charge } = await firstPlan(again, 'again')
          for (const event of [charge, created]) expect((await deliver(event)).status).toBe(200)
          expect(await current(again)).toMatchObject({ plan: 'pro', status: 'active' })
          expect([await credits(again), await ordersOf(again)]).toEqual([400, ['order_again']])
          expect((await deliver(old.charge)).status).toBe(202)
          expect(await ordersOf(again)).toEqual(['order_again'])
        })
      })

      describe('one person paying for two workspaces', () => {
        /** The caller buys Pro through a checkout of the app's, and the provider sends its subscription and charge. */
        const buysPro = async (caller: Caller, id: string) => {
          const subscription = events.subscription(caller.workspaceId!, { [idKey]: `sub_${id}`, metadata: await metadataOf(caller, { plan: 'pro' }) })
          return { subscription, answers: [(await deliver(events.created(subscription))).status, (await deliver(events.charge(subscription, `order_${id}`))).status] }
        }
        /** Two workspaces, both on the free plan. */
        const workspaces = async () => {
          const first = await freeAda()
          const second = await signUp({ email: 'ada+second@example.com' })
          expect(await t.action(internalFn('backend:startFreePlan'), { entityId: second.workspaceId! })).toBe('started')
          return { first, second }
        }

        test('gives each workspace the plan, the order and the credits its own checkout bought', async () => {
          const { first, second } = await workspaces()
          expect((await buysPro(first, 'first')).answers).toEqual([200, 200])
          const bought = await buysPro(second, 'second')
          expect([await current(first), await current(second)]).toMatchObject([{ plan: 'pro', status: 'active' }, { plan: 'pro', status: 'active' }])
          expect([await credits(first), await credits(second)]).toEqual([400, 400])
          expect(bought.answers).toEqual([200, 200])
          const pack = events.pack(second.workspaceId!, 'order_pack', await metadataOf(second, { pack: 'credits100' }))
          expect((await deliver(pack)).status).toBe(200)
          expect([await credits(first), await credits(second)]).toEqual([400, 500])
        })

        test('applies the second workspace\'s checkout when its buyer comes back before the webhooks', async () => {
          const { first, second } = await workspaces()
          await buysPro(first, 'first')
          const subscription = events.subscription(second.workspaceId!, { [idKey]: 'sub_second', metadata: await metadataOf(second, { plan: 'pro' }) })
          fixture.hold(events.created(subscription), api)
          fixture.hold(events.charge(subscription, 'order_second'), api)
          fixture.paidCheckout(api, 'order_second')
          await second.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: lastReturnId() })
          expect(await current(second)).toMatchObject({ plan: 'pro', status: 'active' })
          expect([await credits(first), await credits(second)]).toEqual([400, 400])
        })

        test('grants a pack the second workspace buys first, when its buyer comes back, though Creem\'s order names no workspace', async () => {
          const { first, second } = await workspaces()
          await buysPro(first, 'first')
          const pack = events.pack(second.workspaceId!, 'order_pack', await metadataOf(second, { pack: 'credits100' }))
          fixture.hold(pack, api)
          fixture.paidCheckout(api, 'order_pack')
          await second.action(fn<'action'>('backend:syncEntitlements'), { checkoutId: lastReturnId() })
          expect([await credits(first), await credits(second)]).toEqual([400, 130])
          // Its webhook after it grants nothing more.
          await deliver(pack)
          expect([await credits(first), await credits(second)]).toEqual([400, 130])
        })

        test('opens the provider\'s portal, which shows both, to who manages both, and to nobody else', async () => {
          const { first, second } = await workspaces()
          await buysPro(first, 'first')
          await buysPro(second, 'second')
          const portal = (caller: Caller) => caller.action(fn<'action'>('backend:createPortal'), {})
          // The customer is Ada's address: hers whatever anyone paid with it, and closed to who only typed it.
          expect(await portal(first)).toEqual({ url: fixture.portalUrl })
          expect(await refusal(portal(second))).toMatchObject({ code: 'forbidden', data: { reason: 'not_billing_manager' } })
          const join = (role: string) => t.mutation((components.backend as unknown as { adapter: { create: FunctionReference<'mutation', 'internal'> } }).adapter.create, { input: { model: 'member', data: { organizationId: second.workspaceId!, userId: first.userId, role, createdAt: Date.now() } } })
          // Ada manages the second one too, and still paid for nothing there: its owner sees no more of hers.
          await join('admin')
          expect(await portal(first)).toEqual({ url: fixture.portalUrl })
          expect(await refusal(portal(second))).toMatchObject({ code: 'forbidden' })
        })

        test('opens no portal on a customer whose address the buyer never confirmed, though nobody else is linked to it', async () => {
          const ada = await freeAda()
          api.address = 'someone@example.com'
          expect((await buysPro(ada, 'typed')).answers).toEqual([200, 200])
          // What was paid for is hers; the customer it was filed under is not.
          expect(await current(ada)).toMatchObject({ plan: 'pro', status: 'active' })
          expect(await credits(ada)).toBe(400)
          expect(await refusal(ada.action(fn<'action'>('backend:createPortal'), {}))).toMatchObject({ code: 'forbidden', data: { reason: 'not_billing_manager' } })
          expect(api.calls.some(call => /portal|customers\/billing/.test(call.path))).toBe(false)
          // Her next checkout goes out for her own address again.
          await metadataOf(ada, { pack: 'credits100' })
          expect(opened().at(-1)!.body.customer).toEqual({ email: 'ada@example.com' })
        })

        test('opens the portal to a workspace\'s other managers once the person at that address paid for it', async () => {
          const ada = await freeAda()
          await buysPro(ada, 'first')
          const bob = await asUser(t, { email: 'bob@example.com', workspace: ada.workspaceId!, workspaceRole: 'admin' })
          expect(await bob.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: fixture.portalUrl })
          // Someone pays for their own workspace with Ada's address: it closes the portal to neither.
          const mallory = await signUp({ email: 'mallory@example.com' })
          await buysPro(mallory, 'typed')
          expect(await bob.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: fixture.portalUrl })
          expect(await ada.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: fixture.portalUrl })
          expect(await refusal(mallory.action(fn<'action'>('backend:createPortal'), {}))).toMatchObject({ code: 'forbidden' })
        })

        test('sends the account\'s confirmed address to a first checkout, never the one the page was given', async () => {
          const ada = await freeAda()
          const open = (caller: { action: Caller['action'] }) => caller.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing`, prefill: { email: 'someone@example.com' } })
          await open(ada)
          expect(opened().at(-1)!.body.customer).toEqual({ email: 'ada@example.com' })
          // An address its account never confirmed goes nowhere: the buyer types one at the provider.
          const { workspaceId, userId, sessionId } = await signUp({ email: 'bob@example.com' })
          await open(t.withIdentity({ subject: userId, email: 'bob@example.com', emailVerified: false, activeOrganizationId: workspaceId!, sessionId }))
          expect(opened().at(-1)!.body).not.toHaveProperty('customer')
        })

        test('gives nobody an order that names no workspace, though its customer paid for one', async () => {
          const ada = await freeAda()
          await buysPro(ada, 'first')
          const pack = events.pack(ada.workspaceId!, 'order_link') as { type: string, object: Record<string, unknown> }
          pack.object.metadata = {}
          await deliver(pack)
          expect(await credits(ada)).toBe(400)
          expect(await ordersOf(ada)).toEqual(['order_first'])
        })

        test('cancels one workspace\'s subscription with its erasure and leaves the other\'s running', async () => {
          const { first, second } = await workspaces()
          await buysPro(first, 'first')
          await buysPro(second, 'second')
          const before = api.calls.length
          vi.mocked(console.info).mockClear()
          await erase(first)
          expect(api.calls.slice(before).filter(call => call.method !== 'GET').map(call => /sub_\w+/.exec(call.path)?.[0])).toEqual(['sub_first'])
          expect(vi.mocked(console.info).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.customer_kept'))).toEqual([expect.stringContaining('also pays for another billing entity')])
          vi.mocked(console.info).mockClear()
          expect(await current(second)).toMatchObject({ plan: 'pro', status: 'active' })
          // The second one's renewal still lands, and grants.
          const renewed = events.renewed(api.subscriptions.sub_second!, Date.now() + 60 * 24 * 3600_000)
          await deliver(events.updated(renewed))
          await deliver(events.charge(renewed, 'order_second_2'))
          expect(await credits(second)).toBe(400)
          expect((await second.action(fn<'action'>('backend:listOrders'), {}) as { items: Order[] }).items).toHaveLength(2)
          // Erased too, nothing of anyone's runs there: the customer may go.
          await erase(second)
          expect(vi.mocked(console.info).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.customer_kept'))).toEqual([expect.stringContaining(`Delete it in the ${fixture.name} dashboard`)])
        })

        // One bought through a payment link, or by another app of the merchant's, at the address this account shares.
        test('leaves a subscription that names no workspace running when the account is erased', async () => {
          const { first } = await workspaces()
          await buysPro(first, 'first')
          api.subscriptions.sub_elsewhere = { ...api.subscriptions.sub_first, [idKey]: 'sub_elsewhere', metadata: {} }
          const before = api.calls.length
          vi.mocked(console.info).mockClear()
          await erase(first)
          expect(api.calls.slice(before).filter(call => call.method !== 'GET').map(call => /sub_\w+/.exec(call.path)?.[0])).toEqual(['sub_first'])
          expect(vi.mocked(console.info).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.customer_kept'))).toEqual([expect.stringContaining('sold outside this app')])
        })

        test('`billing resync` gives each workspace of the customer they share its own subscription and orders', async () => {
          const { first, second } = await workspaces()
          api.objects.linkedOnly = { id: 'a customer that names no entity' }
          const monthly = events.subscription(first.workspaceId!, { [idKey]: 'sub_first' })
          const yearly: Record<string, unknown> = { ...events.yearly(second.workspaceId!), [idKey]: 'sub_second' }
          for (const [subscription, orderId] of [[monthly, 'order_first'], [yearly, 'order_second']] as const) {
            fixture.hold(events.created(subscription), api)
            fixture.hold(events.charge(subscription, orderId), api)
          }
          // A pack of the second one's, whose credits it holds though the records lack the order; and one nothing says whose it is, where the provider names no entity on it.
          fixture.hold(events.pack(second.workspaceId!, 'order_pack_second'), api)
          const { customer } = monthly as { customer: { customer_id?: string, id?: string } }
          for (const { workspaceId } of [first, second]) await seedRecordCustomer(t, workspaceId!, (customer.customer_id ?? customer.id)!, fixture.name)
          await t.mutation(components.backend.ledger.grantCredits, { userId: second.workspaceId!, meterId: 'credits', amount: 100, externalId: 'order:order_pack_second', source: 'pack', rollover: true, orderId: 'order_pack_second' })
          if (fixture.name === 'creem') fixture.hold(events.pack(second.workspaceId!, 'order_pack_unknown'), api)
          vi.mocked(console.warn).mockClear()
          const resync = (caller: Caller) => t.action(internalFn('backend:resyncEntitlements'), { entityId: caller.workspaceId! })
          expect(await resync(first)).toBe('synced')
          expect([await current(first), await current(second)]).toMatchObject([{ plan: 'pro', interval: 'month' }, null])
          expect(await resync(second)).toBe('synced')
          expect([await current(first), await current(second)]).toMatchObject([{ plan: 'pro', interval: 'month' }, { plan: 'pro', interval: 'year' }])
          expect([await ordersOf(first), await ordersOf(second)]).toEqual([['order_first'], ['order_pack_second', 'order_second']])
          const unclaimed = vi.mocked(console.warn).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.order_unclaimed'))
          expect(unclaimed.every(line => line.includes('order_pack_unknown'))).toBe(true)
          expect(unclaimed).toHaveLength(fixture.name === 'creem' ? 2 : 0)
          // Nothing is granted again now; the second one's yearly plan grants its next month, beside the pack, and the first one nothing.
          expect([await credits(first), await credits(second)]).toEqual([30, 130])
          vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.now() + 32 * 24 * 3600_000 })
          try {
            for (const { workspaceId } of [first, second]) await t.action(internalFn('backend:startFreePlan'), { entityId: workspaceId! })
          }
          finally {
            vi.useRealTimers()
          }
          expect([await credits(first), await credits(second)]).toEqual([30, 500])
        })
      })
    }

    if (fixture.name === 'polar') {
      test('a spend that names Polar\'s own id of a meter spends the catalog\'s', async () => {
        const ada = await freeAda()
        await t.run(ctx => built.billing!.spendCredits(ctx as never, { userId: ada.workspaceId!, meterId: POLAR_METER, value: 5 }))
        expect(await credits(ada)).toBe(25)
        const history = await ada.action(fn<'action'>('backend:listUsageEvents'), { meter: 'credits' }) as { items: Array<{ units: number }> }
        expect(history.items).toMatchObject([{ units: 5 }])
      })

      // As Polar's sandbox answers (2026-12-30): a switch inside a trial starts `current_period_start` anew and counts the end again, from `trial_start`, which stays.
      test('reads a trial\'s period from the trial\'s own start, through a switch that charges nothing, and grants the paid one whole', async () => {
        onTestFinished(() => void vi.useRealTimers())
        vi.useFakeTimers()
        const ada = await freeAda()
        const [minute, day] = [60_000, 86_400_000]
        const at = (time: number) => new Date(time).toISOString()
        const startedAt = Date.now() - 20 * minute
        const trial = events.subscription(ada.workspaceId!, { status: 'trialing', started_at: at(startedAt), trial_start: at(startedAt), trial_end: at(startedAt + 7 * day - 3000), current_period_start: at(startedAt), current_period_end: at(startedAt + 7 * day - 3000) })
        const first = events.charge(trial, 'order_trial')
        expect((await deliver(events.created(trial))).status).toBe(200)
        expect((await deliver({ ...first, object: { ...first.object, total_amount: 0, net_amount: 0 } })).status).toBe(200)
        await runScheduledNow()
        await spend(ada, 50)
        expect([(await current(ada))?.status, await credits(ada)]).toEqual(['trialing', 350])

        // The year on trial, then a smaller plan's: nothing is paid, so nothing more to spend. The second's own trial is longer.
        const switched = (plan: 'pro' | 'basic', days: number, now: number) => ({ ...trial, product_id: events.yearly(ada.workspaceId!, plan).product_id, recurring_interval: 'year', current_period_start: at(now), trial_end: at(startedAt + days * day), current_period_end: at(startedAt + days * day), modified_at: at(now) })
        for (const [plan, days] of [['pro', 7], ['basic', 14]] as const) {
          vi.setSystemTime(Date.now() + minute)
          expect((await deliver(events.updated(switched(plan, days, Date.now())))).status).toBe(200)
          await runScheduledNow()
          expect(await current(ada)).toMatchObject({ plan, interval: 'year', status: 'trialing', currentPeriodStart: startedAt, trialEnd: startedAt + days * day })
          expect(await credits(ada)).toBe(350)
        }

        // Paid: a period of its own, and its month whole.
        vi.setSystemTime(Date.now() + minute)
        const paidFrom = Date.now()
        const paid = { ...switched('pro', 14, paidFrom), status: 'active', trial_end: at(paidFrom), current_period_end: at(paidFrom + 365 * day) }
        expect((await deliver(events.updated(paid))).status).toBe(200)
        expect((await deliver(events.charge(paid, 'order_year'))).status).toBe(200)
        await runScheduledNow()
        expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', status: 'active', currentPeriodStart: paidFrom })
        expect(await credits(ada)).toBe(400)
      })
    }

    test('reads the Revenue view and the usage history from the records the backend keeps', async () => {
      const { ada } = await subscribedAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
      await spend(ada, 2)
      const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
      const report = await admin.action(fn<'action'>('backend:getAdminRevenue'), { since: Date.now() - 24 * 3600 * 1000 }) as { totals: Record<string, number | null>, meters: Array<{ meter: string, total: number }> }
      // The plan's charge and the pack's, and the plan's twelve a month of recurring revenue, in the catalog's currency.
      expect(report.totals).toMatchObject({ revenue: 1700, monthlyRecurringRevenue: 1200 })
      expect(report.meters).toMatchObject([{ meter: 'credits', total: 2 }])
      const history = await ada.action(fn<'action'>('backend:listUsageEvents'), { meter: 'credits' }) as { items: Array<{ name: string, units: number }> }
      expect(history.items).toMatchObject([{ name: 'credits', units: 1 }, { name: 'credits', units: 1 }])
    })

    test('keeps what a spend said of itself, and when it was, and shows both in the usage history', async () => {
      const { ada } = await subscribedAda()
      const now = Date.now()
      const spent = (externalId: string, extra: Record<string, unknown>) => t.run(async ctx => built.billing!.spendCredits(ctx as never, { userId: ada.workspaceId!, meter: 'credits', externalId, ...extra }))
      await spent('noted', { metadata: { userId: ada.userId, pages: 3, meterId: 'mine' }, timestamp: new Date(now - 3600_000) })
      await spent('ahead', { timestamp: new Date(now + 3600_000) })
      const { items } = await ada.action(fn<'action'>('backend:listUsageEvents'), {}) as { items: Array<{ id: string, timestamp: string, metadata: Record<string, unknown> }> }
      const event = (id: string) => items.find(item => item.id === id)!
      // The meter it was spent on stays the ledger's to say.
      expect(event('noted')).toMatchObject({ timestamp: new Date(now - 3600_000).toISOString(), metadata: { userId: ada.userId, pages: 3 } })
      expect(event('noted').metadata.meterId).not.toBe('mine')
      // A time to come is now.
      expect(Date.parse(event('ahead').timestamp)).toBeLessThanOrEqual(Date.now())
      // Notes no usage event takes are refused before a credit is held.
      const left = await credits(ada)
      await expect(spent('long', { metadata: { prompt: 'a'.repeat(501) } })).rejects.toThrow('over the 500')
      await expect(spent('own', { metadata: { _cost: 1 } })).rejects.toThrow('is no key')
      await expect(spent('when', { timestamp: new Date(Number.NaN) })).rejects.toThrow('no valid date')
      expect(await credits(ada)).toBe(left)
    })

    test('opens the portal on the provider customer the deliveries linked', async () => {
      const { ada } = await subscribedAda()
      expect(await ada.action(fn<'action'>('backend:createPortal'), {})).toEqual({ url: fixture.portalUrl })
    })

    test('grants a pack\'s credits on its paid order, and takes them back on its whole refund, once', async () => {
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
      expect(await credits(ada)).toBe(130)
      await deliver(events.refund('pi_pack_1', 'refund_1'))
      expect(await credits(ada)).toBe(30)
      await deliver(events.refund('pi_pack_1', 'refund_1'))
      expect(await credits(ada)).toBe(30)
    })

    // Since 2026-12-16 Creem's order holds the product's currency, and the buyer's in `fx_*`, which a refund is in.
    test.runIf(fixture.name === 'creem')('takes every credit of a pack back when it was paid in another currency than its price and refunded whole', async () => {
      const ada = await freeAda()
      const pack = events.pack(ada.workspaceId!, 'pi_pack_1')
      await deliver({ ...pack, object: { ...pack.object, order: { ...(pack.object.order as object), currency: 'EUR', fx_currency: 'GBP', fx_amount_paid: 425 } } })
      expect(await credits(ada)).toBe(130)
      const refund = events.refund('pi_pack_1', 'refund_1')
      await deliver({ ...refund, object: { ...refund.object, refund_amount: 425, refund_currency: 'GBP' } })
      expect(await credits(ada)).toBe(30)
    })

    // Directive 2011/83/EU, Art. 8(7): without the confirmation of the consent the buyer may still withdraw.
    test('confirms a pack bought with the consent to its buyer by email, once, and no other purchase', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing`, digitalConsent: true })
      // The provider got the proof with the sale, and its order brings it back.
      const proof = consentMetadata(Date.now())
      const asked = JSON.stringify(opened().at(-1)!.body)
      for (const key of Object.keys(proof)) expect(asked).toContain(key)
      const paid = events.pack(ada.workspaceId!, 'pi_consent', { ...proof, openedBy: ada.userId })
      await deliver(paid)
      await deliver(paid)
      const confirmations = () => sentEmails.filter(email => email.name === 'purchaseConfirmation')
      expect(confirmations()).toEqual([{ name: 'purchaseConfirmation', data: { email: 'ada@example.com', item: '100 credits', paidAt: expect.any(Number), withdrawal: { until: expect.any(Number), url: expect.stringContaining(SITE) } } }])
      // A pack bought without a box to tick gets none: its buyer keeps their 14 days.
      await deliver(events.pack(ada.workspaceId!, 'pi_plain', { openedBy: ada.userId }))
      expect(await credits(ada)).toBe(230)
      expect(confirmations()).toHaveLength(1)
    })

    test('takes a pack\'s credits back when its charge is disputed', async () => {
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_2'))
      expect((await deliver(events.dispute('pi_pack_2'))).status).toBe(200)
      expect(await credits(ada)).toBe(30)
    })

    test('grants a yearly plan its month once its subscription syncs, whichever arrives first, and takes it back on a dispute', async () => {
      const ada = await freeAda()
      const entityId = ada.workspaceId!
      const subscription = events.yearly(entityId)
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      // The order first: no subscription is synced yet, so no month of the plan's is granted on its word.
      // (An order that names only its subscription fails, for the provider to send it again.)
      await deliver(events.charge(subscription, 'order_year_1')).catch(() => null)
      expect(await credits(ada)).toBe(30)
      expect((await deliver(events.created(subscription))).status).toBe(200)
      // The subscription's delivery alone starts the cycle: the plan's month, the free one lapsing.
      await runScheduledNow()
      expect(await credits(ada)).toBe(400)
      expect((await deliver(events.charge(subscription, 'order_year_1'))).status).toBe(200)
      // The cycle the deliveries started on their own: the plan's month, the free one lapsing; once, however often it runs.
      await runScheduledNow()
      expect(await credits(ada)).toBe(400)
      expect((await deliver(events.updated(subscription))).status).toBe(200)
      await runScheduledNow()
      expect(await credits(ada)).toBe(400)
      vi.useRealTimers()
      // A chargeback on the year takes back the month its order paid for.
      expect((await deliver(events.dispute('order_year_1'))).status).toBe(200)
      expect(await credits(ada)).toBe(0)
    })

    test('holds a refund and a dispute that arrive before their order, and applies each as the order lands', async () => {
      const ada = await freeAda()
      // The refund first, delivered twice: held once, acknowledged so the provider stops sending it.
      expect((await deliver(events.refund('pi_pack_early', 'refund_early'))).status).toBe(200)
      expect((await deliver(events.refund('pi_pack_early', 'refund_early'))).status).toBe(200)
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_early'))
      expect(await credits(ada)).toBe(30)
      // The order again changes nothing: its credits went back once.
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_early'))
      expect(await credits(ada)).toBe(30)
      expect((await deliver(events.dispute('pi_pack_late'))).status).toBe(200)
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_late'))
      expect(await credits(ada)).toBe(30)
      // An order no reversal came before keeps its credits.
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_kept'))
      expect(await credits(ada)).toBe(130)
    })

    test('takes back a yearly order\'s months alone, past its renewal and a renewal order that arrives after its month', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        // A year paid for, its period ending on the 10th of next January.
        const subscription = events.renewed(events.yearly(ada.workspaceId!), Date.UTC(2028, 0, 10, 12))
        api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
        await deliver(events.created(subscription))
        await deliver(events.charge(subscription, 'order_year_1'))
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        await spend(ada, 3)
        // A year on the subscription renews: the new period's month waits for its order.
        // Ten days into the renewed year, the same calendar month the old one ended in.
        vi.setSystemTime(Date.UTC(2028, 0, 20, 12))
        const renewed = events.renewed(subscription, Date.UTC(2029, 0, 10, 12))
        expect((await deliver(events.updated(renewed))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(397)
        // Last year's order delivered again pays for none of the new period's months.
        expect((await deliver(events.charge(subscription, 'order_year_1'))).status).toBe(200)
        await runScheduledNow()
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(397)
        expect((await deliver(events.charge(renewed, 'order_year_2'))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        // A chargeback on the first year leaves the renewal's month alone; one on the renewal takes it back.
        await deliver(events.dispute('order_year_1'))
        expect(await credits(ada)).toBe(400)
        await deliver(events.dispute('order_year_2'))
        expect(await credits(ada)).toBe(0)
        // The disputed period grants no more months.
        vi.setSystemTime(Date.UTC(2028, 1, 10, 12))
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('grants a renewed yearly plan\'s month once its renewal is paid, though the charge failed first, and once', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const subscription = events.renewed(events.yearly(ada.workspaceId!), Date.UTC(2028, 0, 10, 12))
        const id = String(subscription.id ?? subscription.subscription_id)
        const deliverAs = async (state: Record<string, unknown>) => {
          api.subscriptions[id] = state
          expect((await deliver(events.updated(state))).status).toBe(200)
          await runScheduledNow()
        }
        api.subscriptions[id] = subscription
        await deliver(events.created(subscription))
        await deliver(events.charge(subscription, 'order_year_1'))
        await runScheduledNow()
        await spend(ada, 3)
        vi.setSystemTime(Date.UTC(2028, 0, 10, 13))
        const renewed = events.renewed(subscription, Date.UTC(2029, 0, 10, 12))
        await deliverAs(renewed)
        expect(await credits(ada)).toBe(397)
        await deliverAs({ ...renewed, status: 'past_due' })
        expect(await credits(ada)).toBe(397)
        // The card is good again: active first, then its order.
        vi.setSystemTime(Date.UTC(2028, 0, 12, 13))
        await deliverAs(renewed)
        expect(await credits(ada)).toBe(397)
        expect((await deliver(events.charge(renewed, 'order_year_2'))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        await spend(ada, 3)
        await deliverAs(renewed)
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(397)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('keeps a plan change for the next period through later deliveries', async () => {
      const ada = await freeAda()
      const subscription = events.yearly(ada.workspaceId!)
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
      expect((await deliver(events.created(subscription))).status).toBe(200)
      // From the yearly price to the monthly one: at the paid year's end.
      await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro' })
      const changed = await current(ada)
      expect(changed?.pendingChange).toMatchObject({ plan: 'pro', interval: 'month' })
      expect((await deliver(events.updated(subscription))).status).toBe(200)
      expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'pro', interval: 'month' })
      // A later lifecycle call reads back the change the provider holds, and keeps it.
      if (pauses) {
        await ada.action(fn<'action'>('backend:pauseSubscription'), pause())
        expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'pro', interval: 'month' })
      }
      // Taken back at the provider, and gone from the plan as the next delivery says too.
      await ada.action(fn<'action'>('backend:cancelPlanChange'), {})
      expect((await current(ada))?.pendingChange).toBeNull()
      expect((await deliver(events.updated(subscription))).status).toBe(200)
      expect((await current(ada))?.pendingChange).toBeNull()
    })

    test('keeps a move to a cheaper plan for the end of the paid period, whose credits may be spent already', async () => {
      const ada = await freeAda()
      const subscription = events.yearly(ada.workspaceId!)
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
      expect((await deliver(events.created(subscription))).status).toBe(200)
      await ada.action(fn<'action'>('backend:changePlan'), { plan: 'basic' })
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: { plan: 'basic', interval: 'year' } })
    })

    if (!BILLING_CAPABILITIES[fixture.name].scheduledChanges) {
      describe('a plan change the provider cannot keep, which the backend keeps and makes', () => {
        const HOUR = 3600_000
        const YEAR = 365 * 24 * HOUR
        const { ids } = fixture
        const run = () => t.action(internalFn('backend:runBillingEffects'), {})
        /** The outbox runner at a time of its own. */
        const runAt = async (time: number) => {
          vi.setSystemTime(time)
          await run()
        }
        const change = (caller: Caller, plan: 'pro' | 'basic', interval?: 'month' | 'year') => caller.action(fn<'action'>('backend:changePlan'), { plan, ...(interval ? { interval } : {}) })
        /** What the provider was asked to change the plan to, and how. */
        const made = () => api.calls.filter(call => call.path.endsWith('/upgrade')).map(call => [call.body.product_id, call.body.update_behavior])
        const nextRun = () => t.query(components.backend.pipeline.nextEffectAt, { provider: fixture.name })
        const logged = (event: string) => (['warn', 'error'] as const).flatMap(level => vi.mocked(console[level]).mock.calls).map(call => String(call[0])).filter(line => line.includes(event))
        /** Ada on a yearly plan, and when its period ends. */
        const yearlyAda = async (plan: 'pro' | 'basic' = 'pro') => {
          const ada = await freeAda()
          const subscription = events.yearly(ada.workspaceId!, plan)
          expect((await deliver(events.created(subscription))).status).toBe(200)
          heardChanges.splice(0)
          return { ada, id: String(subscription.id), end: Date.parse(String(subscription.current_period_end_date)) }
        }

        beforeEach(() => {
          vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: Date.UTC(2027, 0, 10, 12) })
          for (const level of ['warn', 'error'] as const) vi.mocked(console[level]).mockClear()
        })
        afterEach(() => void vi.useRealTimers())

        test.each([
          ['a cheaper plan', 'basic', 'year', 'basic:year'],
          ['a monthly price after a yearly one', 'pro', 'month', 'pro'],
        ] as const)('makes a change to %s an hour before the paid period ends, once, with nothing prorated', async (_what, plan, interval, target) => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, plan, interval)
          await run()
          expect(made()).toEqual([])
          expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: { plan, interval, appliesAt: end } })
          expect(heardChanges).toEqual(['subscription.change_scheduled'])
          expect(await nextRun()).toBe(end - HOUR)
          await runAt(end - HOUR - 1000)
          expect(made()).toEqual([])
          await runAt(end - HOUR)
          expect(made()).toEqual([[ids[target], 'proration-none']])
          expect(await current(ada)).toMatchObject({ plan, interval, pendingChange: null })
          await run()
          expect(heardChanges).toEqual(['subscription.change_scheduled', 'subscription.plan_changed'])
          // The renewal finds the new plan, and nothing is left to make.
          vi.setSystemTime(end + 1000)
          expect((await deliver(events.updated(events.renewed(api.subscriptions[id]!, end + YEAR)))).status).toBe(200)
          await runAt(end + YEAR - HOUR)
          expect(made()).toHaveLength(1)
        })

        test('makes it once though two runs look at it together', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          vi.setSystemTime(end - HOUR)
          await Promise.all([run(), run()])
          expect(made()).toHaveLength(1)
          expect(await current(ada)).toMatchObject({ plan: 'basic', pendingChange: null })
        })

        test('moves it to the end of the new period when the renewal came first, and says so', async () => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          api.subscriptions[id] = events.renewed(api.subscriptions[id]!, end + YEAR)
          await runAt(end + 60_000)
          expect(made()).toEqual([])
          expect(await current(ada)).toMatchObject({ plan: 'pro', pendingChange: { plan: 'basic', appliesAt: end + YEAR } })
          expect(logged('billing.plan_change_missed')).toHaveLength(1)
          expect(await nextRun()).toBe(end + YEAR - HOUR)
          await runAt(end + YEAR - HOUR)
          expect(made()).toEqual([[ids['basic:year'], 'proration-none']])
        })

        test('is taken back with no call to the provider', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          const asked = api.calls.length
          await ada.action(fn<'action'>('backend:cancelPlanChange'), {})
          expect(api.calls).toHaveLength(asked)
          expect((await current(ada))?.pendingChange).toBeNull()
          await run()
          expect(heardChanges).toEqual(['subscription.change_scheduled', 'subscription.change_canceled'])
          expect(await refusal(ada.action(fn<'action'>('backend:cancelPlanChange'), {}))).toMatchObject({ data: { reason: 'no_change_scheduled' } })
          await runAt(end - HOUR)
          expect(made()).toEqual([])
        })

        test('is refused, and none kept, while a discount is on the subscription, which the provider lets no change past', async () => {
          const { ada, id, end } = await yearlyAda()
          Object.assign(api.subscriptions[id]!, { discount: { id: 'dis_1', type: 'percentage', amount: 50, duration: 'forever' } })
          expect(await refusal(change(ada, 'basic'))).toMatchObject({ code: 'invalid_input', data: { field: 'subscriptionId', reason: 'discount_active' } })
          expect((await current(ada))?.pendingChange).toBeNull()
          await runAt(end - HOUR)
          expect(made()).toEqual([])
        })

        test('says why when the provider refuses a change made now for a discount', async () => {
          const ada = await freeAda()
          expect((await deliver(events.created(events.subscription(ada.workspaceId!)))).status).toBe(200)
          api.objects.upgradeAnswer = { status: 400, code: 'subscription_has_active_discount' }
          expect(await refusal(change(ada, 'pro', 'year'))).toMatchObject({ code: 'invalid_input', data: { reason: 'discount_active' } })
        })

        test('is replaced by the next one asked for', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          await change(ada, 'pro', 'month')
          expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'pro', interval: 'month' })
          await runAt(end - HOUR)
          expect(made()).toEqual([[ids.pro, 'proration-none']])
        })

        test('is tried again after a refusal, ten minutes later, and never once the period is about to end', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          api.objects.upgradeAnswer = { status: 402 }
          await runAt(end - HOUR)
          await run()
          expect(made()).toHaveLength(1)
          expect(await current(ada)).toMatchObject({ plan: 'pro', pendingChange: { plan: 'basic' } })
          expect(logged('billing.plan_change_retry')).toHaveLength(1)
          for (let minute = 1; minute <= 180; minute++) await runAt(end - HOUR + minute * 60_000)
          expect(made()).toHaveLength(6)
          // Late, the renewal is waited for: the change is shown still, and can be taken back.
          expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'basic' })
        })

        test('goes through at the next try once the refusal is over', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          api.objects.upgradeAnswer = { status: 402 }
          await runAt(end - HOUR)
          delete api.objects.upgradeAnswer
          await runAt(end - HOUR + 10 * 60_000)
          expect(made()).toHaveLength(2)
          expect(await current(ada)).toMatchObject({ plan: 'basic', pendingChange: null })
        })

        test('is not made twice when the provider made it and its answer was lost', async () => {
          const { ada, end } = await yearlyAda()
          await change(ada, 'basic')
          api.objects.upgradeAnswer = { status: 503, made: true }
          await runAt(end - HOUR)
          expect(await current(ada)).toMatchObject({ plan: 'pro', pendingChange: { plan: 'basic' } })
          await runAt(end - HOUR + 10 * 60_000)
          expect(made()).toHaveLength(1)
          expect(await current(ada)).toMatchObject({ plan: 'basic', pendingChange: null })
        })

        test('goes with a cancellation, and none waits for a subscription set to cancel', async () => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          await ada.action(fn<'action'>('backend:cancelSubscription'), {})
          // Before the cancellation's delivery lands, the provider already says so.
          expect(await refusal(change(ada, 'pro', 'month'))).toMatchObject({ data: { reason: 'cancel_scheduled' } })
          expect((await deliver(events.updated(api.subscriptions[id]!))).status).toBe(200)
          expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: true, pendingChange: null })
          expect(heardChanges.sort()).toEqual(['subscription.canceled', 'subscription.change_canceled', 'subscription.change_scheduled'])
          await runAt(end - HOUR)
          expect(made()).toEqual([])
        })

        test.each(['scheduled_cancel', 'canceled', 'paused'])('is not made on a subscription the provider says is %s, though no delivery said so', async (status) => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          api.subscriptions[id] = { ...events.updated(api.subscriptions[id]!).object, status, ...(status === 'canceled' ? { canceled_at: new Date().toISOString() } : {}) }
          await runAt(end - HOUR)
          expect(made()).toEqual([])
        })

        test('waits out a pause, and is made at the end of the period the subscription resumes into', async () => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          await ada.action(fn<'action'>('backend:pauseSubscription'), {})
          expect((await deliver(events.updated(api.subscriptions[id]!))).status).toBe(200)
          await runAt(end - HOUR)
          await runAt(end + HOUR)
          expect(made()).toEqual([])
          await ada.action(fn<'action'>('backend:resumeSubscription'), {})
          expect((await deliver(events.updated(events.renewed(api.subscriptions[id]!, end + YEAR)))).status).toBe(200)
          expect((await current(ada))?.pendingChange).toMatchObject({ plan: 'basic', appliesAt: end + YEAR })
          expect(logged('billing.plan_change_missed')).toEqual([])
          await runAt(end + YEAR - HOUR)
          expect(made()).toHaveLength(1)
        })

        test('goes with a plan change made at once, and one asked for right after it stays', async () => {
          const { ada, id, end } = await yearlyAda('basic')
          await change(ada, 'pro', 'month')
          await change(ada, 'pro', 'year')
          expect(made()).toEqual([[ids['pro:year'], 'proration-charge-immediately']])
          const upgraded = structuredClone(api.subscriptions[id]!)
          // Asked for before the change's own delivery landed: it is a change of the new plan.
          await change(ada, 'pro', 'month')
          expect((await deliver(events.updated(upgraded))).status).toBe(200)
          expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: { plan: 'pro', interval: 'month' } })
          await runAt(end - HOUR)
          expect(made().at(-1)).toEqual([ids.pro, 'proration-none'])
        })

        test('goes when the plan is changed at once', async () => {
          const { ada, id, end } = await yearlyAda('basic')
          await change(ada, 'pro', 'month')
          await change(ada, 'pro', 'year')
          expect((await deliver(events.updated(api.subscriptions[id]!))).status).toBe(200)
          expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', pendingChange: null })
          expect(heardChanges).not.toContain('subscription.change_canceled')
          await runAt(end - HOUR)
          expect(made()).toHaveLength(1)
        })

        test('goes with the subscription\'s end', async () => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          expect((await deliver(events.ended(api.subscriptions[id]!))).status).toBe(200)
          await runAt(end - HOUR)
          expect(made()).toEqual([])
          expect(await t.mutation(components.backend.pipeline.dropPlannedChange, { provider: fixture.name, subscriptionId: id })).toBe(false)
        })

        test('goes with the billing entity\'s records', async () => {
          const { ada, id, end } = await yearlyAda()
          await change(ada, 'basic')
          await t.mutation(components.backend.ledger.forgetEntity, { entityId: ada.workspaceId! })
          expect(await t.mutation(components.backend.pipeline.dropPlannedChange, { provider: fixture.name, subscriptionId: id })).toBe(false)
          const asked = api.calls.length
          await runAt(end - HOUR)
          expect(api.calls).toHaveLength(asked)
        })
      })
    }

    if (fixture.name === 'dodo') {
      test('keeps a change taken back at the provider gone, though the delivery that scheduled it comes after the one saying none', async () => {
        const ada = await freeAda()
        const subscription = events.subscription(ada.workspaceId!)
        api.subscriptions[String(subscription.subscription_id)] = subscription
        expect((await deliver(events.created(subscription))).status).toBe(200)
        const start = Date.now()
        vi.useFakeTimers({ toFake: ['Date'], now: start + 2 * 3600_000 })
        try {
          // Taken back in the Dashboard: its delivery comes first, and nothing was recorded before it.
          expect((await deliver(events.updated({ ...subscription, scheduled_change: null }))).status).toBe(200)
          vi.setSystemTime(start + 3600_000)
          // The scheduling delivery, an hour older, comes late: it changes nothing.
          expect((await deliver(events.updated({ ...subscription, scheduled_change: { product_id: fixture.ids['pro:year'], effective_at: subscription.next_billing_date } }))).status).toBe(200)
          expect((await current(ada))?.pendingChange).toBeNull()
        }
        finally {
          vi.useRealTimers()
        }
      })
    }

    test('records a plan change\'s charge for the new price, though it lands before the change\'s own delivery', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        const { ada, subscription } = await subscribedAda()
        const id = String(subscription.id ?? subscription.subscription_id)
        await spend(ada, 3)
        expect(await credits(ada)).toBe(397)
        await ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro', interval: 'year' })
        // The provider made the change at once, and its charge comes first: the synced row is still on the month.
        expect((await deliver(events.charge(api.subscriptions[id]!, 'order_change'))).status).toBe(200)
        const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string, productId: string | null }> }
        expect(orders.items.find(order => order.id === 'order_change')?.productId).toBe(fixture.ids['pro:year'])
        // The change's own delivery follows: the yearly price's month lands, what was left of the monthly one lapsing.
        expect((await deliver(events.updated(api.subscriptions[id]!))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test.runIf(['stripe', 'dodo'].includes(fixture.name))('refuses a plan change whose payment is declined, and records none: the plan, and the activity, stay as they were', async () => {
      const { ada } = await subscribedAda()
      const changes = async () => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type === 'billing.plan_changed').length
      api.objects.declined = {}
      expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro', interval: 'year' }))).toMatchObject({ code: 'not_ready', data: { reason: fixture.name === 'stripe' ? 'not_paid' : 'payment_declined' } })
      expect(await changes()).toBe(0)
      expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month' })
      delete api.objects.declined
      expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), { plan: 'pro', interval: 'year' }))).toBeNull()
      expect(await changes()).toBe(1)
    })

    test('records a subscription\'s charge for the synced plan when the provider cannot be read', async () => {
      const { ada, subscription } = await subscribedAda()
      // The provider answers no subscription of that id.
      api.subscriptions = {}
      expect((await deliver(events.charge(subscription, 'order_plan_2'))).status).toBe(200)
      const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string, productId: string | null }> }
      expect(orders.items.find(order => order.id === 'order_plan_2')?.productId).toBe(fixture.ids.pro)
    })

    test(BILLING_CAPABILITIES[fixture.name].pause === 'until-date' ? 'pauses until the date asked, and refuses a pause with none' : 'refuses a pause with a resume date, which the provider cannot schedule', async () => {
      const { ada } = await subscribedAda()
      const resumesAt = Date.now() + 60 * 24 * 3600 * 1000
      const dated = refusal(ada.action(fn<'action'>('backend:pauseSubscription'), { resumesAt }))
      if (BILLING_CAPABILITIES[fixture.name].pause !== 'until-date') {
        expect(await dated).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
        return
      }
      expect(await dated).toBeNull()
      expect(api.calls.filter(fixture.lifecycle.pause).at(-1)?.body).toMatchObject({ resumes_at: new Date(resumesAt).toISOString() })
      expect(await refusal(ada.action(fn<'action'>('backend:pauseSubscription'), {}))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
    })

    test('opens a gift of a pack where the checkout can keep codes off, and refuses one on Creem, whose page always takes a code', async () => {
      // A gift is sent by email, so it needs a key (a test address takes it in test mode).
      vi.stubEnv('EMAIL_API_KEY', 're_test_key')
      onTestFinished(() => {
        vi.stubEnv('EMAIL_API_KEY', '')
      })
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_before_gift'))
      const gift = await refusal(ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: 'delivered+gift@resend.dev', origin: SITE, successUrl: `${SITE}/gifts` }))
      if (fixture.name === 'creem') {
        expect(gift).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
        return
      }
      expect(gift).toBeNull()
      // The pack's checkout, on the purchaser's workspace, naming the gift its order pays.
      expect(fixture.checkoutOf(opened().at(-1)!)).toEqual({ productId: fixture.ids.credits100, entityId: ada.workspaceId })
      expect((opened().at(-1)!.body.metadata as Record<string, string>).giftId).toEqual(expect.any(String))
      // Dodo's and Polar's pages drop the buyer's code field for it: a gift is bought at its price.
      if (fixture.name === 'dodo') expect(opened().at(-1)?.body.feature_flags).toEqual({ allow_discount_code: false })
      if (fixture.name === 'polar') expect(opened().at(-1)?.body.allow_discount_codes).toBe(false)
    })

    test('sells a month of a plan as a gift where its product was synced, claimed as a pass with no subscription, and refuses one on Creem', async () => {
      vi.stubEnv('EMAIL_API_KEY', 're_test_key')
      onTestFinished(() => {
        vi.stubEnv('EMAIL_API_KEY', '')
      })
      const RECIPIENT = 'delivered+pass@resend.dev'
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_before_pass'))
      const opening = await refusal(ada.action(fn<'action'>('backend:createGiftCheckout'), { plan: 'pro', months: 1, recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` }))
      if (fixture.name === 'creem') {
        expect(opening).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
        return
      }
      // A catalog synced with no purchase product for the length sells none.
      if (!fixture.passGift) {
        expect(opening).toMatchObject({ code: 'invalid_input', data: { field: 'plan' } })
        return
      }
      expect(opening).toBeNull()
      // The purchase product's checkout, on the purchaser's workspace, naming the gift its order pays.
      expect(fixture.checkoutOf(opened().at(-1)!)).toEqual({ productId: fixture.passGift.productId, entityId: ada.workspaceId })
      const giftId = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
      expect((await deliver(fixture.passGift.paid(ada.workspaceId!, 'pi_pass', giftId))).status).toBe(200)
      const recipient = await signUp({ email: RECIPIENT })
      expect(await t.action(internalFn('backend:startFreePlan'), { entityId: recipient.workspaceId! })).toBe('started')
      expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toMatchObject([{ id: giftId, plan: 'pro', months: 1, status: 'paid' }])
      const writes = api.calls.filter(call => call.method !== 'GET').length

      expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId, workspaceId: recipient.workspaceId })).toBeNull()

      // Pro, held by the pass, which no price bills: its features and its month of credits, and no call to the provider.
      expect(await current(recipient)).toMatchObject({ id: `pass:${giftId}`, plan: 'pro', interval: null, status: 'active' })
      expect((await features(recipient))?.plans).toEqual([fixture.ids.pro])
      expect(await credits(recipient)).toBe(400)
      expect(api.calls.filter(call => call.method !== 'GET')).toHaveLength(writes)
      expect(await t.query(components.backend.gifts.activePass, { entityId: recipient.workspaceId! })).toMatchObject({ id: giftId, plan: 'pro', months: 1 })
    })

    describe('an effect run weeks late (`doctor --fix` puts back what ran out of tries)', () => {
      beforeEach(() => {
        // The scheduler's timers too: the run a delivery schedules never starts on its own.
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] })
        onTestFinished(() => {
          vi.useRealTimers()
        })
      })
      /** A delivery kept, its effects left in the outbox. */
      const keep = async (event: FakeEvent) => {
        fixture.hold(event, api)
        const { body, headers } = await fixture.delivery(event, `evt_${crypto.randomUUID()}`)
        expect((await t.fetch('/billing/events', { method: 'POST', body, headers })).status).toBe(200)
        vi.setSystemTime(Date.now() + 1000)
      }
      const runLate = async () => {
        vi.setSystemTime(Date.now() + 10 * 24 * 3600_000)
        await t.action(internalFn('backend:runBillingEffects'), {})
      }
      /** How many days ago a time is: each call moves the test clock on a little. */
      const daysAgo = (at: number) => Math.max(0, Math.round((Date.now() - at) / (24 * 3600_000)))
      /** What happened to the plan, newest first: the activity trail's entries. */
      const trail = async (caller: Caller) => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: caller.workspaceId!, viewerId: caller.userId }, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type.startsWith('billing.subscription_'))
      const kinds = async (caller: Caller) => (await trail(caller)).map(entry => entry.type.replace('billing.subscription_', '')).filter(type => type !== 'created')
      /** What she was told of it since `subscribedAda`, newest first. */
      const told = async (caller: Caller) => (await t.query(components.backend.notifications.list, { userId: caller.userId, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type.startsWith('billing.subscription_')).map(entry => ({ type: entry.type.replace('billing.subscription_', ''), daysAgo: daysAgo(entry.at) })).filter(entry => entry.type !== 'created')

      test.each([
        ['tells of a failed payment that still is one', false, ['past_due'], ['past_due']],
        ['keeps a failed payment paid since on the trail, and tells nobody', true, ['updated', 'past_due'], []],
      ])('%s', async (_case, recovered, entries, news) => {
        const { ada, subscription } = await subscribedAda()
        await keep(events.updated({ ...subscription, status: 'past_due' }))
        if (recovered) await keep(events.updated(subscription))
        await runLate()
        expect(await kinds(ada)).toEqual(entries)
        // The entry shows when the payment failed; a notification, when she is told.
        expect(daysAgo((await trail(ada)).find(entry => entry.type.endsWith('past_due'))!.at)).toBe(10)
        expect(await told(ada)).toEqual(news.map(type => ({ type, daysAgo: 0 })))
      })

      test('records an on-time failed payment when its effects run, and tells of it, though it was paid since', async () => {
        const { ada, subscription } = await subscribedAda()
        await keep(events.updated({ ...subscription, status: 'past_due' }))
        await keep(events.updated(subscription))
        await t.action(internalFn('backend:runBillingEffects'), {})
        expect(await kinds(ada)).toEqual(['updated', 'past_due'])
        // Both at the run, a second and more after the changes themselves.
        expect((await trail(ada)).slice(0, 2).every(entry => Date.now() - entry.at < 500)).toBe(true)
        expect(await told(ada)).toEqual([{ type: 'past_due', daysAgo: 0 }])
      })

      test('keeps a cancellation taken back since on the trail, and tells nobody', async () => {
        const { ada, subscription } = await subscribedAda()
        await ada.action(fn<'action'>('backend:cancelSubscription'), { offer: false })
        await keep(events.updated(api.subscriptions[String(subscription.id ?? subscription.subscription_id)]!))
        await ada.action(fn<'action'>('backend:uncancelSubscription'), {})
        await keep(events.updated(api.subscriptions[String(subscription.id ?? subscription.subscription_id)]!))
        expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: false })
        await runLate()
        expect(await kinds(ada)).toEqual(['updated', 'canceled'])
        expect(await told(ada)).toEqual([])
      })

      test('tells of a plan\'s end, and of none whose workspace has taken a plan since', async () => {
        const { ada, subscription } = await subscribedAda()
        await keep(events.ended(subscription))
        await runLate()
        expect((await told(ada)).map(entry => entry.type)).toEqual(['revoked'])
        const again = { ...events.subscription(ada.workspaceId!), ...(fixture.name === 'dodo' ? { subscription_id: 'sub_again' } : { id: 'sub_again' }) }
        await keep(events.created(again))
        await keep(events.ended(again))
        const third = { ...again, ...(fixture.name === 'dodo' ? { subscription_id: 'sub_third' } : { id: 'sub_third' }) }
        await keep(events.created(third))
        await runLate()
        expect((await told(ada)).map(entry => entry.type)).toEqual(['revoked'])
        expect(await current(ada)).toMatchObject({ id: 'sub_third' })
        // The trail keeps both ends, and every start, in the order they happened.
        expect((await trail(ada)).map(entry => [entry.type.replace('billing.subscription_', ''), entry.targetId]).slice(0, 3)).toEqual([['created', 'sub_third'], ['revoked', 'sub_again'], ['created', 'sub_again']])
        expect((await kinds(ada)).filter(type => type === 'revoked')).toHaveLength(2)
      })

      test('records no abandoned checkout', async () => {
        const ada = await freeAda()
        await ada.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/billing` })
        expect(await t.mutation(components.backend.pipeline.settleCheckout, { provider: fixture.name, key: lastReturnId()!, status: 'expired' })).toBe(true)
        await runLate()
        expect(await abandoned(ada)).toBe(0)
      })

      if (built.heard) {
        test('joins the buyer to no topic, and runs every other step of the paid order', async () => {
          const { ada } = await subscribedAda()
          tripwires.optIns.splice(0)
          await deliver(events.pack(ada.workspaceId!, 'pi_now'))
          expect(tripwires.optIns).toHaveLength(1)
          tripwires.ran.splice(0)
          await keep(events.pack(ada.workspaceId!, 'pi_late'))
          await runLate()
          expect(tripwires.optIns).toHaveLength(1)
          expect(tripwires.ran).toEqual(['consent', 'referral'])
          expect(await orderTrail(ada, 'pi_late')).toEqual({ audit: 1, inbox: 1 })
        })
      }

      if (fixture.name !== 'creem') {
        test('pays a gift, voids none whose refund failed since, and grants no pack for an order refunded since', async () => {
          vi.stubEnv('EMAIL_API_KEY', 're_test_key')
          onTestFinished(() => {
            vi.stubEnv('EMAIL_API_KEY', '')
          })
          const ada = await freeAda()
          await deliver(events.pack(ada.workspaceId!, 'pi_first'))
          await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: 'delivered+late@resend.dev', origin: SITE, successUrl: `${SITE}/gifts` })
          const giftId = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
          const sent = async () => (await ada.query(fn<'query'>('backend:listGifts'), { direction: 'sent' }) as Array<{ status: string }>).map(gift => gift.status)
          await keep(events.pack(ada.workspaceId!, 'pi_gift', { giftId }))
          await runLate()
          const delivered = await sent()
          expect(delivered).not.toEqual(['refunded'])
          const refund = events.refund('pi_gift', 'refund_gift')
          await keep(refund)
          await keep(fixture.name === 'polar' ? { type: 'refund.updated', object: { ...refund.object, status: 'failed', modified_at: new Date(Date.now() + 1000).toISOString() } } : { type: 'refund.failed', object: { ...refund.object, status: 'failed' } })
          await runLate()
          expect(await sent()).toEqual(delivered)
          // A second payment for that gift is the payer's own pack, unless it was given back meanwhile.
          const before = await credits(ada)
          await keep(events.pack(ada.workspaceId!, 'pi_again', { giftId }))
          await keep(events.refund('pi_again', 'refund_again'))
          await runLate()
          expect(await credits(ada)).toBe(before)
        })
      }
    })

    if (fixture.name !== 'creem') {
      describe('a gift of a pack', () => {
        const RECIPIENT = 'delivered+gift@resend.dev'
        beforeEach(() => {
          // The gift's email to its recipient goes out with a key (a test address takes it in test mode).
          vi.stubEnv('EMAIL_API_KEY', 're_test_key')
          onTestFinished(() => {
            vi.stubEnv('EMAIL_API_KEY', '')
          })
        })

        /** Ada, a pack bought before (gifts open after a first purchase), and the gift she bought for the recipient, paid. */
        const bought = async () => {
          const ada = await freeAda()
          await deliver(events.pack(ada.workspaceId!, 'pi_first'))
          await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` })
          const giftId = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
          expect((await deliver(events.pack(ada.workspaceId!, 'pi_gift', { giftId }))).status).toBe(200)
          return { ada, giftId }
        }

        test('grants the purchaser nothing, and the recipient\'s claim grants the pack once into their own workspace', async () => {
          const { ada, giftId } = await bought()
          // The free month's 30 and the first pack's 100: the gift's 100 are not Ada's.
          expect(await credits(ada)).toBe(130)
          // The paid order granted its pack to nobody: no ledger grant under the order's key, none yet under the gift's.
          const grantedTo = (externalId: string) => t.query(components.backend.ledger.grantedTo, { externalId })
          expect(await grantedTo(`order:${fixture.name}:pi_first:credits`)).toBe(ada.workspaceId)
          expect(await grantedTo(`order:${fixture.name}:pi_gift:credits`)).toBeNull()
          expect(await grantedTo(`gift:${giftId}`)).toBeNull()
          const recipient = await signUp({ email: RECIPIENT })
          expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toMatchObject([{ id: giftId, pack: 'credits100', status: 'paid' }])
          expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId })).toBeNull()
          expect(await credits(recipient)).toBe(100)
          // The claim granted the pack in the ledger, under the gift's key, to the recipient's workspace.
          expect(await grantedTo(`gift:${giftId}`)).toBe(recipient.workspaceId)
          expect(await grantedTo(`order:${fixture.name}:pi_gift:credits`)).toBeNull()
          // A second claim, and a redelivered purchase, grant nothing more.
          expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId })).toBeNull()
          await deliver(events.pack(ada.workspaceId!, 'pi_gift', { giftId }))
          expect(await credits(recipient)).toBe(100)
          expect(await credits(ada)).toBe(130)
          // A refund after the claim leaves the credits with the recipient.
          await deliver(events.refund('pi_gift', 'refund_gift'))
          expect(await credits(recipient)).toBe(100)
        })

        if (built.heard) {
          test('resumes the gift\'s paid order at the gift step that threw: the gift paid once, each step before it once', async () => {
            vi.useFakeTimers({ toFake: ['Date'] })
            onTestFinished(() => {
              vi.useRealTimers()
            })
            const ada = await freeAda()
            await deliver(events.pack(ada.workspaceId!, 'pi_first'))
            await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` })
            const giftId = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
            tripwires.ran.splice(0)
            tripwires.armed.add('gift')
            await deliver(events.pack(ada.workspaceId!, 'pi_gift', { giftId }))
            expect(tripwires.ran).toEqual(['consent', 'referral'])
            await retry()
            expect(tripwires.ran).toEqual(['consent', 'referral', 'gift'])
            const recipient = await signUp({ email: RECIPIENT })
            expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toMatchObject([{ id: giftId, pack: 'credits100', status: 'paid' }])
            expect(await orderTrail(ada, 'pi_gift')).toEqual({ audit: 1, inbox: 1 })
            expect(await credits(ada)).toBe(130)
          })
        }

        test('voids the gift on a refund before the claim', async () => {
          const { giftId } = await bought()
          await deliver(events.refund('pi_gift', 'refund_gift'))
          const recipient = await signUp({ email: RECIPIENT })
          expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toEqual([])
          expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
        })

        const sentGifts = (caller: Caller) => caller.query(fn<'query'>('backend:listGifts'), { direction: 'sent' }) as Promise<Array<{ id: string, status: string }>>
        const logged = (code: string) => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes(code)).length
        const giftRefunds = () => api.calls.filter(call => call.path === 'refunds' && call.method === 'POST')

        test('refunds the gift when its sender cancels, refuses a cancellation the provider declines under a new key each time, and keeps it cancelled when its refund fails later', async () => {
          const { ada, giftId } = await bought()
          const delivered = (await sentGifts(ada))[0]!.status
          api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
          expect(await refusal(ada.action(fn<'action'>('backend:cancelGift'), { giftId }))).toMatchObject({ code: 'unavailable', data: { reason: 'refund_refused' } })
          expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: delivered }])
          // One the provider takes and fails at once refunds nothing either: the gift stays as it was.
          api.objects.refundAnswer = { status: 'failed' }
          expect(await refusal(ada.action(fn<'action'>('backend:cancelGift'), { giftId }))).toMatchObject({ code: 'unavailable', data: { reason: 'refund_refused' } })
          expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: delivered }])
          // A new cancellation is a new refund: under the key the provider refused it would answer that refusal again.
          delete api.objects.refundAnswer
          await ada.action(fn<'action'>('backend:cancelGift'), { giftId })
          // Polar takes no idempotency key: nothing to vary there.
          if (fixture.name !== 'polar') expect(new Set(giftRefunds().map(call => call.key)).size).toBe(3)
          else expect(giftRefunds()).toHaveLength(3)
          // The whole order: no amount, or on Polar, whose API needs one, the order's refundable amount.
          expect(giftRefunds().every(call => refundedOrder(call) === 'pi_gift' && call.body.amount === (fixture.name === 'polar' ? 500 : undefined))).toBe(true)
          expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: 'refunded' }])
          // It went through, the ledger took it off the order, and the customer's bank returned it: the gift stays cancelled, as its sender asked.
          const before = logged('billing.gift_refund_failed')
          const refund = events.refund('pi_gift', 'refund_gift')
          await deliver(refund)
          // Polar says so as the refund's update, a change of its own (`modified_at`).
          await deliver(fixture.name === 'polar' ? { type: 'refund.updated', object: { ...refund.object, status: 'failed', modified_at: new Date(Date.now() + 1000).toISOString() } } : { type: 'refund.failed', object: { ...refund.object, status: 'failed' } })
          expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: 'refunded' }])
          expect(logged('billing.gift_refund_failed')).toBe(before + 1)
          const recipient = await signUp({ email: RECIPIENT })
          expect(await refusal(recipient.action(fn<'action'>('backend:claimGift'), { giftId }))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
          expect(await credits(ada)).toBe(130)
        })

        test('claims the pack as it was bought, though the catalog changed it since', async () => {
          const { giftId } = await bought()
          const pack = CATALOG.packs!.credits100!.credits!
          const units = pack.units
          pack.units = 150
          try {
            const recipient = await signUp({ email: RECIPIENT })
            expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId })).toBeNull()
            expect(await credits(recipient)).toBe(100)
          }
          finally {
            pack.units = units
          }
        })

        test('holds back the claim of a gift whose charge is disputed: won, it is the recipient\'s again, and lost, void', async () => {
          const { ada, giftId } = await bought()
          const recipient = await signUp({ email: RECIPIENT })
          const claim = () => recipient.action(fn<'action'>('backend:claimGift'), { giftId })
          await deliver(events.dispute('pi_gift'))
          expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: 'delivered' }])
          expect(await refusal(claim())).toMatchObject({ code: 'forbidden', data: { reason: 'gift_refunded' } })
          if (!events.disputeClosed) return
          await deliver(events.disputeClosed('pi_gift', 'won'))
          expect(await claim()).toBeNull()
          expect(await credits(recipient)).toBe(100)
        })

        test('voids the gift whose dispute is lost, or refunded before its order lands, and grants nothing for it', async () => {
          const { ada, giftId } = await bought()
          await deliver(events.dispute('pi_gift'))
          if (events.disputeClosed) {
            await deliver(events.disputeClosed('pi_gift', 'lost'))
            expect(await sentGifts(ada)).toMatchObject([{ id: giftId, status: 'refunded' }])
          }
          expect(await credits(ada)).toBe(130)
          // A second gift whose refund arrives before its paid order.
          await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: 'delivered+early@resend.dev', origin: SITE, successUrl: `${SITE}/gifts` })
          const early = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
          await deliver(events.refund('pi_early', 'refund_early'))
          await deliver(events.pack(ada.workspaceId!, 'pi_early', { giftId: early }))
          expect((await sentGifts(ada)).find(entry => entry.id === early)?.status).toBe('refunded')
          // Its redelivery grants nothing either.
          await deliver(events.pack(ada.workspaceId!, 'pi_early', { giftId: early }))
          expect(await credits(ada)).toBe(130)
          const recipient = await signUp({ email: 'delivered+early@resend.dev' })
          expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toEqual([])
        })

        test('refunds, and never delivers, a gift paid past its recipient address\'s daily limit, voided though the provider declines the refund', async () => {
          const { ada } = await bought()
          const before = logged('billing.gift_refund_failed')
          api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
          await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'credits100', recipientEmail: RECIPIENT, origin: SITE, successUrl: `${SITE}/gifts` })
          const late = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
          // While its checkout is open, others fill the address's day: four more gifts paid to it from elsewhere.
          for (let other = 0; other < 4; other++) {
            const giftId = await t.mutation(components.backend.gifts.create, { recipientEmail: RECIPIENT, purchaserUserId: `user-${other}`, purchaserEntityId: `org-${other}`, purchaserName: 'Other', pack: 'credits100', productIds: [fixture.ids.credits100], giftProductId: fixture.ids.credits100 })
            await t.mutation(components.backend.gifts.markPaid, { giftId })
          }
          await deliver(events.pack(ada.workspaceId!, 'pi_late', { giftId: late }))
          expect((await sentGifts(ada)).find(entry => entry.id === late)?.status).toBe('refunded')
          expect(logged('billing.gift_refund_failed')).toBe(before + 1)
          expect(giftRefunds().map(refundedOrder)).toEqual(['pi_late'])
          expect(await credits(ada)).toBe(130)
        })

        test('grants the pack to whoever paid when the order names a gift it did not buy', async () => {
          const { ada, giftId } = await bought()
          // A second payment for the gift already paid: the pack is the payer's.
          await deliver(events.pack(ada.workspaceId!, 'pi_again', { giftId }))
          expect(await credits(ada)).toBe(230)
          // A gift that does not exist names no gift at all.
          await deliver(events.pack(ada.workspaceId!, 'pi_none', { giftId: 'no-such-gift' }))
          expect(await credits(ada)).toBe(330)
        })
      })
    }

    test('cancels at the period\'s end, takes it back, pauses, and returns to the free plan when it ends', async () => {
      const { ada, subscription } = await subscribedAda()
      // As it was before the calls below change the fake's copy: a late update restoring it.
      const active = { ...subscription }
      await ada.action(fn<'action'>('backend:cancelSubscription'), { offer: false })
      expect(api.calls.some(fixture.lifecycle.cancel)).toBe(true)
      await deliver(events.updated(api.subscriptions[String(subscription.id ?? subscription.subscription_id)]!))
      expect(await current(ada)).toMatchObject({ cancelAtPeriodEnd: true })
      await ada.action(fn<'action'>('backend:uncancelSubscription'), {})
      expect(api.calls.some(fixture.lifecycle.uncancel)).toBe(true)
      if (pauses) {
        await ada.action(fn<'action'>('backend:pauseSubscription'), pause())
        expect(api.calls.some(fixture.lifecycle.pause)).toBe(true)
      }
      else {
        expect(await refusal(ada.action(fn<'action'>('backend:pauseSubscription'), {}))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
      }
      await ada.action(fn<'action'>('backend:cancelSubscription'), { offer: false, atPeriodEnd: false })
      expect(api.calls.some(fixture.lifecycle.cancelNow)).toBe(true)
      await deliver(events.ended(subscription))
      expect(await current(ada)).toBeNull()
      expect((await features(ada))?.plans).toEqual(['local:plan:free'])
      // An ended subscription stays ended, whatever arrives after it.
      await deliver(events.updated(active))
      expect(await current(ada)).toBeNull()
    })

    test.runIf(pauses)('ends a paused plan\'s credits and starts the free plan\'s, though the pause is told after the paid period ended', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
      try {
        const { ada, subscription } = await subscribedAda()
        expect(await credits(ada)).toBe(400)
        await ada.action(fn<'action'>('backend:pauseSubscription'), pause())
        vi.advanceTimersByTime(31 * 24 * 3600_000)
        expect((await deliver(events.updated(api.subscriptions[String(subscription.id ?? subscription.subscription_id)]!))).status).toBe(200)
        await t.finishInProgressScheduledFunctions()
        vi.advanceTimersByTime(1)
        await t.finishInProgressScheduledFunctions()
        expect((await features(ada))?.plans).toEqual(['local:plan:free'])
        expect(await credits(ada)).toBe(30)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test.runIf(pauses)('keeps a paused plan\'s features until the period it paid for ends, then the free plan\'s until it resumes', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
      try {
        const { ada, subscription } = await subscribedAda()
        const id = String(subscription.id ?? subscription.subscription_id)
        await ada.action(fn<'action'>('backend:pauseSubscription'), pause())
        expect((await deliver(events.updated(api.subscriptions[id]!))).status).toBe(200)
        expect((await current(ada))?.status).toBe('paused')
        expect((await features(ada))?.plans).toEqual([fixture.ids.pro])
        // Past the paid period: the wake the pause scheduled writes the plan again: the free one.
        vi.advanceTimersByTime(31 * 24 * 3600_000)
        // Only what is due by now: the free plan's monthly credits schedule the next month, without an end.
        await t.finishInProgressScheduledFunctions()
        expect((await features(ada))?.plans).toEqual(['local:plan:free'])
        // Its paid month lapsed with its features: the free plan's monthly credits run until it resumes.
        expect(await credits(ada)).toBe(30)
        // Resumed on a new, charged period: the plan's credits once, the free plan's lapsing, a redelivery granting nothing more.
        const resumed = events.renewed({ ...subscription, status: 'active' }, Date.now() + 30 * 24 * 3600_000)
        api.subscriptions[id] = resumed
        expect((await deliver(events.updated(resumed))).status).toBe(200)
        expect((await deliver(events.charge(resumed, 'order_plan_2'))).status).toBe(200)
        expect((await deliver(events.charge(resumed, 'order_plan_2'))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('records a subscription\'s start, cancellation, failed renewal and end as Polar\'s deliveries do, each once', async () => {
      const { ada, subscription } = await subscribedAda()
      const kinds = async () => (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type.startsWith('billing.subscription_')).map(entry => entry.type)
      const count = async (kind: string) => (await kinds()).filter(type => type === kind).length
      expect(await count('billing.subscription_created')).toBe(1)
      // A redelivery of its start is no second start.
      await deliver(events.created(subscription))
      expect(await count('billing.subscription_created')).toBe(1)
      await deliver(events.updated({ ...subscription, status: 'past_due' }))
      await deliver(events.updated({ ...subscription, status: 'past_due' }))
      expect(await count('billing.subscription_past_due')).toBe(1)
      await deliver(events.updated(subscription))
      await ada.action(fn<'action'>('backend:cancelSubscription'), { offer: false })
      await deliver(events.updated(api.subscriptions[String(subscription.id ?? subscription.subscription_id)]!))
      expect(await count('billing.subscription_canceled')).toBe(1)
      // Its end is no second cancellation: it was set to end already.
      await deliver(events.ended(subscription))
      await deliver(events.ended(subscription))
      expect(await count('billing.subscription_revoked')).toBe(1)
      expect(await count('billing.subscription_canceled')).toBe(1)
      // Each change of no name of its own is one update: here, the recovery from past due.
      expect(await count('billing.subscription_updated')).toBe(1)
    })

    test('records a failed renewal once, though two deliveries of it arrive at once', async () => {
      const { ada, subscription } = await subscribedAda()
      const pastDue = { ...subscription, status: 'past_due' }
      // Dodo sends subscription.updated beside its subscription.on_hold, a few milliseconds apart.
      const answers = await Promise.all([deliver(events.updated(pastDue)), deliver(events.updated(pastDue))])
      expect(answers.map(answer => answer.status)).toEqual([200, 200])
      const pastDues = (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
        .page.filter(entry => entry.type === 'billing.subscription_past_due')
      expect(pastDues).toHaveLength(1)
    })

    if (fixture.name === 'dodo') {
      test('grants nothing for the payment of 0 a card saved in Dodo\'s portal makes, which pays for no period', async () => {
        const { ada, subscription } = await subscribedAda()
        await spend(ada, 10)
        expect(await credits(ada)).toBe(390)
        const charge = events.charge(subscription, 'pay_card_saved')
        expect((await deliver({ ...charge, object: { ...charge.object, total_amount: 0, tax: null, is_update_payment_method: true, charge_type: null } })).status).toBe(200)
        expect(await credits(ada)).toBe(390)
        const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string }> }
        expect(orders.items.map(order => order.id)).toEqual(['order_plan_1'])
      })

      test('reads a paid subscription as no trial, though its next billing date was moved back into the trial\'s window', async () => {
        const ada = await freeAda()
        const minute = 60_000
        const createdAt = Date.now() - 10 * minute
        // Charged five minutes in (its trial ended early), then its next billing date set a minute from now through the API.
        const subscription = events.subscription(ada.workspaceId!, { created_at: new Date(createdAt).toISOString(), previous_billing_date: new Date(createdAt + 5 * minute).toISOString(), next_billing_date: new Date(Date.now() + minute).toISOString(), trial_period_days: 1, trial_end: new Date(createdAt + 5 * minute).toISOString() })
        expect((await deliver(events.created(subscription))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ status: 'active' })
      })

      test('takes a declined plan change for no renewal, though it moves `previous_billing_date`: a yearly plan\'s month stays the one it was', async () => {
        vi.useFakeTimers()
        const ada = await freeAda()
        const at = (time: number) => new Date(time).toISOString()
        const [day, paidFrom] = [86_400_000, Date.now() - 40 * 86_400_000]
        const yearly: Record<string, unknown> = { ...events.yearly(ada.workspaceId!), created_at: at(paidFrom), previous_billing_date: at(paidFrom), next_billing_date: at(paidFrom + 365 * day) }
        expect((await deliver(events.created(yearly))).status).toBe(200)
        expect((await deliver(events.charge(yearly, 'order_year'))).status).toBe(200)
        await runScheduledNow()
        await spend(ada, 50)
        expect(await credits(ada)).toBe(350)
        // The card declined: Dodo keeps the plan and the next billing date, and leaves the last one moved (test host, 2026-12-29).
        expect((await deliver(events.updated({ ...yearly, previous_billing_date: at(Date.now()) }))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(350)
        expect(await current(ada)).toMatchObject({ status: 'active', currentPeriodStart: paidFrom })
        expect(built.heard!.map(event => event.change)).toContain('subscription.created')
        expect(built.heard!.map(event => event.change)).not.toContain('subscription.renewed')
      })

      // As Dodo's sandbox answers (2026-12-29): a plan change moves `previous_billing_date` inside a trial too.
      test('reads a trial by the provider\'s own end, through a plan change that charges nothing and one that is declined', async () => {
        vi.useFakeTimers()
        const ada = await freeAda()
        const [minute, day] = [60_000, 86_400_000]
        const at = (time: number) => new Date(time).toISOString()
        const createdAt = Date.now() - 20 * minute
        const trial: Record<string, unknown> = events.subscription(ada.workspaceId!, { created_at: at(createdAt), previous_billing_date: at(createdAt), next_billing_date: at(createdAt + 7 * day), trial_period_days: 7 })
        const nothing = (subscription: Record<string, unknown>, orderId: string, reason: string) => {
          const charge = events.charge(subscription, orderId)
          return { ...charge, object: { ...charge.object, total_amount: 0, charge_type: reason } }
        }
        expect((await deliver(events.created(trial))).status).toBe(200)
        expect((await deliver(nothing(trial, 'order_trial', 'new'))).status).toBe(200)
        await runScheduledNow()
        await spend(ada, 50)
        expect([(await current(ada))?.status, await credits(ada)]).toEqual(['trialing', 350])

        // A dearer plan, declined: the plan stays, and Dodo moves the date all the same.
        const declined = { ...trial, previous_billing_date: at(createdAt + 10 * minute) }
        expect((await deliver(events.updated(declined))).status).toBe(200)
        await runScheduledNow()
        expect(await current(ada)).toMatchObject({ status: 'trialing', trialEnd: createdAt + 7 * day, currentPeriodStart: createdAt })
        expect(await credits(ada)).toBe(350)
        // The next one: free while the trial runs, as the page says.
        const before = api.calls.length
        expect(await refusal(ada.action(fn<'action'>('backend:changePlan'), { plan: 'basic', interval: 'year' }))).toBeNull()
        expect(api.calls.slice(before).find(call => call.path.endsWith('/change-plan'))?.body).toMatchObject({ proration_billing_mode: 'do_not_bill' })

        // The year on trial: still nothing paid, so nothing more to spend.
        const yearly = { ...declined, product_id: events.yearly(ada.workspaceId!).product_id, previous_billing_date: at(createdAt + 15 * minute) }
        expect((await deliver(events.updated(yearly))).status).toBe(200)
        expect((await deliver(nothing(yearly, 'order_year', 'plan_change'))).status).toBe(200)
        await runScheduledNow()
        expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'year', status: 'trialing' })
        expect(await credits(ada)).toBe(350)
      })

      test('reads Dodo\'s trial from its first period, so a late first delivery starts the trial in full', async () => {
        const ada = await freeAda()
        const day = 86_400_000
        const createdAt = Date.now() - 13 * day
        const subscription = events.subscription(ada.workspaceId!, { created_at: new Date(createdAt).toISOString(), previous_billing_date: new Date(createdAt).toISOString(), next_billing_date: new Date(createdAt + 14 * day).toISOString(), trial_period_days: 14 })
        expect((await deliver(events.created(subscription))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ status: 'trialing' })
        const started = (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
          .page.find(entry => entry.type === 'billing.subscription_created')
        expect(started?.data).toMatchObject({ trialDays: 14, trialEndsAt: createdAt + 14 * day })
      })
    }

    if (fixture.name === 'creem') {
      test('shows the plan from its first charge alone, as Creem\'s subscription.active is for syncing and may never come', async () => {
        const ada = await freeAda()
        const subscription = events.subscription(ada.workspaceId!)
        api.subscriptions[String(subscription.id)] = subscription
        expect((await deliver(events.charge(subscription, 'order_plan_1'))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ plan: 'pro', interval: 'month', status: 'active', cancelAtPeriodEnd: false })
        expect((await features(ada))?.plans).toEqual([fixture.ids.pro])
        expect(await credits(ada)).toBe(400)
        // Its subscription.active, should it come after, is no second start.
        expect((await deliver(events.created(subscription))).status).toBe(200)
        const started = (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } }))
          .page.filter(entry => entry.type === 'billing.subscription_created')
        expect(started).toHaveLength(1)
      })

      test('reads a trial back from the provider once it ends, though no delivery says so, and the provider not yet moved on an hour later', async () => {
        const ada = await freeAda()
        const hour = 3_600_000
        const trialing = events.subscription(ada.workspaceId!, { status: 'trialing', current_period_start_date: new Date(Date.now() - hour).toISOString(), current_period_end_date: new Date(Date.now() + hour).toISOString() })
        expect((await deliver(events.updated(trialing))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ status: 'trialing' })
        const reads = () => api.calls.filter(call => call.path === 'subscriptions').length
        const start = Date.now()
        const before = reads()
        vi.useFakeTimers({ toFake: ['Date'], now: start + 2 * hour })
        try {
          // Not moved on at the provider yet: read once, and not again on the next run.
          await t.action(internalFn('backend:runBillingEffects'), {})
          const read = reads()
          expect(read).toBe(before + 1)
          await t.action(internalFn('backend:runBillingEffects'), {})
          expect(reads()).toBe(read)
          // The provider charged it, and its webhook is lost: an hour on, the read finds it paid.
          api.subscriptions[String(trialing.id)] = events.updated({ ...trialing, status: 'active', current_period_start_date: new Date(start + hour).toISOString(), current_period_end_date: new Date(start + 720 * hour).toISOString() }).object
          vi.setSystemTime(start + 3.5 * hour)
          await t.action(internalFn('backend:runBillingEffects'), {})
          expect(await current(ada)).toMatchObject({ status: 'active' })
        }
        finally {
          vi.useRealTimers()
        }
      })

      test('ends a trial ended early where its paid period starts, as Creem keeps the trial\'s end date after its end-trial', async () => {
        const ada = await freeAda()
        const hour = 3_600_000
        const trialing = events.subscription(ada.workspaceId!, { status: 'trialing', current_period_start_date: new Date(Date.now() - hour).toISOString(), current_period_end_date: new Date(Date.now() + 23 * hour).toISOString() })
        expect((await deliver(events.updated(trialing))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ status: 'trialing' })
        // Its end-trial charges at once and starts the first paid period.
        const paidFrom = new Date(Date.now() - 60_000).toISOString()
        const paid = { ...trialing, status: 'active', current_period_start_date: paidFrom, current_period_end_date: new Date(Date.now() + 720 * hour).toISOString() }
        expect((await deliver(events.charge(paid, 'order_plan_1'))).status).toBe(200)
        expect(await current(ada)).toMatchObject({ status: 'active', trialEnd: Date.parse(paidFrom) })
      })

      test('refuses an admin\'s refund of part of an order, which Creem makes in its dashboard alone, and takes its full price as the whole', async () => {
        const { ada } = await subscribedAda()
        const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
        const [order] = (await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ amount: number }> }).items
        expect(await refusal(admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'order_plan_1', amount: 100, reason: 'customer_request' }))).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
        expect(api.calls.some(call => call.path === 'refunds')).toBe(false)
        expect(await refusal(admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'order_plan_1', amount: order!.amount, reason: 'customer_request' }))).toBeNull()
        expect(api.calls.filter(call => call.path === 'refunds')).toHaveLength(1)
      })
    }

    test('tells the billing section what the provider can do, its column of the capability matrix, and keeps the soft opt-in\'s box off its checkouts', async () => {
      const ada = await freeAda()
      expect(await ada.query(fn<'query'>('backend:getBilling'), {})).toMatchObject({ provider: fixture.name, canManage: true, saveOffers: false, softOptIn: false, capabilities: BILLING_CAPABILITIES[fixture.name] })
    })

    test(fixture.invoices ? 'lists each order with its invoice' : 'lists each order without an invoice, which the provider\'s API does not serve', async () => {
      const { ada } = await subscribedAda()
      const orders = await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Order[] }
      expect(orders.items).toMatchObject([{ id: 'order_plan_1', hasInvoice: fixture.invoices }])
    })

    /** What a withdrawal asked the provider to refund. */
    const refunds = () => api.calls.filter(call => call.path === 'refunds' && call.method === 'POST')
    /** The withdrawal's emails to its buyer, and to the team for a refund that is theirs to send. */
    const receipts = () => sentEmails.filter(email => email.name === 'withdrawalReceipt').map(email => email.data)
    const teamTold = () => sentEmails.filter(email => email.name === 'withdrawalRefundDue').map(email => email.data)
    /** The withdrawals as the admin console lists them. */
    const listed = async () => {
      const admin = await signUp({ email: `admin${crypto.randomUUID()}@example.com`, role: 'admin' })
      return (await admin.query(fn<'query'>('backend:getAdminBilling'), {}) as { withdrawals: Array<Record<string, unknown>> }).withdrawals
    }
    const partial = BILLING_CAPABILITIES[fixture.name].refunds.includes('partial' as never)
    /** The delivery of a refund of `amount`. */
    const refundOf = (orderId: string, amount: number): FakeEvent => {
      const event = events.refund(orderId, 'refund_1')
      return { ...event, object: { ...event.object, ...('refund_amount' in event.object ? { refund_amount: amount } : { amount }) } }
    }

    test('withdraws from a purchase inside its 14 days by the provider\'s immediate cancellation, and refunds all of it by itself', async () => {
      const { ada, subscription } = await subscribedAda()
      expect(await ada.query(fn<'query'>('backend:getWithdrawal'), {})).toMatchObject({ periods: [{ kind: 'plan', subscriptionId: String(subscription.id ?? subscription.subscription_id) }] })
      expect(await ada.action(fn<'action'>('backend:withdraw'), {})).toMatchObject({ withdrawnAt: expect.any(Number) })
      expect(api.calls.some(fixture.lifecycle.cancelNow)).toBe(true)
      // Withdrawn once: the period is closed.
      expect(await ada.query(fn<'query'>('backend:getWithdrawal'), {})).toEqual({ periods: [] })
      expect(refunds()).toHaveLength(1)
      expect(receipts()).toEqual([{ email: 'ada@example.com', kind: 'plan', item: expect.any(String), withdrawnAt: expect.any(Number), refund: { amount: 1200, currency: 'usd' } }])
      expect(await listed()).toMatchObject([{ refund: { amount: 1200, currency: 'usd', status: 'pending' } }])
      await deliver(refundOf('order_plan_1', 1200))
      expect(await listed()).toMatchObject([{ refund: { amount: 1200, status: 'sent' } }])
      expect(teamTold()).toEqual([])
    })

    test('takes a withdrawn plan\'s credits at once, leaves a pack\'s, and leaves the refund to the team for a buyer who used some and never agreed to pay for that', async () => {
      const { ada, subscription } = await subscribedAda()
      expect(await credits(ada)).toBe(400)
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_kept', { openedBy: ada.userId }))
      await spend(ada, 100)
      await ada.action(fn<'action'>('backend:withdraw'), {})
      expect(await credits(ada)).toBe(100)
      const id = String(subscription.id ?? subscription.subscription_id)
      // All of the $12 goes back.
      expect(refunds()).toEqual([])
      expect(receipts()).toMatchObject([{ kind: 'plan', refund: null }])
      expect(teamTold()).toEqual([{ email: 'billing@acme.com', item: expect.any(String), id, withdrawnAt: expect.any(Number), refund: { amount: 1200, currency: 'usd' }, reason: 'no_consent' }])
      expect(await listed()).toMatchObject([{ subscriptionId: id, refund: { amount: 1200, currency: 'usd', status: 'open' } }])
      // The end the provider reports after it takes nothing more.
      await deliver(events.ended(subscription))
      expect(await credits(ada)).toBe(100)
      await deliver(refundOf('order_plan_1', 1200))
      expect(await listed()).toMatchObject([{ refund: { amount: 1200, status: 'sent' } }])
    })

    test('confirms a plan bought with the consent to its buyer by email, once, and refunds the share they did not use when they withdraw', async () => {
      const ada = await freeAda()
      await ada.action(fn<'action'>('backend:createCheckout'), { plan: 'pro', origin: SITE, successUrl: `${SITE}/billing`, digitalConsent: true })
      // The provider got the proof with the sale, and brings it back on every order of the subscription.
      const proof = { ...consentMetadata(Date.now(), 'plan'), openedBy: ada.userId! }
      const asked = JSON.stringify(opened().at(-1)!.body)
      for (const key of Object.keys(proof)) expect(asked).toContain(key)
      expect(asked).toContain(PLAN_CONSENT.version)
      const carrying = (object: Record<string, unknown>): Record<string, unknown> => ({ ...object, metadata: { ...(object.metadata as Record<string, string> | undefined), ...proof } })
      const subscription = carrying(events.subscription(ada.workspaceId!))
      const id = String(subscription.id ?? subscription.subscription_id)
      api.subscriptions[id] = subscription
      await deliver(events.created(subscription))
      for (const event of fixture.checkoutPaid(subscription, 'order_plan_1')) await deliver({ ...event, object: carrying(event.object) })
      const confirmations = () => sentEmails.filter(email => email.name === 'purchaseConfirmation')
      expect(confirmations()).toEqual([{ name: 'purchaseConfirmation', data: { email: 'ada@example.com', item: expect.any(String), paidAt: expect.any(Number), plan: true, withdrawal: { until: expect.any(Number), url: expect.stringContaining(SITE) } } }])

      await spend(ada, 100)
      await ada.action(fn<'action'>('backend:withdraw'), {})
      // 300 of the 400 credits its $12 bought are left.
      const left = { amount: 900, currency: 'usd' }
      expect(refunds()).toHaveLength(partial ? 1 : 0)
      expect(receipts()).toMatchObject([{ kind: 'plan', refund: left }])
      expect(teamTold()).toEqual(partial ? [] : [{ email: 'billing@acme.com', item: expect.any(String), id, withdrawnAt: expect.any(Number), refund: left, reason: 'partial' }])
      const admin = await signUp({ email: `admin${crypto.randomUUID()}@example.com`, role: 'admin' })
      expect(await admin.query(fn<'query'>('backend:getAdminBilling'), {})).toMatchObject({
        withdrawals: [{ subscriptionId: id, refund: { ...left, status: partial ? 'pending' : 'open' } }],
        consents: [{ subscriptionId: id, startConsent: PLAN_CONSENT.version }],
      })
    })

    test('confirms no renewal of a plan bought with the consent: its buyer agreed to nothing new', async () => {
      const ada = await freeAda()
      const carrying = (object: Record<string, unknown>): Record<string, unknown> => ({ ...object, metadata: { ...(object.metadata as Record<string, string> | undefined), ...consentMetadata(Date.now(), 'plan'), openedBy: ada.userId! } })
      const subscription = carrying(events.subscription(ada.workspaceId!))
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
      await deliver(events.created(subscription))
      for (const event of fixture.checkoutPaid(subscription, 'order_plan_1')) await deliver({ ...event, object: carrying(event.object) })
      const sent = () => sentEmails.filter(email => email.name === 'purchaseConfirmation').length
      const before = sent()
      const renewed = events.renewed(subscription, Date.now() + 60 * 86_400_000)
      api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = renewed
      await deliver(events.updated(renewed))
      const renewal = events.charge(renewed, 'order_plan_2')
      await deliver({ ...renewal, object: carrying(renewal.object) })
      expect(sent()).toBe(before)
    })

    describe('the cancel page', () => {
      /** Someone nobody signed in cancels, and the outbox deals with it. */
      const declare = async (fields: Record<string, unknown> = {}) => {
        const answer = await t.action(fn<'action'>('backend:requestCancellation'), { kind: 'ordinary', name: 'Ada', email: ' Ada@example.com ', contract: 'Pro plan', ...fields })
        await t.action(internalFn('backend:runBillingEffects'), {})
        return answer
      }
      const confirmed = () => sentEmails.filter(email => email.name === 'cancellationReceipt').map(email => email.data)
      const left = () => sentEmails.filter(email => email.name === 'cancellationLeft').map(email => email.data)
      const requests = () => api.calls.filter(fixture.lifecycle.cancel)
      const cancellations = async () => {
        const admin = await signUp({ email: `admin${crypto.randomUUID()}@example.com`, role: 'admin' })
        return (await admin.query(fn<'query'>('backend:getAdminBilling'), {}) as { cancellations: Array<Record<string, unknown>> }).cancellations
      }

      test('takes only so many from one mailbox, whatever follows its +', async () => {
        let refused: Awaited<ReturnType<typeof refusal>> = null
        for (let call = 0; call < 20 && !refused; call++) refused = await refusal(declare({ email: `ada+${call}@example.com` }))
        expect(refused).toMatchObject({ code: 'rate_limited', data: { limit: 'cancellation' } })
        expect(await declare({ email: 'mo@example.com' })).toMatchObject({ receivedAt: expect.any(Number) })
      })

      test('ends the plan with its period for someone who is not signed in, and confirms it to the address on the account', async () => {
        const { ada, subscription } = await subscribedAda()
        const id = String(subscription.id ?? subscription.subscription_id)
        const { currentPeriodEnd } = (await current(ada))!
        expect(await declare()).toEqual({ receivedAt: expect.any(Number) })
        expect(requests()).toHaveLength(1)
        expect(confirmed()).toEqual([{
          email: 'ada@example.com', kind: 'ordinary', name: 'Ada', contract: 'Pro plan', receivedAt: expect.any(Number),
          plan: { name: expect.any(String), endsAt: currentPeriodEnd, manageUrl: `${SITE}/settings` },
        }])
        expect(left()).toEqual([])
        expect(await cancellations()).toMatchObject([{ email: 'ada@example.com', entityId: ada.workspaceId, subscriptionId: id, scheduled: true, endsAt: currentPeriodEnd, left: null }])
        // The workspace's trail says how the plan came to end, and names nobody: nobody signed in.
        const trail = (await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } })).page
        expect(trail.filter(entry => entry.type === 'billing.cancellation_received')).toMatchObject([{ targetId: id }])
        // The plan is still theirs until then, and its owner can undo it.
        expect(await current(ada)).toMatchObject({ status: 'active' })
      })

      test('asks the provider nothing for a plan already set to end, and confirms that one too', async () => {
        const { subscription } = await subscribedAda()
        await declare()
        // The provider answers it as it left it.
        fixture.hold(events.updated({ ...api.subscriptions[String(subscription.id ?? subscription.subscription_id)] }), api)
        const asked = requests().length
        await declare()
        expect(requests()).toHaveLength(asked)
        expect(confirmed()).toHaveLength(2)
        expect(confirmed()[1]).toMatchObject({ plan: { name: expect.any(String) } })
      })

      test('answers an address with no plan the same, tells its owner that a person looks into it, and leaves it to the team', async () => {
        await subscribedAda()
        expect(await declare({ email: 'nobody@example.com' })).toEqual({ receivedAt: expect.any(Number) })
        expect(requests()).toEqual([])
        expect(confirmed()).toMatchObject([{ email: 'nobody@example.com', plan: null }])
        expect(left()).toMatchObject([{ email: 'billing@acme.com', from: 'nobody@example.com', left: 'no_plan', plan: null }])
        expect(await cancellations()).toMatchObject([{ entityId: null, plan: null, scheduled: false, left: 'no_plan' }])
      })

      test('leaves an end past the paid period to the team, and one for cause once its plan is set to end', async () => {
        await subscribedAda()
        await declare({ endsOn: '2099-12-31' })
        expect(requests()).toEqual([])
        expect(confirmed()).toMatchObject([{ endsOn: '2099-12-31', plan: null }])
        await declare({ kind: 'cause', reason: 'Down for two weeks.' })
        expect(requests()).toHaveLength(1)
        expect(confirmed()[1]).toMatchObject({ kind: 'cause', reason: 'Down for two weeks.', plan: { name: expect.any(String) } })
        expect(left()).toMatchObject([{ left: 'later_end', plan: { scheduled: false } }, { left: 'cause', reason: 'Down for two weeks.', plan: { scheduled: true } }])
      })
    })

    describe('the withdrawal from a credit pack', () => {
      /** A pack of 100 credits at 500, bought beside the free plan's 30, with the consent `true` or `'content'` in its metadata, or none. */
      const boughtPack = async (consent?: true | 'content') => {
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_1', { ...(consent ? consentMetadata(Date.now(), consent === true ? 'credits' : consent) : {}), openedBy: ada.userId }))
        expect(await credits(ada)).toBe(130)
        const periods = async () => (await ada.query(fn<'query'>('backend:getWithdrawal'), {}) as { periods: Array<Record<string, unknown>> }).periods
        const withdraw = () => ada.action(fn<'action'>('backend:withdraw'), { orderId: 'pi_pack_1' })
        return { ada, periods, withdraw }
      }
      test('refunds the whole price while no credit is used, takes the credits at once and settles with the refund\'s delivery', async () => {
        const { ada, periods, withdraw } = await boughtPack(true)
        expect(await periods()).toMatchObject([{ kind: 'pack', orderId: 'pi_pack_1', pack: 'credits100', credits: { total: 100, unused: 100 }, refund: 500, currency: 'usd' }])
        await withdraw()
        expect(await credits(ada)).toBe(30)
        expect(refunds()).toHaveLength(1)
        expect(receipts()).toEqual([{ email: 'ada@example.com', kind: 'pack', item: '100 credits', withdrawnAt: expect.any(Number), refund: { amount: 500, currency: 'usd' } }])
        expect(await listed()).toMatchObject([{ orderId: 'pi_pack_1', subscriptionId: null, refund: { amount: 500, status: 'pending' } }])
        await deliver(events.refund('pi_pack_1', 'refund_1'))
        expect(await credits(ada)).toBe(30)
        expect(await listed()).toMatchObject([{ refund: { amount: 500, status: 'sent' } }])
        expect(teamTold()).toEqual([])
        // Withdrawn once.
        expect(await periods()).toEqual([])
        expect(await refusal(withdraw())).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
        expect(refunds()).toHaveLength(1)
      })

      test(partial ? 'refunds the share of the credits not used, the free ones spent first' : 'leaves the refund of a share to the administrator, where the provider makes none', async () => {
        const { ada, periods, withdraw } = await boughtPack(true)
        // 30 of the free plan's, then 25 of the pack's.
        await spend(ada, 55)
        expect(await periods()).toMatchObject([{ credits: { total: 100, unused: 75 }, refund: 375 }])
        const failed = () => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes('billing.withdrawal_refund_failed')).length
        const before = failed()
        await withdraw()
        expect(await credits(ada)).toBe(0)
        expect(refunds()).toHaveLength(partial ? 1 : 0)
        expect(failed()).toBe(partial ? before : before + 1)
        expect(teamTold()).toMatchObject(partial ? [] : [{ id: 'pi_pack_1', refund: { amount: 375, currency: 'usd' }, reason: 'partial' }])
        expect(await listed()).toMatchObject([{ refund: { amount: 375, status: partial ? 'pending' : 'open' } }])
        // The part's delivery, and credits bought since: no more of them leave.
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_2'))
        await deliver(refundOf('pi_pack_1', 375))
        expect(await credits(ada)).toBe(100)
        expect(await listed()).toMatchObject([{ refund: { amount: 375, status: 'sent' } }])
      })

      test('sends the team to the provider first when nobody knows whether the refund went out', async () => {
        const { withdraw } = await boughtPack(true)
        const said = () => vi.mocked(console.error).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.withdrawal_refund_failed')).at(-1)
        api.objects.refundAnswer = { lost: 'made' }
        await withdraw()
        delete api.objects.refundAnswer
        expect(said()).toMatch(/look at the order's refunds at \w+ first/)
        expect(teamTold()).toMatchObject([{ email: 'billing@acme.com', id: 'pi_pack_1', refund: { amount: 500 }, reason: 'unconfirmed' }])
        expect(await listed()).toMatchObject([{ refund: { amount: 500, status: 'pending' } }])
      })

      test('says to refund by hand when the provider refused', async () => {
        const { withdraw } = await boughtPack(true)
        api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
        await withdraw()
        delete api.objects.refundAnswer
        expect(vi.mocked(console.error).mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.withdrawal_refund_failed')).at(-1)).toMatch(/did not go out: refund 500 .+ by hand/)
        expect(teamTold()).toMatchObject([{ refund: { amount: 500 }, reason: 'declined' }])
        expect(await listed()).toMatchObject([{ refund: { amount: 500, status: 'open' } }])
      })

      if (fixture.name !== 'creem') {
        test('counts an earlier refund nobody heard of before it works out what is owed', async () => {
          const { ada, withdraw } = await boughtPack(true)
          const admin = await signUp({ email: 'first@example.com', role: 'admin' })
          api.objects.refundAnswer = { lost: 'made' }
          expect(await refusal(admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', amount: 100, reason: 'customer_request' }))).toMatchObject({ code: 'unavailable' })
          delete api.objects.refundAnswer
          expect(refunds()).toHaveLength(1)
          // The provider made it, and neither its answer nor its delivery came.
          for (const held of Object.values(api.objects).flatMap(object => [object, ...(Array.isArray(object.refunds) ? object.refunds as Array<Record<string, unknown>> : [])])) {
            if (/^(?:re|rfd)_1$/.test(String(held.id ?? held.refund_id))) Object.assign(held, { status: 'succeeded', amount: 100 })
          }
          await withdraw()
          expect(await credits(ada)).toBe(30)
          // A refund of its own for the rest: the earlier one is not taken for it.
          expect(refunds()).toHaveLength(2)
          expect(await listed()).toMatchObject([{ refund: { amount: 400, status: 'pending' } }])
        })
      }

      test('has nothing to withdraw from once every credit is used', async () => {
        const used = await boughtPack(true)
        await spend(used.ada, 130)
        expect(await used.periods()).toEqual([])
        expect(await refusal(used.withdraw())).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
        expect(refunds()).toEqual([])
      })

      test('has nothing to withdraw from with digital content, whose buyer gave the right up', async () => {
        const { ada, periods, withdraw } = await boughtPack('content')
        expect(await periods()).toEqual([])
        expect(await refusal(withdraw())).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
        expect(await credits(ada)).toBe(130)
      })

      test('leaves the amount to the administrator for a buyer who used some and never asked for them at once', async () => {
        const { ada, periods, withdraw } = await boughtPack()
        expect(await periods()).toMatchObject([{ credits: { unused: 100 }, refund: 500 }])
        await spend(ada, 130)
        expect(await periods()).toMatchObject([{ credits: { unused: 0 }, refund: null }])
        await withdraw()
        expect(refunds()).toEqual([])
        expect(receipts()).toMatchObject([{ kind: 'pack', refund: null }])
        expect(teamTold()).toMatchObject([{ refund: null, reason: 'no_consent' }])
        expect(await listed()).toMatchObject([{ refund: { amount: null, status: 'open' } }])
      })

      test('reaches no pack of another account, and names one purchase at a time', async () => {
        await boughtPack(true)
        const bob = await signUp({ email: 'bob@example.com' })
        expect(await refusal(bob.action(fn<'action'>('backend:withdraw'), { orderId: 'pi_pack_1' }))).toMatchObject({ code: 'invalid_input', data: { reason: 'withdrawal_closed' } })
        expect(await refusal(bob.action(fn<'action'>('backend:withdraw'), { orderId: 'pi_pack_1', subscriptionId: 'sub_1' }))).toMatchObject({ code: 'invalid_input', data: { field: 'orderId' } })
        expect(refunds()).toEqual([])
      })
    })

    describe('a pack that sells a feature or a plan for good', () => {
      /** The free plan's own product: every other plan reads by the provider's. */
      const FREE = 'local:plan:free'
      const billing = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getBilling'), {})) as Billing
      const buy = (caller: Caller, what: Record<string, unknown>) => refusal(caller.action(fn<'action'>('backend:createCheckout'), { ...what, origin: SITE, successUrl: `${SITE}/billing` }))
      const hasFeature = async (caller: Caller, feature: string) => ((await features(caller))?.benefits ?? []).some(({ metadata }) => metadata?.key === feature)
      /** Ada on the free plan, and the pack she paid for. */
      const bought = async (pack: SoldPack, orderId = 'pi_good') => {
        const ada = await freeAda()
        expect((await deliver(events.pack(ada.workspaceId!, orderId, { openedBy: ada.userId }, pack))).status).toBe(200)
        await runScheduledNow()
        return ada
      }
      /** A refund of `amount` of an order, as the provider says it. */
      const refundOf = (orderId: string, amount: number): FakeEvent => {
        const refund = events.refund(orderId, `refund_${orderId}`)
        return { ...refund, object: { ...refund.object, ...('refund_amount' in refund.object ? { refund_amount: amount } : { amount }) } }
      }
      const refunds = () => api.calls.filter(call => call.path === 'refunds' && call.method === 'POST')
      /** The credit cycle's run for the workspace, which the workpool and the scheduler make. */
      const cycle = (caller: Caller) => t.action(internalFn('backend:startFreePlan'), { entityId: caller.workspaceId! })

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.now() })
        onTestFinished(() => {
          vi.useRealTimers()
        })
      })

      test('sells a feature once: it is there from the payment on, needs no plan, and is refused a second time', async () => {
        const ada = await freeAda()
        expect(await hasFeature(ada, 'export_4k')).toBe(false)
        expect(await buy(ada, { pack: 'export4k' })).toBeNull()
        expect(fixture.checkoutOf(opened().at(-1)!)).toEqual({ productId: fixture.ids.export4k, entityId: ada.workspaceId })
        const paid = events.pack(ada.workspaceId!, 'pi_good', { openedBy: ada.userId }, 'export4k')
        await deliver(paid)
        await deliver(paid)
        expect(await hasFeature(ada, 'export_4k')).toBe(true)
        // No credits came with it, and the plan is what it was.
        expect(await credits(ada)).toBe(30)
        expect((await features(ada))?.plans).toEqual([FREE])
        expect(await billing(ada)).toMatchObject({
          plan: 'free',
          subscription: null,
          owned: [{ pack: 'export4k', name: '4K export', since: expect.any(Number) }],
          covered: { plans: [], packs: ['export4k'] },
        })
        expect(await buy(ada, { pack: 'export4k' })).toMatchObject({ code: 'forbidden', data: { reason: 'already_owned' } })
        expect(await buy(ada, { pack: 'credits100' })).toBeNull()
      })

      test('keeps the feature on every plan, and past the end of a paid one', async () => {
        const { ada, subscription } = await subscribedAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_good', {}, 'export4k'))
        expect([await hasFeature(ada, 'export_4k'), await hasFeature(ada, 'priority_queue')]).toEqual([true, true])
        await deliver(events.ended(subscription))
        await runScheduledNow()
        expect([await hasFeature(ada, 'export_4k'), await hasFeature(ada, 'priority_queue')]).toEqual([true, false])
      })

      test('ends with a refund of the whole price, not of a part, and can be bought again after', async () => {
        const ada = await bought('export4k')
        await deliver(refundOf('pi_good', 300))
        expect(await hasFeature(ada, 'export_4k')).toBe(true)
        await deliver({ ...refundOf('pi_good', 600), object: { ...refundOf('pi_good', 600).object, [fixture.name === 'dodo' ? 'refund_id' : 'id']: 'refund_rest' } })
        expect(await hasFeature(ada, 'export_4k')).toBe(false)
        expect(await billing(ada)).toMatchObject({ owned: [], covered: { packs: [] } })
        expect(await buy(ada, { pack: 'export4k' })).toBeNull()
      })

      test('is held back while its payment is disputed: won, it is theirs again, and lost, gone', async () => {
        const ada = await bought('export4k')
        await deliver(events.dispute('pi_good'))
        expect(await hasFeature(ada, 'export_4k')).toBe(false)
        if (!events.disputeClosed) return
        await deliver(events.disputeClosed('pi_good', 'won'))
        expect(await hasFeature(ada, 'export_4k')).toBe(true)
      })

      test('gives nothing for an order refunded before it lands', async () => {
        const ada = await freeAda()
        await deliver(refundOf('pi_good', PACK_PRICES.export4k))
        await deliver(events.pack(ada.workspaceId!, 'pi_good', {}, 'export4k'))
        expect(await hasFeature(ada, 'export_4k')).toBe(false)
      })

      test('sends the money of a second payment for the same thing back, and keeps the first', async () => {
        const ada = await bought('export4k')
        await deliver(events.pack(ada.workspaceId!, 'pi_again', { openedBy: ada.userId }, 'export4k'))
        expect(refunds().map(refundedOrder)).toEqual([expect.stringContaining('pi_again')])
        await deliver(refundOf('pi_again', PACK_PRICES.export4k))
        expect(await hasFeature(ada, 'export_4k')).toBe(true)
        expect((await billing(ada)).owned).toHaveLength(1)
        expect(refunds()).toHaveLength(1)
      })

      test('asks for the refund of a second payment again until the provider makes it', async () => {
        const ada = await bought('export4k')
        api.objects.refundAnswer = { status: 'failed' }
        await deliver(events.pack(ada.workspaceId!, 'pi_again', { openedBy: ada.userId }, 'export4k'))
        expect(refunds()).toHaveLength(1)
        delete api.objects.refundAnswer
        await retry()
        expect(refunds().map(refundedOrder)).toEqual([expect.stringContaining('pi_again'), expect.stringContaining('pi_again')])
        await deliver(refundOf('pi_again', PACK_PRICES.export4k))
        await retry()
        expect([refunds().length, (await billing(ada)).owned.length]).toEqual([2, 1])
      })

      test('sells a plan for good: its features, limits and a month of credits at a time, with no subscription', async () => {
        const ada = await bought('lifetime')
        expect(await credits(ada)).toBe(400)
        expect(await features(ada)).toMatchObject({ plans: [fixture.ids.pro], quotas: { projects: { limit: 10 } } })
        expect(await hasFeature(ada, 'priority_queue')).toBe(true)
        // Pro gives all that Basic does, so neither has anything to sell them.
        expect(await billing(ada)).toMatchObject({ plan: 'pro', subscription: { owned: { pack: 'lifetime' }, amount: 0, currentPeriodEnd: null }, owned: [{ pack: 'lifetime', plan: 'pro' }], covered: { plans: ['pro', 'basic'], packs: ['lifetime'] } })
        expect(await buy(ada, { plan: 'pro' })).toMatchObject({ code: 'forbidden', data: { reason: 'already_owned' } })
        expect(await buy(ada, { plan: 'basic', interval: 'year' })).toMatchObject({ data: { reason: 'already_owned' } })
        // The next months: what is left of one doesn't roll over, and none is granted twice.
        for (let month = 0; month < 3; month++) {
          await spend(ada, 5)
          await cycle(ada)
          expect(await credits(ada)).toBe(395)
          vi.setSystemTime(Date.now() + 32 * 24 * 3600_000)
          await cycle(ada)
          await cycle(ada)
          expect(await credits(ada)).toBe(400)
        }
      })

      test('takes the plan and what is left of its month back with the money, and returns to the free plan', async () => {
        const ada = await bought('lifetime')
        await spend(ada, 10)
        await deliver(refundOf('pi_good', PACK_PRICES.lifetime))
        await runScheduledNow()
        expect(await features(ada)).toMatchObject({ plans: [FREE] })
        expect(await hasFeature(ada, 'priority_queue')).toBe(false)
        expect(await billing(ada)).toMatchObject({ plan: 'free', owned: [], covered: { plans: [], packs: [] } })
        // The free month was granted already, before the purchase: the next one is.
        expect(await credits(ada)).toBe(0)
        vi.setSystemTime(Date.now() + 32 * 24 * 3600_000)
        await cycle(ada)
        expect(await credits(ada)).toBe(30)
      })

      test('ends the subscription it replaces with the period paid for, and grants no second month beside it', async () => {
        const { ada, subscription } = await subscribedAda()
        expect(api.calls.some(fixture.lifecycle.cancel)).toBe(false)
        await deliver(events.pack(ada.workspaceId!, 'pi_good', { openedBy: ada.userId }, 'lifetime'))
        await runScheduledNow()
        expect(api.calls.filter(fixture.lifecycle.cancel)).toHaveLength(1)
        expect(api.calls.some(fixture.lifecycle.cancelNow)).toBe(false)
        expect(await credits(ada)).toBe(400)
        // The subscription's end changes nothing: the plan stays, and so do a month's credits.
        await deliver(events.ended(subscription))
        await cycle(ada)
        expect(await features(ada)).toMatchObject({ plans: [fixture.ids.pro] })
        expect(await credits(ada)).toBe(400)
        expect(await billing(ada)).toMatchObject({ plan: 'pro', subscription: { owned: { pack: 'lifetime' } } })
      })

      test('ends a gifted month of the plan as kept, and grants the month once', async () => {
        const ada = await freeAda()
        expect(await t.mutation(components.backend.gifts.startRewardPass, { rewardId: 'reward_1', userId: ada.userId, entityId: ada.workspaceId!, plan: 'pro', months: 1, productId: fixture.ids.pro, endsAt: Date.now() + 30 * 24 * 3600_000 })).toBe(true)
        await cycle(ada)
        expect(await billing(ada)).toMatchObject({ plan: 'pro', pass: { plan: 'pro' } })
        await deliver(events.pack(ada.workspaceId!, 'pi_good', { openedBy: ada.userId }, 'lifetime'))
        await runScheduledNow()
        expect(await t.query(components.backend.gifts.activePass, { entityId: ada.workspaceId! })).toBeNull()
        expect(await billing(ada)).toMatchObject({ plan: 'pro', subscription: { owned: { pack: 'lifetime' } } })
        expect(await credits(ada)).toBe(400)
      })

      test('opens no checkout with a box that would end or cut a right it leaves whole', async () => {
        const ada = await freeAda()
        for (const [pack, digitalConsent] of [['export4k', true], ['lifetime', true], ['lifetime', 'content']] as const) expect(await buy(ada, { pack, digitalConsent })).toMatchObject({ code: 'invalid_input', data: { field: 'digitalConsent' } })
        expect(await buy(ada, { pack: 'export4k', digitalConsent: 'content' })).toBeNull()
      })

      test('is withdrawn from for its whole price inside 14 days, and ends at once', async () => {
        const ada = await bought('lifetime')
        await spend(ada, 10)
        const periods = async () => (await ada.query(fn<'query'>('backend:getWithdrawal'), {}) as { periods: Array<Record<string, unknown>> }).periods
        expect(await periods()).toMatchObject([{ kind: 'pack', orderId: 'pi_good', pack: 'lifetime', name: 'Pro for good', lifetime: true, refund: PACK_PRICES.lifetime, currency: 'usd' }])
        await ada.action(fn<'action'>('backend:withdraw'), { orderId: 'pi_good' })
        await runScheduledNow()
        expect(refunds().map(refundedOrder)).toEqual([expect.stringContaining('pi_good')])
        expect(sentEmails.filter(email => email.name === 'withdrawalReceipt').map(email => email.data)).toMatchObject([{ kind: 'lifetime', item: 'Pro for good', refund: { amount: PACK_PRICES.lifetime, currency: 'usd' } }])
        expect(await features(ada)).toMatchObject({ plans: [FREE] })
        expect(await credits(ada)).toBe(0)
        expect(await periods()).toEqual([])
        // Whatever becomes of the refund, it is theirs no more.
        await deliver(refundOf('pi_good', PACK_PRICES.lifetime))
        expect((await billing(ada)).owned).toEqual([])
      })

      test('has no withdrawal from a feature whose buyer gave the right up as digital content', async () => {
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_good', { ...consentMetadata(Date.now(), 'content'), openedBy: ada.userId }, 'export4k'))
        expect(await ada.query(fn<'query'>('backend:getWithdrawal'), {})).toEqual({ periods: [] })
        expect(await hasFeature(ada, 'export_4k')).toBe(true)
      })

      test.runIf(fixture.name !== 'creem')('is given as a gift: the recipient owns it, its giver does not', async () => {
        vi.stubEnv('EMAIL_API_KEY', 're_test_key')
        onTestFinished(() => {
          vi.stubEnv('EMAIL_API_KEY', '')
        })
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_first'))
        await ada.action(fn<'action'>('backend:createGiftCheckout'), { pack: 'lifetime', recipientEmail: 'delivered+gift@resend.dev', origin: SITE, successUrl: `${SITE}/gifts` })
        const giftId = String((opened().at(-1)!.body.metadata as Record<string, string>).giftId)
        await deliver(events.pack(ada.workspaceId!, 'pi_gift', { giftId }, 'lifetime'))
        expect((await billing(ada)).owned).toEqual([])
        const recipient = await signUp({ email: 'delivered+gift@resend.dev' })
        expect(await recipient.query(fn<'query'>('backend:listGifts'), { direction: 'received' })).toMatchObject([{ id: giftId, pack: 'lifetime', lifetime: true, status: 'paid' }])
        await recipient.action(fn<'action'>('backend:claimGift'), { giftId })
        await recipient.action(fn<'action'>('backend:claimGift'), { giftId })
        await runScheduledNow()
        expect(await billing(recipient)).toMatchObject({ plan: 'pro', owned: [{ pack: 'lifetime', plan: 'pro' }] })
        expect(await credits(recipient)).toBe(400)
        expect((await billing(ada)).owned).toEqual([])
      })

      test('stays with its owner through a resync, which reads it from the records', async () => {
        const ada = await bought('lifetime')
        await t.action(internalFn('backend:resyncBilling'), { entityId: ada.workspaceId! }).catch(() => {})
        await runScheduledNow()
        expect(await billing(ada)).toMatchObject({ plan: 'pro', owned: [{ pack: 'lifetime' }] })
        expect(await credits(ada)).toBe(400)
      })
    })

    // Any member may sync; a manager's way out must never wait on a bucket they drained.
    test('lets the owner cancel and withdraw however often a member syncs: a member drains only their own billingSync', async () => {
      const { ada } = await subscribedAda()
      const member = await signUp({ email: 'mo@example.com', workspace: ada.workspaceId!, workspaceRole: 'member' })
      let refused: Awaited<ReturnType<typeof refusal>> = null
      for (let call = 0; call < 20 && !refused; call++) refused = await refusal(member.action(fn<'action'>('backend:syncEntitlements'), {}))
      expect(refused).toMatchObject({ code: 'rate_limited', data: { limit: 'billingSync' } })
      expect(await refusal(ada.action(fn<'action'>('backend:cancelSubscription'), { offer: false }))).toBeNull()
      expect(await ada.action(fn<'action'>('backend:withdraw'), {})).toMatchObject({ withdrawnAt: expect.any(Number) })
    })

    test('ends what is left of a plan\'s credits with its subscription, keeps a pack\'s, and grants the free plan\'s next month', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const { ada, subscription } = await subscribedAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_kept'))
        expect(await credits(ada)).toBe(500)
        // Spent from the plan's month first.
        await spend(ada, 3)
        expect(await credits(ada)).toBe(497)
        // Ended in the month the free plan's credits already came: the plan's 397 go, the pack's 100 stay.
        await deliver(events.ended(subscription))
        await runScheduledNow()
        expect(await credits(ada)).toBe(100)
        // Its redelivery takes nothing more.
        await deliver(events.ended(subscription))
        expect(await credits(ada)).toBe(100)
        vi.setSystemTime(Date.UTC(2027, 1, 1, 0, 1))
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(130)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('keeps the paid period\'s plan credits when its renewal fails, and replaces them with the next period\'s once a charge recovers it', async () => {
      const { ada, subscription } = await subscribedAda()
      await spend(ada, 3)
      expect(await credits(ada)).toBe(397)
      // A failed renewal grants nothing: what was granted stays until the recovery's order replaces it, or the plan ends.
      expect((await deliver(events.updated({ ...subscription, status: 'past_due' }))).status).toBe(200)
      expect(await credits(ada)).toBe(397)
      expect((await deliver(events.charge(subscription, 'order_plan_2'))).status).toBe(200)
      expect((await deliver(events.updated(subscription))).status).toBe(200)
      expect(await credits(ada)).toBe(400)
    })

    test('grants a renewed month once its charge is paid, though the provider starts the period first and the charge fails', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const id = (subscription: Record<string, unknown>) => String(subscription.id ?? subscription.subscription_id)
        const subscription = events.renewed(events.subscription(ada.workspaceId!), Date.UTC(2027, 1, 10, 12))
        api.subscriptions[id(subscription)] = subscription
        await deliver(events.created(subscription))
        await deliver(events.charge(subscription, 'order_plan_1'))
        await spend(ada, 3)
        vi.setSystemTime(Date.UTC(2027, 1, 10, 12, 1))
        const renewed = events.renewed(subscription, Date.UTC(2027, 2, 10, 12))
        for (const state of [renewed, { ...renewed, status: 'past_due' }, renewed]) {
          api.subscriptions[id(subscription)] = state
          expect((await deliver(events.updated(state))).status).toBe(200)
          await runScheduledNow()
          expect(await credits(ada)).toBe(397)
        }
        expect((await deliver(events.charge(renewed, 'order_plan_2'))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('keeps a past-due yearly plan\'s month and grants it no next one until it is paid again', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const subscription = events.yearly(ada.workspaceId!)
        api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
        expect((await deliver(events.created(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        await spend(ada, 3)
        // A failed renewal grants nothing and takes nothing: January's month stays.
        expect((await deliver(events.updated({ ...subscription, status: 'past_due' }))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(397)
        // The year's second month, from 10 February, is not granted while it is past due.
        vi.setSystemTime(Date.UTC(2027, 1, 10, 12, 1))
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(397)
        // Paid again: the month's credits land.
        expect((await deliver(events.updated(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test.runIf(fixture.name === 'stripe')('ends a yearly plan\'s credits with its features once Stripe leaves it unpaid, and grants its months again when it is paid', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const subscription = events.yearly(ada.workspaceId!)
        expect((await deliver(events.created(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        // The retries are over: Stripe keeps the subscription, unpaid. January's free month was granted already, so nothing takes the plan's place yet.
        expect((await deliver(events.updated({ ...subscription, status: 'unpaid' }))).status).toBe(200)
        vi.setSystemTime(Date.UTC(2027, 0, 10, 12, 1))
        await t.finishInProgressScheduledFunctions()
        const cycle = () => t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        await cycle()
        expect((await features(ada))?.plans).toEqual(['local:plan:free'])
        expect(await credits(ada)).toBe(0)
        // Each month it stays unpaid grants the free plan's credits, never the plan's.
        vi.setSystemTime(Date.UTC(2027, 1, 10, 12, 1))
        await cycle()
        expect(await credits(ada)).toBe(30)
        expect((await deliver(events.updated(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('grants a yearly plan started on the 31st its twelve months, each once by its own start, never by the calendar\'s', async () => {
      const start = Date.UTC(2027, 0, 31, 12)
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: start })
      try {
        const ada = await freeAda()
        const subscription = events.yearly(ada.workspaceId!)
        api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
        expect((await deliver(events.created(subscription))).status).toBe(200)
        await runScheduledNow()
        const cycle = () => t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        for (let month = 1; month <= 12; month++) {
          await spend(ada, 3)
          // The 1st of a calendar month falls inside the period's month that began on the last day of the one before: nothing new.
          vi.setSystemTime(Date.UTC(2027, month, 1, 0, 30))
          await cycle()
          await cycle()
          expect(await credits(ada)).toBe(397)
          if (month === 12) break
          // The period's next month starts on the month's last day (28 February, 31 March, 30 April...), an hour later than the period did.
          vi.setSystemTime(Date.UTC(2027, month + 1, 0, 13))
          await cycle()
          await cycle()
          expect(await credits(ada)).toBe(400)
        }
        // Twelve months granted; the year's end grants none until its renewal lands.
        vi.setSystemTime(Date.UTC(2028, 0, 31, 13))
        await cycle()
        expect(await credits(ada)).toBe(397)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('adds the difference for the rest of the month on a yearly plan change that keeps the period, once, and a dispute of its charge takes back that alone', async () => {
      const start = Date.UTC(2027, 0, 10, 12)
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: start })
      try {
        const ada = await freeAda()
        const basic = events.renewed(events.yearly(ada.workspaceId!, 'basic'), Date.UTC(2028, 0, 10, 12))
        const id = String(basic.id ?? basic.subscription_id)
        const deliverAs = async (subscription: Record<string, unknown>) => {
          api.subscriptions[id] = subscription
          expect((await deliver(events.updated(subscription))).status).toBe(200)
          await runScheduledNow()
        }
        api.subscriptions[id] = basic
        expect((await deliver(events.created(basic))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(100)
        await deliver(events.charge(basic, 'order_year_1'))
        await spend(ada, 3)
        // Basic → Pro halfway through the month (31 days): what is left stays, and 300 for the half that is left lands on top.
        const pro = onPlan(basic, 'pro')
        vi.setSystemTime(start + 15.5 * 86_400_000)
        await deliverAs(pro)
        expect(await credits(ada)).toBe(97 + 150)
        await deliver(events.charge(pro, 'order_change'))
        await spend(ada, 3)
        // Back to Basic and up again in the same month: nothing is taken, and flipping plans adds nothing.
        for (const plan of ['basic', 'pro', 'pro'] as const) {
          // Stripe's period is on the item: the one it was sold with.
          await deliverAs({ ...onPlan(basic, plan), ...('items' in basic ? { items: (plan === 'pro' ? pro : basic).items } : {}) })
          expect(await credits(ada)).toBe(244)
        }
        await deliver(events.dispute('order_change'))
        expect(await credits(ada)).toBe(94)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('leaves the month as it is on a change down from Pro that keeps the period, and the next month is Basic\'s', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
      try {
        const ada = await freeAda()
        const pro = events.renewed(events.yearly(ada.workspaceId!, 'pro'), Date.UTC(2028, 0, 10, 12))
        const id = String(pro.id ?? pro.subscription_id)
        api.subscriptions[id] = pro
        expect((await deliver(events.created(pro))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        await spend(ada, 3)
        const basic = onPlan(pro, 'basic')
        api.subscriptions[id] = basic
        expect((await deliver(events.updated(basic))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(397)
        vi.setSystemTime(Date.UTC(2027, 1, 10, 13))
        await t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
        expect(await credits(ada)).toBe(100)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test('ends a yearly plan\'s month with its subscription, though no order of it landed', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      try {
        const ada = await freeAda()
        const subscription = events.yearly(ada.workspaceId!)
        api.subscriptions[String(subscription.id ?? subscription.subscription_id)] = subscription
        expect((await deliver(events.created(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(400)
        // Ended before its charge: the month granted for it goes with it.
        expect((await deliver(events.ended(subscription))).status).toBe(200)
        await runScheduledNow()
        expect(await credits(ada)).toBe(0)
      }
      finally {
        vi.useRealTimers()
      }
    })

    test(fixture.invoices ? 'serves an order\'s invoice to its owner alone' : 'refuses an invoice the provider has no API for', async () => {
      const { ada } = await subscribedAda()
      const invoice = refusal(ada.action(fn<'action'>('backend:getInvoiceUrl'), { orderId: 'order_plan_1' }))
      if (fixture.invoices) {
        expect(await invoice).toBeNull()
        const bob = await signUp({ email: 'bob@example.com' })
        expect(await refusal(bob.action(fn<'action'>('backend:getInvoiceUrl'), { orderId: 'order_plan_1' }))).toMatchObject({ code: 'forbidden' })
      }
      else {
        expect(await invoice).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
      }
    })

    test('says the provider turned a refund down, and why in the log, rather than to try again', async () => {
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
      const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
      api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
      expect(await refusal(admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', reason: 'customer_request' }))).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: fixture.name === 'polar' ? 'refund_refused' : 'refund_balance_low' } })
      expect(await credits(ada)).toBe(130)
    })

    if (fixture.name === 'dodo') {
      test('keeps an order\'s invoice PDF once, serves it from storage after, refuses a body that is no PDF, and deletes it with the account\'s billing', async () => {
        const { ada } = await subscribedAda()
        const read = () => ada.action(fn<'action'>('backend:getInvoiceUrl'), { orderId: 'order_plan_1' }) as Promise<{ url: string } | null>
        const files = () => t.run(async ctx => (await ctx.db.system.query('_storage').collect()).length)
        const asked = () => api.calls.filter(call => call.path.startsWith('invoices/payments/')).length
        // Not a PDF, by its type or by its bytes: refused, and nothing kept.
        api.objects.invoice = { type: 'text/html', body: '<html>' }
        expect(await refusal(read())).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
        api.objects.invoice = { body: 'not a pdf' }
        expect(await refusal(read())).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
        expect(await files()).toBe(0)
        delete api.objects.invoice
        const first = await read()
        expect(first?.url).toEqual(expect.any(String))
        const before = asked()
        expect((await read())?.url).toBe(first?.url)
        expect(asked()).toBe(before)
        expect(await files()).toBe(1)
        await t.run(async ctx => built.billing!.forgetEntity(ctx as never, ada.workspaceId!))
        expect(await files()).toBe(0)
      })

      test('says a refund the provider declines was declined, asks again under a new key, and gives a pack\'s credits back when its refund fails after it went through', async () => {
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
        expect(await credits(ada)).toBe(130)
        const orders = async () => (await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ id: string, status: string, refundedAmount: number }> }).items
        const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
        const refundOrder = () => admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', reason: 'customer_request' })
        api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
        expect(await refusal(refundOrder())).toMatchObject({ code: 'unavailable', data: { service: 'billing', reason: 'refund_balance_low' } })
        expect((await t.query(components.backend.records.effectRecords, { provider: fixture.name, refundId: 'refund:pi_pack_1:500:0:0' })).refund).toBeNull()
        // Once the balance is topped up, the retry is a new request; a second click before its delivery is refused.
        delete api.objects.refundAnswer
        await refundOrder()
        expect(await refusal(refundOrder())).toMatchObject({ code: 'not_ready', data: { reason: 'refund_pending' } })
        expect(api.calls.filter(call => call.path === 'refunds').map(call => call.key)).toEqual(['refund:pi_pack_1:500:0:0', 'refund:pi_pack_1:500:0:1'])
        const refund = events.refund('pi_pack_1', 'refund_bank')
        await deliver(refund)
        expect(await credits(ada)).toBe(30)
        expect(await orders()).toMatchObject([{ id: 'pi_pack_1', status: 'refunded', refundedAmount: 500 }])
        // The customer's bank returned it: the credits come back, and the order counts paid again.
        const failures = () => vi.mocked(console.error).mock.calls.filter(call => String(call[0]).includes('billing.refund_failed'))
        const failed = failures().length
        await deliver({ type: 'refund.failed', object: { ...refund.object, status: 'failed' } })
        expect(await credits(ada)).toBe(130)
        expect(await orders()).toMatchObject([{ id: 'pi_pack_1', status: 'paid', refundedAmount: 0 }])
        expect(failures()).toHaveLength(failed + 1)
        // The log says how many, for whoever takes them back after a refund made another way.
        expect(String(failures().at(-1))).toContain('Credits given back: 100.')
        // Its succeeded delivery coming late counts the refund no more.
        await deliver(refund, undefined, true)
        expect(await credits(ada)).toBe(130)
      })
    }

    test(BILLING_CAPABILITIES[fixture.name].erasure ? 'deletes the entity\'s customer at the provider with the account\'s erasure' : 'cancels the entity\'s subscriptions at once with the account\'s erasure, and keeps its customer at the provider, which cannot delete one; a cancellation that fails stops the erasure before anything is forgotten', async () => {
      const { ada } = await subscribedAda()
      const customerOf = () => t.run(ctx => ctx.runQuery(components.backend.records.customerOf, { entityId: ada.workspaceId!, provider: fixture.name }))
      const customerId = await customerOf()
      expect(customerId).toEqual(expect.any(String))
      // As the erasure's action runs it: the provider is called from outside any transaction.
      const actionCtx = { runQuery: (ref: FunctionReference<'query'>, args: Record<string, unknown>) => t.query(ref, args), runMutation: (ref: FunctionReference<'mutation'>, args: Record<string, unknown>) => t.mutation(ref, args), runAction: (ref: FunctionReference<'action'>, args: Record<string, unknown>) => t.action(ref, args) }
      const forget = () => built.billing!.forgetAccount(actionCtx as never, { userId: ada.userId, deleted: [ada.workspaceId!], left: [] })
      const kept = () => vi.mocked(console.info).mock.calls.filter(call => String(call[0]).includes('billing.customer_kept')).map(call => String(call[0]))
      const before = api.calls.length
      if (BILLING_CAPABILITIES[fixture.name].erasure) {
        await forget()
        expect(api.calls.slice(before).map(call => `${call.method} ${call.path}`)).toEqual([`DELETE customers/${customerId}`])
        expect(kept()).toEqual([])
      }
      else {
        api.subscriptions.sub_unpaid = unpaidSubscription(ada)
        await forget()
        const cancelled = api.calls.slice(before).filter(fixture.lifecycle.cancelNow)
        // A3b2b review: an `incomplete` one was skipped, though it can still settle with no buyer step and bill an erased person.
        expect(cancelled.filter(call => call.path.includes('sub_unpaid'))).toHaveLength(1)
        expect(cancelled).toHaveLength(2)
        // The log says where the customer stays and why, and names no one.
        expect(kept()).toEqual([expect.stringContaining(`left its customer there: ${fixture.name} has no API to delete a customer`)])
        expect(kept()[0]).not.toContain('never charged')
        expect(kept().join()).not.toContain(String(customerId))
      }
      expect(await customerOf()).toBeNull()
    })

    // A3c1 review: an entity whose Polar customer no record links, and the erasure left that customer at Polar.
    test.runIf(fixture.name === 'polar')('deletes by the entity\'s id a customer no record links, anonymized, before forgetting the entity; one Polar does not know is already gone', async () => {
      const ada = await freeAda()
      const entityId = ada.workspaceId!
      expect(await t.run(ctx => ctx.runQuery(components.backend.records.customerOf, { entityId, provider: fixture.name }))).toBeNull()
      const actionCtx = { runQuery: (ref: FunctionReference<'query'>, args: Record<string, unknown>) => t.query(ref, args), runMutation: (ref: FunctionReference<'mutation'>, args: Record<string, unknown>) => t.mutation(ref, args), runAction: (ref: FunctionReference<'action'>, args: Record<string, unknown>) => t.action(ref, args) }
      const forget = () => built.billing!.forgetAccount(actionCtx as never, { userId: ada.userId, deleted: [entityId], left: [] })
      const erased = (from: number) => api.calls.slice(from).filter(call => call.method === 'DELETE').map(call => `${call.method} ${call.path}?${call.query}`)
      api.objects[`external:${entityId}`] = { id: 'cus_unlinked' }
      let before = api.calls.length
      await forget()
      expect(erased(before)).toEqual([`DELETE customers/external/${entityId}?anonymize=true`])
      // Gone already: Polar answers 404, and the erasure goes on.
      api.objects = Object.fromEntries(Object.entries(api.objects).filter(([key]) => key !== `external:${entityId}`))
      before = api.calls.length
      await expect(forget()).resolves.toBeUndefined()
      expect(erased(before)).toEqual([`DELETE customers/external/${entityId}?anonymize=true`])
    })

    test.runIf(!BILLING_CAPABILITIES[fixture.name].erasure)('leaves a subscription that never charged when the provider refuses to cancel it, logged by count and reason; a refused cancellation of one that has charged stops the erasure before anything is forgotten', async () => {
      const { ada } = await subscribedAda()
      const customerOf = () => t.run(ctx => ctx.runQuery(components.backend.records.customerOf, { entityId: ada.workspaceId!, provider: fixture.name }))
      const customerId = await customerOf()
      const actionCtx = { runQuery: (ref: FunctionReference<'query'>, args: Record<string, unknown>) => t.query(ref, args), runMutation: (ref: FunctionReference<'mutation'>, args: Record<string, unknown>) => t.mutation(ref, args), runAction: (ref: FunctionReference<'action'>, args: Record<string, unknown>) => t.action(ref, args) }
      const forget = () => built.billing!.forgetAccount(actionCtx as never, { userId: ada.userId, deleted: [ada.workspaceId!], left: [] })
      const kept = () => vi.mocked(console.info).mock.calls.filter(call => String(call[0]).includes('billing.customer_kept')).map(call => String(call[0]))
      api.subscriptions.sub_unpaid = unpaidSubscription(ada)
      const answer = globalThis.fetch
      const refusing = (refused: (url: string) => boolean) => vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => (init.method ?? 'GET') !== 'GET' && refused(String(input)) ? new Response('{}', { status: 400 }) : answer(input, init))
      try {
        // A3b2a review: the erasure forgot the person and left the provider billing them.
        refusing(url => !url.includes('sub_unpaid'))
        await expect(forget()).rejects.toThrow()
        expect(await customerOf()).toBe(customerId)
        // A3b2b review: a refusal of one that never charged is all that may leave a subscription behind.
        refusing(url => url.includes('sub_unpaid'))
        await forget()
      }
      finally {
        vi.stubGlobal('fetch', answer)
      }
      expect(kept()).toEqual([expect.stringContaining(`It left 1 subscription(s) there that never charged and whose cancellation ${fixture.name} refused (HTTP 400).`)])
      expect(kept().join()).not.toContain('sub_unpaid')
      expect(await customerOf()).toBeNull()
    })

    test('forgets the entity\'s spends with its billing, so its usage history reads empty after', async () => {
      const ada = await freeAda()
      await spend(ada, 2)
      const history = async () => (await ada.action(fn<'action'>('backend:listUsageEvents'), {}) as { items: unknown[] }).items
      expect(await history()).toHaveLength(2)
      await t.run(async ctx => built.billing!.forgetEntity(ctx as never, ada.workspaceId!))
      expect(await history()).toEqual([])
    })

    test(fixture.refunds ? 'refunds an order from the admin tier through the provider' : 'refuses an admin\'s refund the provider has no API for', async () => {
      await subscribedAda()
      const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
      const refund = refusal(admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'order_plan_1', reason: 'customer_request' }))
      if (fixture.refunds) {
        expect(await refund).toBeNull()
        expect(api.calls.find(call => call.path === 'refunds')?.body).toMatchObject(fixture.refunds)
      }
      else {
        expect(await refund).toMatchObject({ code: 'unavailable', data: { reason: 'provider_unsupported' } })
      }
    })

    test('names the administrator who asked for a refund on its delivery\'s entry of the trail, and nobody for one made at the provider', async () => {
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_2'))
      const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
      await admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', reason: 'customer_request' })
      await deliver(events.refund('pi_pack_1', 'refund_1'))
      await deliver(events.refund('pi_pack_2', 'refund_2'))
      const { page } = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } })
      const actors = Object.fromEntries(page.filter(entry => entry.type === 'billing.order_refunded').map(entry => [entry.targetId, entry.actor]))
      expect(actors).toMatchObject({ pi_pack_1: { id: admin.userId }, pi_pack_2: { kind: 'app', id: null } })
      // The delivery took over the row the request left: one refund each, on every provider.
      for (const [orderId, refundId, requestedBy] of [['pi_pack_1', 'refund_1', admin.userId], ['pi_pack_2', 'refund_2', undefined]] as const) {
        const { refund } = await t.query(components.backend.records.effectRecords, { provider: fixture.name, orderId, refundId })
        expect(refund).toMatchObject({ status: 'succeeded', counted: 500 })
        expect(refund?.requestedBy).toBe(requestedBy)
      }
      expect((await t.query(components.backend.records.effectRecords, { provider: fixture.name, refundId: 'refund:pi_pack_1:500:0:0' })).refund).toBeNull()
    })

    // An order stored in its product's currency, whose refund comes in the buyer's: the two amounts are no match.
    test.runIf(fixture.name === 'creem')('gives the refund of an order stored in another currency to the administrator who asked for it', async () => {
      const ada = await freeAda()
      await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
      const admin = await signUp({ email: 'admin@example.com', role: 'admin' })
      await admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', reason: 'customer_request' })
      Object.assign(api.objects.pi_pack_1!, { amount: 425, amount_paid: 425, currency: 'GBP' })
      const refund = events.refund('pi_pack_1', 'refund_1')
      await deliver({ ...refund, object: { ...refund.object, refund_amount: 425, refund_currency: 'GBP' } })
      const row = async (refundId: string) => (await t.query(components.backend.records.effectRecords, { provider: fixture.name, refundId })).refund
      expect(await row('refund_1')).toMatchObject({ status: 'succeeded', amount: 425, currency: 'gbp', requestedBy: admin.userId })
      expect(await row('refund:pi_pack_1:500:0:0')).toBeNull()
      expect(await credits(ada)).toBe(30)
    })

    describe('the credits an order\'s refunds take back', () => {
      /** `orderId`'s refund of `amount`, tax included, in the minor unit. */
      const part = (orderId: string, refundId: string, amount: number): FakeEvent => {
        const event = events.refund(orderId, refundId)
        return { ...event, object: { ...event.object, ...('refund_amount' in event.object ? { refund_amount: amount } : { amount }) } }
      }
      /** The free plan's 30 and a pack of 100, paid 500. */
      const packAda = async () => {
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
        expect(await credits(ada)).toBe(130)
        return ada
      }
      /** What the activity trail, and the notice it sends, say of the disputes, oldest first. */
      const disputesTold = async (caller: Caller) => {
        const { page } = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: caller.workspaceId!, viewerId: caller.userId }, paginationOpts: { numItems: 100, cursor: null } })
        return page.filter(entry => entry.type.includes('dispute')).map(entry => [entry.type, entry.targetId]).reverse()
      }
      const orderOf = async (caller: Caller) => ((await caller.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ status: string, amount: number, refundedAmount: number }> }).items)[0]

      test('follow the share refunded, whichever part comes first and however often', async () => {
        const ada = await packAda()
        const first = part('pi_pack_1', 'refund_1', 200)
        await deliver(first, 'evt_part_1')
        expect(await credits(ada)).toBe(90)
        expect(await orderOf(ada)).toMatchObject({ status: 'partially_refunded', refundedAmount: 200 })
        // Under its own id again, then under a new one.
        await deliver(first, 'evt_part_1')
        await deliver(first)
        expect(await credits(ada)).toBe(90)
        const rest = part('pi_pack_1', 'refund_2', 300)
        await deliver(rest)
        expect(await credits(ada)).toBe(30)
        expect(await orderOf(ada)).toMatchObject({ status: 'refunded', refundedAmount: 500 })
        await deliver(first)
        await deliver(rest)
        expect(await credits(ada)).toBe(30)
        // The trail, and the notice it sends, name each part's own amount, once.
        const { page } = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: ada.workspaceId!, viewerId: ada.userId }, paginationOpts: { numItems: 100, cursor: null } })
        const amounts = page.filter(entry => entry.type === 'billing.order_refunded').map(entry => (entry.data as { amount: number }).amount)
        expect(amounts.sort((a, b) => a - b)).toEqual([200, 300])
      })

      test('come to the same the other way round, and before their order', async () => {
        const ada = await packAda()
        await deliver(part('pi_pack_1', 'refund_2', 300))
        expect(await credits(ada)).toBe(70)
        await deliver(part('pi_pack_1', 'refund_1', 200))
        expect(await credits(ada)).toBe(30)
        // A part that arrives before its order is held, and the pack lands less its share.
        await deliver(part('pi_pack_early', 'refund_early', 200))
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_early'))
        expect(await credits(ada)).toBe(90)
        await deliver(part('pi_pack_early', 'refund_rest', 300))
        expect(await credits(ada)).toBe(30)
      })

      test('round down until the whole is refunded', async () => {
        const ada = await packAda()
        // 66.6 of 100, then 99.8, then all of them.
        await deliver(part('pi_pack_1', 'refund_1', 333))
        expect(await credits(ada)).toBe(64)
        await deliver(part('pi_pack_1', 'refund_2', 166))
        expect(await credits(ada)).toBe(31)
        expect(await orderOf(ada)).toMatchObject({ status: 'partially_refunded' })
        await deliver(part('pi_pack_1', 'refund_3', 1))
        expect(await credits(ada)).toBe(30)
      })

      test('are those the balance still holds: what was spent stays spent', async () => {
        const ada = await packAda()
        await spend(ada, 110)
        expect(await credits(ada)).toBe(20)
        await deliver(part('pi_pack_1', 'refund_1', 200))
        expect(await credits(ada)).toBe(0)
        await deliver(part('pi_pack_1', 'refund_2', 300))
        expect(await credits(ada)).toBe(0)
      })

      test('are all of them while a dispute is open, and the refunds\' share once it is won', async () => {
        const ada = await packAda()
        await deliver(part('pi_pack_1', 'refund_1', 200))
        await deliver(events.dispute('pi_pack_1'))
        expect(await credits(ada)).toBe(30)
        expect(await orderOf(ada)).toMatchObject({ status: 'disputed' })
        expect(await disputesTold(ada)).toEqual([['billing.order_disputed', 'pi_pack_1']])
        // Creem sends no outcome: what the dispute took stays taken.
        if (!events.disputeClosed) return
        await deliver(events.disputeClosed('pi_pack_1', 'won'))
        expect(await credits(ada)).toBe(90)
        expect(await orderOf(ada)).toMatchObject({ status: 'partially_refunded', refundedAmount: 200 })
        await deliver(events.disputeClosed('pi_pack_1', 'won'))
        expect(await credits(ada)).toBe(90)
        // A pack whose dispute is lost keeps none, the part refunded while it was open included.
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_2'))
        expect(await credits(ada)).toBe(190)
        await deliver(events.dispute('pi_pack_2'))
        await deliver(part('pi_pack_2', 'refund_2', 200))
        expect(await credits(ada)).toBe(90)
        await deliver(events.disputeClosed('pi_pack_2', 'lost'))
        expect(await credits(ada)).toBe(90)
        // Each end told once, though a delivery came twice.
        expect(await disputesTold(ada)).toEqual([['billing.order_disputed', 'pi_pack_1'], ['billing.dispute_won', 'pi_pack_1'], ['billing.order_disputed', 'pi_pack_2'], ['billing.dispute_lost', 'pi_pack_2']])
      })

      if (fixture.name !== 'creem') {
        test('are those the other refund holds, once one of two fails', async () => {
          const ada = await packAda()
          const second = part('pi_pack_1', 'refund_2', 300)
          await deliver(part('pi_pack_1', 'refund_1', 200))
          await deliver(second)
          expect(await credits(ada)).toBe(30)
          await deliver({ type: fixture.name === 'polar' ? 'refund.updated' : 'refund.failed', object: { ...second.object, status: 'failed', ...(fixture.name === 'polar' ? { modified_at: new Date(Date.now() + 1000).toISOString() } : {}) } })
          expect(await credits(ada)).toBe(90)
        })
      }

      test('are a yearly plan\'s month\'s share too, of each month to come as well', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2027, 0, 10, 12) })
        try {
          const ada = await freeAda()
          const basic = events.renewed(events.yearly(ada.workspaceId!, 'basic'), Date.UTC(2028, 0, 10, 12))
          const id = String(basic.id ?? basic.subscription_id)
          const cycle = () => t.action(internalFn('backend:startFreePlan'), { entityId: ada.workspaceId! })
          const deliverAs = async (subscription: Record<string, unknown>) => {
            api.subscriptions[id] = subscription
            expect((await deliver(events.updated(subscription))).status).toBe(200)
            await runScheduledNow()
          }
          api.subscriptions[id] = basic
          await deliver(events.created(basic))
          await runScheduledNow()
          // The month landed before its order, which names itself its payer.
          await deliver(events.charge(basic, 'order_year_1'))
          expect(await credits(ada)).toBe(100)
          const { amount } = (await orderOf(ada))!
          await deliver(part('order_year_1', 'refund_1', amount * 2 / 5))
          expect(await credits(ada)).toBe(60)
          await spend(ada, 3)
          // Another plan of the same period adds its difference, whole: the refund was not of it. Back, the month keeps it.
          await deliverAs(onPlan(basic, 'pro'))
          expect(await credits(ada)).toBe(357)
          await deliverAs(onPlan(basic, 'basic'))
          expect(await credits(ada)).toBe(357)
          // Next month: what is left of the month lapses, a pack's credits beside it stay, and the plan's hundred lands less the share again, once.
          await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
          expect(await credits(ada)).toBe(457)
          vi.setSystemTime(Date.UTC(2027, 1, 10, 13))
          await cycle()
          await cycle()
          expect(await credits(ada)).toBe(160)
          // The rest refunded: this month's credits go, and no other month is granted.
          await deliver(part('order_year_1', 'refund_2', amount * 3 / 5))
          expect(await credits(ada)).toBe(100)
          vi.setSystemTime(Date.UTC(2027, 2, 10, 13))
          await cycle()
          expect(await credits(ada)).toBe(100)
        }
        finally {
          vi.useRealTimers()
        }
      })

      test('are taken from a pack granted from the outbox too, and ask the provider nothing', async () => {
        const ada = await freeAda()
        await deliver(part('pi_pack_none', 'refund_1', 200))
        // It names a gift it did not buy: the pack goes to its payer once the gift's own handler says so.
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_none', { giftId: 'no-such-gift' }))
        expect(await credits(ada)).toBe(90)
        // Polar's meter counts only what no credit covered, so no correction is sent there.
        expect(api.calls.filter(call => call.method !== 'GET' && /ingest|meter|refund/.test(call.path))).toEqual([])
      })
    })

    describe('one refund of an order at a time', () => {
      const asks = () => api.calls.filter(call => call.path === 'refunds' && call.method === 'POST').length
      const waits = { code: 'not_ready', data: { reason: 'refund_pending', until: expect.any(Number) } }
      /** A paid pack, and what asks for its refund: an administrator signed in now, as the step-up wants one. */
      const paidPack = async () => {
        const ada = await freeAda()
        await deliver(events.pack(ada.workspaceId!, 'pi_pack_1'))
        let admins = 0
        const refund = async (amount?: number) => {
          const admin = await signUp({ email: `admin${++admins}@example.com`, role: 'admin' })
          return { admin, answer: admin.action(fn<'action'>('backend:refundOrder'), { orderId: 'pi_pack_1', reason: 'customer_request', ...(amount === undefined ? {} : { amount }) }) as Promise<{ id: string, amount: number }> }
        }
        const order = async () => ((await ada.action(fn<'action'>('backend:listOrders'), {}) as { items: Array<{ status: string, refundedAmount: number }> }).items)[0]
        return { ada, refund, order }
      }

      test('lets one of two asks at once through, until its delivery', async () => {
        const { refund, order } = await paidPack()
        const before = Date.now()
        const [first, second] = [await refund(), await refund()]
        const outcomes = await Promise.all([refusal(first.answer), refusal(second.answer)])
        expect(outcomes.filter(outcome => outcome === null)).toHaveLength(1)
        const refused = outcomes.find(outcome => outcome !== null)!
        expect(refused).toMatchObject(waits)
        expect((refused.data as { until: number }).until).toBeGreaterThanOrEqual(before + 15 * 60_000)
        expect(refused.message).toMatch(/on its way.+Try again after \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/)
        expect(asks()).toBe(1)
        await deliver(events.refund('pi_pack_1', 'refund_1'))
        expect(await order()).toMatchObject({ status: 'refunded', refundedAmount: 500 })
        // Delivered: nothing waits, and nothing is left.
        expect(await refusal((await refund()).answer)).toMatchObject({ code: 'invalid_input', data: { field: 'amount' } })
        expect(asks()).toBe(1)
      })

      test('asks again at once after the provider refused, or took the refund and failed it', async () => {
        const { refund } = await paidPack()
        api.objects.refundAnswer = { code: 'INSUFFICIENT_WALLET_FUNDS' }
        expect(await refusal((await refund()).answer)).toMatchObject({ code: 'unavailable' })
        api.objects.refundAnswer = { status: 'failed' }
        await (await refund()).answer
        delete api.objects.refundAnswer
        expect(await refusal((await refund()).answer)).toBeNull()
        expect(asks()).toBe(3)
      })

      test('waits 15 minutes for an ask whose outcome nobody knows, then asks again', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
        try {
          const { refund } = await paidPack()
          api.objects.refundAnswer = { lost: 'never' }
          expect(await refusal((await refund()).answer)).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
          delete api.objects.refundAnswer
          vi.setSystemTime(Date.now() + 14 * 60_000)
          expect(await refusal((await refund()).answer)).toMatchObject(waits)
          expect(asks()).toBe(1)
          vi.setSystemTime(Date.now() + 61_000)
          expect(await refusal((await refund()).answer)).toBeNull()
          expect(asks()).toBe(2)
          // A request of its own: Stripe would answer the first one's key with its 503 again for a day.
          const [first, second] = api.calls.filter(call => call.path === 'refunds' && call.method === 'POST').map(call => call.key)
          if (first) expect(second).not.toBe(first)
          // The new ask waits in its turn.
          expect(await refusal((await refund()).answer)).toMatchObject(waits)
        }
        finally {
          vi.useRealTimers()
        }
      })

      if (fixture.name !== 'creem') {
        test('records a refund that went through unanswered in place of asking again', async () => {
          vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
          try {
            const { refund, order } = await paidPack()
            api.objects.refundAnswer = { lost: 'made' }
            const first = await refund()
            expect(await refusal(first.answer)).toMatchObject({ code: 'unavailable', data: { reason: 'provider_refused' } })
            delete api.objects.refundAnswer
            vi.setSystemTime(Date.now() + 16 * 60_000)
            const made = await (await refund()).answer
            expect(made).toMatchObject({ amount: 500, status: 'pending' })
            expect(asks()).toBe(1)
            const { refund: kept } = await t.query(components.backend.records.effectRecords, { provider: fixture.name, refundId: made.id })
            expect(kept).toMatchObject({ orderId: 'pi_pack_1', requestedBy: first.admin.userId })
            // Pending at the provider, it leaves nothing to refund, for as long as it is.
            vi.setSystemTime(Date.now() + 60 * 60_000)
            const again = await refusal((await refund()).answer)
            expect(again).toMatchObject({ code: 'not_ready', data: { reason: 'refund_pending' } })
            expect(again!.data).not.toHaveProperty('until')
            expect(asks()).toBe(1)
            // Its delivery, however late, counts it once.
            await deliver(events.refund('pi_pack_1', made.id))
            expect(await order()).toMatchObject({ status: 'refunded', refundedAmount: 500 })
          }
          finally {
            vi.useRealTimers()
          }
        })

        test('refunds an order in two parts, the second once the first is delivered', async () => {
          const { refund, order } = await paidPack()
          const part = (refundId: string, amount: number) => {
            const event = events.refund('pi_pack_1', refundId)
            return { ...event, object: { ...event.object, amount } }
          }
          await (await refund(200)).answer
          expect(await refusal((await refund(300)).answer)).toMatchObject(waits)
          await deliver(part('refund_1', 200))
          expect(await order()).toMatchObject({ status: 'partially_refunded', refundedAmount: 200 })
          expect(await refusal((await refund(300)).answer)).toBeNull()
          await deliver(part('refund_2', 300))
          expect(await order()).toMatchObject({ status: 'refunded', refundedAmount: 500 })
          expect(asks()).toBe(2)
        })

        test('asks for a second refund of the same amount under a key of its own, while the provider still works on the first', async () => {
          const { refund } = await paidPack()
          await (await refund(200)).answer
          const event = events.refund('pi_pack_1', 'refund_1')
          await deliver({ ...event, object: { ...event.object, amount: 200, status: 'pending' } })
          expect(await refusal((await refund(200)).answer)).toBeNull()
          const keys = api.calls.filter(call => call.path === 'refunds' && call.method === 'POST').map(call => call.key)
          expect(keys).toHaveLength(2)
          if (keys[0]) expect(keys[1]).not.toBe(keys[0])
        })
      }
    })

    test('refuses a delivery the provider did not sign, and leaves one for no known entity alone', async () => {
      const ada = await freeAda()
      const { body, headers } = await fixture.delivery(events.pack(ada.workspaceId!, 'pi_forged'), 'evt_forged')
      const forged = await t.fetch('/billing/events', { method: 'POST', body: body.replace('pi_forged', 'pi_forged_2'), headers })
      expect(forged.status).toBeGreaterThanOrEqual(400)
      expect(await credits(ada)).toBe(30)
      // Refused, never a billing entity of its own word (S15): answered 2xx all the same, logged unclaimed.
      expect((await deliver(events.pack('entity_unknown', 'pi_stranger'))).status).toBe(202)
      expect(await credits(ada)).toBe(30)
    })
  })
}
