/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, type FunctionReference, internalMutationGeneric, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { getConvexSize, v } from 'convex/values'
import { generateImage, generateText } from 'ai'
import { MockImageModelV4 } from 'ai/test'
import componentKit, { asUser, backendTest } from 'nuxt-backend/test'
import { sweep } from '../../src/convex/components/backend/jobs'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { backendError, getBackendError } from '#hub/errors'
import { retryable } from 'nuxt-backend/ai'
import { defineJobQueue, setupAi } from '#hub/ai'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { setupRateLimiter } from '#hub/rate-limit'
import { installTestDoubles, testDoubles } from '../../src/convex/ai/doubles'
import { withoutJobSweep } from '../helpers/job-sweep'

// Every transaction under Convex's own limits: what the queue reads around a large job counts here.
vi.mock('convex-test', async (original) => {
  const real = await original<typeof import('convex-test')>()
  return { ...real, convexTest: (schema: never, modules: never) => real.convexTest({ schema, modules, transactionLimits: true }) }
})

// defineJobQueue where it refuses and where a job goes wrong, the way
// backend/jobs.ts and a strips module use it: a queue it cannot build, a job
// it will not put in line, a step that waits for its model's turn, a running
// job that stops answering (the stall sweep) or is canceled, a charge the
// billing provider refuses, a handler that throws outside its steps, a cost
// report that does not land, and what an administrator may retune; and the
// app's `'job:ended'` hook, which hears once for every way a job ends. The happy path, the
// line and the refunds are in jobs.test.ts.

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const METER_ID = 'm1'
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'>, rateLimiter: never, workflow: never }
const backend = components.backend

/** What the fake billing provider was asked to do. */
const provider = { charges: [] as string[], refunds: [] as Array<{ userId: string, value: number }> }

/** How the fake provider misbehaves: a charge it refuses (plainly, or as a catalog error), refunds it refuses, the plans it has on sale. */
const misbehave = { settle: null as null | 'plain' | 'catalog', refund: false, plans: 'pro' as 'pro' | 'none' | 'down', hook: false }

// A billing stand-in over the component's real credit cache, as jobs.test.ts
// has it. An account outside any workspace has no billing entity.
const billing = {
  requireEntity: async (ctx: { auth: { getUserIdentity: () => Promise<Record<string, unknown> | null> } }) => {
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) throw backendError('unauthenticated', {})
    if (typeof identity.activeOrganizationId !== 'string') throw backendError('forbidden', { reason: 'no_workspace' })
    return { kind: 'workspace', id: identity.activeOrganizationId, email: identity.email as string }
  },
  reserveCredits: async (ctx: { runMutation: (ref: unknown, args: unknown) => Promise<{ ok: boolean, balance: number }> }, event: { userId: string, value: number, externalId: string, hold?: number }) => {
    const result = await ctx.runMutation(backend.billing.debit, { userId: event.userId, meterId: METER_ID, amount: event.value, externalId: event.externalId, ...(event.hold ? { hold: event.hold } : {}) })
    if (!result.ok) throw backendError('insufficient_credits', { meter: 'credits', balance: result.balance, need: event.value })
    return { entityId: event.userId, externalId: event.externalId, reserved: true, meter: 'credits', meterId: METER_ID, value: event.value }
  },
  settleSpend: async (ctx: { runMutation: (ref: unknown, args: unknown) => Promise<unknown> }, reservation: { entityId: string, externalId: string }) => {
    if (misbehave.settle === 'plain') throw new Error('The billing provider answered 503.')
    if (misbehave.settle === 'catalog') throw backendError('unavailable', { service: 'billing', reason: 'provider_refused' })
    provider.charges.push(reservation.externalId)
    await ctx.runMutation(backend.billing.finalize, { userId: reservation.entityId, externalId: reservation.externalId })
  },
  releaseSpend: async (ctx: { runMutation: (ref: unknown, args: unknown) => Promise<unknown> }, reservation: { entityId: string, externalId: string }) => {
    await ctx.runMutation(backend.billing.release, { userId: reservation.entityId, externalId: reservation.externalId })
  },
  refundCredits: async (ctx: { runMutation: (ref: unknown, args: unknown) => Promise<unknown> }, event: { userId: string, value: number, externalId: string }) => {
    if (misbehave.refund) throw new Error('The billing provider answered 503.')
    provider.refunds.push({ userId: event.userId, value: event.value })
    await ctx.runMutation(backend.ledger.grantCredits, { userId: event.userId, meterId: METER_ID, amount: event.value, externalId: `refund:${event.externalId}`, source: 'grant', rollover: true })
  },
  requireFeature: async (_ctx: unknown, feature: string) => {
    if (misbehave.plans === 'down') throw backendError('unavailable', { service: 'billing', reason: 'provider_refused' })
    throw backendError('feature_required', { feature, plans: misbehave.plans === 'pro' ? ['pro'] : [], packs: [] })
  },
  recordEvent: async () => {},
} as unknown as Billing

const rateLimiter = setupRateLimiter(components as never)
const ai = setupAi(components as never, { billing, rateLimiter })
const jobs = defineJobQueue(components as never, {
  ai,
  concurrency: 2,
  tiers: {
    priority: { feature: 'priority_queue', headStart: 10 * MINUTE, dedicated: 1, perOwner: 2 },
    standard: { budget: { units: 30, period: DAY } },
  },
  models: { 'test/image': { perMinute: 60, min: 1, max: 120 } },
  // The app's `'job:ended'` hook: notes each end, or throws when the app's code is broken.
  onJobEnd: async (ctx, end) => {
    if (misbehave.hook) throw new Error('The app\'s hook is broken.')
    await ctx.db.insert('ends', end as never)
  },
})

const appSchema = defineSchema({
  strips: defineTable({ workspaceId: v.string(), idea: v.string(), panels: v.array(v.string()), jobId: v.optional(v.string()) }),
  ends: defineTable({ jobId: v.string(), kind: v.string(), status: v.string(), error: v.optional(v.any()), args: v.any(), retries: v.number(), endedAt: v.number(), charged: v.number(), free: v.boolean() }),
})

const drawPanel = jobs.step({
  model: 'test/image',
  args: { stripId: v.id('strips'), idea: v.string(), panel: v.number() },
  handler: async (ctx, { stripId, idea, panel }) => {
    const { text } = await generateText({ model: ctx.model(), prompt: `Panel ${panel} about ${idea}` })
    await ctx.runMutation(makeFunctionReference<'mutation'>('strips:savePanel'), { stripId, text })
    return panel
  },
})

const render = jobs.define({
  meter: 'credits',
  cost: ({ panels }) => panels * 5,
  args: { stripId: v.id('strips'), idea: v.string(), panels: v.number() },
  handler: async (job, { stripId, idea, panels }) => {
    for (let panel = 1; panel <= panels; panel++) {
      await job.run(makeFunctionReference<'action'>('strips:drawPanel') as unknown as FunctionReference<'action', 'internal'>, { stripId, idea, panel })
    }
    return { stripId }
  },
})

/**
 * How the cover step goes: drawn, past its deadline, with no image to give
 * (the step's own `retryable`, or the AI SDK's error left to the queue),
 * refused by the provider's filter, or emptied with a finish reason for safety.
 */
const cover = { mode: 'draw' as 'draw' | 'hang' | 'empty' | 'blank' | 'filtered' | 'unsafe' }

/**
 * A model that answers with no image: `isRetryable: false` says its filter
 * refused the prompt, as the Vercel AI Gateway marks it; `providerMetadata`
 * may give the reason, as Google's image models do.
 */
const blankModel = (isRetryable?: boolean, providerMetadata?: Record<string, Record<string, unknown>>) => new MockImageModelV4({
  provider: 'test',
  modelId: 'test/blank-image',
  doGenerate: async () => ({ images: [], warnings: [], ...(isRetryable === undefined ? {} : { isRetryable }), ...(providerMetadata ? { providerMetadata } : {}), response: { timestamp: new Date(), modelId: 'test/blank-image', headers: {} } }) as never,
})

/** A model that answers only when its call is aborted: the step's deadline is what ends it. */
const hanging = new MockImageModelV4({
  provider: 'test',
  modelId: 'test/slow-image',
  doGenerate: ({ abortSignal }) => new Promise((_, reject) => abortSignal?.addEventListener('abort', () => reject(abortSignal.reason))),
})

/** A step that draws an image with an image model, metered, and stores it. */
const drawCover = jobs.step({
  model: 'openai/gpt-image-2',
  timeout: 30_000,
  args: { idea: v.string() },
  handler: async (ctx, { idea }) => {
    // A filtered answer is let through: the call says no other try would draw one.
    if (cover.mode === 'filtered') await generateImage({ model: ctx.image(blankModel(false)), prompt: `A cover for ${idea}`, ...ctx.callSettings })
    // An empty answer whose metadata gives a finish reason for safety, and one that says nothing: the AI SDK's error, left to the queue.
    if (cover.mode === 'unsafe') await generateImage({ model: ctx.image(blankModel(undefined, { google: { images: [], finishReason: 'IMAGE_SAFETY' } })), prompt: `A cover for ${idea}`, ...ctx.callSettings })
    if (cover.mode === 'blank') await generateImage({ model: ctx.image(blankModel()), prompt: `A cover for ${idea}`, ...ctx.callSettings })
    if (cover.mode === 'empty') {
      // The AI SDK throws on an answer with no image; the step decides another try may draw one.
      const drawn = await generateImage({ model: ctx.image(blankModel()), prompt: `A cover for ${idea}`, ...ctx.callSettings }).catch(() => null)
      if (!drawn?.images.length) throw retryable('The model returned no image.')
    }
    const { image } = await generateImage({ model: cover.mode === 'hang' ? ctx.image(hanging) : ctx.image(), prompt: `A cover for ${idea}`, ...ctx.callSettings })
    return image.uint8Array.length
  },
})

/** A free kind with one cover to draw. */
const covered = jobs.define({
  meter: false,
  args: { idea: v.string() },
  handler: async (job, { idea }) => job.run(makeFunctionReference<'action'>('strips:drawCover') as unknown as FunctionReference<'action', 'internal'>, { idea }),
})

/** A step that names no model, in an app whose setupAi names none either. */
const caption = jobs.step({
  args: { idea: v.string() },
  handler: async (ctx, { idea }) => (await generateText({ model: ctx.model(), prompt: idea })).text,
})

/** A free kind whose handler goes wrong as `mode` says, outside any step. */
const misfire = jobs.define({
  meter: false,
  args: { mode: v.string() },
  handler: async (job, { mode }) => {
    if (mode === 'catalog') throw backendError('invalid_input', { field: 'idea', reason: 'too_vague' }, 'Not a strip idea.')
    if (mode === 'plain') throw new Error('The strip could not be laid out.')
    // Text that only looks like the queue's own mark: never read as a catalog error.
    if (mode === 'lookalike') throw new Error('nuxt-backend:job-error:{not json')
    if (mode === 'codeless') throw new Error('nuxt-backend:job-error:{"field":"idea"}')
    if (mode === 'progress') await job.progress({ done: -1, total: 3 })
    if (mode === 'unmodelled') await job.run(makeFunctionReference<'action'>('strips:caption') as unknown as FunctionReference<'action', 'internal'>, { idea: 'A fox' })
    return null
  },
})

/** A metered kind that fails once its charge is made. */
const doomed = jobs.define({
  meter: 'credits',
  cost: 5,
  args: {},
  handler: async () => {
    throw new Error('kaboom')
  },
})
/** Free kinds whose price is no price, and a metered one whose price is nothing. */
const negative = jobs.define({ meter: false, cost: -1, args: {}, handler: async () => null })
const priceless = jobs.define({ meter: 'credits', cost: () => 0, args: {}, handler: async () => null })
/** An internal mutation of the app's that is no kind. */
const notAKind = internalMutationGeneric({ args: { quote: v.optional(v.any()) }, handler: async () => null })

const create = mutationGeneric({
  args: { idea: v.string(), panels: v.number() },
  handler: async (ctx, { idea, panels }) => {
    const identity = (await ctx.auth.getUserIdentity())!
    const stripId = await ctx.db.insert('strips', { workspaceId: identity.activeOrganizationId as string, idea, panels: [] })
    const { jobId } = await jobs.enqueue(ctx, makeFunctionReference<'mutation'>('strips:render') as never, { stripId, idea, panels })
    await ctx.db.patch(stripId, { jobId })
    return { stripId, jobId }
  },
})
/** Start a kind by name, as a mutation of the app's would, billed as `billTo` says. */
const start = mutationGeneric({
  args: { kind: v.string(), args: v.any(), billTo: v.optional(v.string()) },
  handler: async (ctx, { kind, args, billTo }) => jobs.enqueue(ctx, makeFunctionReference<'mutation'>(`strips:${kind}`) as never, args, billTo === undefined ? undefined : { billTo: billTo as never }),
})
/** Another caller of a model spends its turns ahead, at the limit the queue sets (one a minute here). */
const takeTurns = mutationGeneric({
  args: { model: v.string(), count: v.number() },
  handler: async (ctx, { model, count }) => {
    // `jobModel` is a bucket the queue names at run time, which the limiter's
    // typed names cannot know.
    const limiter = rateLimiter as unknown as { limit: (...args: unknown[]) => Promise<unknown> }
    await limiter.limit(ctx, 'jobModel', { key: model, count, reserve: true, config: { kind: 'token bucket', rate: 1, period: MINUTE, capacity: 1 } })
  },
})
/** Read and cancel a job from the app's own functions, whoever owns it. */
const peek = queryGeneric({ args: { jobId: v.string() }, handler: async (ctx, { jobId }) => jobs.get(ctx, jobId) })
const stop = mutationGeneric({ args: { jobId: v.string(), refund: v.optional(v.boolean()) }, handler: async (ctx, { jobId, refund }) => jobs.cancel(ctx, jobId, { refund }) })
const savePanel = mutationGeneric({
  args: { stripId: v.id('strips'), text: v.string() },
  handler: async (ctx, { stripId, text }) => {
    const strip = (await ctx.db.get(stripId))!
    await ctx.db.patch(stripId, { panels: [...strip.panels, text] })
  },
})

const testApp = backendTest(appSchema, {
  './_generated/api.js': () => Promise.resolve({}),
  './ai.js': () => Promise.resolve(ai.api),
  './jobs.js': () => Promise.resolve(jobs),
  './strips.js': () => Promise.resolve({ render, drawPanel, caption, misfire, doomed, negative, priceless, notAKind, create, start, takeTurns, savePanel, peek, stop, drawCover, covered }),
})
type App = ReturnType<typeof testApp>

/** Test-only component functions: the sweep, a job's workflow or its run set by hand, and the sweep's own state. */
const testing = {
  sweep,
  sweeps: queryGeneric({
    args: {},
    handler: async (ctx) => {
      const queue = await ctx.db.query('jobQueue' as never).first() as { sweepAt?: number } | null
      const pending = (await ctx.db.system.query('_scheduled_functions').collect())
        .filter(job => job.name.includes('jobs') && job.name.includes('sweep') && job.state.kind === 'pending')
      return { sweepAt: queue?.sweepAt ?? null, pending: pending.length }
    },
  }),
  setWorkflow: mutationGeneric({
    args: { jobId: v.string(), workflowId: v.string() },
    handler: async (ctx, { jobId, workflowId }) => ctx.db.patch(jobId as never, { workflowId } as never),
  }),
  /** A charge whose action died on its way: claimed, and nothing after. */
  setCharging: mutationGeneric({
    args: { jobId: v.string(), at: v.number() },
    handler: async (ctx, { jobId, at }) => ctx.db.patch(jobId as never, { charging: at } as never),
  }),
  /** A refund whose action died an hour ago, before it said how it went. */
  setDeadRefund: mutationGeneric({
    args: { jobId: v.string() },
    handler: async (ctx, { jobId }) => ctx.db.patch(jobId as never, { refundOwed: 'pending', refundAt: Date.now() - 60 * MINUTE } as never),
  }),
  /** The same, its job failed an hour ago. */
  setDead: mutationGeneric({
    args: { jobId: v.string() },
    handler: async (ctx, { jobId }) => ctx.db.patch(jobId as never, { status: 'failed', deadLetter: true, charging: Date.now() - 60 * MINUTE, endedAt: Date.now() - 60 * MINUTE } as never),
  }),
  setRunning: mutationGeneric({
    args: { jobId: v.string() },
    handler: async (ctx, { jobId }) => ctx.db.patch(jobId as never, { status: 'running', startedAt: Date.now(), leaseUntil: Date.now() } as never),
  }),
}
const backendTesting = (componentsGeneric() as unknown as { backend: { testing: Record<Exclude<keyof typeof testing, 'sweeps'>, FunctionReference<'mutation', 'internal'>> & { sweeps: FunctionReference<'query', 'internal'> } } }).backend.testing

/** The app, with the component's test-only module beside its own. */
function withTesting(t: App): App {
  t.registerComponent('backend', componentKit.schema, { ...componentKit.modules, './components/backend/testing.ts': () => Promise.resolve(testing) })
  return t
}

/** A queue of an app without the hook. */
const unheard = defineJobQueue(components as never, { ai })
const quick = unheard.define({ meter: false, args: { note: v.string() }, handler: async () => null })
const startQuick = mutationGeneric({ args: {}, handler: async ctx => unheard.enqueue(ctx, makeFunctionReference<'mutation'>('quick:quick') as never, { note: 'Quick' }, { billTo: 'app' }) })
const unheardApp = backendTest(appSchema, {
  './_generated/api.js': () => Promise.resolve({}),
  './ai.js': () => Promise.resolve(ai.api),
  './jobs.js': () => Promise.resolve(unheard),
  './quick.js': () => Promise.resolve({ quick, startQuick }),
})

type Page = { page: Array<Record<string, unknown>>, isDone: boolean }
const firstPage = { numItems: 10, cursor: null }
const ref = {
  create: makeFunctionReference<'mutation', { idea: string, panels: number }, { stripId: string, jobId: string }>('strips:create'),
  start: makeFunctionReference<'mutation', { kind: string, args: Record<string, unknown>, billTo?: string }, { jobId: string }>('strips:start'),
  drawPanel: makeFunctionReference<'action', Record<string, unknown>, unknown>('strips:drawPanel'),
  takeTurns: makeFunctionReference<'mutation', { model: string, count: number }, null>('strips:takeTurns'),
  getJob: makeFunctionReference<'query', { jobId: string }, Record<string, unknown> | null>('jobs:getJob'),
  cancelJob: makeFunctionReference<'mutation', { jobId: string, refund?: boolean }, null>('jobs:cancelJob'),
  getQueue: makeFunctionReference<'query', Record<string, never>, Record<string, unknown> | null>('jobs:getQueue'),
  listJobs: makeFunctionReference<'query', { paginationOpts: typeof firstPage, deadLetters?: boolean }, Page>('jobs:listJobs'),
  setQueue: makeFunctionReference<'mutation', Record<string, unknown>, null>('jobs:setQueue'),
  retryJob: makeFunctionReference<'mutation', { jobId: string }, null>('jobs:retryJob'),
  runQueue: makeFunctionReference<'mutation', Record<string, unknown>, null>('jobs:runQueue'),
  billJob: makeFunctionReference<'action', { op: string, jobId: string }, null>('jobs:billJob'),
  peek: makeFunctionReference<'query', { jobId: string }, Record<string, unknown> | null>('strips:peek'),
  stop: makeFunctionReference<'mutation', { jobId: string, refund?: boolean }, string | null>('strips:stop'),
}

/** Every end the hook heard of for one job. */
async function endsOf(t: App, jobId: string) {
  const rows = await t.run(ctx => ctx.db.query('ends').collect())
  return rows.filter(end => end.jobId === jobId).map(({ _id, _creationTime, ...end }) => end)
}

async function fund(t: App, workspaceId: string, balance: number) {
  await t.mutation(backend.billing.upsert as unknown as FunctionReference<'mutation'>, {
    userId: workspaceId,
    activeProductIds: [],
    benefits: [],
    meters: [{ meterId: METER_ID, consumedUnits: 0, creditedUnits: balance, balance }],
  })
}

async function balanceOf(t: App, workspaceId: string): Promise<number | undefined> {
  const row = await t.query(backend.billing.getByUser as unknown as FunctionReference<'query'>, { userId: workspaceId }) as { meters: Array<{ balance: number }> } | null
  return row?.meters[0]?.balance
}

/** A job's row, as the component keeps it. */
async function row(t: App, jobId: string) {
  return await t.query(backend.jobs.get as unknown as FunctionReference<'query'>, { jobId }) as Record<string, unknown>
}

/** Pause or resume the line in the component, as the console's switch does. */
const pause = (t: App, paused: boolean) => t.mutation(backend.jobs.setQueue as unknown as FunctionReference<'mutation'>, { paused })

/** Run every scheduled function to its end, the queue's own sweep standing still. */
async function drain(t: App) {
  await withoutJobSweep(() => drainAll(t))
}

/** Run every scheduled function to its end, the queue's own sweep included. */
async function drainAll(t: App) {
  await t.finishAllScheduledFunctions(vi.runAllTimers, 500)
}

async function refusal(call: Promise<unknown>) {
  return getBackendError(await call.then(() => null, (error: unknown) => error))
}

/** Every line the backend logged at `level`, as one text. */
const logged = (level: 'warn' | 'error') => vi.mocked(console[level]).mock.calls.flat().map(String).join('\n')

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  misbehave.settle = null
  misbehave.refund = false
  misbehave.plans = 'pro'
  misbehave.hook = false
  cover.mode = 'draw'
  provider.charges.length = 0
  provider.refunds.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('defineJobQueue', () => {
  test('refuses a queue it cannot run: no setupAi instance, a guest rule it cannot keep, a model limit out of order', () => {
    expect(() => defineJobQueue(components as never, { ai: {} as never })).toThrow(/no AI domain to run jobs on/)
    expect(() => defineJobQueue(components as never, { ai, guest: { perVisitor: 0 } })).toThrow(/`guest.perVisitor` is a whole number of 1 or more/)
    expect(() => defineJobQueue(components as never, { ai, guest: { perVisitor: 1.5 } })).toThrow(/`guest.perVisitor`/)
    const unlimited = setupAi(components as never, { billing })
    expect(() => defineJobQueue(components as never, { ai: unlimited, guest: { perVisitor: 1 } })).toThrow(/no rate limiter/)
    expect(() => defineJobQueue(components as never, { ai, models: { 'test/image': { perMinute: 5, min: 10 } } })).toThrow(/needs 1 ≤ min ≤ perMinute ≤ max/)
    expect(() => defineJobQueue(components as never, { ai, models: { 'test/image': { perMinute: 50, max: 40 } } })).toThrow(/needs 1 ≤ min ≤ perMinute ≤ max/)
  })

  test('refuses a metered kind priced at nothing where it is defined', () => {
    expect(() => jobs.define({ meter: 'credits', cost: 0, args: {}, handler: async () => null })).toThrow(/must be a finite number above zero/)
  })
})

describe('jobs.enqueue', () => {
  test('refuses what is no job it can put in line: a billTo it does not know, a mutation that is no kind, a price that is no price', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await expect(ada.mutation(ref.start, { kind: 'misfire', args: { mode: 'none' }, billTo: 'workspace' })).rejects.toThrow(/`billTo` is 'entity' or 'app'/)
    await expect(ada.mutation(ref.start, { kind: 'notAKind', args: {} })).rejects.toThrow(/strips:notAKind is no jobs.define export/)
    await expect(ada.mutation(ref.start, { kind: 'negative', args: {} })).rejects.toThrow(/`cost` is a number of 0 or more/)
    await expect(ada.mutation(ref.start, { kind: 'priceless', args: {} })).rejects.toThrow(/must be a finite number above zero/)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    expect((await (await asUser(t, { role: 'admin' })).query(ref.listJobs, { paginationOpts: firstPage })).page).toEqual([])
  })

  test('refuses a job while a model the queue lists has no route on this deployment', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    vi.stubEnv('AI_GATEWAY_API_KEY', '')
    vi.stubEnv('CONVEX_CLOUD_URL', '')
    const installed = testDoubles().model
    installTestDoubles({ model: undefined })
    try {
      expect(await refusal(ada.mutation(ref.create, { idea: 'A fox', panels: 1 }))).toMatchObject({ code: 'unavailable', data: { service: 'ai', reason: 'not_configured' } })
    }
    finally {
      installTestDoubles({ model: installed })
    }
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('refuses a job over every budget on sale as over_budget, and passes on a billing outage met while asking', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 500)
    // 35 credits, over the standard tier's 30, and no plan on sale grants the tier above.
    misbehave.plans = 'none'
    expect(await refusal(ada.mutation(ref.create, { idea: 'Huge', panels: 7 }))).toMatchObject({ code: 'invalid_input', data: { field: 'cost', reason: 'over_budget', need: 35, units: 30 } })
    misbehave.plans = 'down'
    expect(await refusal(ada.mutation(ref.create, { idea: 'Huge', panels: 7 }))).toMatchObject({ code: 'unavailable', data: { service: 'billing' } })
    // Nothing held, and the window's budget untouched: a 30-credit job still fits.
    expect(await balanceOf(t, ada.workspaceId!)).toBe(500)
    await ada.mutation(ref.create, { idea: 'Fits', panels: 6 })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(470)
  })

  test('refuses arguments past 64 KiB as oversized, by their bytes, whoever the job is for', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const units = 64 * 1024
    // 40,000 characters of three bytes each: a string's length would let it by.
    const idea = '漫'.repeat(40_000)
    const oversized = { code: 'invalid_input', data: { field: 'args', reason: 'oversized', need: getConvexSize({ idea }), units } }
    expect(await refusal(ada.mutation(ref.start, { kind: 'covered', args: { idea } }))).toMatchObject(oversized)
    expect(await refusal(ada.mutation(ref.start, { kind: 'covered', args: { idea }, billTo: 'app' }))).toMatchObject(oversized)
    expect(await refusal(t.mutation(ref.start, { kind: 'covered', args: { idea } }))).toMatchObject(oversized)
    expect(await refusal(ada.mutation(ref.create, { idea, panels: 1 }))).toMatchObject({ code: 'invalid_input', data: { field: 'args', reason: 'oversized' } })
    // Nothing held, nothing in line; the largest that fits joins and keeps every byte.
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    const fits = 'x'.repeat(units - getConvexSize({ idea: '' }))
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: fits } }) as { jobId: string }
    expect(await t.query(ref.peek, { jobId })).toMatchObject({ args: { idea: fits } })
    expect((await (await asUser(t, { role: 'admin' })).query(ref.listJobs, { paginationOpts: firstPage })).page).toHaveLength(1)
  })
})

describe('a step', () => {
  test('waits for its model\'s turn, however long, without spending an attempt or stalling', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const admin = await asUser(t, { role: 'admin' })
    await fund(t, ada.workspaceId!, 100)
    // One call a minute, and another caller of the model took the next 600: the step waits ten hours,
    // its lease held all the while, so the stall sweep never takes it for dead.
    await admin.mutation(ref.setQueue, { model: { id: 'test/image', perMinute: 1 } })
    await t.mutation(ref.takeTurns, { model: 'test/image', count: 600 })
    const { jobId } = await ada.mutation(ref.create, { idea: 'A patient fox', panels: 1 })
    await drain(t)

    const job = await row(t, jobId)
    expect(job).toMatchObject({ status: 'done', attempts: 1 })
    expect((job.endedAt as number) - (job.startedAt as number)).toBeGreaterThanOrEqual(599 * MINUTE)
  })

  test('runs only through job.run in a job\'s handler', async () => {
    const t = testApp()
    const stripId = await t.run(ctx => ctx.db.insert('strips', { workspaceId: 'w', idea: 'x', panels: [] }))
    await expect(t.action(ref.drawPanel, { stripId, idea: 'x', panel: 1 })).rejects.toThrow(/runs through job.run/)
  })

  test('with no model to call anywhere fails its job, saying so to administrators', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const { jobId } = await ada.mutation(ref.start, { kind: 'misfire', args: { mode: 'unmodelled' } })
    await drain(t)
    expect((await ada.query(ref.getJob, { jobId }))?.status).toBe('failed')
    const admin = await asUser(t, { role: 'admin' })
    const [listed] = (await admin.query(ref.listJobs, { paginationOpts: firstPage, deadLetters: true })).page
    expect(listed).toMatchObject({ id: jobId, deadLetter: true, lastError: expect.stringContaining('no model to call') })
  })
})

describe('a job\'s handler that throws outside its steps', () => {
  test('fails the job with a catalog error as that error', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const { jobId } = await ada.mutation(ref.start, { kind: 'misfire', args: { mode: 'catalog' } })
    await drain(t)
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'failed', error: { code: 'invalid_input', field: 'idea', reason: 'too_vague' } })
  })

  test('fails the job as job_failed with any other error, logged; text that only looks like a catalog error included', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const started = await Promise.all(['plain', 'lookalike', 'codeless', 'progress'].map(mode => ada.mutation(ref.start, { kind: 'misfire', args: { mode } })))
    await drain(t)
    for (const { jobId } of started) {
      expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'job_failed' } })
    }
    expect(logged('error')).toContain('ai.job_failed')
    expect(logged('error')).toContain('`done` and `total` are numbers of 0 or more')
  })
})

describe('a running job', () => {
  /** A job put in line while the line is paused, then started by a pick: running, its charge not yet made. */
  async function running(t: App, user: Awaited<ReturnType<typeof asUser>>) {
    await pause(t, true)
    const { jobId } = await user.mutation(ref.create, { idea: 'A fox who wants to fly', panels: 1 })
    await pause(t, false)
    await t.mutation(ref.runQueue, { op: 'pick' })
    expect(await row(t, jobId)).toMatchObject({ status: 'running', workflowId: expect.any(String) })
    return jobId
  }

  test('that shows no sign of life fails at the next pick, gives its hold back and its workflow stops', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
    // Five minutes and more without a sign of life.
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'stalled' } })
    expect(logged('error')).toContain('ai.job_stalled')
    await drain(t)
    // The workflow never ran its charge or its steps.
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', charged: false })
    expect(provider.charges).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  // As a restored backup holds one: marked running, with nothing left that runs it. The restore runbook says what follows.
  test.each([
    ['long over', 6 * MINUTE, 'failed', 'running'],
    ['not over yet', MINUTE, 'running', 'queued'],
  ])('that nothing runs any more, its time %s, meets its workspace\'s next job', async (_label, since, left, next) => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const restored = await running(t, ada)
    vi.setSystemTime(Date.now() + since)
    const { jobId: added } = await ada.mutation(ref.create, { idea: 'A second fox', panels: 1 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    expect(await row(t, restored)).toMatchObject({ status: left })
    expect(await row(t, added)).toMatchObject({ status: next })
  })

  test('whose workflow cannot be canceled still fails once stalled, and the line moves on', async () => {
    const t = testApp()
    const policy = { concurrency: 2, perOwner: 1, stallAfter: 5 * MINUTE, tiers: [] }
    const call = (name: string, args: Record<string, unknown>) => t.mutation((backend.jobs as Record<string, unknown>)[name] as FunctionReference<'mutation'>, args)
    // Two jobs started by hand: one with no workflow, one whose workflow is gone.
    const lone = await call('join', { kind: 'strips:misfire', args: { mode: 'none' }, owner: 'workspace-a', cost: 0, budgetCounted: 0, policy }) as string
    const orphan = await call('join', { kind: 'strips:misfire', args: { mode: 'none' }, owner: 'workspace-b', cost: 0, budgetCounted: 0, policy }) as string
    await call('pick', { policy, pausedAi: false })
    await call('attachWorkflow', { jobId: orphan, workflowId: 'no-such-workflow' })
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    expect(await row(t, lone)).toMatchObject({ status: 'failed', error: { reason: 'stalled' } })
    expect(await row(t, orphan)).toMatchObject({ status: 'failed', error: { reason: 'stalled' } })
    expect(logged('warn')).toContain('ai.job_cancel_failed')
  })

  test('with the largest arguments never stops the line: stalled, or of a kind a deploy removed', async () => {
    const t = withTesting(testApp())
    const policy = { concurrency: 3, perOwner: 1, stallAfter: 5 * MINUTE, tiers: [] }
    const call = (name: string, args: Record<string, unknown>) => t.mutation((backend.jobs as Record<string, unknown>)[name] as FunctionReference<'mutation'>, args)
    const large = { mode: 'none', document: 'x'.repeat(63 * 1024) }
    const join = (owner: string, kind = 'misfire', args: Record<string, unknown> = large) => call('join', { kind: `strips:${kind}`, args, owner, cost: 0, budgetCounted: 0, policy }) as Promise<string>
    // Three that stopped showing signs of life.
    const stalled = [await join('workspace-a'), await join('workspace-b'), await join('workspace-c')]
    for (const jobId of stalled) {
      await t.mutation(backendTesting.setRunning, { jobId })
    }
    const removed = [await join('workspace-d', 'removed'), await join('workspace-e', 'removed')]
    const waiting = await Promise.all(Array.from({ length: 12 }, (_, index) => join(`workspace-f${index}`)))
    const small = await join('workspace-g', 'misfire', { mode: 'none' })
    vi.setSystemTime(Date.now() + MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    await drain(t)
    for (const jobId of stalled) expect(await row(t, jobId)).toMatchObject({ status: 'failed', error: { reason: 'stalled' } })
    for (const jobId of removed) expect(await row(t, jobId)).toMatchObject({ status: 'failed', error: { reason: 'job_failed' } })
    for (const jobId of [...waiting, small]) expect(await row(t, jobId)).toMatchObject({ status: 'done' })
  })

  test('whose workflow a deploy removed fails alone when its turn comes, and the line moves on', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await pause(t, true)
    const policy = { concurrency: 2, perOwner: 1, stallAfter: 5 * MINUTE, tiers: [] }
    const gone = await t.mutation((backend.jobs as Record<string, unknown>).join as FunctionReference<'mutation'>, { kind: 'strips:removed', args: {}, owner: 'workspace-a', cost: 0, budgetCounted: 0, policy }) as string
    const { jobId } = await ada.mutation(ref.create, { idea: 'A fox who wants to fly', panels: 1 })
    await pause(t, false)
    await t.mutation(ref.runQueue, { op: 'pick' })
    expect(await row(t, gone)).toMatchObject({ status: 'failed', deadLetter: true, error: { reason: 'job_failed' } })
    expect(await row(t, jobId)).toMatchObject({ status: 'running', workflowId: expect.any(String) })
    expect(logged('error')).toContain('ai.job_unstarted')
  })

  test('canceled by who started it stops its workflow, gives its hold back and charges nothing', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ canCancel: true })
    await ada.mutation(ref.cancelJob, { jobId })
    await drain(t)
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'canceled', canCancel: false })
    expect(provider.charges).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })
})

describe('cancelJob', () => {
  test('is for who started the job and the workspace\'s owners, and a refund for an administrator only', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const bob = await asUser(t, { workspace: ada.workspaceId })
    const stranger = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await pause(t, true)
    const { jobId } = await bob.mutation(ref.create, { idea: 'Bob\'s strip', panels: 1 })

    expect(await refusal(t.mutation(ref.cancelJob, { jobId }))).toMatchObject({ code: 'unauthenticated' })
    expect(await refusal(stranger.mutation(ref.cancelJob, { jobId }))).toMatchObject({ code: 'forbidden', data: { reason: 'not_allowed' } })
    expect(await refusal(bob.mutation(ref.cancelJob, { jobId, refund: true }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
    // The workspace's owner cancels a member's job.
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ canCancel: true })
    await ada.mutation(ref.cancelJob, { jobId })
    expect((await bob.query(ref.getJob, { jobId }))?.status).toBe('canceled')
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('is for a manager who holds several roles too', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const bob = await asUser(t, { workspace: ada.workspaceId })
    const manager = await asUser(t, { workspace: ada.workspaceId, workspaceRole: 'editor,admin' })
    await fund(t, ada.workspaceId!, 100)
    await pause(t, true)
    const { jobId } = await bob.mutation(ref.create, { idea: 'Bob\'s strip', panels: 1 })
    expect(await manager.query(ref.getJob, { jobId })).toMatchObject({ canCancel: true })
    await manager.mutation(ref.cancelJob, { jobId })
    expect((await bob.query(ref.getJob, { jobId }))?.status).toBe('canceled')
  })

  test('leaves a job that ended as it ended', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Done soon', panels: 1 })
    await drain(t)
    await ada.mutation(ref.cancelJob, { jobId })
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'done', canCancel: false })
    expect(provider.charges).toHaveLength(1)
    expect(provider.refunds).toEqual([])
  })
})

describe('a charge the billing provider refuses', () => {
  test('fails the job as provider_refused, gives the hold back, and a retry waits until the charge can no longer land', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    misbehave.settle = 'plain'
    const { jobId } = await ada.mutation(ref.create, { idea: 'Unbillable', panels: 1 })
    await drain(t)

    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'provider_refused' } })
    expect(provider.charges).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)

    misbehave.settle = null
    const admin = await asUser(t, { role: 'admin' })
    expect(await refusal(admin.mutation(ref.retryJob, { jobId }))).toMatchObject({ code: 'invalid_input', data: { field: 'jobId', reason: 'charge_pending' } })
    vi.setSystemTime(Date.now() + 16 * MINUTE)
    const later = await asUser(t, { role: 'admin' })
    await later.mutation(ref.retryJob, { jobId })
    await drain(t)
    expect((await ada.query(ref.getJob, { jobId }))?.status).toBe('done')
    expect(provider.charges).toHaveLength(1)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
  })

  test('that died on its way holds nothing once the job is retried', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Dies', panels: 1 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    await t.mutation(backendTesting.setDead, { jobId })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
    await (await asUser(t, { role: 'admin' })).mutation(ref.retryJob, { jobId })
    // The new run's hold alone.
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
  })

  test('with a catalog error fails the job with that error', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    misbehave.settle = 'catalog'
    const { jobId } = await ada.mutation(ref.create, { idea: 'Unbillable', panels: 1 })
    await drain(t)
    expect(await ada.query(ref.getJob, { jobId })).toMatchObject({ status: 'failed', error: { code: 'unavailable', service: 'billing', reason: 'provider_refused' } })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })
})

describe('the billing a job owes', () => {
  test('a refund run again after it landed gives nothing twice', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    // Charged, then failed: refunded once.
    const { jobId } = await ada.mutation(ref.start, { kind: 'doomed', args: {} })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', charged: true, refunded: true })
    expect(provider.refunds).toEqual([{ userId: ada.workspaceId, value: 5 }])
    // The refund's run again, as a retried scheduled function would be: nothing is owed, so nothing moves.
    await t.action(ref.billJob, { op: 'refund', jobId })
    expect(provider.refunds).toHaveLength(1)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('a refund whose try never answered is sent again by the queue\'s own sweep, paused or not', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    misbehave.refund = true
    const { jobId } = await ada.mutation(ref.start, { kind: 'doomed', args: {} })
    await drain(t)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
    misbehave.refund = false
    await pause(t, true)
    await t.mutation(backendTesting.setDeadRefund, { jobId })

    await t.mutation(backendTesting.sweep, {})
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', refunded: true })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    // Paid back: the next sweep finds nothing to send.
    const sent = provider.refunds.length
    await t.mutation(backendTesting.sweep, {})
    await drain(t)
    expect(provider.refunds).toHaveLength(sent)
  })
})

describe('a retried job that carries its first run\'s charge', () => {
  test('canceled before it starts gets that charge back', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    // Charged, then failed, and every refund refused: the job still owes its 5 credits.
    misbehave.refund = true
    const { jobId } = await ada.mutation(ref.start, { kind: 'doomed', args: {} })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', charged: true, refunded: false, refundOwed: 'given_up' })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)

    // An administrator retries it on the charge it paid; it is canceled while it waits.
    misbehave.refund = false
    await pause(t, true)
    await (await asUser(t, { role: 'admin' })).mutation(ref.retryJob, { jobId })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(95)
    await ada.mutation(ref.cancelJob, { jobId })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'canceled', refunded: true })
    expect(provider.refunds).toEqual([{ userId: ada.workspaceId, value: 5 }])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })
})

describe('reading jobs', () => {
  test('an account outside any workspace reads nobody\'s job, and a member lists no queue', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const loner = await asUser(t, { workspace: false })
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Mine', panels: 1 })
    expect(await loner.query(ref.getJob, { jobId })).toBeNull()
    expect(await refusal(ada.query(ref.listJobs, { paginationOpts: firstPage }))).toMatchObject({ code: 'forbidden', data: { reason: 'admin_only' } })
  })
})

describe('setQueue', () => {
  test('refuses a concurrency, a tier or a model limit the queue cannot take, naming the field', async () => {
    const t = testApp()
    const admin = await asUser(t, { role: 'admin' })
    const field = async (change: Record<string, unknown>) => (await refusal(admin.mutation(ref.setQueue, change)))?.data
    expect(await field({ concurrency: 1.5 })).toMatchObject({ field: 'concurrency' })
    expect(await field({ concurrency: -1 })).toMatchObject({ field: 'concurrency' })
    expect(await field({ concurrency: 21 })).toMatchObject({ field: 'concurrency' })
    expect(await field({ tier: { name: 'gold', perOwner: 2 } })).toMatchObject({ field: 'tier' })
    expect(await field({ tier: { name: 'priority', dedicated: -1 } })).toMatchObject({ field: 'dedicated' })
    expect(await field({ tier: { name: 'standard', budget: { units: 0 } } })).toMatchObject({ field: 'budget' })
    expect(await field({ model: { id: 'test/image', perMinute: 200 } })).toMatchObject({ field: 'model' })
    expect(await field({ model: { id: 'test/image', min: 0 } })).toMatchObject({ field: 'model' })
  })

  test('retunes a model\'s limit within its range, and pauses and resumes the line', async () => {
    const t = testApp()
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(ref.setQueue, { model: { id: 'test/image', perMinute: 10, max: 20 } })
    const queue = await admin.query(ref.getQueue, {}) as { models: Array<{ model: string, perMinute: number, max: number }>, paused: boolean, guests: unknown }
    expect(queue.models).toEqual([expect.objectContaining({ model: 'test/image', perMinute: 10, max: 20 })])
    // A queue that takes no guests counts none.
    expect(queue.guests).toBeNull()
    await admin.mutation(ref.setQueue, { paused: true })
    expect(await admin.query(ref.getQueue, {})).toMatchObject({ paused: true })
    await admin.mutation(ref.setQueue, { paused: false })
    expect(await admin.query(ref.getQueue, {})).toMatchObject({ paused: false })
  })
})

describe('the job:ended hook', () => {
  /** A job put in line while the line is paused, then started by a pick: running, its charge not yet made. */
  async function running(t: App, user: Awaited<ReturnType<typeof asUser>>) {
    await pause(t, true)
    const { jobId } = await user.mutation(ref.create, { idea: 'A fox who wants to fly', panels: 1 })
    await pause(t, false)
    await t.mutation(ref.runQueue, { op: 'pick' })
    return jobId
  }

  test('hears once of a job that is done, with its kind and args', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { stripId, jobId } = await ada.mutation(ref.create, { idea: 'Done soon', panels: 1 })
    await drain(t)
    expect(await endsOf(t, jobId)).toEqual([{ jobId, kind: 'strips:render', status: 'done', args: { stripId, idea: 'Done soon', panels: 1 }, retries: 0, endedAt: expect.any(Number), charged: 5, free: false }])
  })

  test('hears once of a failed job, with its error, after its refund was scheduled', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.start, { kind: 'doomed', args: {} })
    await drain(t)
    expect(await endsOf(t, jobId)).toEqual([{ jobId, kind: 'strips:doomed', status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'job_failed' }, args: {}, retries: 0, endedAt: expect.any(Number), charged: 5, free: false }])
    expect(provider.refunds).toEqual([{ userId: ada.workspaceId, value: 5 }])
  })

  test('hears once of a stalled job, though its workflow\'s cancel completes it again', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    await drain(t)
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'stalled' } })])
  })

  test('hears once of a job canceled while it waits, and while it runs', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await pause(t, true)
    const waiting = (await ada.mutation(ref.create, { idea: 'Waits', panels: 1 })).jobId
    await ada.mutation(ref.cancelJob, { jobId: waiting })
    // A second cancel finds it ended: nothing more to hear.
    await ada.mutation(ref.cancelJob, { jobId: waiting })
    const runs = await running(t, ada)
    await ada.mutation(ref.cancelJob, { jobId: runs })
    await drain(t)
    expect(await endsOf(t, waiting)).toEqual([expect.objectContaining({ status: 'canceled' })])
    expect(await endsOf(t, runs)).toEqual([expect.objectContaining({ status: 'canceled' })])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('hears a retried job twice, its later run ending done', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    await drain(t)
    // An administrator signed in just now, as retryJob asks.
    const admin = await asUser(t, { role: 'admin' })
    await admin.mutation(ref.retryJob, { jobId })
    await drain(t)
    const ends = await endsOf(t, jobId)
    expect(ends.map(({ status, retries }) => ({ status, retries }))).toEqual([{ status: 'failed', retries: 0 }, { status: 'done', retries: 1 }])
    expect(ends[1]!.endedAt).toBeGreaterThan(ends[0]!.endedAt)
  })

  test('hears a job that stalls while the line is paused, from the component\'s own sweep', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    await pause(t, true)
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(backendTesting.sweep, {})
    await drain(t)
    // Stalled before its charge: failed, and nothing taken.
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', charged: false })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'failed', error: { code: 'unavailable', service: 'ai', reason: 'stalled' } })])
  })

  test('arms one sweep while jobs wait or run, and ends it once the line is empty', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    // An idle line has no sweep of its own: only the hourly backstop looks.
    expect(await t.query(backendTesting.sweeps, {})).toEqual({ sweepAt: null, pending: 0 })
    await running(t, ada)
    await ada.mutation(ref.create, { idea: 'A second fox', panels: 1 })
    expect(await t.query(backendTesting.sweeps, {})).toEqual({ sweepAt: expect.any(Number), pending: 1 })
    // The backstop's run beside the chain starts no second one.
    await t.mutation(backendTesting.sweep, {})
    expect((await t.query(backendTesting.sweeps, {})).pending).toBe(1)
    await drainAll(t)
    expect((await t.query(backendTesting.sweeps, {})).pending).toBe(0)
  })

  test('leaves a paused line unwatched, and arms the sweep as it is switched back on or a dead letter is put back', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    const pending = async () => (await t.query(backendTesting.sweeps, {})).pending
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(backendTesting.sweep, {})
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', deadLetter: true })
    expect(await pending()).toBe(0)
    // Back in line, with no new job joining it.
    await pause(t, true)
    await t.mutation(backend.jobs.requeue as unknown as FunctionReference<'mutation'>, { jobId, budgetCounted: 0, policy: { tiers: [], concurrency: 1, perOwner: 1, stallAfter: 5 * MINUTE } })
    expect(await row(t, jobId)).toMatchObject({ status: 'queued' })
    expect(await pending()).toBe(1)
    // Nothing runs and the line is paused: the chain ends rather than tick for nothing.
    await drainAll(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'queued' })
    expect(await pending()).toBe(0)
    await pause(t, false)
    expect(await pending()).toBe(1)
  })

  test('names a stall as why a job failed, over an error an earlier attempt recorded', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const jobId = await running(t, ada)
    await t.mutation(backend.jobs.recordError as unknown as FunctionReference<'mutation'>, { jobId, error: { code: 'unavailable', service: 'billing', reason: 'provider_refused' } })
    vi.setSystemTime(Date.now() + 6 * MINUTE)
    await t.mutation(ref.runQueue, { op: 'pick' })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', error: { reason: 'stalled' } })
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ error: { code: 'unavailable', service: 'ai', reason: 'stalled' } })])
  })

  test('costs an app without one no call: a job ends and nothing is scheduled to tell of it', async () => {
    const announced = async (t: App) => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => (job.args[0] as { op?: string } | undefined)?.op === 'ended').length
    const quiet = unheardApp() as unknown as App
    await quiet.mutation(makeFunctionReference<'mutation', Record<string, never>, { jobId: string }>('quick:startQuick'), {})
    await drain(quiet)
    expect(await announced(quiet)).toBe(0)
    // With the hook, one function a job: what the count above would have seen.
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await ada.mutation(ref.create, { idea: 'Done soon', panels: 1 })
    await drain(t)
    expect(await announced(t)).toBe(1)
  })

  test('a hook that throws never holds back the job\'s end or its refund', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    misbehave.hook = true
    const { jobId } = await ada.mutation(ref.start, { kind: 'doomed', args: {} })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', refunded: true })
    expect(provider.refunds).toEqual([{ userId: ada.workspaceId, value: 5 }])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    expect(await endsOf(t, jobId)).toEqual([])
  })
})

describe('jobs.get and jobs.cancel', () => {
  test('read and cancel any job from the app\'s own functions, which decide who may', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const stranger = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    await pause(t, true)
    const { stripId, jobId } = await ada.mutation(ref.create, { idea: 'Anyone\'s', panels: 1 })

    // getJob shows a stranger nothing; jobs.get reads it for the app's own query.
    expect(await stranger.query(ref.getJob, { jobId })).toBeNull()
    expect(await stranger.query(ref.peek, { jobId })).toMatchObject({ id: jobId, status: 'queued', waitingOn: 'paused', owner: ada.workspaceId, userId: ada.userId, args: { stripId, idea: 'Anyone\'s', panels: 1 } })
    expect(await t.query(ref.peek, { jobId: 'no-such-job' })).toBeNull()

    expect(await t.mutation(ref.stop, { jobId })).toBe('queued')
    expect(await t.mutation(ref.stop, { jobId })).toBeNull()
    expect(await t.mutation(ref.stop, { jobId: 'no-such-job' })).toBeNull()
    expect(await t.query(ref.peek, { jobId })).toMatchObject({ status: 'canceled' })
    expect(await t.query(ref.peek, { jobId })).not.toHaveProperty('canCancel')
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
    await drain(t)
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'canceled' })])
  })

  test('cancel a running job without a refund: it stays charged', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Runs', panels: 2 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    await t.action(ref.billJob, { op: 'charge', jobId })
    expect(await t.mutation(ref.stop, { jobId })).toBe('running')
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'canceled', charged: true, refunded: false })
    expect(provider.refunds).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(90)
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'canceled' })])
  })

  test('cancel a job whose workflow already finished without ending it: it ends canceled here, and is heard', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Orphaned', panels: 1 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    // The workflow is gone, as one whose onComplete threw leaves the job running.
    await t.mutation(backendTesting.setWorkflow, { jobId, workflowId: 'no-such-workflow' })
    expect(await t.mutation(ref.stop, { jobId, refund: true })).toBe('running')
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'canceled' })
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'canceled' })])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('a charge that died on its way gives a job\'s hold back once the job has ended', async () => {
    const t = withTesting(testApp())
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Dies', panels: 2 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    await t.mutation(backendTesting.setCharging, { jobId, at: Date.now() })
    await t.mutation(ref.stop, { jobId })
    await drain(t)
    expect(await balanceOf(t, ada.workspaceId!)).toBe(90)
    await expect(t.action(ref.billJob, { op: 'charge', jobId })).rejects.toThrow('ended before its charge')
    expect(await balanceOf(t, ada.workspaceId!)).toBe(100)
  })

  test('cancel a running job, charged unless the app gives it back', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.create, { idea: 'Runs', panels: 2 })
    await t.mutation(ref.runQueue, { op: 'pick' })
    // Charged as it starts.
    await t.action(ref.billJob, { op: 'charge', jobId })
    expect(await t.mutation(ref.stop, { jobId, refund: true })).toBe('running')
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'canceled', refunded: true })
    expect(provider.refunds).toEqual([{ userId: ada.workspaceId, value: 10 }])
    expect(await endsOf(t, jobId)).toEqual([expect.objectContaining({ status: 'canceled' })])
  })
})

describe('an image step', () => {
  test('draws through ctx.image(), metered: its cost and its model reach the job\'s usage and its cost report', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'A fox' } })
    await drain(t)
    const job = await row(t, jobId)
    expect(job).toMatchObject({ status: 'done', result: expect.any(Number), usage: { usd: 0.04, input: 10, output: 100, models: ['openai/gpt-image-2'] } })
  })

  test('past its timeout is aborted and tried again as a timeout, then fails the job provider_refused', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    cover.mode = 'hang'
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'Slow' } })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', attempts: 4, error: { code: 'unavailable', reason: 'provider_refused' }, lastError: expect.stringContaining('timed out after 30s') })
  })

  test('that throws retryable() is tried again instead of failing at once', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    cover.mode = 'empty'
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'Blank' } })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', attempts: 4, lastError: expect.stringContaining('no image') })
  })

  test('with no image and nothing more said is tried once more, not four times, then fails provider_refused', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    cover.mode = 'blank'
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'Blank twice' } })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', attempts: 2, error: { code: 'unavailable', reason: 'provider_refused' }, lastError: expect.stringContaining('No image generated') })
  })

  test('with no image and a finish reason for safety fails at once as content_blocked', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    cover.mode = 'unsafe'
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'Unsafe' } })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', attempts: 1, error: { code: 'invalid_input', reason: 'content_blocked' } })
  })

  test('fails at once when the provider says its filter refused the prompt', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await fund(t, ada.workspaceId!, 100)
    cover.mode = 'filtered'
    const { jobId } = await ada.mutation(ref.start, { kind: 'covered', args: { idea: 'Refused' } })
    await drain(t)
    expect(await row(t, jobId)).toMatchObject({ status: 'failed', attempts: 1, error: { code: 'invalid_input', reason: 'content_blocked' } })
  })

  test('refuses a timeout the stall sweep would cut short, where the step is defined', () => {
    expect(() => jobs.step({ timeout: 5 * MINUTE, args: {}, handler: async () => null })).toThrow(/below the queue's `stallAfter`/)
    expect(() => jobs.step({ timeout: 0, args: {}, handler: async () => null })).toThrow(/above 0/)
  })
})
