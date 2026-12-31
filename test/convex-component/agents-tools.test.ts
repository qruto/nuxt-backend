/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineTable, type FunctionReference, makeFunctionReference } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { drain, seedBilling, seedWorkspace, stubBilling } from 'nuxt-backend/test'
import type { TestBillingProvider } from '../../src/convex/billing/test-billing'
import type { JobRecord } from '../../src/convex/ai/jobs/queue'
import { agentsApp, type AgentsApp, allowed, api, asUser, call, connected, type Person, registered, requestQuery, SITE } from '../helpers/agents'

// The app's own endpoints as tools of an AI assistant: which it sees, what a
// call does and answers, and where it stops: at what its person allowed, at
// what they may do themselves, and at what the workspace pays for.

const METER_ID = 'meter_credits'
const PERMISSIONS = { 'strips:read': 'Read comic strips', 'strips:write': 'Create and change comic strips' }
const vStrip = v.object({ id: v.id('strips'), title: v.string() })

const newApp = agentsApp({
  billing: { credits: { credits: { meterId: METER_ID, eventName: 'credits', property: 'amount' } }, accessToken: 'test-billing-token' },
  ai: { credits: { lowBalanceThreshold: 5 } },
  limits: { stripWrite: { kind: 'fixed window', rate: 3, period: 60_000 } },
}, (backend) => {
  const { key } = backend.functions
  const jobs = backend.ai.defineQueue()
  const draw = jobs.define({ meter: 'credits', cost: ({ panels }) => panels, args: { panels: v.number() }, handler: async (_job, { panels }) => ({ panels }) })
  const v1 = backend.defineApi({
    'GET /strips': key.query({
      permission: 'strips:read',
      summary: 'The newest strips',
      tool: true,
      args: { limit: v.optional(v.number()) },
      fields: { limit: 'How many, 20 unless you say.' },
      returns: v.array(vStrip),
      handler: async (ctx, { limit }) => {
        const strips = await (ctx.db as any).query('strips').withIndex('workspaceId', (q: any) => q.eq('workspaceId', ctx.workspace.id)).order('desc').take(limit ?? 20)
        return strips.map(({ _id, title }: any) => ({ id: _id, title }))
      },
    }),
    'GET /strips/{id}': key.query({
      permission: 'strips:read',
      summary: 'One strip',
      tool: true,
      args: { id: v.id('strips') },
      returns: vStrip,
      handler: () => { throw new ConvexError({ code: 'strip_locked', message: 'Someone else edits this strip.' }) },
    }),
    'POST /strips': key.mutation({
      permission: 'strips:write',
      limit: 'stripWrite',
      summary: 'Create a strip',
      tool: { destructive: false },
      args: { title: v.string() },
      returns: vStrip,
      handler: async (ctx, { title }) => ({ id: await ctx.db.insert('strips' as never, { title, workspaceId: ctx.workspace.id } as never) as never, title }),
    }),
    // Not a tool: for programs with a key.
    'DELETE /strips/{id}': key.mutation({ permission: 'strips:write', summary: 'Delete a strip', args: { id: v.id('strips') }, returns: v.null(), handler: async (ctx, { id }) => ctx.db.delete(id).then(() => null) }),
    'GET /me': key.query({ permission: 'strips:read', summary: 'Who calls', tool: true, args: {}, returns: v.any(), handler: async ctx => ({ caller: ctx.caller, workspace: ctx.workspace.id, signedIn: await ctx.auth.getUserIdentity() }) }),
    'GET /broken': key.query({ permission: 'strips:read', summary: 'Answers what it does not declare', tool: true, args: {}, returns: v.object({ ok: v.boolean() }), handler: () => ({ ok: true, secret: 'do not tell' }) }),
    'GET /exports': key.query({ permission: 'strips:read', summary: 'What a paid plan has', tool: true, feature: 'exports', args: {}, returns: v.null(), handler: () => null }),
    'POST /drawings': key.mutation({ permission: 'strips:write', summary: 'Draw a strip', tool: true, args: { panels: v.number() }, returns: v.object({ jobId: v.string() }), handler: async (ctx, args) => jobs.enqueue(ctx, makeFunctionReference<'mutation'>('drawings:draw') as never, args as never) }),
    'DELETE /drawings/{id}': key.mutation({ permission: 'strips:write', summary: 'Stop a drawing', tool: true, args: { id: v.string() }, returns: v.null(), handler: async (ctx, { id }) => jobs.cancel(ctx, id).then(() => null) }),
    'GET /drawings/{id}': key.query({ permission: 'strips:read', summary: 'How far a drawing is', tool: true, args: { id: v.string() }, returns: v.any(), handler: async (ctx, { id }) => jobs.get(ctx, id) }),
  })
  return { v1, jobs: jobs as never, drawings: { draw } }
}, { strips: defineTable({ workspaceId: v.string(), title: v.string() }).index('workspaceId', ['workspaceId']) })

const component = (componentsGeneric() as any).backend
let t: AgentsApp
let ada: Person
let provider: TestBillingProvider

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', SITE)
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  provider = stubBilling()
  t = newApp()
  ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
  await seedBilling(t, ada.workspaceId!, { customer: true, credits: { [METER_ID]: 20 } })
})

afterEach(() => {
  provider.restore()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

/** Use a tool: what it answered, or the refusal its model reads. */
async function use(token: string, name: string, args: Record<string, unknown> = {}) {
  const { status, body } = await call(t, token, 'tools/call', { name, arguments: args })
  expect(status).toBe(200)
  const { isError, structuredContent, content } = body.result ?? { isError: true, content: [{ text: body.error.message }] }
  if (!isError) return { answer: structuredContent }
  const [said, data] = content[0].text.split('\n')
  return { said, ...(data ? JSON.parse(data) : {}) }
}
const toolsOf = async (token: string) => ((await call(t, token, 'tools/list')).body.result.tools as Array<{ name: string }>).map(({ name }) => name)
const tokenOf = async (person: Person = ada, permissions = Object.keys(PERMISSIONS), workspaceId = person.workspaceId) => (await connected(t, person, { permissions, workspaceId })).tokens.access_token
const trail = async () => (await ada.query(api.backend.listWorkspaceActivity, { paginationOpts: { numItems: 50, cursor: null } })).page as Array<{ type: string, actor: unknown, subject: unknown }>
const setRole = async (person: Person, workspaceId: string, role: string) => {
  const member = await t.run(ctx => ctx.runQuery(component.adapter.findOne, { model: 'member', where: [{ field: 'userId', value: person.userId }, { field: 'organizationId', value: workspaceId }] }))
  await t.mutation(component.adapter.updateOne, { input: { model: 'member', where: [{ field: '_id', value: member._id }], update: { role } } } as never)
}

describe('the app\'s tools', () => {
  test('are the endpoints that say so, as far as the connection\'s permissions go', async () => {
    expect(await toolsOf(await tokenOf())).toEqual(['whoami', 'getStrips', 'postStrips', 'getMe', 'getBroken', 'getExports', 'postDrawings', 'getStripsById', 'deleteDrawingsById', 'getDrawingsById'])
    expect(await toolsOf(await tokenOf(ada, ['strips:read']))).toEqual(['whoami', 'getStrips', 'getMe', 'getBroken', 'getExports', 'getStripsById', 'getDrawingsById'])
    expect(await toolsOf(await tokenOf(ada, []))).toEqual(['whoami'])
  })

  test('work in the one workspace the person picked', async () => {
    const token = await tokenOf()
    const made = await use(token, 'postStrips', { title: 'Moon Cats' })
    expect(made).toEqual({ answer: { id: expect.any(String), title: 'Moon Cats' } })
    expect(await use(token, 'getStrips')).toEqual({ answer: { result: [made.answer] } })
    const bob = await asUser(t, { email: 'bob@example.com', name: 'Bob', workspace: true })
    expect(await use(await tokenOf(bob), 'getStrips')).toEqual({ answer: { result: [] } })
  })

  test('know who calls: the assistant, and whose it is', async () => {
    const { answer } = await use(await tokenOf(), 'getMe')
    expect(answer).toEqual({ result: { caller: { kind: 'agent', id: expect.any(String), name: 'Desk Assistant', userId: ada.userId }, workspace: ada.workspaceId, signedIn: null } })
  })

  test('are refused in words a model can act on', async () => {
    const token = await tokenOf()
    expect(await use(token, 'postStrips', {})).toEqual({ said: 'This endpoint needs `title`.', code: 'invalid_input', field: 'title' })
    expect(await use(token, 'postStrips', { title: 'a', $where: 1 })).toEqual({ said: 'This endpoint takes no `$where`.', code: 'invalid_input', field: '$where' })
    expect(await use(token, 'getStripsById', { id: 'strips:1' })).toMatchObject({ code: 'invalid_input', field: 'id' })
    const { answer: { id } } = await use(token, 'postStrips', { title: 'Moon Cats' })
    expect(await use(token, 'getStripsById', { id })).toEqual({ said: 'Someone else edits this strip.', code: 'strip_locked' })
    expect(await use(token, 'getExports')).toMatchObject({ said: expect.stringContaining('plan does not include this'), code: 'feature_required', feature: 'exports' })
    // What it answered wrongly is the app's to know.
    expect(await use(token, 'getBroken')).toEqual({ said: 'Something went wrong in the app. It was not your request.' })
  })

  test('that are none are unknown, an endpoint without `tool` with them', async () => {
    const token = await tokenOf()
    const { answer: { id } } = await use(token, 'postStrips', { title: 'Moon Cats' })
    for (const name of ['deleteStripsById', 'DELETE /strips/{id}', 'toString']) {
      expect((await call(t, token, 'tools/call', { name, arguments: { id } })).body.error).toMatchObject({ code: -32602 })
    }
    // Nor does the app's file run it for an assistant, whoever asks it to.
    const [{ id: connection }] = (await ada.query(api.backend.listConnectedApps, {})).apps
    const direct = t.mutation(makeFunctionReference<'mutation'>('v1:write') as unknown as FunctionReference<'mutation'>, { caller: { kind: 'agent', id: connection }, asks: { route: 'DELETE /strips/{id}', body: JSON.stringify({ id }) } })
    await expect(direct).rejects.toThrow('There is no such tool.')
  })
})

describe('an assistant does no more', () => {
  test('than its person may in that workspace, from the moment their role changes', async () => {
    const workspaceId = await seedWorkspace(t, { name: 'Studio' })
    const bob = await asUser(t, { email: 'bob@example.com', name: 'Bob', workspace: workspaceId, workspaceRole: 'admin' })
    const token = await tokenOf(bob, undefined, workspaceId)
    expect(await use(token, 'postStrips', { title: 'Moon Cats' })).toHaveProperty('answer')

    await setRole(bob, workspaceId, 'member')
    expect(await toolsOf(token)).toEqual(['whoami'])
    // Asking its person again would not help, so it is told rather than sent to them.
    expect(await use(token, 'postStrips', { title: 'More' })).toMatchObject({ said: expect.stringContaining('may not do this in this workspace') })
    expect((await use(token, 'whoami')).answer.permissions).toEqual([])
    expect((await bob.query(api.backend.listConnectedApps, {})).apps[0].permissions).toEqual([])

    await setRole(bob, workspaceId, 'admin')
    expect(await use(token, 'postStrips', { title: 'More' })).toHaveProperty('answer')
  })

  test('than a role the workspace made lets its person do, as it is now', async () => {
    const workspaceId = await seedWorkspace(t, { name: 'Studio' })
    const grace = await asUser(t, { email: 'grace@example.com', workspace: workspaceId, workspaceRole: 'owner' })
    const { id } = await grace.mutation(api.backend.createWorkspaceRole, { name: 'Reader', permissions: ['strips:read'] })
    const bob = await asUser(t, { email: 'bob@example.com', name: 'Bob', workspace: workspaceId, workspaceRole: id })
    const token = await tokenOf(bob, undefined, workspaceId)
    expect((await use(token, 'whoami')).answer.permissions).toEqual(['strips:read'])
    expect(await use(token, 'getStrips')).toHaveProperty('answer')
    expect(await toolsOf(token)).not.toContain('postStrips')

    await grace.mutation(api.backend.updateWorkspaceRole, { id, name: 'Reader', permissions: [] })
    expect(await toolsOf(token)).toEqual(['whoami'])
    expect((await bob.query(api.backend.listConnectedApps, {})).apps[0].permissions).toEqual([])
  })

  test('than the page let its person give', async () => {
    const workspaceId = await seedWorkspace(t, { name: 'Studio' })
    const bob = await asUser(t, { email: 'bob@example.com', name: 'Bob', workspace: true })
    await t.mutation(component.adapter.create, { input: { model: 'member', data: { userId: bob.userId, organizationId: workspaceId, role: 'member', createdAt: Date.now() } } } as never)
    const review = await bob.action(api.backend.reviewConnection, { query: await requestQuery(await registered(t)) })
    expect(Object.fromEntries(review.workspaces.map(({ id, permissions }: { id: string, permissions: string[] }) => [id, permissions]))).toEqual({ [bob.workspaceId!]: Object.keys(PERMISSIONS), [workspaceId]: [] })
    // Ticked anyway, by a page of someone's own: a member gives nothing, and a later promotion adds nothing.
    const token = await tokenOf(bob, undefined, workspaceId)
    await setRole(bob, workspaceId, 'admin')
    expect(await toolsOf(token)).toEqual(['whoami'])
  })

  test('than its connection allows, and may ask its person for the rest', async () => {
    const token = await tokenOf(ada, ['strips:read'])
    const { status, headers } = await call(t, token, 'tools/call', { name: 'postStrips', arguments: { title: 'Moon Cats' } })
    expect(status).toBe(403)
    expect(headers.get('www-authenticate')).toContain('error="insufficient_scope", scope="strips:write"')
  })

  test('than a person\'s assistants may in all', async () => {
    const [one, two] = [await tokenOf(), await tokenOf()]
    for (const token of [one, two, one]) expect(await use(token, 'postStrips', { title: 'Moon Cats' })).toHaveProperty('answer')
    expect(await use(two, 'postStrips', { title: 'Moon Cats' })).toMatchObject({ said: expect.stringMatching(/Try again in \d+ seconds\.$/), code: 'rate_limited' })
    const bob = await asUser(t, { email: 'bob@example.com', name: 'Bob', workspace: true })
    expect(await use(await tokenOf(bob), 'postStrips', { title: 'Moon Cats' })).toHaveProperty('answer')
  })
})

describe('what an assistant starts', () => {
  test('is paid by the workspace, and done for its person', async () => {
    const token = await tokenOf()
    const { answer: { jobId } } = await use(token, 'postDrawings', { panels: 17 })
    expect(await use(token, 'postDrawings', { panels: 4 })).toMatchObject({ said: expect.stringContaining('does not have enough credits'), code: 'insufficient_credits' })
    await drain(t, vi)
    const { answer: { result: job } } = await use(token, 'getDrawingsById', { id: jobId }) as { answer: { result: JobRecord } }
    expect(job).toMatchObject({ status: 'done', owner: ada.workspaceId, userId: ada.userId, charged: 17 })
    expect(job.apiKey).toBeUndefined()
    expect((await trail()).find(row => row.type === 'billing.credits_low')).toMatchObject({ actor: { kind: 'you' } })
  })

  test('and what it does is on the trail as its own, about its person', async () => {
    const token = await tokenOf()
    const { answer: { jobId } } = await use(token, 'postDrawings', { panels: 4 })
    expect(await use(token, 'deleteDrawingsById', { id: jobId })).toEqual({ answer: { result: null } })
    await drain(t, vi)
    expect((await trail()).find(row => row.type === 'job.canceled')).toMatchObject({ actor: { kind: 'agent', name: 'Desk Assistant' }, subject: { kind: 'you' } })
    expect((await ada.query(api.backend.listActivity, { paginationOpts: { numItems: 50, cursor: null } })).page.map(({ type }: { type: string }) => type)).toContain('job.canceled')
    // Once it is disconnected, its name goes with it.
    const [{ id: connectionId }] = (await ada.query(api.backend.listConnectedApps, {})).apps
    await ada.mutation(api.backend.disconnectApp, { connectionId })
    expect((await trail()).find(row => row.type === 'job.canceled')).toMatchObject({ actor: { kind: 'agent', name: null } })
  })
})

describe('an app\'s list', () => {
  test('is asked of nobody who only says who they are', async () => {
    // `whoami` works in an app that lists nothing, and costs one read less in one that does.
    const token = await tokenOf()
    expect((await use(token, 'whoami')).answer).toMatchObject({ person: 'Ada', permissions: Object.keys(PERMISSIONS) })
    expect((await allowed(ada, await registered(t))).review.workspaces).toEqual([{ id: ada.workspaceId, name: expect.any(String), permissions: Object.keys(PERMISSIONS) }])
  })
})
