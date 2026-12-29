/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { generateText } from 'ai'
import { asUser, backendTest, drain, fixtures, seedBilling, stubBilling } from 'nuxt-backend/test'
import type { TestBillingProvider } from '../../src/convex/billing/test-billing'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { CreditsBalanceEvent } from '../../src/convex/ai/config'
import type { JobEnd, StepJob } from '../../src/convex/ai/jobs/queue'
import { defineJobQueue, setupAi } from '#hub/ai'
import { setupBilling } from '#hub/billing'
import { setupRateLimiter } from '#hub/rate-limit'

// A print shop on the package's own billing, end to end: a comic is printed
// page by page and charged for the pages it made (`charge: 'output'`), with
// the comic's id on the usage event. Metadata no usage event takes fails the
// job before anything is charged. Each page's step knows whose job it is,
// and a safety check in it names them.

const METER_ID = 'meter_credits'
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const backend = components.backend

const billing = setupBilling(components as never, {
  email: { sendTemplate: async () => 'email_1' } as never,
  credits: { credits: { meterId: METER_ID, eventName: 'credits', property: 'amount' } },
  accessToken: 'test-billing-token',
})
const rateLimiter = setupRateLimiter(components as never)
/** The balance hooks that ran, by name, with what each was told. */
const crossings: Array<[hook: string, event: CreditsBalanceEvent]> = []
const ai = setupAi(components as never, {
  billing,
  rateLimiter,
  credits: { lowBalanceThreshold: 5 },
  hooks: {
    'credits:low': (_ctx, event) => void crossings.push(['low', event]),
    'credits:exhausted': (_ctx, event) => void crossings.push(['exhausted', event]),
  },
})
const ends: JobEnd[] = []
const jobs = defineJobQueue(components as never, { ai, onJobEnd: (_ctx, end) => void ends.push(end) })

const appSchema = defineSchema({
  steps: defineTable({ job: v.any() }),
})

/** Whether a page's step checks its page with the safety classifier, marked unsafe. */
const check = { page: false }

/** What happens while a page is drawn, before its model answers: the comic canceled from under it, or the model down. */
let whileDrawing: ((ctx: { runMutation: unknown }, page: number) => Promise<void>) | undefined

const drawPage = jobs.step({
  model: 'test/image',
  args: { comicId: v.string(), page: v.number() },
  handler: async (ctx, { comicId, page }) => {
    await ctx.runMutation(makeFunctionReference<'mutation'>('comics:sawJob'), { job: ctx.job })
    if (check.page) await ai.moderate(ctx, { text: `Page ${page} ${fixtures.unsafe('S7')}` }, { subject: comicId, stage: `output:${page}` })
    await whileDrawing?.(ctx as never, page)
    const { text } = await generateText({ model: ctx.model(), prompt: `Page ${page}` })
    return text
  },
})

/** A comic printed page by page, charged a credit a page it made, held at its page count. */
const print = jobs.define({
  meter: 'credits',
  charge: 'output',
  cost: ({ pages }) => pages,
  args: { comicId: v.string(), pages: v.number() },
  handler: async (job, { comicId, pages }) => {
    for (let page = 1; page <= pages; page++) {
      await job.run(makeFunctionReference<'action'>('comics:drawPage') as unknown as FunctionReference<'action', 'internal'>, { comicId, page })
    }
    await job.charge(pages, { metadata: { comicId } })
    return { comicId }
  },
})

const page = makeFunctionReference<'action'>('comics:drawPage') as unknown as FunctionReference<'action', 'internal'>

/** A comic that tells how many of its pages are printed, and is charged at the end: three credits a page. */
const serial = jobs.define({
  meter: 'credits',
  charge: 'output',
  cost: ({ pages }) => pages * 3,
  args: { comicId: v.string(), pages: v.number() },
  handler: async (job, { comicId, pages }) => {
    for (let done = 0; done < pages; done++) {
      await job.progress({ done, total: pages })
      await job.run(page, { comicId, page: done + 1 })
    }
    await job.charge(pages * 3)
  },
})

/** A comic whose pages are printed all at once, each one told as it is done. */
const sheet = jobs.define({
  meter: 'credits',
  charge: 'output',
  cost: ({ pages }) => pages,
  args: { comicId: v.string(), pages: v.number() },
  handler: async (job, { comicId, pages }) => {
    let done = 0
    await Promise.all(Array.from({ length: pages }, async (_, index) => {
      await job.run(page, { comicId, page: index + 1 })
      await job.progress({ done: ++done, total: pages })
    }))
    await job.charge(pages)
  },
})

/** Metadata past the billing provider's limits on a usage event, by the comic id that tags its charge with it. */
const misfits: Record<string, Record<string, string>> = {
  'long-value': { note: 'x'.repeat(501) },
  'long-key': { ['k'.repeat(41)]: 'v' },
  'provider-key': { _cost: '1' },
  'crowded': Object.fromEntries(Array.from({ length: 48 }, (_, i) => [`key${i}`, 'v'])),
}

/** A comic that charges its pages, then fails to bind; or tags its charge with a number, or metadata past the provider's limits, which no usage event takes. */
const misprint = jobs.define({
  meter: 'credits',
  charge: 'output',
  cost: ({ pages }) => pages,
  args: { comicId: v.string(), pages: v.number() },
  handler: async (job, { comicId, pages }) => {
    if (comicId === 'numbered') await job.charge(pages, { metadata: { pages } as never })
    if (misfits[comicId]) await job.charge(pages, { metadata: misfits[comicId] })
    await job.charge(pages, { metadata: { comicId } })
    throw new Error('The comic could not be bound.')
  },
})

const start = mutationGeneric({
  args: { kind: v.string(), comicId: v.string(), pages: v.optional(v.number()) },
  handler: async (ctx, { kind, comicId, pages }) => {
    const { jobId } = await jobs.enqueue(ctx, makeFunctionReference<'mutation'>(`comics:${kind}`) as never, { comicId, ...(pages === undefined ? {} : { pages }) })
    return jobId
  },
})
const stop = mutationGeneric({ args: { jobId: v.string(), refund: v.optional(v.boolean()) }, handler: async (ctx, { jobId, refund }) => jobs.cancel(ctx, jobId, { refund }) })
const read = queryGeneric({ args: { jobId: v.string() }, handler: async (ctx, { jobId }) => jobs.get(ctx, jobId) })
const sawJob = mutationGeneric({ args: { job: v.any() }, handler: async (ctx, { job }) => void await ctx.db.insert('steps', { job }) })

const testApp = backendTest(appSchema, {
  './_generated/api.js': () => Promise.resolve({}),
  './ai.js': () => Promise.resolve(ai.api),
  './jobs.js': () => Promise.resolve(jobs),
  './comics.js': () => Promise.resolve({ drawPage, print, misprint, serial, sheet, start, stop, read, sawJob }),
})
type App = ReturnType<typeof testApp>

const ref = {
  start: makeFunctionReference<'mutation', { kind: 'print' | 'misprint' | 'serial' | 'sheet', comicId: string, pages?: number }, string>('comics:start'),
  stop: makeFunctionReference<'mutation', { jobId: string, refund?: boolean }, string | null>('comics:stop'),
  read: makeFunctionReference<'query', { jobId: string }, Record<string, unknown> | null>('comics:read'),
  listAdminModerationFlags: makeFunctionReference<'query', { paginationOpts: { numItems: number, cursor: string | null } }, { page: Array<Record<string, unknown>> }>('ai:listAdminModerationFlags'),
}

async function balanceOf(t: App, entityId: string): Promise<number | undefined> {
  const row = await t.query(backend.billing.getByUser as unknown as FunctionReference<'query'>, { userId: entityId }) as { meters: Array<{ meterId: string, balance: number }> } | null
  return row?.meters.find(meter => meter.meterId === METER_ID)?.balance
}

const job = (t: App, jobId: string) => t.query(ref.read, { jobId })
const rows = <Table extends 'steps'>(t: App, table: Table) => t.run(ctx => ctx.db.query(table).collect())

let provider: TestBillingProvider

beforeEach(() => {
  vi.useFakeTimers()
  provider = stubBilling()
  check.page = false
  whileDrawing = undefined
  ends.length = 0
  crossings.length = 0
})

afterEach(() => {
  provider.restore()
  vi.useRealTimers()
})

describe('a charge\'s metadata', () => {
  test('takes string metadata only: a number fails the job before anything is charged', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })
    const jobId = await ada.mutation(ref.start, { kind: 'misprint', comicId: 'numbered', pages: 2 })
    await drain(t, vi)
    expect(await job(t, jobId)).toMatchObject({ status: 'failed', charged: 0 })
    expect(provider.events).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(10)
  })

  test.each([
    ['a value over 500 characters', 'long-value', /`metadata\.note` is 501 characters, over the 500/],
    ['a key over 40 characters', 'long-key', /is no key a usage event takes: 1 to 40 ASCII characters/],
    ['a key of the provider\'s own', 'provider-key', /"_cost" is no key a usage event takes/],
    ['more keys than the event has room for', 'crowded', /has 48 keys, over the 47 of your own/],
  ])('takes metadata within the provider\'s limits only: %s fails the job where it was charged, before anything is', async (_label, comicId, message) => {
    const t = testApp()
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const jobId = await ada.mutation(ref.start, { kind: 'misprint', comicId, pages: 2 })
    await drain(t, vi)
    expect(await job(t, jobId)).toMatchObject({ status: 'failed', charged: 0 })
    expect(provider.events).toEqual([])
    expect(await balanceOf(t, ada.workspaceId!)).toBe(10)
    expect(logged.mock.calls.flat().map(String).join('\n')).toMatch(message)
    logged.mockRestore()
  })
})

describe('a step', () => {
  test('knows whose job it runs for, and a safety check in it names them on its flag', async () => {
    const t = testApp()
    const ada = await asUser(t)
    const admin = await asUser(t, { role: 'admin' })
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })
    check.page = true

    const jobId = await ada.mutation(ref.start, { kind: 'print', comicId: 'comic-5', pages: 1 })
    await drain(t, vi)

    const [seen] = await rows(t, 'steps')
    expect(seen!.job as StepJob).toEqual({ id: jobId, attempt: 1, owner: ada.workspaceId, userId: ada.userId })
    const flags = await admin.query(ref.listAdminModerationFlags, { paginationOpts: { numItems: 10, cursor: null } })
    expect(flags.page).toEqual([expect.objectContaining({ userId: ada.userId, owner: ada.workspaceId, subject: 'comic-5', stage: 'output:1', codes: ['S7'] })])
  })
})

/** What the workspace's activity says of its balance, oldest first. */
const balanceEvents = async (t: App, workspaceId: string) => {
  const { page } = await t.query(backend.audit.list as unknown as FunctionReference<'query'>, { view: { kind: 'workspace', workspaceId, viewerId: 'reader' }, paginationOpts: { numItems: 50, cursor: null } }) as { page: Array<{ type: string }> }
  return page.filter(event => event.type.startsWith('billing.credits_')).reverse()
}

describe('a balance a job\'s charge takes down', () => {
  test('is told once as it crosses the low mark, with the member who started the job', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })

    await ada.mutation(ref.start, { kind: 'print', comicId: 'comic-1', pages: 4 })
    await drain(t, vi)
    // Six left: above the mark.
    expect(crossings).toEqual([])

    await ada.mutation(ref.start, { kind: 'print', comicId: 'comic-2', pages: 2 })
    await drain(t, vi)
    expect(crossings).toEqual([['low', { entityId: ada.workspaceId, userId: ada.userId, meter: 'credits', meterId: METER_ID, balance: 4, previousBalance: 6, spent: 2, threshold: 5 }]])

    // Below the mark already: nothing new to tell until the last credit goes.
    await ada.mutation(ref.start, { kind: 'print', comicId: 'comic-3', pages: 1 })
    await drain(t, vi)
    expect(crossings).toHaveLength(1)
    await ada.mutation(ref.start, { kind: 'print', comicId: 'comic-4', pages: 3 })
    await drain(t, vi)
    expect(crossings.map(([hook]) => hook)).toEqual(['low', 'exhausted'])

    expect(await balanceEvents(t, ada.workspaceId!)).toEqual([
      expect.objectContaining({ type: 'billing.credits_low', data: { balance: 4, threshold: 5, meter: 'credits' } }),
      expect.objectContaining({ type: 'billing.credits_exhausted', data: { balance: 0, meter: 'credits' } }),
    ])
  })
})

describe('a cancel before `job.charge`', () => {
  /** A comic put in line on ten credits, canceled while `at` is drawn: what it was charged, and the balance left. */
  const canceledAt = async (kind: 'print' | 'serial' | 'sheet', pages: number, at: number, options: { refund?: boolean, broken?: boolean } = {}) => {
    const t = testApp()
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })
    let jobId = ''
    let canceled = false
    whileDrawing = async (ctx, drawing) => {
      if (drawing !== at || canceled) return
      canceled = true
      await (ctx as unknown as { runMutation: (ref: unknown, args: unknown) => Promise<unknown> }).runMutation(ref.stop, { jobId, refund: options.refund })
      if (options.broken) throw new Error('The model is down.')
    }
    jobId = await ada.mutation(ref.start, { kind, comicId: 'comic-1', pages })
    await drain(t, vi)
    return { job: await job(t, jobId), balance: await balanceOf(t, ada.workspaceId!), drawn: (await rows(t, 'steps')).length }
  }

  test('pays for the pages made, the one under way included, by the progress the job told', async () => {
    const { job, balance, drawn } = await canceledAt('serial', 3, 2)
    expect(drawn).toBe(2)
    expect(job).toMatchObject({ status: 'canceled', charged: 6 })
    expect(balance).toBe(4)
    // What it paid took the balance under its low mark, which is told as for any charge.
    expect(crossings).toEqual([['low', expect.objectContaining({ balance: 4, previousBalance: 10, spent: 6 })]])
  })

  test('pays in full while its last page is made', async () => {
    const { job, balance } = await canceledAt('serial', 3, 3)
    expect(job).toMatchObject({ status: 'canceled', charged: 9 })
    // The app hears of the end once, with what the job paid.
    expect(ends).toEqual([expect.objectContaining({ status: 'canceled', charged: 9 })])
    expect(balance).toBe(1)
  })

  test('pays for every page made, for pages made at once', async () => {
    const { job, balance, drawn } = await canceledAt('sheet', 4, 4)
    expect(drawn).toBe(4)
    expect(job).toMatchObject({ status: 'canceled', charged: 4 })
    expect(balance).toBe(6)
  })

  test('pays its whole cost when the job never told its progress', async () => {
    const { job, balance } = await canceledAt('print', 4, 2)
    expect(job).toMatchObject({ status: 'canceled', charged: 4 })
    expect(balance).toBe(6)
  })

  test('costs nothing when the only page under way was never made', async () => {
    const { job, balance } = await canceledAt('print', 4, 1, { broken: true })
    expect(job).toMatchObject({ status: 'canceled', charged: 0 })
    expect(balance).toBe(10)
  })

  test('costs nothing with a refund, whatever was made', async () => {
    const { job, balance } = await canceledAt('serial', 3, 3, { refund: true })
    expect(job).toMatchObject({ status: 'canceled', charged: 0 })
    expect(balance).toBe(10)
    expect(crossings).toEqual([])
  })

  test('costs nothing while the job waits', async () => {
    const t = testApp()
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 10 } })
    const jobId = await ada.mutation(ref.start, { kind: 'serial', comicId: 'comic-1', pages: 3 })
    expect(await t.mutation(ref.stop, { jobId })).toBe('queued')
    await drain(t, vi)
    expect(await job(t, jobId)).toMatchObject({ status: 'canceled', charged: 0 })
    expect(await balanceOf(t, ada.workspaceId!)).toBe(10)
  })
})
