/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anyApi, componentsGeneric, defineSchema, defineTable, type FunctionReference, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { asUser, backendTest, drain, seedBilling, stubBilling } from 'nuxt-backend/test'
import type { TestBillingProvider } from '../../src/convex/billing/test-billing'
import type { CreditsBalanceEvent } from '../../src/convex/ai/config'
import type { BillingEntityCtx } from '../../src/convex/billing/types/setup'
import type { JobRecord } from '../../src/convex/ai/jobs/queue'
import * as packaged from 'nuxt-backend/api'
import router from 'nuxt-backend/http'
import { resetBackend } from '../../src/convex/core/registry'
import { type BackendOptions, defineBackend } from 'nuxt-backend/server'

// What a program's calls cost: its credits come off the balance its
// workspace pays from, up to the cap the key was given, whether the endpoint
// spends them itself or starts a job that does.

const METER_ID = 'meter_credits'
const backendName = anyApi.backend as any

/** What the balance hooks were told. */
const crossings: CreditsBalanceEvent[] = []

function app({ billing, ...options }: BackendOptions = {}) {
  resetBackend()
  const backend = defineBackend({
    brand: { name: 'Panels' },
    permissions: { 'strips:read': 'Read comic strips', 'strips:write': 'Create and change comic strips' },
    apiKeys: {},
    billing: { credits: { credits: { meterId: METER_ID, eventName: 'credits', property: 'amount' } }, accessToken: 'test-billing-token', ...billing },
    ai: { credits: { lowBalanceThreshold: 5 } },
    hooks: { 'credits:low': (_ctx, event) => void crossings.push(event) },
    ...options,
  } as BackendOptions)
  const { key } = backend.functions
  const jobs = backend.ai.defineQueue()
  const draw = jobs.define({
    meter: 'credits',
    cost: ({ panels }) => panels,
    args: { panels: v.number() },
    handler: async (_job, { panels }) => ({ panels }),
  })
  const v1 = backend.defineApi({
    'GET /plan': key.query({
      permission: 'strips:read',
      summary: 'What the workspace pays for',
      args: {},
      returns: v.any(),
      handler: async ctx => ({
        entity: await backend.billing.requireEntity(ctx, { access: 'member' }),
        exports: await backend.billing.hasFeature(ctx, 'exports'),
        projects: await backend.billing.getQuota(ctx, 'projects'),
      }),
    }),
    'GET /invoices': key.query({ permission: 'strips:read', summary: 'What only a person reads', args: {}, returns: v.any(), handler: async ctx => backend.billing.requireEntity(ctx, { access: 'manage' }) }),
    'POST /panels': key.mutation({
      permission: 'strips:write',
      summary: 'Draw a panel',
      args: { credits: v.number() },
      returns: v.null(),
      handler: async (ctx, { credits }) => {
        await backend.billing.spendCredits(ctx, { meter: 'credits', value: credits })
        return null
      },
    }),
    'POST /strips': key.mutation({
      permission: 'strips:write',
      summary: 'Draw a strip',
      args: { panels: v.number() },
      returns: v.object({ jobId: v.string() }),
      handler: async (ctx, args) => jobs.enqueue(ctx, makeFunctionReference<'mutation'>('strips:draw') as never, args as never),
    }),
    'GET /strips/{id}': key.query({
      permission: 'strips:read',
      summary: 'How far a strip is',
      args: { id: v.string() },
      returns: v.any(),
      handler: async (ctx, { id }) => {
        const job: JobRecord | null = await jobs.get(ctx, id)
        return job?.owner === ctx.workspace.id ? job : null
      },
    }),
    'DELETE /strips/{id}': key.mutation({ permission: 'strips:write', summary: 'Stop a strip', args: { id: v.string() }, returns: v.null(), handler: async (ctx, { id }) => {
      await jobs.cancel(ctx, id)
      return null
    } }),
  })
  return backendTest(defineSchema({ strips: defineTable({ title: v.string() }) }), {
    './_generated/api.js': () => Promise.resolve({}),
    './backend.js': () => Promise.resolve({ ...packaged }),
    './jobs.js': () => Promise.resolve(jobs as never),
    './strips.js': () => Promise.resolve({ draw }),
    './v1.js': () => Promise.resolve({ ...v1 }),
    './http.js': () => Promise.resolve({ default: router }),
  })()
}

type App = ReturnType<typeof app>
type Member = Awaited<ReturnType<typeof asUser>>

let t: App
let ada: Member
let provider: TestBillingProvider

const newKey = async (more: Record<string, unknown> = {}) => (await ada.action(backendName.createApiKey, { name: 'Zapier', permissions: ['strips:read', 'strips:write'], days: 90, ...more })) as { id: string, secret: string }
const ask = (secret: string, path: string, method = 'GET', body?: unknown) =>
  t.fetch(`/api/v1${path}`, { method, headers: { authorization: `Bearer ${secret}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const balance = async (entityId = ada.workspaceId!): Promise<number | undefined> => {
  const row = await t.query(componentsGeneric().backend!.billing!.getByUser as unknown as FunctionReference<'query'>, { userId: entityId }) as { meters: Array<{ meterId: string, balance: number }> } | null
  return row?.meters.find(meter => meter.meterId === METER_ID)?.balance
}
const spent = async () => (await ada.query(backendName.listApiKeys, {})).keys[0].spent
const trail = async () => (await ada.query(backendName.listWorkspaceActivity, { paginationOpts: { numItems: 50, cursor: null } })).page as Array<{ type: string, actor: { kind: string, name: string | null }, subject: { kind: string } }>

async function start(options?: BackendOptions) {
  t = app(options)
  ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
  await seedBilling(t, options?.billing?.billTo === 'user' ? ada.userId : ada.workspaceId!, { customer: true, credits: { [METER_ID]: 20 } })
}

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  provider = stubBilling()
  crossings.length = 0
  await start()
})

afterEach(() => {
  provider.restore()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('what a key reads and spends', () => {
  test('is what its workspace pays for, and never how it pays', async () => {
    const { secret } = await newKey()
    const plan = await ask(secret, '/plan')
    expect(await plan.json()).toEqual({ entity: { id: ada.workspaceId, kind: 'workspace', email: '' }, exports: false, projects: { limit: 0, used: 0 } })

    const invoices = await ask(secret, '/invoices')
    expect(invoices.status).toBe(403)
    expect(await invoices.json()).toMatchObject({ code: 'forbidden', reason: 'permission' })
  })

  test('comes off the workspace\'s balance, and is refused once that is short', async () => {
    const { secret } = await newKey()
    expect((await ask(secret, '/panels', 'POST', { credits: 15 })).status).toBe(204)
    expect(await balance()).toBe(5)
    expect(await spent()).toBe(15)

    const short = await ask(secret, '/panels', 'POST', { credits: 6 })
    expect(short.status).toBe(402)
    expect(await short.json()).toMatchObject({ code: 'insufficient_credits', balance: 5, need: 6 })
  })

  test('with `billTo: \'user\'` is paid by who made the key', async () => {
    await start({ billing: { billTo: 'user' } })
    const { secret } = await newKey()
    expect((await (await ask(secret, '/plan')).json()).entity).toEqual({ id: ada.userId, kind: 'user', email: '' })
    expect((await ask(secret, '/panels', 'POST', { credits: 3 })).status).toBe(204)
    expect(await balance(ada.userId)).toBe(17)
  })

  test('goes through the app\'s own resolver, which hears which key calls', async () => {
    const heard: Array<BillingEntityCtx['program']> = []
    await start({ billing: { billTo: 'user', resolveEntity: async (ctx) => {
      heard.push(ctx.program)
      return ctx.program ? { id: `team:${ctx.program.workspace.id}`, kind: 'workspace', email: '' } : null
    } } })
    const { id, secret } = await newKey()
    expect((await (await ask(secret, '/plan')).json()).entity.id).toBe(`team:${ada.workspaceId}`)
    expect(heard[0]).toMatchObject({ kind: 'key', id, userId: ada.userId })
  })

  test('is refused where that resolver names another workspace, or none', async () => {
    let entity: { id: string, kind: 'workspace', email: string } | null = { id: 'someone-elses', kind: 'workspace', email: '' }
    await start({ billing: { resolveEntity: async () => entity } })
    const { secret } = await newKey()
    expect(await (await ask(secret, '/plan')).json()).toMatchObject({ status: 403, code: 'forbidden', reason: 'not_member' })
    entity = null
    expect(await (await ask(secret, '/plan')).json()).toMatchObject({ code: 'no_workspace' })
  })
})

describe('a key\'s monthly cap', () => {
  test('stops the key, not the workspace', async () => {
    const { secret } = await newKey({ monthlyCredits: 10 })
    expect((await ask(secret, '/panels', 'POST', { credits: 8 })).status).toBe(204)

    const over = await ask(secret, '/panels', 'POST', { credits: 3 })
    expect(over.status).toBe(402)
    expect(await over.json()).toEqual({
      title: 'Payment Required', status: 402, detail: 'This API key may spend 10 credits a month, and 8 are used.',
      code: 'quota_exceeded', quota: 'api_key_credits', limit: 10, used: 8, amount: 3, plans: [],
    })
    expect(await balance()).toBe(12)

    const { secret: other } = await newKey({ name: 'Make' })
    expect((await ask(other, '/panels', 'POST', { credits: 3 })).status).toBe(204)
  })

  test('starts again with the month', async () => {
    const { secret } = await newKey({ monthlyCredits: 10 })
    await ask(secret, '/panels', 'POST', { credits: 10 })
    expect((await ask(secret, '/panels', 'POST', { credits: 1 })).status).toBe(402)
    vi.setSystemTime(Date.UTC(2027, 0, 1, 0, 1))
    expect((await ask(secret, '/panels', 'POST', { credits: 1 })).status).toBe(204)
  })
})

describe('a job a key starts', () => {
  test('is the workspace\'s, names the key, and counts against its cap', async () => {
    const { id, secret } = await newKey({ monthlyCredits: 16 })
    const started = await ask(secret, '/strips', 'POST', { panels: 15 })
    expect(started.status).toBe(200)
    const { jobId } = await started.json() as { jobId: string }
    // Held already, so a second one that would pass the cap is refused before it joins.
    expect(await (await ask(secret, '/strips', 'POST', { panels: 2 })).json()).toMatchObject({ code: 'quota_exceeded', quota: 'api_key_credits', limit: 16, used: 15 })

    await drain(t, vi)
    const job = await (await ask(secret, `/strips/${jobId}`)).json() as JobRecord
    expect(job).toMatchObject({ status: 'done', owner: ada.workspaceId, apiKey: id, charged: 15 })
    expect(job.userId).toBeUndefined()
    expect(await balance()).toBe(5)
    expect(await spent()).toBe(15)

    // The balance it took below the low mark is told of, with the key.
    expect(crossings).toEqual([{ entityId: ada.workspaceId, apiKey: id, meter: 'credits', meterId: METER_ID, balance: 5, previousBalance: 20, spent: 15, threshold: 5 }])
    expect((await trail()).find(row => row.type === 'billing.credits_low')).toMatchObject({ actor: { kind: 'key', name: 'Zapier' } })
  })

  test('is read by the workspace\'s members, and stopped by the key', async () => {
    const { secret } = await newKey()
    const { jobId } = await (await ask(secret, '/strips', 'POST', { panels: 4 })).json() as { jobId: string }
    const getJob = makeFunctionReference<'query'>('jobs:getJob') as unknown as FunctionReference<'query'>
    expect(await ada.query(getJob, { jobId })).toMatchObject({ status: 'queued', canCancel: true })
    const stranger = await asUser(t, { email: 'eve@example.com', workspace: true })
    expect(await stranger.query(getJob, { jobId })).toBeNull()

    expect((await ask(secret, `/strips/${jobId}`, 'DELETE')).status).toBe(204)
    await drain(t, vi)
    expect(await balance()).toBe(20)
    expect(await spent()).toBe(0)
    expect((await trail()).find(row => row.type === 'job.canceled')).toMatchObject({ actor: { kind: 'key', name: 'Zapier' } })
  })
})
