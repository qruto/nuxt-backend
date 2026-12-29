/// <reference types="vite/client" />
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { actionGeneric, componentsGeneric, queryGeneric, type FunctionReference, type GenericDataModel, type GenericMutationCtx, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import presenceTest from '@convex-dev/presence/test'
import { syncBillingCatalog } from '#hub/billing-sync'
import { getBackendError } from '#hub/errors'
import componentKit, { asUser, backendTest } from 'nuxt-backend/test'
import { TEST_IMAGE_PNG } from '../../src/convex/ai/test-models'
import { createPolarFake, type PolarFake, routeToFake } from '../fixtures/polar-fake/server'
import { signingSecret } from '../helpers/secrets'
import catalogDefinition from '../../templates/panels/backend/billing.catalog'
import schema from '../../templates/panels/backend/schema'
import { withoutJobSweep } from '../helpers/job-sweep'
import { exportedAccount } from '../helpers/account-export'

// templates/panels/backend, the tutorial's app, run as the app runs: its own
// strips, demo and jobs modules over its backend.ts, on
// convex-test (test/helpers/scaffold-backend.ts resolves the imports, so
// there is no codegen and no deployment). The billing provider is the fake
// one, with Panels' own catalog synced to it, and every model answers with
// nuxt-backend/test's mock, which draws a PNG for an image model's id. Each
// test holds one promise of the tutorial: strips stay in their workspace, a
// strip waits for credits, a cancel gives the hold back, and a drawn strip
// ends ready, in the inbox, with its email queued. The public demo (a
// sandbox deployment) holds its own: canned ideas copied for free, an idea
// of one's own behind a passkey, no share links, a nightly reset, and the
// day's spend limit that pauses AI.

const PANELS = '../../templates/panels/backend/'
const SITE = 'http://localhost:3000'
const FAKE = 'https://127.0.0.1:4747'
const ENDPOINT = 'https://panels.convex.site/billing/events'
const SECRET = signingSecret()

// What `billing sync` writes, filled from the fake provider's sync before the
// first function call loads billing.ts: the ids are stable on every machine.
const generated = vi.hoisted(() => ({ products: {} as Record<string, unknown> }))
vi.mock('../../templates/panels/backend/billing.generated', () => generated)

// The AI SDK as the template calls it, with a way for one test to answer a
// prompt itself: every other call goes to nuxt-backend/test's mock.
const answers = vi.hoisted(() => ({ captions: null as string | null, refused: null as string | null, calls: 0 }))
vi.mock('ai', async (importOriginal) => {
  const original = await importOriginal<typeof import('ai')>()
  return {
    ...original,
    generateText: (async (options: Parameters<typeof original.generateText>[0]) => {
      answers.calls++
      if (answers.captions !== null && typeof options.prompt === 'string' && options.prompt.includes('short captions')) {
        return { ...(await original.generateText(options)), text: answers.captions }
      }
      // An image model that answers in words: no picture for this caption.
      if (answers.refused !== null && JSON.stringify(options.messages ?? '').includes(answers.refused)) return { files: [] }
      return original.generateText(options)
    }) as typeof original.generateText,
  }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('BILLING_WEBHOOK_SECRET', SECRET)
vi.stubEnv('EMAIL_API_KEY', 're_test_key')
vi.stubEnv('SITE_URL', SITE)
vi.stubEnv('AUTH_SECRET', 'panels-suite-secret-0123456789abcdefghijklmnop')

const modules = import.meta.glob(['../../templates/panels/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts', '!**/*.test.ts'])
const testApp = backendTest(schema, {
  ...modules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${PANELS}_generated/api.js`]: () => Promise.resolve({}),
}, { mounts: { presence: presenceTest } })

const fn = <Kind extends 'query' | 'mutation' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>

type App = TestConvex<typeof schema>
type Caller = Awaited<ReturnType<typeof asUser>>
type Strip = { _id: string, status: string, jobId?: string, photoId?: string, cost: number | null, canDelete: boolean, panels: Array<{ imageId: string, caption: string, url: string | null }> }

let t: App
let fake: PolarFake
/** What reached the email provider's API: each message's body. */
let mail: Array<{ to?: string | string[], subject?: string }>

/** The email provider's API, answered here: every message is taken and recorded. */
async function emailProvider(request: Request): Promise<Response> {
  if (new URL(request.url).host !== 'api.resend.com') return Response.json({ error: 'not reachable from the suite' }, { status: 503 })
  const body = request.method === 'POST' ? await request.json() as unknown : null
  const messages = (Array.isArray(body) ? body : [body]).filter(Boolean) as typeof mail
  mail.push(...messages)
  const ids = messages.map((_, index) => ({ id: `re_${mail.length - messages.length + index}` }))
  return Response.json(Array.isArray(body) ? { data: ids } : ids[0] ?? {})
}
let ids: Awaited<ReturnType<typeof syncBillingCatalog>>['ids']

beforeAll(() => {
  // Only the timers: scheduled work runs when a test drains it, and the fake
  // provider's own deliveries still go out on setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
  for (const level of ['log', 'info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})

afterAll(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

beforeEach(async () => {
  t = testApp()
  const app = t
  fake = createPolarFake({
    baseUrl: FAKE,
    // The test's clock, read at each call: a test that pins the date pins the provider's too, as one clock runs both.
    now: () => Date.now(),
    fetcher: (url, init) => {
      const deliver = () => app.fetch(new URL(url).pathname, { method: 'POST', headers: init.headers, body: init.body as string })
      if (!held) return deliver()
      held.push(deliver)
      return Promise.resolve(Response.json({}))
    },
  })
  mail = []
  vi.stubGlobal('fetch', routeToFake(fake, FAKE, emailProvider))
  fake.ensureEndpoint(ENDPOINT, SECRET)
  ids = (await syncBillingCatalog(catalogDefinition, { rootDir: '.', provider: 'polar', environment: 'sandbox', accessToken: 'polar_oat_fake', dryRun: false, adopt: {} })).ids
  generated.products.sandbox = { polar: ids }
  await fake.idle()
})

afterEach(async () => {
  answers.captions = null
  answers.refused = null
  // A test that stopped with the clock held hands setImmediate back first.
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
  held = null
  await fake.idle()
  fake.close()
  vi.unstubAllGlobals()
})

/** The provider's webhooks held back while scheduled functions run: convex-test runs one transaction at a time. */
let held: Array<() => Promise<Response>> | null = null

/**
 * Fake every timer from here on, and hold the provider's webhooks: the
 * scheduled work a strip starts then runs only when {@link drain} runs it,
 * one function after another.
 */
function holdTheClock() {
  held = []
  // From the time the test is at: a test that pinned the date keeps it.
  vi.useFakeTimers({ now: Date.now() })
}

/** The next midday UTC: today's while it is ahead, else tomorrow's, so the clock never runs back. */
function middayAhead(): number {
  const midday = new Date()
  midday.setUTCHours(12, 0, 0, 0)
  if (midday.getTime() < Date.now()) midday.setUTCDate(midday.getUTCDate() + 1)
  return midday.getTime()
}

/**
 * Run every scheduled function to its end (the queue's pick, the workflow's
 * steps), then hand setImmediate back and deliver the provider's webhooks,
 * whose sends go out on it.
 */
async function drain() {
  held ??= []
  try {
    await withoutJobSweep(() => t.finishAllScheduledFunctions(vi.runAllTimers, 500))
  }
  finally {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    const deliveries = held
    held = null
    for (const deliver of deliveries) await deliver()
    await fake.idle()
  }
}

/** The caller's credit balance, as useCredits reads it. */
async function balance(caller: Caller): Promise<number | undefined> {
  return (await caller.query(fn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
}

/** A signed-in person whose workspace bought the 100-credit pack on the provider's checkout. */
async function withCredits(email: string, options: Parameters<typeof asUser>[1] = {}): Promise<Caller> {
  const caller = await asUser(t, { ...options, email })
  const { url } = await caller.action(fn<'action'>('backend:createCheckout'), { pack: 'credits100', origin: SITE, successUrl: `${SITE}/strips` })
  await fake.handle(new Request(`${url}/pay`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'origin': FAKE } }))
  // The payment's deliveries land, then the outbox they filled runs, as the deployment's scheduler would.
  await fake.idle()
  await t.action(makeFunctionReference<'action'>('backend:runBillingEffects'), {})
  await fake.idle()
  return caller
}

/** An administrator signed in just now, by the deployment's clock: running scheduled work to its end moved that ahead of the test's. */
const administrator = async (options: Parameters<typeof asUser>[1] = {}) =>
  asUser(t, { role: 'admin', signInMethod: 'passkey', ...options, signedInAt: await t.run(async () => Date.now()) })

const refusal = async (call: Promise<unknown>) => getBackendError(await call.then(() => null, (error: unknown) => error))
const strip = (caller: Caller, id: string) => caller.query(fn<'query'>('strips:get'), { id }) as Promise<Strip | null>
/** A strip as an administrator reviews it, from the Reports tab. */
const review = (caller: Caller, id: string) => caller.query(fn<'query'>('strips:review'), { id }) as Promise<{ idea: string, hidden: boolean, photoUrl: string | null, panels: Strip['panels'] } | null>

/** A signed-out person's request to remove an intimate image from a strip, and an administrator hiding it, with its copies unless told otherwise. */
async function removeIntimate(id: string, removeCopies = true): Promise<void> {
  await t.action(fn<'action'>('backend:sendNotice'), {
    url: `${SITE}/strips/${id}`,
    reason: 'intimate',
    details: 'It shows me, and I never agreed to it.',
    name: 'Grace Hopper',
    email: 'delivered+notice@resend.dev',
    signature: 'Grace Hopper',
    goodFaith: true,
    subject: { table: 'strips', id },
  })
  const root = await administrator()
  await root.mutation(fn<'mutation'>('backend:decideReport'), { subject: { table: 'strips', id }, action: 'hide', reason: 'Shared without consent.', ground: 'illegal', removeCopies })
}

/** The auth tables' adapter in the package's component. */
const adapter = () => (componentsGeneric() as unknown as { backend: { adapter: { deleteOne: FunctionReference<'mutation', 'internal'>, updateOne: FunctionReference<'mutation', 'internal'> } } }).backend.adapter

/** The package's component, as the suite reaches into it. */
const backend = () => (componentsGeneric() as unknown as { backend: {
  testing: { upload: FunctionReference<'action', 'internal'>, exists: FunctionReference<'query', 'internal'>, files: FunctionReference<'query', 'internal'>, events: FunctionReference<'query', 'internal'> }
  costs: { record: FunctionReference<'mutation', 'internal'>, summary: FunctionReference<'query', 'internal'> }
  ai: { storeGeneratedImage: FunctionReference<'action', 'internal'> }
  storage: { url: FunctionReference<'query', 'internal'>, served: FunctionReference<'query', 'internal'> }
  account: { exportData: FunctionReference<'query', 'internal'> }
} }).backend

/**
 * A generated image as ctx.storeImage keeps it, in the package's storage:
 * `owner`'s (a workspace), or the app's without one, as a job the app runs
 * for itself stores it.
 */
async function storeImage(owner?: string, image = TEST_IMAGE_PNG): Promise<string> {
  return await t.action(backend().ai.storeGeneratedImage, {
    bytes: image.slice().buffer,
    contentType: 'image/png',
    ...(owner === undefined ? {} : { owner }),
    models: ['test/image'],
    inputs: [],
    sourceType: 'trainedAlgorithmicMedia',
  }) as string
}

/** Whether a file is still in the package's storage, as the app's own read finds it. */
const stored = async (id: string) => (await t.query(backend().storage.url, { storageId: id })) !== null

/** The package's component with a module of the suite's own: it starts the component afresh, so call it before any other write. */
function registerTesting() {
  t.registerComponent('backend', componentKit.schema, {
    ...componentKit.modules,
    './components/backend/testing.ts': () => Promise.resolve({
      upload: actionGeneric({ args: { bytes: v.bytes() }, handler: async (ctx, { bytes }) => ctx.storage.store(new Blob([bytes], { type: 'image/png' })) }),
      exists: queryGeneric({ args: { id: v.string() }, handler: async (ctx, { id }) => (await ctx.db.system.get(id as never)) !== null }),
      files: queryGeneric({ args: {}, handler: async ctx => (await ctx.db.query('files').collect()).length }),
      events: queryGeneric({ args: {}, handler: async ctx => await ctx.db.query('auditEvents').collect() }),
    }),
  })
}

/** An upload straight into the package's storage, unclaimed: what an upload URL does. Call it before any other write. */
async function upload(bytes: Uint8Array): Promise<string> {
  registerTesting()
  return await t.action(backend().testing.upload, { bytes: bytes.slice().buffer }) as string
}

describe('templates/panels/backend', () => {
  test('a strip belongs to the workspace it was made in', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    expect(await strip(ada, id)).toMatchObject({ idea: 'A cat learns to surf', status: 'draft' })
    expect(await strip(grace, id)).toBeNull()
    expect(await grace.query(fn<'query'>('strips:list'), {})).toEqual([])
    // An address with a mistake in it reads as no strip, not as an error.
    expect(await strip(ada, 'not-a-strip')).toBeNull()
    // Nor can another workspace start it.
    expect(await refusal(grace.mutation(fn<'mutation'>('strips:generate'), { id }))).toMatchObject({ code: 'forbidden' })
  })

  test('a search finds a strip by the words of its idea, in its own workspace, and never a hidden one', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const surf = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'The last bus on the moon' })
    await grace.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat bakes bread' })
    const find = async (as: typeof ada, query: string) => (await as.query(fn<'query'>('strips:find'), { query }) as { idea: string }[]).map(each => each.idea)
    expect(await find(ada, 'cat')).toEqual(['A cat learns to surf'])
    expect(await find(grace, 'cat')).toEqual(['A cat bakes bread'])
    expect(await find(grace, 'moon')).toEqual([])
    await t.run(async ctx => await ctx.db.patch(surf as never, { hidden: true } as never))
    expect(await find(ada, 'cat')).toEqual([])
  })

  test('hidden strips take no place among a search\'s results', async () => {
    const ada = await asUser(t)
    const seen = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...row } = await ctx.db.get(seen as never) as Record<string, unknown>
      for (let i = 0; i < 60; i++) await ctx.db.insert('strips' as never, { ...row, hidden: true } as never)
    })
    const found = await ada.query(fn<'query'>('strips:find'), { query: 'cat' }) as { _id: string }[]
    expect(found.map(each => each._id)).toEqual([seen])
  })

  test('the launch offer\'s code takes 20% off Studio\'s monthly price for 3 months, and leaves the yearly one', async () => {
    const ada = await asUser(t)
    const { promotion, plans } = await ada.query(fn<'query'>('backend:getPricing'), { discount: 'PANELS20' }) as { promotion?: unknown, plans: Array<{ key: string, prices: Record<string, { promotion?: unknown }> }> }
    expect(promotion).toMatchObject({ percentOff: 20, months: 3 })
    const studio = plans.find(plan => plan.key === 'studio')
    expect(studio?.prices.month?.promotion).toEqual({ amount: 960, off: 240 })
    expect(studio?.prices.year?.promotion).toBeUndefined()
  })

  test('every discount the backend gives by itself is in the catalog', () => {
    // backend.ts names them for the offers to stay and the invited friend; a name the catalog lacks gives nothing, silently.
    const given = [...readFileSync('templates/panels/backend/backend.ts', 'utf8').matchAll(/discount: '(\w+)'/g)].map(([, key]) => key!)
    expect(given.length).toBeGreaterThan(1)
    expect(Object.keys(catalogDefinition.discounts ?? {})).toEqual(expect.arrayContaining(given))
  })

  test('the first strip ticks the checklist\'s first task, for the one who started it', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t)
    const done = async (as: typeof ada) => (await as.query(fn<'query'>('backend:getActivation'), {}) as { tasks: { key: string, done: boolean }[] }).tasks.filter(task => task.done).map(task => task.key)
    expect(await done(ada)).toEqual([])
    await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' })
    expect(await done(ada)).toEqual(['start'])
    expect(await done(grace)).toEqual([])
  })

  test('an idea of the wrong length is refused on its field', async () => {
    const ada = await asUser(t)
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:create'), { idea: 'no' }))).toMatchObject({ code: 'invalid_input', data: { field: 'idea' } })
  })

  test('generate joins on a balance not read yet, is refused past the credits it can hold, and that strip stays a draft', async () => {
    // A new workspace's balance has not reached the deployment yet: the strip joins holding nothing, and its job's first step reads the balance.
    const grace = await asUser(t)
    const first = await grace.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await grace.mutation(fn<'mutation'>('strips:generate'), { id: first })
    expect(await strip(grace, first)).toMatchObject({ status: 'queued', jobId: expect.any(String) })

    // 100 credits hold three strips of 30; the fourth waits for more.
    const ada = await withCredits('delivered+credits@resend.dev')
    for (const idea of ['One', 'Two', 'Three']) {
      const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: `${idea} cat` }) as string
      await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    }
    const fourth = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'Four cats' }) as string
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:generate'), { id: fourth }))).toMatchObject({ code: 'insufficient_credits', data: { need: 30 } })
    expect(await strip(ada, fourth)).toMatchObject({ status: 'draft' })
    expect((await strip(ada, fourth))?.jobId).toBeUndefined()
  })

  test('a canceled strip gives its hold back: the balance is whole again', async () => {
    const ada = await withCredits('delivered+cancel@resend.dev')
    const before = await balance(ada)
    expect(before).toBeGreaterThanOrEqual(100)
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    const { jobId } = (await strip(ada, id))!
    expect(jobId).toBeTruthy()
    // Held while it waits in line.
    expect(await balance(ada)).toBe(before! - 30)
    // Nothing to try again while it waits.
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:retry'), { id }))).toMatchObject({ code: 'invalid_input', data: { reason: 'not_stopped' } })
    await ada.mutation(fn<'mutation'>('jobs:cancelJob'), { jobId })
    await drain()
    expect(await ada.query(fn<'query'>('jobs:getJob'), { jobId })).toMatchObject({ status: 'canceled' })
    expect(await balance(ada)).toBe(before)
    // The canceled strip is a draft again, to be drawn once more.
    expect(await strip(ada, id)).toMatchObject({ status: 'queued' })
    await ada.mutation(fn<'mutation'>('strips:retry'), { id })
    expect(await strip(ada, id)).toMatchObject({ status: 'draft', panels: [], cost: 30 })
    expect((await strip(ada, id))?.jobId).toBeUndefined()
  })

  test('a job that fails leaves no strip stranded: refunded, and drawn again after a retry', async () => {
    const ada = await withCredits('delivered+failed@resend.dev')
    const before = await balance(ada)
    // The model writes no caption: no panel to draw.
    answers.captions = '\n  \n'
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()
    const { jobId } = (await strip(ada, id))!
    expect(await ada.query(fn<'query'>('jobs:getJob'), { jobId })).toMatchObject({ status: 'failed' })
    expect(await strip(ada, id)).toMatchObject({ status: 'queued', panels: [] })
    expect(await balance(ada)).toBe(before)

    answers.captions = null
    await ada.mutation(fn<'mutation'>('strips:retry'), { id })
    expect(await strip(ada, id)).toMatchObject({ status: 'draft' })
    // The strip let go of that job: an administrator who puts it back in line draws nothing, and it costs nothing.
    const calls = answers.calls
    holdTheClock()
    const root = await administrator()
    await root.mutation(fn<'mutation'>('jobs:retryJob'), { jobId })
    await drain()
    expect(await ada.query(fn<'query'>('jobs:getJob'), { jobId })).toMatchObject({ status: 'failed' })
    expect(answers.calls).toBe(calls)
    expect(await balance(ada)).toBe(before)
    holdTheClock()
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ status: 'ready', panels: [expect.anything()] })
    expect(await balance(ada)).toBe(before! - 30)
  })

  test('a job that fails on its last panel leaves none of the ones it drew: they are deleted with the refund', async () => {
    registerTesting()
    const ada = await withCredits('delivered+partial@resend.dev')
    const before = await balance(ada)
    answers.captions = 'First\nSecond\nThird'
    answers.refused = 'Third'
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    const files = () => t.query(backend().testing.files, {})
    await drain()
    const { jobId } = (await strip(ada, id))!
    expect(await ada.query(fn<'query'>('jobs:getJob'), { jobId })).toMatchObject({ status: 'failed' })
    expect(await balance(ada)).toBe(before)
    expect(await t.run(async ctx => ctx.db.get(id as never))).toMatchObject({ status: 'queued', panels: [] })
    expect(await files()).toBe(0)

    // Tried again, the strip is drawn whole.
    answers.refused = null
    await ada.mutation(fn<'mutation'>('strips:retry'), { id })
    holdTheClock()
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ status: 'ready', panels: [{ caption: 'First' }, { caption: 'Second' }, { caption: 'Third' }] })
    expect(await files()).toBe(3)
  })

  test('a strip shows its panels once it is ready, and takes none after its job was stopped', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'queued', jobId: 'job_1' } as never))
    const save = async (index: number, last: boolean) => {
      const imageId = await storeImage(ada.workspaceId)
      await t.mutation(internalFn<'mutation'>('strips:savePanel'), { stripId: id, jobId: 'job_1', imageId, caption: `Panel ${index}`, index, last })
      return imageId
    }
    const drawn = await save(0, false)
    expect(await strip(ada, id)).toMatchObject({ status: 'queued', panels: [] })
    expect(await ada.query(fn<'query'>('strips:list'), {})).toMatchObject([{ panels: [] }])
    await t.mutation(internalFn<'mutation'>('strips:dropPanels'), { stripId: id, jobId: 'job_1' })
    expect(await stored(drawn)).toBe(false)
    // The step that was drawing when the job stopped.
    expect(await stored(await save(1, true))).toBe(false)
    expect(await strip(ada, id)).toMatchObject({ status: 'queued', panels: [] })
  })

  test('a strip whose job the queue no longer keeps can be drawn again', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    // Queued for a job that ended over 30 days ago: the queue deleted its row.
    const panel = await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'queued', jobId: 'job_gone', panels: [{ imageId: panel, caption: 'Surf' }] } as never))
    await ada.mutation(fn<'mutation'>('strips:retry'), { id })
    expect(await strip(ada, id)).toMatchObject({ status: 'draft', panels: [] })
    expect(await stored(panel)).toBe(false)
    // A draft has no job to retry.
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:retry'), { id }))).toMatchObject({ code: 'invalid_input', data: { reason: 'not_stopped' } })
  })

  test('a share link is a member\'s: once its author leaves the workspace it reads nothing, and they make no new one', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready' } as never))
    const enable = () => ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id })
    const { url } = await enable() as { url: string }
    const read = () => t.query(fn<'query'>('strips:shared'), { token: url.split('/').pop()! })
    expect(await read()).toMatchObject({ idea: 'A cat learns to surf' })
    await t.mutation(adapter().deleteOne, { input: { model: 'member', where: [{ field: 'userId', value: ada.userId }] } } as never)
    expect(await read()).toBeNull()
    expect(await refusal(enable())).toMatchObject({ code: 'forbidden', data: { reason: 'cannot_share' } })
  })

  test('a shared strip\'s pictures have addresses that end, so a link turned off takes them along', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const imageId = await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready', panels: [{ imageId, caption: 'Surf' }] } as never))
    const { url } = await ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id }) as { url: string }
    const read = () => t.query(fn<'query'>('strips:shared'), { token: url.split('/').pop()! }) as Promise<{ panels: Array<{ url: string }> } | null>
    const address = new URL((await read())!.panels[0]!.url)
    // The route streams the file from the deployment's storage.
    const network = fetch
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => input === await t.query(backend().storage.url, { storageId: imageId }) ? new Response(TEST_IMAGE_PNG.slice()) : network(input, init))
    const open = async () => (await t.fetch(`${address.pathname}${address.search}`)).status
    expect(await open()).toBe(200)
    await ada.mutation(fn<'mutation'>('backend:revokeShareLink'), { table: 'strips', id })
    expect(await read()).toBeNull()
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.now() + 3 * 3600_000 + 1000 })
    expect(await open()).toBe(404)
    // The picture itself is still there for the workspace.
    expect(await stored(imageId)).toBe(true)
  })

  test('a decision reversed on appeal shows the strip again, to its workspace and by its link', async () => {
    const ada = await asUser(t, { email: 'delivered+appeal@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready' } as never))
    const { url } = await ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id }) as { url: string }
    const seen = async () => [
      await strip(ada, id) !== null,
      (await ada.query(fn<'query'>('strips:find'), { query: 'surf' }) as unknown[]).length === 1,
      await t.query(fn<'query'>('strips:shared'), { token: url.split('/').pop()! }) !== null,
    ]
    expect(await seen()).toEqual([true, true, true])
    holdTheClock()
    await (await asUser(t)).mutation(fn<'mutation'>('backend:reportContent'), { subject: { table: 'strips', id }, reason: 'abuse' })
    const root = await asUser(t, { role: 'admin', signInMethod: 'passkey' })
    await root.mutation(fn<'mutation'>('backend:decideReport'), { subject: { table: 'strips', id }, action: 'hide', reason: 'Looks like harassment.' })
    await drain()
    expect(await seen()).toEqual([false, false, false])
    const token = /#appeal=([\w-]+)/.exec(JSON.stringify(mail))![1]!
    await t.mutation(fn<'mutation'>('backend:appealDecision'), { token, text: 'The cat is my own.' })
    const again = await asUser(t, { role: 'admin', signInMethod: 'passkey' })
    const { appeals } = await again.query(fn<'query'>('backend:getAdminReports'), {}) as { appeals: Array<{ id: string }> }
    expect(await again.mutation(fn<'mutation'>('backend:decideAppeal'), { appealId: appeals[0]!.id, outcome: 'reverse', reason: 'It is their own.' })).toEqual({ restored: true })
    expect(await seen()).toEqual([true, true, true])
  })

  test('a deleted strip frees its files, and takes its link, its notifications and its room along', async () => {
    const ada = await withCredits('delivered+delete@resend.dev')
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const files = [await storeImage(ada.workspaceId), await storeImage(ada.workspaceId, TEST_IMAGE_PNG.map((byte, index) => index === TEST_IMAGE_PNG.length - 20 ? byte ^ 1 : byte))]
    const usage = () => (t as unknown as { runInComponent: (path: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<number>) => Promise<number> })
      .runInComponent('backend', async ctx => (await ctx.db.query('fileUsage').collect()).find(row => row.holder === ada.workspaceId)?.files as number ?? 0)
    const before = await usage()
    holdTheClock()
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()
    await t.run(async ctx => ctx.db.patch(id as never, { photoId: files[0] } as never))
    const drawn = (await strip(ada, id))!
    expect(drawn).toMatchObject({ status: 'ready', canDelete: true })
    expect(await usage()).toBe(before + drawn.panels.length)
    const { url } = await ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id }) as { url: string }
    const { roomToken } = await ada.mutation(fn<'mutation'>('backend:sendHeartbeat'), { roomId: `strip:${id}`, userId: ada.userId, sessionId: 'tab', interval: 10_000 }) as { roomToken: string }
    holdTheClock()
    await ada.mutation(fn<'mutation'>('strips:remove'), { id })
    await drain()
    expect(await strip(ada, id)).toBeNull()
    for (const file of [files[0]!, ...drawn.panels.map(panel => panel.imageId)]) expect(await stored(file)).toBe(false)
    // The other file is no strip's.
    expect([await stored(files[1]!), await usage()]).toEqual([true, before - 1])
    expect(await t.query(fn<'query'>('strips:shared'), { token: url.split('/').pop()! })).toBeNull()
    await expect(ada.query(fn<'query'>('backend:listRoomMembers'), { roomToken })).rejects.toThrow(/not in this room/)
    // A second press finds nothing of the workspace's.
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:remove'), { id }))).toMatchObject({ code: 'forbidden', data: { reason: 'other_workspace' } })
  })

  test('its author, an owner and an administrator of the workspace may delete a strip, and nobody else', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t, { workspace: ada.workspaceId! })
    const alan = await asUser(t)
    const start = async (author: Caller) => await author.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const remove = (caller: Caller, id: string) => refusal(caller.mutation(fn<'mutation'>('strips:remove'), { id }))
    const adas = await start(ada)
    expect(await strip(grace, adas)).toMatchObject({ canDelete: false })
    expect(await remove(grace, adas)).toMatchObject({ code: 'forbidden', data: { reason: 'not_yours' } })
    expect(await remove(alan, adas)).toMatchObject({ code: 'forbidden', data: { reason: 'other_workspace' } })
    expect(await remove(grace, await start(grace))).toBeNull()
    expect(await remove(ada, await start(grace))).toBeNull()
    await t.mutation(adapter().updateOne, { input: { model: 'member', where: [{ field: 'organizationId', value: ada.workspaceId! }, { field: 'userId', value: grace.userId }], update: { role: 'admin' } } })
    expect(await strip(grace, adas)).toMatchObject({ canDelete: true })
    expect(await remove(grace, adas)).toBeNull()
  })

  test('a strip that waits or draws is not deleted until its job is canceled', async () => {
    const ada = await withCredits('delivered+busy@resend.dev')
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    const remove = () => refusal(ada.mutation(fn<'mutation'>('strips:remove'), { id }))
    expect(await remove()).toMatchObject({ code: 'invalid_input', data: { reason: 'still_drawing' } })
    await ada.mutation(fn<'mutation'>('jobs:cancelJob'), { jobId: (await strip(ada, id))!.jobId! })
    expect(await remove()).toBeNull()
    await drain()
    expect(await strip(ada, id)).toBeNull()
  })

  test('a reported strip is kept until it is decided, and a hidden one for the appeal', async () => {
    const ada = await asUser(t, { email: 'delivered+kept@resend.dev' })
    const start = async () => await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const remove = (id: string) => refusal(ada.mutation(fn<'mutation'>('strips:remove'), { id }))
    const decide = async (id: string, action: 'hide' | 'dismiss') => (await administrator()).mutation(fn<'mutation'>('backend:decideReport'), { subject: { table: 'strips', id }, action, reason: 'Looked at.' })
    const reported = { code: 'forbidden', data: { reason: 'reported' } }
    holdTheClock()
    const [fine, bad, noticed] = [await start(), await start(), await start()]
    const reader = await asUser(t)
    for (const id of [fine, bad]) await reader.mutation(fn<'mutation'>('backend:reportContent'), { subject: { table: 'strips', id }, reason: 'abuse' })
    // Nobody signed in: the public form's notice names the strip.
    await t.action(fn<'action'>('backend:sendNotice'), { url: `${SITE}/strips/${noticed}`, subject: { table: 'strips', id: noticed }, reason: 'intimate', details: 'It shows me.', name: 'Grace Hopper', email: 'delivered+notice@resend.dev', goodFaith: true, signature: 'Grace Hopper' })
    for (const id of [fine, bad, noticed]) expect(await remove(id)).toMatchObject(reported)
    await decide(fine, 'dismiss')
    await decide(bad, 'hide')
    await decide(noticed, 'dismiss')
    expect([await remove(fine), await remove(noticed)]).toEqual([null, null])
    expect(await remove(bad)).toMatchObject({ code: 'forbidden', data: { reason: 'hidden' } })
    await drain()
  })

  test('a queued strip with no job at all can be drawn again', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'queued' } as never))
    await ada.mutation(fn<'mutation'>('strips:retry'), { id })
    expect(await strip(ada, id)).toMatchObject({ status: 'draft', panels: [] })
  })

  test('the list and the search show each strip\'s pictures', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const imageId = await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready', panels: [{ imageId, caption: 'Surf' }] } as never))
    const shown = [{ _id: id, panels: [{ caption: 'Surf', url: expect.stringMatching(/^https?:/) }] }]
    expect(await ada.query(fn<'query'>('strips:list'), {})).toMatchObject(shown)
    expect(await ada.query(fn<'query'>('strips:find'), { query: 'cat' })).toMatchObject(shown)
  })

  test('a panel saved twice is one panel, and one announcement', async () => {
    const ada = await asUser(t, { email: 'delivered+twice@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    // Queued for a job, as generate leaves it.
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'queued', jobId: 'job_1' } as never))
    const first = await storeImage(ada.workspaceId)
    const second = await storeImage(ada.workspaceId)
    holdTheClock()
    const save = (imageId: string) => t.mutation(internalFn<'mutation'>('strips:savePanel'), { stripId: id, jobId: 'job_1', imageId, caption: 'Surf', index: 0, last: true })
    await save(first)
    // The step ran again after a restart.
    await save(second)
    // A job the strip let go of draws nothing onto it either.
    const stale = await storeImage(ada.workspaceId)
    await t.mutation(internalFn<'mutation'>('strips:savePanel'), { stripId: id, jobId: 'job_0', imageId: stale, caption: 'Old', index: 0, last: true })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ status: 'ready', panels: [{ imageId: first }] })
    expect(await stored(second)).toBe(false)
    expect(await stored(stale)).toBe(false)
    const inbox = await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ type: string }> }
    expect(inbox.page.filter(item => item.type === 'app.strip_ready')).toHaveLength(1)
    expect(mail.filter(message => message.subject === 'Your strip is ready')).toHaveLength(1)
  })

  test('a cache panel saved twice is one panel', async () => {
    await t.run(async ctx => ctx.db.insert('cannedStrips', { ideaId: 'surfing-cat', jobId: 'seed_1', panels: [], ready: false }))
    const first = await storeImage()
    const second = await storeImage()
    const save = (imageId: string, index: number, last: boolean) => t.mutation(internalFn<'mutation'>('demo:cachePanel'), { ideaId: 'surfing-cat', jobId: 'seed_1', imageId, caption: 'Surf', index, last })
    await save(first, 0, false)
    // The step ran again after a restart.
    await save(second, 0, false)
    const [row] = await t.run(async ctx => ctx.db.query('cannedStrips').collect())
    expect(row).toMatchObject({ panels: [{ imageId: first }], ready: false })
    expect(await stored(second)).toBe(false)
  })

  test('the ready email follows the author\'s channels', async () => {
    const ada = await withCredits('delivered+channels@resend.dev')
    // The kind offers each channel, and the author turns email off.
    const kinds = await ada.query(fn<'query'>('backend:getNotificationChannels'), {}) as Array<{ type: string, channels: Array<{ channel: string }> }>
    expect(kinds.find(kind => kind.type === 'app.strip_ready')?.channels.map(choice => choice.channel)).toEqual(['app', 'email', 'push'])
    await ada.mutation(fn<'mutation'>('backend:setNotificationChannel'), { type: 'app.strip_ready', channel: 'email', enabled: false })
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ status: 'ready' })
    const inbox = await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ type: string }> }
    expect(inbox.page).toContainEqual(expect.objectContaining({ type: 'app.strip_ready' }))
    expect(mail.filter(message => message.subject === 'Your strip is ready')).toEqual([])
  })

  test('writes each account\'s email in its own language, of the five the package translates', async () => {
    // Through the glob the app runs on, as a module of the template: its imports resolve as an app's do.
    const { backend: { email } } = await modules[`${PANELS}backend.ts`]!() as { backend: { email: { locales: readonly string[], render: (name: 'gift', data: Record<string, unknown>, options: { locale: string }) => Promise<{ subject: string, html?: string }> } } }
    expect(email.locales).toEqual(['en', 'de', 'es', 'fr', 'ru'])
    // The try kit's gift recipient reads German.
    const gift = await email.render('gift', { recipientEmail: 'delivered+trygiftrecipient@resend.dev', purchaserName: 'Gus Giver', item: '100 credits', claimUrl: `${SITE}/` }, { locale: 'de' })
    expect(gift.subject).toContain('Geschenk')
    expect(gift.html).toContain('lang="de"')
  })

  test('an account\'s strips are in its export, and its erasure deletes them', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t, { email: 'delivered+erase@resend.dev' })
    const grace = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const kept = await grace.mutation(fn<'mutation'>('strips:create'), { idea: 'A dog learns to ski' }) as string
    holdTheClock()
    await ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId })
    await drain()
    expect(await t.query(internalFn<'query'>('strips:exportFor'), { userId: ada.userId })).toEqual([
      expect.objectContaining({ id, idea: 'A cat learns to surf', status: 'draft', photoId, panels: [] }),
    ])
    holdTheClock()
    await t.mutation(internalFn<'mutation'>('strips:forgetFor'), { userId: ada.userId, email: 'delivered+erase@resend.dev' })
    await drain()
    expect(await t.run(async ctx => ctx.db.get(id as never))).toBeNull()
    expect(await t.query(backend().testing.exists, { id: photoId })).toBe(false)
    // Another author's strip stays, and an address alone has none.
    expect(await strip(grace, kept)).toMatchObject({ idea: 'A dog learns to ski' })
    expect(await t.mutation(internalFn<'mutation'>('strips:forgetFor'), { email: 'nobody@example.com' })).toEqual({ done: true })
  })

  test('a deleted workspace takes its strips and their photos along, and no other\'s', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t)
    const grace = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const kept = await grace.mutation(fn<'mutation'>('strips:create'), { idea: 'A dog learns to ski' }) as string
    holdTheClock()
    await ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId })
    await drain()
    const { workspaceId } = await t.run(async ctx => ctx.db.get(id as never)) as unknown as { workspaceId: string }
    await t.mutation(internalFn<'mutation'>('strips:eraseFor'), { workspaceId })
    expect(await t.run(async ctx => ctx.db.get(id as never))).toBeNull()
    expect(await t.query(backend().testing.exists, { id: photoId })).toBe(false)
    expect(await strip(grace, kept)).toMatchObject({ idea: 'A dog learns to ski' })
  })

  test('a canned idea off the demo is a suggestion, drawn like any other', async () => {
    await seedCache()
    const ada = await withCredits('delivered+suggestion@resend.dev')
    const before = await balance(ada)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
    expect(await strip(ada, id)).toMatchObject({ cost: 30 })
    holdTheClock()
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    const queued = (await strip(ada, id))!
    expect(queued.jobId).toBeTruthy()
    expect(await balance(ada)).toBe(before! - 30)
    await drain()
    const ready = (await strip(ada, id))!
    expect(ready).toMatchObject({ status: 'ready' })
    expect((ready as Strip & { cached?: boolean }).cached).toBeUndefined()
  })

  test('a removed intimate image takes the panels a strip shows along, and never the panels every canned copy shares', async () => {
    const ada = await asUser(t)
    const remove = async (panel: string, extra: { cached?: true, photoId?: string } = {}) => {
      const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
      await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready', panels: [{ imageId: panel, caption: 'Surf' }], ...extra } as never))
      holdTheClock()
      await t.action(fn<'action'>('backend:sendNotice'), { url: `${SITE}/strips/${id}`, subject: { table: 'strips', id }, reason: 'intimate', details: 'It shows me.', name: 'Grace Hopper', email: 'delivered+notice@resend.dev', goodFaith: true, signature: 'Grace Hopper' })
      // Signed in anew: the decision asks for a recent sign-in, and the last removal ran the clock on.
      const root = await asUser(t, { role: 'admin', signInMethod: 'passkey' })
      await root.mutation(fn<'mutation'>('backend:decideReport'), { subject: { table: 'strips', id }, action: 'hide', reason: 'An intimate image.', ground: 'illegal', removeCopies: true })
      await drain()
    }
    const canned = await storeImage()
    // Another picture than the panels, one byte of its pixels apart: a removal takes every identical file.
    const photoId = await storeImage(ada.workspaceId, TEST_IMAGE_PNG.map((byte, index) => index === TEST_IMAGE_PNG.length - 20 ? byte ^ 1 : byte))
    await remove(canned, { cached: true, photoId })
    expect([await stored(canned), await stored(photoId)]).toEqual([true, false])
    const drawn = await storeImage(ada.workspaceId)
    await remove(drawn)
    expect(await stored(drawn)).toBe(false)
  })

  test('only a draft takes a photo: a strip keeps the one it was drawn from', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const calls = answers.calls
    for (const status of ['queued', 'ready']) {
      await t.run(async ctx => ctx.db.patch(id as never, { status, photoId: 'the-first' } as never))
      const refused = { code: 'invalid_input', data: { field: 'id', reason: 'already_generated' } }
      expect(await refusal(ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId }))).toMatchObject(refused)
      // Queued while the classifier read the photo.
      expect(await refusal(t.mutation(internalFn<'mutation'>('strips:keepPhoto'), { id, photoId, userId: ada.userId, workspaceId: ada.workspaceId! }))).toMatchObject(refused)
    }
    expect(answers.calls).toBe(calls)
    expect(await t.run(async ctx => ctx.db.get(id as never))).toMatchObject({ photoId: 'the-first' })
  })

  test('a hidden strip is neither drawn nor given a photo', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await withCredits('delivered+hidden@resend.dev')
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { hidden: true } as never))
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:generate'), { id }))).toMatchObject({ code: 'forbidden', data: { reason: 'hidden' } })
    holdTheClock()
    expect(await refusal(ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId }))).toMatchObject({ code: 'forbidden', data: { reason: 'hidden' } })
    await drain()
    expect(await t.run(async ctx => ctx.db.get(id as never))).toMatchObject({ status: 'draft' })
    expect((await t.run(async ctx => ctx.db.get(id as never)) as { photoId?: string }).photoId).toBeUndefined()
  })

  test('a full quota still lets a new photo take the old one\'s place', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    // 200 files, the most a workspace may hold: the photo the strip has, and panels.
    const old = await storeImage(ada.workspaceId)
    for (let n = 1; n < 200; n++) await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(id as never, { photoId: old } as never))
    holdTheClock()
    await t.mutation(internalFn<'mutation'>('strips:keepPhoto'), { id, photoId, userId: ada.userId, workspaceId: ada.workspaceId! })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ photoId })
    expect([await stored(old), await stored(photoId)]).toEqual([false, true])
  })

  test('checks of a photo spend the AI limit, and past it the classifier reads nothing', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready' } as never))
    // Refused as the strip is drawn already, each try takes a turn all the same: ten at once is the most.
    const attach = () => refusal(ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId }))
    for (let n = 0; n < 10; n++) expect(await attach()).toMatchObject({ code: 'invalid_input' })
    const calls = answers.calls
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'draft' } as never))
    expect(await attach()).toMatchObject({ code: 'rate_limited' })
    expect(answers.calls).toBe(calls)
  })

  test('a photo is kept once moderation passed, and its owner\'s workspace sees it', async () => {
    // Registering the test-only module starts the component afresh: upload before anyone signs in.
    const photoId = await upload(TEST_IMAGE_PNG)
    const ada = await asUser(t)
    const grace = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    holdTheClock()
    // Another workspace cannot put its photo on this strip, and the
    // classifier never reads it for them.
    const calls = answers.calls
    expect(await refusal(grace.action(fn<'action'>('strips:attachPhoto'), { id, photoId }))).toMatchObject({ code: 'forbidden' })
    expect(answers.calls).toBe(calls)
    await ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ photoId })
    // A file kept already, this photo or a panel, is no new upload: refused
    // before the classifier reads it, and left where it is.
    const panel = await storeImage(ada.workspaceId)
    const other = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A dog learns to ski' }) as string
    const checked = answers.calls
    for (const kept of [photoId, panel]) {
      expect(await refusal(ada.action(fn<'action'>('strips:attachPhoto'), { id: other, photoId: kept }))).toMatchObject({ code: 'invalid_input', data: { reason: 'upload_claimed' } })
    }
    expect(answers.calls).toBe(checked)
    expect(await stored(panel)).toBe(true)
    expect(await strip(ada, id)).toMatchObject({ photoId })
    expect(await ada.query(fn<'query'>('backend:getFileUrl'), { storageId: photoId })).toEqual(expect.any(String))
    expect(await grace.query(fn<'query'>('backend:getFileUrl'), { storageId: photoId })).toBeNull()
  })

  test('a strip\'s room lets in its workspace\'s members, read fresh, and a removed member leaves its rooms only', async () => {
    const ada = await asUser(t, { name: 'Ada' })
    const grace = await asUser(t, { name: 'Grace', workspace: ada.workspaceId! })
    const alan = await asUser(t, { name: 'Alan' })
    const own = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const theirs = await alan.mutation(fn<'mutation'>('strips:create'), { idea: 'A dog learns to ski' }) as string
    const join = async (caller: Caller, id: string) => (await caller.mutation(fn<'mutation'>('backend:sendHeartbeat'), { roomId: `strip:${id}`, userId: caller.userId, sessionId: `tab-${caller.userId}`, interval: 10_000 }) as { roomToken: string }).roomToken
    const people = async (caller: Caller, roomToken: string) => (await caller.query(fn<'query'>('backend:listRoomMembers'), { roomToken }) as Array<{ userId: string }>).map(person => person.userId).sort()
    const leave = async (workspaceId: string, userId: string) => {
      holdTheClock()
      await t.mutation(internalFn<'mutation'>('presence:leaveWorkspace'), { workspaceId, userId })
      await drain()
    }
    expect(await refusal(join(alan, own))).toMatchObject({ code: 'forbidden' })
    const room = await join(ada, own)
    await join(grace, own)
    const alans = await join(alan, theirs)
    expect(await people(ada, room)).toEqual([ada.userId, grace.userId].sort())
    // Grace is removed from the workspace: her member row goes, and
    // The `'member:removed'` hook (backend.ts) runs leaveWorkspace.
    await t.mutation(adapter().deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: ada.workspaceId! }, { field: 'userId', value: grace.userId }] } })
    await leave(ada.workspaceId!, grace.userId)
    expect(await people(ada, room)).toEqual([ada.userId])
    await expect(grace.query(fn<'query'>('backend:listRoomMembers'), { roomToken: room })).rejects.toThrow(/not in this room/)
    // Her sign-in still names the workspace, but the member table does not.
    expect(await refusal(join(grace, own))).toMatchObject({ code: 'forbidden' })
    // Leaving one workspace leaves another workspace's rooms alone.
    await leave(ada.workspaceId!, alan.userId)
    expect(await people(alan, alans)).toEqual([alan.userId])
  })

  test('a removed member leaves every room of the workspace, however many other rooms they are in', async () => {
    const ada = await asUser(t)
    const grace = await asUser(t, { workspace: ada.workspaceId! })
    const ids: string[] = []
    // More strips than one call goes through.
    for (let n = 0; n < 60; n++) ids.push(await ada.mutation(fn<'mutation'>('strips:create'), { idea: `Strip ${n}` }) as string)
    const join = async (id: string) => (await grace.mutation(fn<'mutation'>('backend:sendHeartbeat'), { roomId: `strip:${id}`, userId: grace.userId, sessionId: `tab-${id}`, interval: 10_000 }) as { roomToken: string }).roomToken
    const tokens = [await join(ids[0]!), await join(ids[59]!)]
    // Rooms of other places, enough to fill any list of the rooms they are in.
    const presence = (componentsGeneric() as unknown as { presence: { public: { heartbeat: FunctionReference<'mutation', 'internal'> } } }).presence
    for (let n = 0; n < 1000; n++) await t.mutation(presence.public.heartbeat, { roomId: `board:${n}`, userId: grace.userId, sessionId: `other-${n}`, interval: 10_000 })
    await t.mutation(adapter().deleteOne, { input: { model: 'member', where: [{ field: 'organizationId', value: ada.workspaceId! }, { field: 'userId', value: grace.userId }] } })
    holdTheClock()
    await t.mutation(internalFn<'mutation'>('presence:leaveWorkspace'), { workspaceId: ada.workspaceId!, userId: grace.userId })
    await t.finishInProgressScheduledFunctions()
    vi.advanceTimersByTime(1)
    await drain()
    for (const roomToken of tokens) await expect(grace.query(fn<'query'>('backend:listRoomMembers'), { roomToken })).rejects.toThrow(/not in this room/)
  }, 60_000)

  test('a deleted strip\'s room goes with it: who was in it is forgotten, and its token lists nobody', async () => {
    const ada = await asUser(t)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const { roomToken } = await ada.mutation(fn<'mutation'>('backend:sendHeartbeat'), { roomId: `strip:${id}`, userId: ada.userId, sessionId: 'tab', interval: 10_000 }) as { roomToken: string }
    expect(await ada.query(fn<'query'>('backend:listRoomMembers'), { roomToken })).toHaveLength(1)
    holdTheClock()
    await t.mutation(internalFn<'mutation'>('strips:eraseFor'), { workspaceId: ada.workspaceId! })
    await drain()
    await expect(ada.query(fn<'query'>('backend:listRoomMembers'), { roomToken })).rejects.toThrow(/not in this room/)
    const presence = (componentsGeneric() as unknown as { presence: { public: { listUser: FunctionReference<'query', 'internal'> } } }).presence
    expect(await t.query(presence.public.listUser, { userId: ada.userId })).toEqual([])
  })

  test('a drawn strip ends ready: its panels stored, the author notified, the email queued', async () => {
    const ada = await withCredits('delivered+ready@resend.dev')
    const before = await balance(ada)
    holdTheClock()
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    await drain()

    const ready = (await strip(ada, id))!
    expect(ready.status).toBe('ready')
    // The mock writes one caption line, and draws a PNG for the image model.
    expect(ready.panels).toHaveLength(1)
    expect(ready.panels[0]!.caption).toContain('A cat learns to surf')
    expect(await ada.query(fn<'query'>('jobs:getJob'), { jobId: ready.jobId })).toMatchObject({ status: 'done' })
    // Charged when it started.
    expect(await balance(ada)).toBe(before! - 30)
    // The panel is a stored image, the workspace's file in the package's
    // storage, with its URL for the members of the workspace.
    expect(ready.panels[0]!.url).toEqual(expect.any(String))
    expect(await t.query(backend().storage.served, { storageId: ready.panels[0]!.imageId })).toMatchObject({ contentType: 'image/png' })
    expect(await ada.query(fn<'query'>('backend:getFileUrl'), { storageId: ready.panels[0]!.imageId })).toEqual(expect.any(String))
    expect(await t.run(async ctx => ctx.storage.getUrl(ready.panels[0]!.imageId as never))).toBeNull()

    // The strip_ready event reached the inbox, linking to the strip.
    const inbox = await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ type: string, link?: string }> }
    expect(inbox.page).toContainEqual(expect.objectContaining({ type: 'app.strip_ready', link: `/strips/${id}` }))

    // The ready email went to the author.
    expect(mail).toContainEqual(expect.objectContaining({ subject: 'Your strip is ready' }))
    expect(JSON.stringify(mail.find(message => message.subject === 'Your strip is ready')?.to)).toContain('delivered+ready@resend.dev')

    // A shared link reads the finished strip for anyone; an unknown token reads nothing.
    const { url: link } = await ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id }) as { url: string }
    const token = link.split('/').pop()!
    expect(await t.query(fn<'query'>('strips:shared'), { token })).toMatchObject({ id, idea: 'A cat learns to surf', mine: false, panels: [{ url: expect.any(String) }] })
    // Its author has nothing to report.
    expect(await ada.query(fn<'query'>('strips:shared'), { token })).toMatchObject({ mine: true })
    // Its reader reports it by that id, from another workspace too.
    const reader = await asUser(t, { email: 'delivered+reader@resend.dev' })
    expect(await reader.query(fn<'query'>('strips:shared'), { token })).toMatchObject({ mine: false })
    expect(await reader.query(fn<'query'>('strips:get'), { id })).toBeNull()
    expect(await reader.mutation(fn<'mutation'>('backend:reportContent'), { subject: { table: 'strips', id }, reason: 'spam' })).toBeNull()
    expect(await t.query(fn<'query'>('strips:shared'), { token: 'not-a-token' })).toBeNull()
  })

  test('removing an intimate image takes the drawn panels with it, not the photo alone', async () => {
    const ada = await asUser(t, { email: 'delivered+removal@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    const imageId = await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(id as never, { status: 'ready', panels: [{ imageId, caption: 'The first wave' }] } as never))
    expect(await stored(imageId)).toBe(true)
    holdTheClock()
    await removeIntimate(id)
    await drain()
    expect(await strip(ada, id)).toBeNull()
    expect(await stored(imageId)).toBe(false)
  })

  test('an administrator reads a reported strip of any workspace, and a won appeal shows it again', async () => {
    const ada = await asUser(t, { email: 'delivered+appeals@resend.dev' })
    const grace = await asUser(t)
    const root = await asUser(t, { role: 'admin' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await grace.mutation(fn<'mutation'>('backend:reportContent'), { subject: { table: 'strips', id }, reason: 'abuse' })

    // The strip is in no workspace of the administrator's: only `review` reads it, and only for them.
    expect(await strip(root, id)).toBeNull()
    expect(await review(root, id)).toEqual({ idea: 'A cat learns to surf', hidden: false, photoUrl: null, panels: [] })
    expect(await review(root, 'not-a-strip')).toBeNull()
    expect(await refusal(review(grace, id))).toMatchObject({ code: 'forbidden' })
    expect(await refusal(review(ada, id))).toMatchObject({ code: 'forbidden' })

    holdTheClock()
    await root.mutation(fn<'mutation'>('backend:decideReport'), { subject: { table: 'strips', id }, action: 'hide', reason: 'Harassment.' })
    await drain()
    expect(await strip(ada, id)).toBeNull()
    expect(await review(root, id)).toMatchObject({ hidden: true })

    // The author appeals from the link in the email, and is right.
    const token = /#appeal=([\w-]+)/.exec(JSON.stringify(mail))![1]!
    await t.mutation(fn<'mutation'>('backend:appealDecision'), { token, text: 'It is a cat.' })
    const { appeals } = await root.query(fn<'query'>('backend:getAdminReports'), {}) as { appeals: Array<{ id: string }> }
    await root.mutation(fn<'mutation'>('backend:decideAppeal'), { appealId: appeals[0]!.id, outcome: 'reverse', reason: 'It is a cat.' })
    expect(await strip(ada, id)).toMatchObject({ idea: 'A cat learns to surf' })
    // The search finds it too: the field is gone, not `false`.
    expect(await ada.query(fn<'query'>('strips:find'), { query: 'surf' })).toHaveLength(1)
  })
})

const internalFn = <Kind extends 'query' | 'mutation'>(path: string) => makeFunctionReference<Kind>(path) as unknown as FunctionReference<Kind, 'internal'>

/** The demo's cache, as the seed job leaves it: one drawn panel for the canned idea, the app's own file. */
async function seedCache(ideaId = 'surfing-cat'): Promise<string> {
  const imageId = await storeImage()
  await t.run(async ctx => ctx.db.insert('cannedStrips', { ideaId, panels: [{ imageId, caption: 'A cat on a board' }], ready: true }))
  return imageId
}

describe('templates/panels/backend and who may sign up', () => {
  test('starts open to everyone, and an administrator closes and opens it again', async () => {
    const phase = () => t.query(fn<'query'>('backend:getAccessPhase'), {})
    // Nothing is stored yet, as on a deployment from before the phases: the first one listed holds.
    expect(await phase()).toEqual({ phase: 'public', phases: ['public', 'invite-only', 'early-access'] })
    const root = await administrator()
    for (const next of ['invite-only', 'early-access', 'public']) {
      await root.mutation(fn<'mutation'>('backend:setAccessPhase'), { phase: next })
      expect(await phase()).toMatchObject({ phase: next })
    }
    const ada = await asUser(t)
    expect(await refusal(ada.mutation(fn<'mutation'>('backend:setAccessPhase'), { phase: 'invite-only' }))).toMatchObject({ code: 'forbidden' })
  })
})

describe('templates/panels/backend as the public demo', () => {
  beforeEach(() => {
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
  })
  afterEach(() => {
    vi.stubEnv('BACKEND_ENVIRONMENT', '')
  })

  test('says what the pages fit: the demo, sharing off, own ideas behind a passkey', async () => {
    await seedCache()
    expect(await t.query(fn<'query'>('demo:status'), {})).toMatchObject({
      demo: true,
      sharing: false,
      ownIdeaNeedsPasskey: true,
      ideas: expect.arrayContaining([{ id: 'surfing-cat', idea: 'A cat learns to surf', ready: true }, expect.objectContaining({ ready: false })]),
    })
    vi.stubEnv('BACKEND_ENVIRONMENT', '')
    expect(await t.query(fn<'query'>('demo:status'), {})).toMatchObject({ demo: false, sharing: true, ownIdeaNeedsPasskey: false })
  })

  test('copies a canned idea the demo drew: ready at once, no job, no model call, no credits', async () => {
    const imageId = await seedCache()
    // A new workspace, without a credit to its name.
    const ada = await asUser(t, { email: 'delivered+canned@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
    // Its button says what it costs: nothing.
    expect(await strip(ada, id)).toMatchObject({ cost: 0 })
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    const ready = (await strip(ada, id))!
    expect(ready).toMatchObject({ idea: 'A cat learns to surf', status: 'ready', cached: true, panels: [{ imageId, caption: 'A cat on a board', url: expect.any(String) }] })
    expect(ready.jobId).toBeUndefined()
    // The panel is the app's file: the strip's query reads it for the
    // workspace, the package's own read gives it to nobody.
    expect(await ada.query(fn<'query'>('backend:getFileUrl'), { storageId: imageId })).toBeNull()
    // Nothing reached a model: the day's AI costs are empty.
    expect(await t.query(backend().costs.summary, { since: 0 })).toMatchObject({ usd: 0, runs: 0 })
    // The author still hears it is ready.
    const inbox = await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ type: string }> }
    expect(inbox.page).toContainEqual(expect.objectContaining({ type: 'app.strip_ready' }))
    // An id that names no canned idea is refused on its field.
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'nope' }))).toMatchObject({ code: 'invalid_input', data: { field: 'ideaId' } })
  })

  test('announces an author\'s first free copy alone, however many they make', async () => {
    await seedCache()
    const ada = await asUser(t, { email: 'delivered+copies@resend.dev' })
    const grace = await asUser(t, { email: 'delivered+other@resend.dev' })
    holdTheClock()
    for (const author of [ada, ada, ada, grace]) {
      const id = await author.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
      await author.mutation(fn<'mutation'>('strips:generate'), { id })
      expect(await strip(author, id)).toMatchObject({ status: 'ready' })
      // Deleted, the first one still counts.
      await author.mutation(fn<'mutation'>('strips:remove'), { id })
    }
    await drain()
    const ready = mail.filter(message => message.subject === 'Your strip is ready').map(message => JSON.stringify(message.to))
    expect(ready).toHaveLength(2)
    expect(ready.filter(to => to.includes('delivered+copies@resend.dev'))).toHaveLength(1)
  })

  test('keeps the cache\'s panels when an intimate image is removed from a strip that copied them', async () => {
    const imageId = await seedCache()
    const ada = await asUser(t, { email: 'delivered+cannedremoval@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    // Decided off the demo, where an administrator needs no passkey: the strip is the same.
    vi.stubEnv('BACKEND_ENVIRONMENT', '')
    holdTheClock()
    // Nothing of it is its own, so there are no copies to delete with it.
    await removeIntimate(id, false)
    await drain()
    expect(await strip(ada, id)).toBeNull()
    expect(await stored(imageId)).toBe(true)
  })

  test('refuses to draw a canned idea the cache does not hold yet: no job, no model call', async () => {
    const ada = await withCredits('delivered+unready@resend.dev')
    const before = await balance(ada)
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'moon-bus' }) as string
    // No button: the strip says so.
    expect(await strip(ada, id)).toMatchObject({ cost: null })
    holdTheClock()
    expect(await refusal(ada.mutation(fn<'mutation'>('strips:generate'), { id }))).toMatchObject({ code: 'not_ready', data: { reason: 'idea_not_drawn' } })
    await drain()
    expect(await strip(ada, id)).toMatchObject({ status: 'draft' })
    expect((await strip(ada, id))?.jobId).toBeUndefined()
    expect(await balance(ada)).toBe(before)
    expect(await t.query(backend().costs.summary, { since: 0 })).toMatchObject({ usd: 0, runs: 0 })
  })

  test('refuses an idea of one\'s own without a passkey session, and takes it with one', async () => {
    const coded = await asUser(t, { signInMethod: 'email-otp' })
    expect(await refusal(coded.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }))).toMatchObject({ code: 'forbidden', data: { reason: 'passkey_required' } })
    // A canned idea needs no passkey.
    expect(await coded.mutation(fn<'mutation'>('strips:create'), { ideaId: 'moon-bus' })).toEqual(expect.any(String))

    const passkey = await asUser(t, { signInMethod: 'passkey' })
    const id = await passkey.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    expect(await strip(passkey, id)).toMatchObject({ idea: 'A cat learns to surf', status: 'draft' })
  })

  test('shares nothing: turning a link on is refused', async () => {
    await seedCache()
    const ada = await asUser(t, { email: 'delivered+share@resend.dev' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id })
    expect(await strip(ada, id)).toMatchObject({ status: 'ready' })
    expect(await refusal(ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id }))).toMatchObject({ code: 'forbidden', data: { reason: 'cannot_share' } })
    // Off the demo, the same strip shares.
    vi.stubEnv('BACKEND_ENVIRONMENT', '')
    expect(await ada.mutation(fn<'mutation'>('backend:enableShareLink'), { table: 'strips', id })).toMatchObject({ url: expect.stringContaining(`${SITE}/s/`) })
  })

  test('the nightly reset deletes strips older than a day with their files, and keeps the cache', async () => {
    const photoId = await upload(TEST_IMAGE_PNG)
    const cacheImage = await seedCache()
    const ada = await asUser(t, { email: 'delivered+reset@resend.dev', signInMethod: 'passkey' })
    const canned = await ada.mutation(fn<'mutation'>('strips:create'), { ideaId: 'surfing-cat' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id: canned })
    const own = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    holdTheClock()
    await ada.action(fn<'action'>('strips:attachPhoto'), { id: own, photoId })
    await drain()
    // A panel of its own, the workspace's, as the job saves one.
    const ownImage = await storeImage(ada.workspaceId)
    await t.run(async ctx => ctx.db.patch(own as never, { status: 'queued', jobId: 'job_own' } as never))
    await t.mutation(internalFn<'mutation'>('strips:savePanel'), { stripId: own, jobId: 'job_own', imageId: ownImage, caption: 'Surf', index: 0, last: true })
    const photoUrl = () => ada.query(fn<'query'>('backend:getFileUrl'), { storageId: photoId })
    expect(await photoUrl()).toEqual(expect.any(String))
    const readyNotifications = async () => (await ada.query(fn<'query'>('backend:listNotifications'), { paginationOpts: { numItems: 10, cursor: null } }) as { page: Array<{ type: string }> }).page.filter(item => item.type === 'app.strip_ready')
    expect(await readyNotifications()).toHaveLength(2)

    // Off the demo the reset does nothing.
    vi.stubEnv('BACKEND_ENVIRONMENT', '')
    expect(await t.mutation(internalFn<'mutation'>('demo:reset'), { now: Date.now() + 25 * 3600_000 })).toBe(false)
    vi.stubEnv('BACKEND_ENVIRONMENT', 'sandbox')
    // Within the day, the strips stay.
    holdTheClock()
    expect(await t.mutation(internalFn<'mutation'>('demo:reset'), { now: Date.now() + 3600_000 })).toBe(true)
    await drain()
    expect(await ada.query(fn<'query'>('strips:list'), {})).toHaveLength(2)

    holdTheClock()
    await t.mutation(internalFn<'mutation'>('demo:reset'), { now: Date.now() + 25 * 3600_000 })
    await drain()
    expect(await ada.query(fn<'query'>('strips:list'), {})).toEqual([])
    // The photo went with its owner record, the strip's own panel too, and
    // the notifications that linked to the strips; the canned panels are
    // the app's and stay, and so does the cache.
    expect(await photoUrl()).toBeNull()
    expect(await stored(ownImage)).toBe(false)
    expect(await stored(cacheImage)).toBe(true)
    expect(await readyNotifications()).toEqual([])
    expect(await t.query(fn<'query'>('demo:status'), {})).toMatchObject({ ideas: expect.arrayContaining([expect.objectContaining({ id: 'surfing-cat', ready: true })]) })
  })

  test('a refused upload is deleted at once, not left for the sweep', async () => {
    // Over the 8 MB the template keeps: the claim refuses it on its size.
    const photoId = await upload(new Uint8Array(8 * 1024 * 1024 + 1))
    const ada = await asUser(t, { signInMethod: 'passkey' })
    const id = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    expect(await t.query(backend().testing.exists, { id: photoId })).toBe(true)
    holdTheClock()
    expect(await refusal(ada.action(fn<'action'>('strips:attachPhoto'), { id, photoId }))).toMatchObject({ code: 'invalid_input' })
    await drain()
    expect(await t.query(backend().testing.exists, { id: photoId })).toBe(false)
    expect((await strip(ada, id))?.photoId).toBeUndefined()
  })

  test('an administrator\'s seed draws each canned idea once, for free', async () => {
    const root = await asUser(t, { role: 'admin', signInMethod: 'passkey', passkeyOnly: true })
    holdTheClock()
    expect(await root.mutation(fn<'mutation'>('demo:seed'), {})).toEqual({ queued: 4 })
    // Still in line: a second seed leaves them to finish, paying for nothing twice.
    const lined = await t.run(async ctx => ctx.db.query('cannedStrips').collect())
    expect(await root.mutation(fn<'mutation'>('demo:seed'), {})).toEqual({ queued: 0 })
    expect(await t.run(async ctx => ctx.db.query('cannedStrips').collect())).toEqual(lined)
    await drain()
    const status = await t.query(fn<'query'>('demo:status'), {}) as { ideas: Array<{ ready: boolean }> }
    expect(status.ideas.every(idea => idea.ready)).toBe(true)
    // The panels are the app's files, not the administrator's: their export
    // lists none, and the package's own read gives them nothing.
    const cache = await t.run(async ctx => ctx.db.query('cannedStrips').collect())
    const imageId = cache[0]!.panels[0]!.imageId
    expect(await stored(imageId)).toBe(true)
    expect(await root.query(fn<'query'>('backend:getFileUrl'), { storageId: imageId })).toBeNull()
    expect(await exportedAccount(t, backend(), root.userId)).toMatchObject({ files: [] })
    // Drawn already: a second seed queues nothing.
    expect(await root.mutation(fn<'mutation'>('demo:seed'), {})).toEqual({ queued: 0 })
    // Not for anyone else.
    const ada = await asUser(t, { signInMethod: 'passkey' })
    expect(await refusal(ada.mutation(fn<'mutation'>('demo:seed'), {}))).toMatchObject({ code: 'forbidden' })
  })

  test('a seed job that stopped is drawn again by the next seed', async () => {
    const root = await asUser(t, { role: 'admin', signInMethod: 'passkey', passkeyOnly: true })
    // The model writes no caption: every seed job fails.
    answers.captions = '\n  \n'
    holdTheClock()
    expect(await root.mutation(fn<'mutation'>('demo:seed'), {})).toEqual({ queued: 4 })
    await drain()
    expect((await t.query(fn<'query'>('demo:status'), {}) as { ideas: Array<{ ready: boolean }> }).ideas.some(idea => idea.ready)).toBe(false)
    answers.captions = null
    holdTheClock()
    expect(await root.mutation(fn<'mutation'>('demo:seed'), {})).toEqual({ queued: 4 })
    await drain()
    expect((await t.query(fn<'query'>('demo:status'), {}) as { ideas: Array<{ ready: boolean }> }).ideas.every(idea => idea.ready)).toBe(true)
  })

  test('a seed job an administrator retries tells one story: the panels of its first run go', async () => {
    const root = await asUser(t, { role: 'admin', signInMethod: 'passkey', passkeyOnly: true })
    answers.captions = 'First\nSecond'
    answers.refused = 'Second'
    holdTheClock()
    await root.mutation(fn<'mutation'>('demo:seed'), {})
    await drain()
    const row = () => t.run(async ctx => ctx.db.query('cannedStrips').first()) as unknown as Promise<{ jobId: string, ready: boolean, panels: Array<{ caption: string, imageId: string }> }>
    const first = await row()
    expect(first).toMatchObject({ ready: false, panels: [{ caption: 'First' }] })
    answers.captions = 'Third\nFourth'
    answers.refused = null
    holdTheClock()
    const again = await administrator({ passkeyOnly: true })
    await again.mutation(fn<'mutation'>('jobs:retryJob'), { jobId: first.jobId })
    await drain()
    expect(await row()).toMatchObject({ jobId: first.jobId, ready: true, panels: [{ caption: 'Third' }, { caption: 'Fourth' }] })
    expect(await stored(first.panels[0]!.imageId)).toBe(false)
  })

  test('the day\'s spend limit turns pause_ai on', async () => {
    registerTesting()
    // Midday UTC, before the credits are bought: the limit is per UTC day.
    // Pinned only after the purchase, a run near midnight set the clock back
    // under records stamped just before it, and the strip finished on the
    // next UTC day, short of the limit.
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: middayAhead() })
    const ada = await withCredits('delivered+limit@resend.dev', { signInMethod: 'passkey' })
    holdTheClock()
    // The day has cost the app far past Panels' limit already, recorded
    // without one, so nothing paused yet.
    await t.mutation(backend().costs.record, { owner: 'elsewhere', usage: { usd: 1000, input: 1, output: 1, cached: 0 } })
    // An idea of one's own, from a passkey session, is drawn by the models.
    const first = await ada.mutation(fn<'mutation'>('strips:create'), { idea: 'A cat learns to surf' }) as string
    await ada.mutation(fn<'mutation'>('strips:generate'), { id: first })
    await drain()
    // Its steps' costs were recorded with Panels' limit, which the day is
    // over: pause_ai went on (and, the clock run to its end, off again at
    // the next UTC day).
    expect(await strip(ada, first)).toMatchObject({ status: 'ready' })
    expect(await t.query(backend().testing.events, {})).toContainEqual(expect.objectContaining({ type: 'ai.spend_limit_reached', data: expect.objectContaining({ limit: 5 }) }))
  })
})
