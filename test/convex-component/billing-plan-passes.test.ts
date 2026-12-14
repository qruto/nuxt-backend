/// <reference types="vite/client" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, makeFunctionReference, type FunctionReference } from 'convex/server'
import type { TestConvex } from 'convex-test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import type { BillingCatalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { getBackendError } from '#hub/errors'
import { addMonths } from '../../src/convex/billing/passes'
import { asUser, defineBackendTestApp, seedWorkspace } from 'nuxt-backend/test'
import { signingSecret } from '../helpers/secrets'
import { seedLegacyRow } from '../helpers/billing-records'
import type { CustomerRecord, OrderRecord, SubscriptionRecord } from '../fixtures/polar-fake/state'
import { registrationBackend, REGISTRATION_BACKEND } from '../helpers/registration-backend'

// Plan passes from the package's sources, on the fake provider. A pass is
// the backend's own record, held by no subscription: the claims it refuses
// or survives (a workspace that holds a plan, two at once, a hold that
// lapsed), what the workspace holds while it runs (the plan, its features,
// a month of its credits on each month of the pass), how the sweep ends it
// on its day or a paid checkout ends it as kept, who hears that it ends,
// and the reverse trial a catalog's `trial: { pass: true }` starts. The
// scaffold runs as an app runs it, its `nuxt-backend/billing` resolved to
// src/ (see the mock below), so every line here counts against the sources.

const SCAFFOLD = '../fixtures/registration/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4762'
const ENDPOINT = 'https://scaffold.convex.site/billing/events'
const SECRET = signingSecret()
const DAY = 24 * 60 * 60 * 1000

// The scaffold's catalog in this suite, and the two others it builds billing on: hoisted for their mocks.
const { CATALOG, TRIAL, NO_FREE } = vi.hoisted(() => {
  const CATALOG = {
    meters: { credits: { eventName: 'credits', property: 'amount' } },
    plans: {
      free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 20 } },
      pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 }, features: ['priority'], gift: { months: [1, 3] } },
    },
    packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } },
    features: { priority: { description: 'Priority support' } },
  } satisfies BillingCatalog
  const { free: _free, ...paid } = CATALOG.plans
  return {
    CATALOG,
    // Pro's trial as a reverse trial: every new workspace holds Pro for 14 days.
    TRIAL: { ...CATALOG, plans: { ...CATALOG.plans, pro: { ...CATALOG.plans.pro, trial: { pass: true as const } } } } satisfies BillingCatalog,
    // No free plan for a pass to return to.
    NO_FREE: { ...CATALOG, plans: paid } satisfies BillingCatalog,
  }
})

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: CATALOG }))

/**
 * What the scaffold's backend.ts built: the instances below, and every email
 * they were asked to send, as `sendTemplate` was called.
 */
const built = vi.hoisted(() => ({
  outbox: [] as Array<{ name: string, data: Record<string, unknown>, options?: { senderId?: string, idempotencyKey?: string } }>,
  instances: {} as Record<'billing' | 'trial' | 'noFree', { api: Record<string, unknown> }>,
}))

// The scaffold's `nuxt-backend/billing` (the built package) is the
// sources' here, so every line this suite runs counts against src/. Its
// setupBilling also builds, beside the scaffold's own billing, the same ids
// on a catalog whose Pro runs a reverse trial and on one with no free plan
// (what `trial:` and `noFree:` below run on), and an email that records
// what it is asked to send.
vi.mock('#dist/billing', async () => {
  const source = await import('nuxt-backend/billing')
  // The sources schedule the package's functions by name, and defineBackend names the build's: every one is `backend:<name>`.
  const { nameFunctionsUnderBackend } = await import('../../src/convex/core/function-names')
  nameFunctionsUnderBackend()
  // Only `sendTemplate` is what billing calls; the rest of an email instance it never reads.
  const email = {
    sendTemplate: async (_ctx: unknown, name: string, data: Record<string, unknown>, options?: { senderId?: string, idempotencyKey?: string }) => {
      built.outbox.push({ name, data, options })
      return null
    },
  } as unknown as Parameters<typeof source.setupBilling>[1]['email']
  const setupBilling: typeof source.setupBilling = (components, config) => {
    const make = (catalog: BillingCatalog) => source.setupBilling(components, { ...config, email, catalog })
    built.instances = { billing: make(CATALOG), trial: make(TRIAL), noFree: make(NO_FREE) }
    return built.instances.billing as ReturnType<typeof source.setupBilling>
  }
  return { ...source, setupBilling }
})

// What `billing sync` writes as the fake provider's entry (checked against the real sync below).
vi.mock('../fixtures/registration/backend/billing.generated', async () => {
  const { stableId } = await import('../fixtures/polar-fake/state')
  const product = (key: string) => stableId('product', key)
  return {
    products: {
      sandbox: { polar: {
        products: { free: product('free'), pro: product('pro'), credits500: product('credits500') },
        plans: { free: { month: product('free') }, pro: { month: product('pro') } },
        free: 'free',
        packs: ['credits500'],
        passes: { pro: { months: { 1: product('pro-gift-1'), 3: product('pro-gift-3') } } },
        meters: { credits: { meterId: stableId('meter', 'credits'), eventName: 'credits', property: 'amount' } },
      } },
    },
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'plan-passes-suite-secret-0123456789abcdefghijklm')

/** The scaffold's backend.ts, loaded: defineBackend builds the instances above. */
const instances = async () => {
  await import(/* @vite-ignore */ REGISTRATION_BACKEND)
  return built.instances
}

const scaffold = import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts'])
const testApp = defineBackendTestApp(defineSchema({}), {
  ...scaffold,
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  [`${SCAFFOLD}trial.ts`]: async () => ({ startFreePlan: (await instances()).trial.api.startFreePlan }),
  [`${SCAFFOLD}noFree.ts`]: async () => ({ claimGift: (await instances()).noFree.api.claimGift }),
})

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalFn = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

let t: TestConvex<ReturnType<typeof defineSchema>>
let fake: PolarFake
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(async () => {
  // The clock too: a pass is followed through months, and the fake provider reads the same clock.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  // Loaded once, before any function runs: defineBackend builds the one billing every packaged function reads.
  const { billing } = await registrationBackend<{ billing: unknown }>()
  expect(billing).toBe(built.instances.billing)
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  vi.setSystemTime(new Date('2027-01-05T10:00:00Z'))
  built.outbox.length = 0
  t = testApp()
  const app = t
  fake = createPolarFake({
    baseUrl: FAKE,
    fetcher: (url, init) => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string }),
  })
  vi.stubGlobal('fetch', routeToFake(fake, FAKE))
  fake.ensureEndpoint(ENDPOINT, SECRET)
  ids = (await syncBillingCatalog(CATALOG, { rootDir: '.', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  const { products: catalog } = await import('../fixtures/registration/backend/billing.generated') as { products: { sandbox: { polar: unknown } } }
  expect(ids).toEqual(catalog.sandbox.polar)
  await fake.idle()
})

afterEach(async () => {
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
  vi.mocked(console.warn).mockClear()
  vi.mocked(console.error).mockClear()
})

type Caller = Awaited<ReturnType<typeof asUser>>
type Gift = { id: string, status: string, recipientEmail?: string }
type Current = { id: string, productId: string, status: string, amount?: number, free?: true, pass?: { plan: string, months?: number, startedAt: number, endsAt: number, trial?: true } } | null

const refusal = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => getBackendError(error))
const sentGifts = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getSentGifts'), {}) as Gift[] | null) ?? []
const received = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getReceivedGifts'), {}) as Gift[] | null) ?? []
const current = (caller: Caller) => caller.query(fn<'query'>('backend:getCurrentSubscription'), {}) as Promise<Current>
const balance = async (caller: Caller) => (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
/** The catalog features the caller holds, its credit grants left out. */
const features = async (caller: Caller): Promise<string[]> => {
  const read = await caller.query(fn<'query'>('backend:getFeatures'), {}) as { benefits: Array<{ metadata: { key?: string } }> } | null
  return (read?.benefits ?? []).flatMap(benefit => benefit.metadata.key ?? []).filter(key => key in CATALOG.features).sort()
}
const sweep = () => t.action(internalFn('backend:runGiftSweep'), { op: 'sweep' })
/** The component's hourly cron (`gifts:sweep`), as the deployment runs it: it wakes the app only through the handle a pass's start or a dated gift kept. */
const cron = async () => {
  await t.mutation((components.backend.gifts as unknown as Record<string, FunctionReference<'mutation', 'internal'>>).sweep!, {})
  await settle()
}
const startFree = (entityId: string) => t.action(internalFn('backend:startFreePlan'), { entityId })
const startTrial = (entityId: string) => t.action(internalFn('trial:startFreePlan'), { entityId })
const claim = (caller: Caller, giftId: string) => caller.action(fn<'action'>('backend:claimGift'), { giftId, workspaceId: caller.workspaceId })
const granted = (externalId: string) => t.query(components.backend.ledger.grantedTo, { externalId })
/** A claim's hold on a pass gift, into `entityId`, as a claim takes it from the component. */
const hold = (giftId: string, userId: string, entityId: string) => ({ giftId, userId, entityId, until: Date.now() + 60_000 })
const reserve = (held: ReturnType<typeof hold>) => t.mutation(components.backend.gifts.reservePass, held)
/** The reverse trials recorded, every address's. */
const trials = async () => (await t.query(components.backend.gifts.listByPurchaser, { purchaserUserId: '' })).filter(entry => entry.reverseTrial)

/** What the workspace's trail recorded under `prefix`, oldest first. */
async function trail(caller: Caller, prefix = 'gift.pass_') {
  const { page } = await t.query(components.backend.audit.list, { view: { kind: 'workspace', workspaceId: caller.workspaceId!, viewerId: caller.userId }, paginationOpts: { numItems: 100, cursor: null } })
  return page.filter(entry => entry.type.startsWith(prefix)).map(entry => ({ type: entry.type, data: entry.data })).reverse()
}

/** Pay a checkout on its page, then let its events land and run. */
async function pay(url: string): Promise<void> {
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  await settle()
}

/** Run what the deployment scheduled for now, a few seconds' worth, and let the provider's events land. The credit cycle schedules each month's next, so nothing ever runs dry. */
async function settle(): Promise<void> {
  for (let step = 0; step < 5; step++) {
    vi.advanceTimersByTime(1000)
    await t.finishInProgressScheduledFunctions()
  }
  await fake.idle()
}

/**
 * The credit cycle's run at `at`, as the deployment schedules it at each
 * month's end. Run by hand: a test timer more than 24.8 days out overflows
 * and fires at once, so the scheduled one never waits for its day here.
 */
async function cycleAt(entityId: string, at: number): Promise<void> {
  vi.setSystemTime(at)
  await startFree(entityId)
  await settle()
}

/** A purchaser who has paid for something already, as a gift needs. */
async function purchaser(): Promise<Caller> {
  const ada = await asUser(t, { email: 'ada@example.com' })
  const { url } = await ada.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [ids.products.credits500!], origin: SITE, successUrl: `${SITE}/billing` })
  await pay(url)
  return ada
}

/** Buy a pass of Pro for `email` and pay for it: the new gift. */
async function sendPass(ada: Caller, email: string, months = 1): Promise<Gift> {
  const before = new Set((await sentGifts(ada)).map(entry => entry.id))
  const { url } = await ada.action(fn<'action'>('backend:giftCheckout'), { plan: 'pro', months, recipientEmail: email, origin: SITE, successUrl: `${SITE}/gifts` })
  await pay(url)
  return (await sentGifts(ada)).find(entry => !before.has(entry.id))!
}

/** A recipient whose workspace is on the free plan. */
async function onFree(email: string): Promise<Caller> {
  const recipient = await asUser(t, { email })
  expect(await startFree(recipient.workspaceId!)).toBe('started')
  await settle()
  return recipient
}

/** A recipient on the free plan who claimed a pass of `months`: the gift and the pass's end. */
async function claimed(email: string, months = 1) {
  const ada = await purchaser()
  const gift = await sendPass(ada, email, months)
  const recipient = await onFree(email)
  expect(await claim(recipient, gift.id)).toEqual({ url: null })
  await settle()
  const endsAt = (await current(recipient))!.pass!.endsAt
  return { ada, gift, recipient, endsAt }
}

describe('claiming a plan pass', { timeout: 30_000 }, () => {
  test('is refused to a workspace that holds a pass already, which keeps the one it has', async () => {
    const ada = await purchaser()
    const first = await sendPass(ada, 'delivered+twice@resend.dev', 3)
    const second = await sendPass(ada, 'delivered+twice@resend.dev', 1)
    const recipient = await onFree('delivered+twice@resend.dev')
    await claim(recipient, first.id)
    await settle()
    const before = await current(recipient)

    expect(await refusal(claim(recipient, second.id))).toMatchObject({ code: 'forbidden', data: { reason: 'already_subscribed' } })

    expect(await current(recipient)).toEqual(before)
    expect(before).toMatchObject({ id: `pass:${first.id}`, pass: { plan: 'pro', months: 3 } })
    expect((await received(recipient)).find(entry => entry.id === second.id)).toMatchObject({ status: 'paid' })
    // A pass is the backend's own: the provider holds no subscription for it.
    expect(Object.values(fake.state.subscriptions)).toEqual([])
  })

  test('is refused to a workspace on a paid plan, and the gift stays the recipient\'s', async () => {
    const ada = await purchaser()
    const gift = await sendPass(ada, 'delivered+paid@resend.dev', 3)
    const recipient = await onFree('delivered+paid@resend.dev')
    const { url } = await recipient.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [ids.products.pro!], origin: SITE, successUrl: `${SITE}/billing` })
    await pay(url)

    expect(await refusal(claim(recipient, gift.id))).toMatchObject({ code: 'forbidden', data: { reason: 'already_subscribed' } })

    expect(await current(recipient)).toMatchObject({ productId: ids.products.pro })
    expect((await received(recipient)).find(entry => entry.id === gift.id)).toMatchObject({ status: 'paid' })
    expect(await trail(recipient)).toEqual([])
  })

  test('twice into one workspace at once, takes one gift: the other is refused, still the recipient\'s to claim elsewhere', async () => {
    const ada = await purchaser()
    const gifts = [await sendPass(ada, 'delivered+race@resend.dev'), await sendPass(ada, 'delivered+race@resend.dev')]
    const recipient = await onFree('delivered+race@resend.dev')

    const outcomes = await Promise.all(gifts.map(gift => refusal(claim(recipient, gift.id))))
    await settle()

    expect(outcomes.filter(outcome => outcome === null)).toHaveLength(1)
    expect(outcomes.filter(outcome => outcome !== null)).toEqual([expect.objectContaining({ code: 'forbidden', data: { reason: 'already_subscribed' } })])
    expect((await received(recipient)).map(entry => entry.status).sort()).toEqual(['claimed', 'paid'])
    expect((await trail(recipient)).map(entry => entry.type)).toEqual(['gift.pass_started'])
    // The one left over goes to another workspace of the recipient's.
    const left = gifts[outcomes.indexOf(null) === 0 ? 1 : 0]!
    const other = await seedWorkspace(t)
    await t.mutation(components.backend.adapter.create, { input: { model: 'member', data: { organizationId: other, userId: recipient.userId, role: 'owner', createdAt: Date.now() } } } as never)
    expect(await startFree(other)).toBe('started')
    expect(await recipient.action(fn<'action'>('backend:claimGift'), { giftId: left.id, workspaceId: other })).toEqual({ url: null })
    expect(await t.query(components.backend.gifts.activePass, { entityId: other })).toMatchObject({ id: left.id, plan: 'pro' })
  })

  test('waits for a claim that holds the gift, and goes through once that claim\'s hold lapsed', async () => {
    const ada = await purchaser()
    const gift = await sendPass(ada, 'delivered+lapsed@resend.dev', 3)
    const recipient = await onFree('delivered+lapsed@resend.dev')
    // A claim into another workspace held the gift, and stopped before it started the pass.
    expect(await reserve(hold(gift.id, recipient.userId, await seedWorkspace(t)))).toBe('reserved')

    expect(await refusal(claim(recipient, gift.id))).toMatchObject({ code: 'forbidden', data: { reason: 'gift_claimed' } })
    expect(await current(recipient)).toBeNull()

    // A minute on, its hold lapsed: the retry takes the gift.
    vi.setSystemTime(Date.now() + 61_000)
    expect(await claim(recipient, gift.id)).toEqual({ url: null })
    expect(await current(recipient)).toMatchObject({ id: `pass:${gift.id}`, pass: { plan: 'pro', months: 3 } })
    expect((await received(recipient)).find(entry => entry.id === gift.id)).toMatchObject({ status: 'claimed' })
  })

  test('whose hold lapsed and another claim took, records nothing and leaves that claim its hold', async () => {
    const ada = await purchaser()
    const gift = await sendPass(ada, 'delivered+overtaken@resend.dev', 3)
    const recipient = await onFree('delivered+overtaken@resend.dev')
    const late = hold(gift.id, recipient.userId, recipient.workspaceId!)
    expect(await reserve(late)).toBe('reserved')
    // The first claim's hold lapsed, and a claim into another workspace took the gift.
    vi.setSystemTime(Date.now() + 61_000)
    const taker = hold(gift.id, recipient.userId, await seedWorkspace(t))
    expect(await reserve(taker)).toBe('reserved')

    // The late claim starts nothing, and its release lets go of nothing but its own hold.
    const endsAt = addMonths(Date.now(), 3)
    expect(await t.mutation(components.backend.gifts.startPass, { ...late, endsAt })).toBe(false)
    await t.mutation(components.backend.gifts.releasePass, late)
    expect(await t.query(components.backend.gifts.get, { giftId: gift.id })).toMatchObject({ status: 'paid', claimingEntityId: taker.entityId })
    expect(await reserve(hold(gift.id, recipient.userId, recipient.workspaceId!))).toBe('busy')
    expect(await t.query(components.backend.gifts.activePass, { entityId: recipient.workspaceId! })).toBeNull()
    // The claim that holds it starts the pass.
    expect(await t.mutation(components.backend.gifts.startPass, { ...taker, endsAt })).toBe(true)
    expect(await t.query(components.backend.gifts.activePass, { entityId: taker.entityId })).toMatchObject({ id: gift.id, plan: 'pro', months: 3, endsAt })
  })

  test('is refused by a billing setup whose catalog has no free plan for the pass to return to', async () => {
    const ada = await purchaser()
    const gift = await sendPass(ada, 'delivered+nofree@resend.dev', 3)
    const recipient = await onFree('delivered+nofree@resend.dev')

    expect(await refusal(recipient.action(fn<'action'>('noFree:claimGift'), { giftId: gift.id })))
      .toMatchObject({ code: 'not_ready', data: { reason: 'no_catalog' } })

    expect(await current(recipient)).toBeNull()
    expect((await received(recipient)).find(entry => entry.id === gift.id)).toMatchObject({ status: 'paid' })
  })
})

describe('a running pass', { timeout: 60_000 }, () => {
  test('reads as the plan held, with its features and a month of its credits on each month of the pass, and none past its end', async () => {
    const { gift, recipient, endsAt } = await claimed('delivered+months@resend.dev', 3)
    const row = (await current(recipient))!
    expect(row).toMatchObject({ id: `pass:${gift.id}`, productId: ids.products.pro, status: 'active', amount: 0, pass: { plan: 'pro', months: 3, endsAt } })
    expect(row.free).toBeUndefined()
    const startedAt = row.pass!.startedAt
    expect(endsAt).toBe(addMonths(startedAt, 3))
    expect(await features(recipient)).toEqual(['priority'])
    // The pass's first month in place of the free plan's.
    expect(await granted(`pass:${gift.id}:${startedAt}`)).toBe(recipient.workspaceId)
    expect(await balance(recipient)).toBe(500)

    // Its second and third months, each on its day.
    await cycleAt(recipient.workspaceId!, addMonths(startedAt, 1) + 1000)
    expect(await granted(`pass:${gift.id}:${addMonths(startedAt, 1)}`)).toBe(recipient.workspaceId)
    expect(await balance(recipient)).toBe(500)
    await cycleAt(recipient.workspaceId!, addMonths(startedAt, 2) + 1000)
    expect(await granted(`pass:${gift.id}:${addMonths(startedAt, 2)}`)).toBe(recipient.workspaceId)

    // Past its end, no fourth month: the free plan's month again.
    await cycleAt(recipient.workspaceId!, endsAt + 1000)
    expect(await granted(`pass:${gift.id}:${endsAt}`)).toBeNull()
    expect(await granted(`cycle:${recipient.workspaceId}:free:2027-04`)).toBe(recipient.workspaceId)
  })

  test('is over at the sweep on its day: its credits lapse, and the workspace is back on the free plan', async () => {
    const { gift, recipient, endsAt } = await claimed('delivered+over@resend.dev', 1)
    // The day before, still running.
    vi.setSystemTime(endsAt - DAY)
    await sweep()
    expect(await current(recipient)).toMatchObject({ pass: { plan: 'pro' } })

    vi.setSystemTime(endsAt + 1000)
    await sweep()
    await settle()

    expect(await current(recipient)).toBeNull()
    expect(await features(recipient)).toEqual([])
    expect(await balance(recipient)).toBe(20)
    expect(await trail(recipient)).toEqual([
      { type: 'gift.pass_started', data: { plan: 'pro', months: 1, endsAt } },
      { type: 'gift.pass_ending', data: { plan: 'pro', endsAt } },
      { type: 'gift.pass_ended', data: { plan: 'pro', outcome: 'returned' } },
    ])
    expect(await t.query(components.backend.gifts.get, { giftId: gift.id })).toMatchObject({ passEndedAt: expect.any(Number) })
    // A second sweep finds nothing more to end.
    await sweep()
    expect((await trail(recipient)).filter(entry => entry.type === 'gift.pass_ended')).toHaveLength(1)
  })

  test('is ended by the component\'s hourly cron, which the claim registered: no dated gift needed', async () => {
    const crons = (await import('../../src/convex/components/backend/crons')).default as unknown as { crons: Record<string, { name: string }> }
    expect(Object.values(crons.crons).map(job => job.name)).toContain('gifts:sweep')
    const { gift, recipient, endsAt } = await claimed('delivered+cron@resend.dev', 1)
    vi.setSystemTime(endsAt + 1000)
    await cron()
    expect(await t.query(components.backend.gifts.get, { giftId: gift.id })).toMatchObject({ passEndedAt: expect.any(Number) })
    expect((await trail(recipient)).at(-1)).toEqual({ type: 'gift.pass_ended', data: { plan: 'pro', outcome: 'returned' } })
    expect(await balance(recipient)).toBe(20)
  })

  test('past its end date and not swept yet holds no claim back: the next pass starts at once', async () => {
    const { ada, recipient, endsAt } = await claimed('delivered+next@resend.dev', 1)
    const next = await sendPass(ada, 'delivered+next@resend.dev')
    // Still running, the next is refused.
    expect((await refusal(claim(recipient, next.id)))?.code).toBe('forbidden')
    vi.setSystemTime(endsAt + 1000)
    expect(await claim(recipient, next.id)).toEqual({ url: null })
    await settle()
    expect(await current(recipient)).toMatchObject({ id: `pass:${next.id}`, pass: { plan: 'pro' } })
  })

  test('kept by a paid plan in its trial runs on until the trial converts, then is over as kept', async () => {
    const { gift, recipient } = await claimed('delivered+trialing@resend.dev', 1)
    const { url } = await recipient.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [ids.products.pro!], origin: SITE, successUrl: `${SITE}/billing` })
    // The provider runs a trial on this checkout: the subscription starts trialing.
    Object.assign(fake.state.checkouts[url.split('/').at(-1)!]!, { allowTrial: true, trialInterval: 'day', trialIntervalCount: 7 })
    await pay(url)
    expect(Object.values(fake.state.subscriptions).map(subscription => subscription.status)).toEqual(['trialing'])
    expect((await t.query(components.backend.gifts.get, { giftId: gift.id }))?.passEndedAt).toBeUndefined()
    expect((await trail(recipient)).map(entry => entry.type)).not.toContain('gift.pass_ended')

    await fake.handle(new Request(`${FAKE}/_fake/clock`, { method: 'POST', body: JSON.stringify({ action: 'end-trial' }) }))
    // The outbox runs the conversion's effects on one of its next turns.
    for (let turn = 0; turn < 5; turn++) {
      vi.advanceTimersByTime(60_000)
      await settle()
    }
    expect((await trail(recipient)).at(-1)).toEqual({ type: 'gift.pass_ended', data: { plan: 'pro', outcome: 'kept' } })
  })

  test('of a plan the catalog has no product for runs on: its credits stay, and the cycle says so', async () => {
    const recipient = await onFree('delivered+orphan@resend.dev')
    const entityId = recipient.workspaceId!
    expect(await t.mutation(components.backend.gifts.startRewardPass, { rewardId: 'ref_1', userId: recipient.userId, entityId, plan: 'retired', months: 2, productId: 'prod_retired', endsAt: Date.now() + 60 * DAY })).toBe(true)
    const pass = (await t.query(components.backend.gifts.activePass, { entityId }))!
    await t.mutation(components.backend.ledger.grantCredits, { userId: entityId, meterId: ids.meters.credits!.meterId, amount: 300, externalId: `pass:${pass.id}:${pass.startedAt}`, source: 'plan', rollover: false })
    const before = await balance(recipient)
    await cycleAt(entityId, Date.now() + DAY)
    expect(await t.query(components.backend.gifts.activePass, { entityId })).toMatchObject({ plan: 'retired' })
    expect(await balance(recipient)).toBe(before)
    expect(vi.mocked(console.warn).mock.calls.flat().join(' ')).toContain('billing.pass_product_missing')
  })

  test('kept by paying for the plan is over at once, recorded as kept', async () => {
    const { gift, recipient } = await claimed('delivered+kept@resend.dev', 1)

    const { url } = await recipient.action(fn<'action'>('backend:generateCheckoutLink'), { productIds: [ids.products.pro!], origin: SITE, successUrl: `${SITE}/billing` })
    await pay(url)
    await settle()

    expect((await trail(recipient)).at(-1)).toEqual({ type: 'gift.pass_ended', data: { plan: 'pro', outcome: 'kept' } })
    const row = await current(recipient)
    expect(row).toMatchObject({ productId: ids.products.pro })
    expect(row?.id).not.toBe(`pass:${gift.id}`)
    expect(row?.pass).toBeUndefined()
    expect(await features(recipient)).toEqual(['priority'])
    // Ended as kept, the sweep on its day ends nothing more.
    vi.setSystemTime(Date.now() + 40 * DAY)
    await sweep()
    expect((await trail(recipient)).filter(entry => entry.type === 'gift.pass_ended')).toHaveLength(1)
  })

  test('tells the workspace\'s billing managers a week before it ends, each once, and no member who can\'t manage billing', async () => {
    const ada = await purchaser()
    const gift = await sendPass(ada, 'delivered+notice@resend.dev', 1)
    const recipient = await onFree('delivered+notice@resend.dev')
    await asUser(t, { email: 'delivered+admin@resend.dev', workspace: recipient.workspaceId, workspaceRole: 'admin' })
    await asUser(t, { email: 'delivered+member@resend.dev', workspace: recipient.workspaceId, workspaceRole: 'member' })
    const banned = await asUser(t, { email: 'delivered+banned@resend.dev', workspace: recipient.workspaceId, workspaceRole: 'admin' })
    await t.mutation(components.backend.adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: banned.userId }], update: { banned: true } } } as never)
    await claim(recipient, gift.id)
    const endsAt = (await current(recipient))!.pass!.endsAt

    // Eight days before, too early.
    vi.setSystemTime(endsAt - 8 * DAY)
    await sweep()
    expect(built.outbox.filter(entry => entry.name === 'giftPassEnding')).toEqual([])
    vi.setSystemTime(endsAt - 6 * DAY)
    await sweep()
    await sweep()

    const notices = built.outbox.filter(entry => entry.name === 'giftPassEnding')
    expect(notices.map(entry => entry.data.email).sort()).toEqual(['delivered+admin@resend.dev', 'delivered+notice@resend.dev'])
    expect(notices[0]!.data).toMatchObject({ plan: 'Pro', endsAt, keepUrl: `${SITE}/settings`, workspace: expect.any(String) })
    expect(notices[0]!.data).not.toHaveProperty('trial')
    expect(new Set(notices.map(entry => entry.options?.idempotencyKey)).size).toBe(2)
    expect((await trail(recipient)).map(entry => entry.type)).toEqual(['gift.pass_started', 'gift.pass_ending'])
  })

  test('without a site to link to, sends no notice but still marks it, so none goes out late', async () => {
    const { recipient, endsAt } = await claimed('delivered+nosite@resend.dev', 1)

    vi.stubEnv('SITE_URL', '')
    try {
      vi.setSystemTime(endsAt - 6 * DAY)
      await sweep()
    }
    finally {
      vi.stubEnv('SITE_URL', SITE)
    }
    await sweep()

    expect(built.outbox.filter(entry => entry.name === 'giftPassEnding')).toEqual([])
    expect((await trail(recipient)).map(entry => entry.type)).toEqual(['gift.pass_started', 'gift.pass_ending'])
  })
})

describe('the reverse trial', { timeout: 30_000 }, () => {
  test('holds the plan on a new workspace for the catalog\'s trial, told three days before it ends, then the free plan', async () => {
    const owner = await asUser(t, { email: 'delivered+trial@resend.dev' })

    expect(await startTrial(owner.workspaceId!)).toBe('started')
    await settle()

    const row = (await current(owner))!
    expect(row).toMatchObject({ productId: ids.products.pro, pass: { plan: 'pro', trial: true } })
    expect(Math.abs(row.pass!.endsAt - row.pass!.startedAt - 14 * DAY)).toBeLessThan(1000)
    expect(await features(owner)).toEqual(['priority'])
    expect(await balance(owner)).toBe(500)
    expect(await trail(owner, 'billing.trial_pass_started')).toEqual([{ type: 'billing.trial_pass_started', data: { plan: 'pro', endsAt: row.pass!.endsAt } }])

    vi.setSystemTime(row.pass!.endsAt - 2 * DAY)
    await sweep()
    expect(built.outbox.filter(entry => entry.name === 'giftPassEnding').map(entry => entry.data)).toEqual([expect.objectContaining({ email: 'delivered+trial@resend.dev', trial: true })])
    vi.setSystemTime(row.pass!.endsAt + 1000)
    await sweep()
    await settle()
    expect(await current(owner)).toBeNull()
    expect(await balance(owner)).toBe(20)
  })

  test('is ended by the component\'s hourly cron, which the trial\'s start registered', async () => {
    const owner = await asUser(t, { email: 'delivered+trialcron@resend.dev' })
    expect(await startTrial(owner.workspaceId!)).toBe('started')
    await settle()
    const endsAt = (await current(owner))!.pass!.endsAt
    vi.setSystemTime(endsAt + 1000)
    await cron()
    expect(await current(owner)).toBeNull()
    expect((await trail(owner)).at(-1)).toEqual({ type: 'gift.pass_ended', data: { plan: 'pro', outcome: 'returned' } })
  })

  test('starts once when two workspaces of one address start at the same time: the other is on the free plan', async () => {
    // An address of no test domain, whose plus tags and dots count as the same person.
    const owner = await asUser(t, { email: 'grace.hopper@example.com' })
    const second = await seedWorkspace(t)
    await t.mutation(components.backend.adapter.create, { input: { model: 'member', data: { organizationId: second, userId: owner.userId, role: 'owner', createdAt: Date.now() } } } as never)
    const workspaces = [owner.workspaceId!, second]

    expect(await Promise.all(workspaces.map(startTrial))).toEqual(['started', 'started'])
    await settle()

    const held = await Promise.all(workspaces.map(entityId => t.query(components.backend.gifts.activePass, { entityId })))
    expect(held.filter(pass => pass !== null)).toEqual([expect.objectContaining({ plan: 'pro', trial: true })])
    expect(await trials()).toHaveLength(1)
    // The same address under a plus tag starts none either.
    const tagged = await asUser(t, { email: 'gracehopper+again@example.com' })
    await startTrial(tagged.workspaceId!)
    expect(await trials()).toHaveLength(1)
  })

  test('starts none on a catalog whose plans run none', async () => {
    const owner = await asUser(t, { email: 'delivered+notrial@resend.dev' })

    expect(await startFree(owner.workspaceId!)).toBe('started')
    await settle()

    expect(await current(owner)).toBeNull()
    expect(await balance(owner)).toBe(20)
    expect(await trials()).toEqual([])
  })

  test('leaves a new workspace on the free plan when its start throws, and says so', async () => {
    const owner = await asUser(t, { email: 'delivered+refused@resend.dev' })
    // The address's hash, the trial's first step, fails.
    const digest = vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('digest failed'))
    try {
      expect(await startTrial(owner.workspaceId!)).toBe('started')
    }
    finally {
      digest.mockRestore()
    }
    await settle()

    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('billing.reverse_trial_failed')
    expect(await current(owner)).toBeNull()
    expect(await balance(owner)).toBe(20)
    expect(await trials()).toEqual([])
  })
})

describe('billing resync after an upgrade from 0.6', () => {
  // 0.6 kept a Polar entity's customer in the Polar component, which 0.7
  // no longer mounts, and wrote its id on the entity's cached
  // entitlements; a plan pass switched its free subscription to the pass's
  // product. The upgrade's data migrations link the cached ids, and
  // `billing resync` does the rest at Polar.
  const ADA_CUSTOMER = '0b5f2a3c-7d1e-4f6a-9b8c-2d3e4f5a6b01'
  const BOB_CUSTOMER = '0b5f2a3c-7d1e-4f6a-9b8c-2d3e4f5a6b02'

  const customer = (id: string, email: string) => {
    fake.state.customers[id] = { id, type: 'individual', email, name: null, externalId: null, metadata: {}, createdAt: Date.now() - 40 * DAY, modifiedAt: null } satisfies CustomerRecord
  }
  const subscription = (id: string, customerId: string, productId: string, periodEnd: number) => {
    const startedAt = Date.now() - 10 * DAY
    fake.state.subscriptions[id] = {
      id, customerId, productId, status: 'active', amount: 0, currency: 'usd', recurringInterval: 'month', recurringIntervalCount: 1,
      currentPeriodStart: startedAt, currentPeriodEnd: periodEnd, trialStart: null, trialEnd: null, cancelAtPeriodEnd: false, canceledAt: null,
      startedAt, endsAt: null, endedAt: null, pauseAtPeriodEnd: false, pausedAt: null, resumesAt: null, discountId: null, checkoutId: null,
      customerCancellationReason: null, customerCancellationComment: null, pendingUpdate: null, metadata: {}, createdAt: startedAt, modifiedAt: null,
    } satisfies SubscriptionRecord
  }
  const order = (id: string, customerId: string, productId: string, amount: number) => {
    fake.state.orders[id] = {
      id, customerId, productId, subscriptionId: null, checkoutId: null, discountId: null, status: 'paid', billingReason: 'purchase',
      subtotalAmount: amount, discountAmount: 0, refundedAmount: 0, currency: 'usd', label: '500 credits', isInvoiceGenerated: false, invoiceNumber: null,
      metadata: {}, customFieldData: {}, createdAt: Date.now() - 20 * DAY, modifiedAt: null,
    } satisfies OrderRecord
  }
  /** The cached entitlements 0.6 wrote for an entity, with its Polar customer's id. */
  const cached = (entityId: string, customerId: string) => seedLegacyRow(t, 'billingEntitlements', { userId: entityId, customerId, activeProductIds: [], benefits: [], meters: [], updatedAt: 0 })
  /** `nuxt-backend upgrade`'s data migrations, run to the end. */
  const upgrade = async () => {
    await t.mutation((components.backend as unknown as { migrations: { run: FunctionReference<'mutation', 'internal'> } }).migrations.run, {})
    await t.finishAllScheduledFunctions(() => vi.runOnlyPendingTimers())
  }
  // The timers earlier tests left would run with the migrations' and move the clock on. Clearing them resets the clock too, so it is set again.
  beforeEach(() => {
    const now = Date.now()
    vi.clearAllTimers()
    vi.setSystemTime(now)
  })
  const resync = (entityId: string) => t.action(internalFn('backend:resyncEntitlements'), { entityId })

  test('links the customer 0.6 cached, revokes its free and pass subscriptions at Polar, keeps the pass as the backend\'s own, and reads its orders back', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    const bob = await asUser(t, { email: 'bob@example.com' })
    const passEnds = Date.now() + 20 * DAY
    customer(ADA_CUSTOMER, 'ada@example.com')
    customer(BOB_CUSTOMER, 'bob@example.com')
    // Ada's free subscription, switched to the pass's product by her 0.6 pass.
    fake.state.products.prod_pass_06 = { ...fake.state.products[ids.products.pro!]!, id: 'prod_pass_06', name: 'Pro pass', metadata: { key: 'pro-pass', passOf: 'pro' } }
    subscription('sub_ada_pass', ADA_CUSTOMER, 'prod_pass_06', passEnds)
    order('ord_ada_pack', ADA_CUSTOMER, ids.products.credits500!, 2000)
    // Bob's on 0.6's free plan product, which billing sync made and the catalog no longer sells: the free plan is the app's own.
    fake.state.products.prod_free_06 = { ...fake.state.products[ids.products.pro!]!, id: 'prod_free_06', name: 'Free', metadata: { key: 'free', managedBy: 'nuxt-backend' } }
    subscription('sub_bob_free', BOB_CUSTOMER, 'prod_free_06', Date.now() + 20 * DAY)
    await cached(ada.workspaceId!, ADA_CUSTOMER)
    await cached(bob.workspaceId!, BOB_CUSTOMER)
    const giftId = await seedLegacyRow(t, 'billingGifts', {
      recipientEmail: 'ada@example.com', purchaserUserId: 'grace', productIds: [ids.products.pro!], status: 'claimed', plan: 'pro', months: 1,
      createdAt: Date.now() - 12 * DAY, paidAt: Date.now() - 12 * DAY, claimedAt: Date.now() - 10 * DAY, claimedByUserId: ada.userId, claimedEntityId: ada.workspaceId!,
      passSubscriptionId: 'sub_ada_pass',
    })

    await upgrade()
    expect(await resync(ada.workspaceId!)).toBe('synced')
    expect(await resync(bob.workspaceId!)).toBe('synced')
    await settle()

    // Polar holds neither any more.
    expect(fake.state.subscriptions.sub_ada_pass!.endedAt).not.toBeNull()
    expect(fake.state.subscriptions.sub_bob_free!.endedAt).not.toBeNull()
    // Ada holds Pro until the day her 0.6 pass ended, as a pass of the backend's own, with a month of its credits.
    expect(await current(ada)).toMatchObject({ pass: { plan: 'pro', endsAt: passEnds } })
    expect(await features(ada)).toEqual(['priority'])
    expect(await balance(ada)).toBe(500)
    // Her pack's order is read back, as history: no credits granted again.
    const orders = await t.query(components.backend.records.ordersOf, { entityId: ada.workspaceId!, paginationOpts: { numItems: 10, cursor: null } })
    expect(orders.page.map(row => row.orderId)).toEqual(['ord_ada_pack'])
    // Bob is on the free plan, the app's own: no subscription, and its month of credits.
    expect(await current(bob)).toBeNull()
    expect(await balance(bob)).toBe(20)
    // Resynced again: nothing more is revoked or adopted.
    expect(await resync(ada.workspaceId!)).toBe('synced')
    expect(await current(ada)).toMatchObject({ pass: { plan: 'pro', endsAt: passEnds } })

    // The component's cron ends the pass on its day: its adoption registered the sweep.
    vi.setSystemTime(passEnds + 1000)
    await cron()
    expect(await t.query(components.backend.gifts.get, { giftId })).toMatchObject({ passEndedAt: expect.any(Number) })
  })

  test('leaves a $0 subscription on a product of the merchant\'s own running, and logs it', async () => {
    const bob = await asUser(t, { email: 'bob@example.com' })
    customer(BOB_CUSTOMER, 'bob@example.com')
    // The merchant's own $0 product, outside the catalog: billing sync never made it.
    fake.state.products.prod_community = { ...fake.state.products[ids.products.pro!]!, id: 'prod_community', name: 'Community', metadata: {} }
    subscription('sub_bob_community', BOB_CUSTOMER, 'prod_community', Date.now() + 20 * DAY)
    await cached(bob.workspaceId!, BOB_CUSTOMER)

    await upgrade()
    expect(await resync(bob.workspaceId!)).toBe('synced')
    await settle()

    expect(fake.state.subscriptions.sub_bob_community).toMatchObject({ status: 'active', endedAt: null })
    // Nothing revoked, so no free plan started in its place.
    expect(await balance(bob)).toBeUndefined()
    expect(vi.mocked(console.info).mock.calls.map(call => String(call[0]))).toContainEqual(expect.stringContaining('billing.legacy_subscription_kept'))
  })

  test('drops a link to a customer Polar does not know, logs it, and links nothing in its place', async () => {
    const ada = await asUser(t, { email: 'ada@example.com' })
    // Made under another organization: this one's token does not know it.
    await cached(ada.workspaceId!, ADA_CUSTOMER)
    await upgrade()
    expect(await t.query(components.backend.records.customerOf, { entityId: ada.workspaceId!, provider: 'polar' })).toBe(ADA_CUSTOMER)
    expect(await t.query(components.backend.records.carriedCustomer, { entityId: ada.workspaceId!, provider: 'polar' })).toBe(ADA_CUSTOMER)

    expect(await resync(ada.workspaceId!)).toBe('synced')

    expect(await t.query(components.backend.records.customerOf, { entityId: ada.workspaceId!, provider: 'polar' })).toBeNull()
    expect(await t.query(components.backend.records.carriedCustomer, { entityId: ada.workspaceId!, provider: 'polar' })).toBeNull()
    expect(vi.mocked(console.error).mock.calls.map(call => String(call[0]))).toContainEqual(expect.stringContaining('billing.customer_mapping_stale'))
  })
})
