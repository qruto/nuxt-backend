/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { generateText } from 'ai'
import { asUser, backendTest, drain, seedBilling, stubBilling, TEST_UNSAFE_CODE } from 'nuxt-backend/test'
import type { TestBillingProvider } from '../../src/convex/billing/test-billing'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { defineJobQueue } from 'nuxt-backend/ai'
import type { StepJob } from '../../src/convex/ai/jobs/queue'
import { setupAi } from '#hub/ai'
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
const ai = setupAi(components as never, { billing, rateLimiter })
const jobs = defineJobQueue(components as never, { ai })

const appSchema = defineSchema({
  steps: defineTable({ job: v.any() }),
})

/** Whether a page's step checks its page with the safety classifier, marked unsafe. */
const check = { page: false }

const drawPage = jobs.step({
  model: 'test/image',
  args: { comicId: v.string(), page: v.number() },
  handler: async (ctx, { comicId, page }) => {
    await ctx.runMutation(makeFunctionReference<'mutation'>('comics:sawJob'), { job: ctx.job })
    if (check.page) await ai.moderate(ctx, { text: `Page ${page} ${TEST_UNSAFE_CODE('S7')}` }, { subject: comicId, stage: `output:${page}` })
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
const read = queryGeneric({ args: { jobId: v.string() }, handler: async (ctx, { jobId }) => jobs.get(ctx, jobId) })
const sawJob = mutationGeneric({ args: { job: v.any() }, handler: async (ctx, { job }) => void await ctx.db.insert('steps', { job }) })

const testApp = backendTest(appSchema, {
  './_generated/api.js': () => Promise.resolve({}),
  './ai.js': () => Promise.resolve(ai.api),
  './jobs.js': () => Promise.resolve(jobs.api),
  './comics.js': () => Promise.resolve({ drawPage, print, misprint, start, read, sawJob }),
})
type App = ReturnType<typeof testApp>

const ref = {
  start: makeFunctionReference<'mutation', { kind: 'print' | 'misprint', comicId: string, pages?: number }, string>('comics:start'),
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
