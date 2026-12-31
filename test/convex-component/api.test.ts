/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { anyApi, defineSchema, defineTable, type FunctionReference, httpRouter, mutationGeneric } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { asUser, backendTest, seedWorkspace } from 'nuxt-backend/test'
import { getBackendError } from '#hub/errors'
import * as packaged from 'nuxt-backend/api'
import { resetBackend, useBackend } from '../../src/convex/core/registry'
import { type BackendOptions, defineBackend } from 'nuxt-backend/server'

// Other programs calling an app: a workspace's people make a key on the
// packaged functions, and a program calls the app's own endpoints with it,
// over HTTP, as deployed: the packaged functions under `backend`, the app's
// list under `v1`.

const DAY = 24 * 60 * 60 * 1000

const schema = defineSchema({ strips: defineTable({ workspaceId: v.string(), title: v.string(), pages: v.number() }).index('workspaceId', ['workspaceId']) })

const vStrip = v.object({ id: v.id('strips'), title: v.string(), pages: v.number() })

const PERMISSIONS = { 'strips:read': 'Read comic strips', 'strips:write': 'Create and change comic strips' }

/** What an endpoint of the app does besides its work, for the test to change. */
let handled = 0

function app(options: BackendOptions = {}) {
  resetBackend()
  const backend = defineBackend({ brand: { name: 'Panels' }, permissions: PERMISSIONS, apiKeys: {}, limits: { stripWrite: { kind: 'fixed window', rate: 3, period: 60_000 } }, ...options })
  const { key } = backend.functions
  const own = (ctx: { db: any, workspace: { id: string } }) => ctx.db.query('strips').withIndex('workspaceId', (q: any) => q.eq('workspaceId', ctx.workspace.id))
  const shown = ({ _id, title, pages }: any) => ({ id: _id, title, pages })
  const v1 = backend.defineApi({
    'GET /strips': key.query({
      permission: 'strips:read',
      summary: 'The newest strips',
      args: { limit: v.optional(v.number()) },
      returns: v.array(vStrip),
      handler: async (ctx, { limit }) => (await own(ctx).order('desc').take(limit ?? 20)).map(shown),
    }),
    'GET /strips/{id}': key.query({
      permission: 'strips:read',
      summary: 'One strip',
      args: { id: v.id('strips') },
      returns: vStrip,
      handler: async (ctx, { id }) => {
        const strip = await ctx.db.get(id)
        if (!strip || (strip as any).workspaceId !== ctx.workspace.id) throw new ConvexError({ code: 'no_strip', message: 'There is no such strip.', status: 'gone', strip: id })
        return shown(strip)
      },
    }),
    'GET /me': key.query({
      permission: 'strips:read',
      summary: 'Who calls',
      args: {},
      returns: v.any(),
      handler: async ctx => ({ caller: ctx.caller, workspace: ctx.workspace, signedIn: await ctx.auth.getUserIdentity() }),
    }),
    'GET /broken': key.query({ permission: 'strips:read', summary: 'Answers what it does not declare', args: {}, returns: v.object({ ok: v.boolean() }), handler: () => ({ ok: true, secret: 'do not tell' }) }),
    'POST /strips': key.mutation({
      permission: 'strips:write',
      limit: 'stripWrite',
      summary: 'Create a strip',
      args: { title: v.string(), pages: v.number() },
      returns: vStrip,
      handler: async (ctx, strip) => {
        handled++
        const id = await ctx.db.insert('strips' as never, { ...strip, workspaceId: ctx.workspace.id } as never)
        return shown({ _id: id, ...strip })
      },
    }),
    'DELETE /strips/{id}': key.mutation({ permission: 'strips:write', summary: 'Delete a strip', args: { id: v.id('strips') }, returns: v.null(), handler: async (ctx, { id }) => {
      await ctx.db.delete(id)
      return null
    } }),
  })
  const router = httpRouter()
  useBackend('the test').registerRoutes(router)
  return backendTest(schema, {
    './_generated/api.js': () => Promise.resolve({}),
    './backend.js': () => Promise.resolve({ ...packaged }),
    './v1.js': () => Promise.resolve({ ...v1 }),
    // A membership's end, as the auth route that removes the member tells of it.
    './members.js': () => Promise.resolve({
      removed: mutationGeneric({
        args: { userId: v.string(), id: v.string() },
        handler: async (ctx, { userId, id }) => {
          const { options: auth } = (backend.auth.createAuth as (ctx: unknown) => any)(ctx)
          const { organizationHooks } = auth.plugins.find((plugin: { id: string }) => plugin.id === 'organization').options
          await organizationHooks.afterRemoveMember({ member: { userId, role: 'admin' }, organization: { id, name: 'Acme', slug: 'acme' } })
        },
      }),
    }),
    // A router of this app's own: the packaged one keeps the routes of the first.
    './http.js': () => Promise.resolve({ default: router }),
  })()
}

type App = ReturnType<typeof app>
type Member = Awaited<ReturnType<typeof asUser>>
const api = anyApi.backend as any

const refusal = async (call: Promise<unknown>) => {
  const error = await call.then(() => undefined, (thrown: unknown) => thrown)
  expect(error, 'the call was answered').toBeDefined()
  const read = getBackendError(error)
  return read ? { ...read.data, code: read.code } : { thrown: String(error) }
}

const ask = (t: App, secret: string | null, path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  t.fetch(`/api/v1${path}`, { ...init, headers: { ...(secret ? { authorization: `Bearer ${secret}` } : {}), ...init.headers } })
const post = (t: App, secret: string, body: unknown, headers: Record<string, string> = {}) => ask(t, secret, '/strips', { method: 'POST', body: JSON.stringify(body), headers })

let t: App
let ada: Member
const newKey = (more: Record<string, unknown> = {}, by = ada) => by.action(api.createApiKey, { name: 'Zapier', permissions: ['strips:read', 'strips:write'], days: 90, ...more })
const listed = async (by = ada) => (await by.query(api.listApiKeys, {})).keys
const trail = async () => (await ada.query(api.listWorkspaceActivity, { paginationOpts: { numItems: 50, cursor: null } })).page

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: Date.UTC(2026, 11, 10, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'https://app.example.com')
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  handled = 0
  t = app()
  ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('making a key', () => {
  test('answers its secret once, and lists the key without it', async () => {
    const { id, secret } = await newKey({ name: '  Zapier ', permissions: ['strips:write', 'strips:read'] })
    expect(secret).toMatch(/^panels_test_[0-9A-Za-z]{49}$/)
    const list = await ada.query(api.listApiKeys, {})
    expect(list).toMatchObject({ max: 50, maxDays: 365, credits: false, assignable: ['strips:read', 'strips:write'] })
    expect(list.keys).toEqual([{
      id, name: 'Zapier', permissions: ['strips:read', 'strips:write'], status: 'active', start: secret.slice(0, 16), end: secret.slice(-4), creator: 'Ada',
      createdAt: expect.any(Number), expiresAt: expect.any(Number), revokedAt: null, lastUsedAt: null, monthlyCredits: null, spent: 0, replaced: null,
    }])
    expect(list.keys[0].expiresAt - list.keys[0].createdAt).toBe(90 * DAY)
    expect(JSON.stringify(list)).not.toContain(secret)
  })

  test('is for whoever manages the keys of the active workspace, in person, with a recent sign-in', async () => {
    const workspace = ada.workspaceId!
    const member = await asUser(t, { workspace, workspaceRole: 'member' })
    const admin = await asUser(t, { workspace, workspaceRole: 'admin' })
    const visitor = await asUser(t, { workspace, workspaceRole: 'admin', impersonatedBy: ada.userId })
    const yesterday = await asUser(t, { workspace, workspaceRole: 'admin', signedInAt: Date.now() - DAY })
    expect(await newKey({}, admin)).toMatchObject({ secret: expect.any(String) })
    expect(await refusal(newKey({}, member))).toMatchObject({ code: 'forbidden', reason: 'permission' })
    expect(await refusal(newKey({}, visitor))).toMatchObject({ code: 'forbidden', reason: 'impersonating' })
    expect(await refusal(newKey({}, yesterday))).toMatchObject({ code: 'reauthentication_required' })
    expect(await refusal(t.action(api.createApiKey, { name: 'x', permissions: ['strips:read'], days: 1 }))).toMatchObject({ code: 'unauthenticated' })
    expect(await member.query(api.listApiKeys, {})).toBeNull()
    expect(await listed(admin)).toHaveLength(1)
  })

  test.each([
    ['no name', { name: ' ' }, 'name', 'api_key_name'],
    ['a name too long', { name: 'x'.repeat(61) }, 'name', 'api_key_name'],
    ['no permission', { permissions: [] }, 'permissions', 'api_key_permissions'],
    ['a permission the app does not declare', { permissions: ['strips:read', 'billing:manage'] }, 'permissions', 'api_key_permissions'],
    ['no end, where the app wants one', { days: undefined }, 'days', 'api_key_days'],
    ['an end past the app\'s longest', { days: 366 }, 'days', 'api_key_days'],
    ['a cap, where calls cost nothing', { monthlyCredits: 10 }, 'monthlyCredits', 'api_key_credits'],
  ])('refuses %s', async (_what, change, field, reason) => {
    expect(await refusal(newKey(change))).toMatchObject({ code: 'invalid_input', field, reason })
  })

  test('stops at the workspace\'s limit of keys, and at ten secrets an hour', async () => {
    t = app({ apiKeys: { maxPerWorkspace: 2, maxDays: false } })
    ada = await asUser(t)
    const first = await newKey({ days: undefined })
    expect((await listed())[0].expiresAt).toBeNull()
    await newKey()
    expect(await refusal(newKey())).toMatchObject({ code: 'forbidden', reason: 'api_key_limit' })
    await ada.mutation(api.revokeApiKey, { id: first.id })
    await newKey()
    const [{ id }] = await listed()
    for (let made = 0; made < 7; made++) await ada.action(api.replaceApiKey, { id, overlap: 'none', days: 30 })
    expect(await refusal(ada.action(api.replaceApiKey, { id, overlap: 'none', days: 30 }))).toMatchObject({ code: 'rate_limited' })
    // Turning one off still works.
    await ada.mutation(api.revokeApiKey, { id })
  })
})

describe('someone who manages the keys and may do little else', () => {
  /** A member with a role the workspace made: the keys, and reading strips. */
  const integrator = async () => {
    const { id } = await ada.mutation(api.createWorkspaceRole, { name: 'Integrator', permissions: ['strips:read', 'api-keys:manage'] })
    return asUser(t, { workspace: ada.workspaceId!, workspaceRole: id, name: 'Linus' })
  }
  const beyond = { code: 'forbidden', reason: 'beyond_own_role' }

  test('makes a key that does what they may, and none that does more', async () => {
    const linus = await integrator()
    expect((await linus.query(api.listApiKeys, {})).assignable).toEqual(['strips:read'])
    expect(await refusal(newKey({}, linus))).toMatchObject(beyond)
    expect(await listed()).toEqual([])
    const { secret } = await newKey({ permissions: ['strips:read'] }, linus)
    expect((await ask(t, secret, '/strips')).status).toBe(200)
  })

  test('never reads the secret of a key that does more, nor adds to one', async () => {
    const linus = await integrator()
    const { id, secret } = await newKey()
    expect(await refusal(linus.action(api.replaceApiKey, { id, overlap: 'none', days: 30 }))).toMatchObject(beyond)
    expect((await ask(t, secret, '/strips')).status).toBe(200)
    // They may rename it, take away from it and turn it off.
    await linus.mutation(api.updateApiKey, { id, name: 'Shop', permissions: ['strips:read', 'strips:write'] })
    await linus.mutation(api.updateApiKey, { id, permissions: ['strips:read'] })
    expect(await refusal(linus.mutation(api.updateApiKey, { id, name: 'Mine', permissions: ['strips:read', 'strips:write'] }))).toMatchObject(beyond)
    expect(await listed()).toMatchObject([{ name: 'Shop', permissions: ['strips:read'] }])
    expect(await linus.action(api.replaceApiKey, { id, overlap: 'none', days: 30 })).toMatchObject({ id })
    const { id: other } = await newKey({ name: 'Make' })
    await linus.mutation(api.revokeApiKey, { id: other })
    expect((await listed()).find((key: any) => key.id === other)).toMatchObject({ status: 'revoked' })
  })

  test('loses the keys with the role', async () => {
    const linus = await integrator()
    const { id, permissions } = (await ada.query(api.listWorkspaceRoles, {})).roles[0]
    expect(permissions).toEqual(['strips:read', 'api-keys:manage'])
    await ada.mutation(api.updateWorkspaceRole, { id, name: 'Reader', permissions: ['strips:read'] })
    expect(await linus.query(api.listApiKeys, {})).toBeNull()
    expect(await refusal(newKey({ permissions: ['strips:read'] }, linus))).toMatchObject({ code: 'forbidden', reason: 'permission' })
  })
})

describe('changing a key', () => {
  test('changes its name and its permissions, at once', async () => {
    const { id, secret } = await newKey()
    await ada.mutation(api.updateApiKey, { id, name: 'Make', permissions: ['strips:read'] })
    expect(await listed()).toMatchObject([{ name: 'Make', permissions: ['strips:read'] }])
    expect((await post(t, secret, { title: 'Moon', pages: 1 })).status).toBe(403)
    expect(await refusal(ada.mutation(api.updateApiKey, { id: 'nothing', name: 'x' }))).toMatchObject({ code: 'not_found' })
  })

  test('a new secret opens it, and the old one for as long as was chosen', async () => {
    const { id, secret } = await newKey()
    const { secret: next } = await ada.action(api.replaceApiKey, { id, overlap: 'day', days: 90 })
    expect((await ask(t, secret, '/strips')).status).toBe(200)
    expect((await ask(t, next, '/strips')).status).toBe(200)
    vi.setSystemTime(Date.now() + DAY + 60_000)
    expect((await ask(t, secret, '/strips')).status).toBe(401)
    expect((await ask(t, next, '/strips')).status).toBe(200)
  })

  test('is on the workspace\'s trail, by name, and nobody\'s of another workspace', async () => {
    const { id } = await newKey()
    await ada.mutation(api.updateApiKey, { id, permissions: ['strips:read'] })
    await ada.action(api.replaceApiKey, { id, overlap: 'none', days: 1 })
    await ada.mutation(api.revokeApiKey, { id })
    expect((await trail()).map(({ type, data }: any) => [type, data])).toEqual([
      ['api_key.revoked', { label: 'Zapier' }],
      ['api_key.replaced', { label: 'Zapier' }],
      ['api_key.updated', { label: 'Zapier', removed: ['strips:write'] }],
      ['api_key.created', { label: 'Zapier' }],
    ])
    const grace = await asUser(t, { workspace: true })
    for (const call of [grace.mutation(api.updateApiKey, { id, name: 'Mine' }), grace.action(api.replaceApiKey, { id, overlap: 'none', days: 1 })]) expect(await refusal(call)).toMatchObject({ code: 'not_found' })
    expect(await grace.query(api.listApiKeys, {})).toMatchObject({ keys: [] })
  })

  test('its workspace hears two weeks and three days before it ends, unless it was replaced', async () => {
    const pass = async (days: number) => {
      vi.advanceTimersByTime(days * DAY)
      await t.finishInProgressScheduledFunctions()
    }
    const endings = async () => (await trail()).filter(({ type }: any) => type === 'api_key.ending').map(({ data, actor }: any) => [data.label, data.days, actor.kind])
    await newKey({ name: 'Left alone', days: 20 })
    const { id } = await newKey({ name: 'Replaced', days: 20 })
    await pass(5)
    expect(await endings()).toEqual([])
    await (await asUser(t, { workspace: ada.workspaceId!, workspaceRole: 'admin' })).action(api.replaceApiKey, { id, overlap: 'none', days: 90 })
    await pass(2)
    expect(await endings()).toEqual([['Left alone', 14, 'app']])
    await pass(11)
    expect(await endings()).toEqual([['Left alone', 3, 'app'], ['Left alone', 14, 'app']])
  })

  test('its workspace hears which keys a member who left has read the secrets of', async () => {
    const admin = await asUser(t, { workspace: ada.workspaceId!, workspaceRole: 'admin', name: 'Grace' })
    await newKey()
    await newKey({ name: 'Make' }, admin)
    await newKey({ name: 'n8n' }, admin)
    await ada.mutation(api.revokeApiKey, { id: (await newKey({ name: 'Old' }, admin)).id })
    await t.mutation(anyApi.members!.removed as unknown as FunctionReference<'mutation'>, { userId: admin.userId, id: ada.workspaceId })
    expect((await trail())[0]).toMatchObject({ type: 'api_key.maker_left', data: { labels: expect.arrayContaining(['Make', 'n8n']) }, subject: { kind: 'user', name: 'Grace' } })
    expect((await trail())[0].data.labels).toHaveLength(2)
  })
})

describe('calling the API', () => {
  test('answers the workspace\'s own rows, as JSON', async () => {
    const { id, secret } = await newKey()
    const made = await post(t, secret, { title: 'Moon', pages: 4 })
    expect(made.status).toBe(200)
    expect(made.headers.get('content-type')).toBe('application/json')
    expect(made.headers.get('cache-control')).toBe('no-store')
    const strip = await made.json()
    expect(strip).toEqual({ id: expect.any(String), title: 'Moon', pages: 4 })
    expect(await (await ask(t, secret, '/strips?limit=5')).json()).toEqual([strip])
    expect(await (await ask(t, secret, `/strips/${strip.id}`)).json()).toEqual(strip)
    expect(await (await ask(t, secret, '/me')).json()).toEqual({ caller: { kind: 'key', id, name: 'Zapier' }, workspace: { id: ada.workspaceId, name: expect.any(String), slug: expect.any(String) }, signedIn: null })
    const gone = await ask(t, secret, `/strips/${strip.id}`, { method: 'DELETE' })
    expect([gone.status, await gone.text()]).toEqual([204, ''])
    expect((await listed())[0].lastUsedAt).toBeTypeOf('number')
    const other = await asUser(t, { workspace: await seedWorkspace(t), workspaceRole: 'owner' })
    expect(await (await ask(t, (await newKey({}, other)).secret, '/strips')).json()).toEqual([])
  })

  const problem = async (answer: Response) => {
    expect(answer.headers.get('content-type')).toBe('application/problem+json')
    return await answer.json()
  }

  test('refuses a call without a key that works', async () => {
    const { id, secret } = await newKey({ days: 1 })
    const wrong = `${secret.slice(0, -1)}${secret.endsWith('x') ? 'y' : 'x'}`
    for (const given of [null, 'nonsense', wrong]) {
      const answer = await ask(t, given, '/strips')
      expect(answer.headers.get('www-authenticate')).toBe('Bearer')
      expect(await problem(answer)).toMatchObject({ status: 401, title: 'Unauthorized', code: 'unauthenticated' })
    }
    expect((await ask(t, null, `/strips?api_key=${secret}`)).status).toBe(401)
    vi.setSystemTime(Date.now() + DAY + 60_000)
    expect(await problem(await ask(t, secret, '/strips'))).toMatchObject({ status: 401, detail: 'This API key has expired.' })
    const next = await newKey({}, await asUser(t, { workspace: ada.workspaceId!, workspaceRole: 'admin' }))
    await ada.mutation(api.revokeApiKey, { id: next.id })
    expect(await problem(await ask(t, next.secret, '/strips'))).toMatchObject({ status: 401, detail: 'This API key was turned off.' })
    expect((await listed()).map((key: any) => [key.id, key.status])).toEqual(expect.arrayContaining([[id, 'expired'], [next.id, 'revoked']]))
  })

  test('says what is wrong with a request', async () => {
    const { secret } = await newKey()
    const reader = await newKey({ permissions: ['strips:read'] })
    expect(await problem(await post(t, reader.secret, { title: 'Moon', pages: 1 }))).toMatchObject({ status: 403, code: 'forbidden', reason: 'permission', permission: 'strips:write' })
    expect(await problem(await post(t, secret, { title: 'Moon' }))).toEqual({ title: 'Bad Request', status: 400, code: 'invalid_input', field: 'pages', detail: 'This endpoint needs `pages`.' })
    expect(await problem(await post(t, secret, { title: 'Moon', pages: 1, color: 'red' }))).toMatchObject({ status: 400, field: 'color', detail: 'This endpoint takes no `color`.' })
    expect(await problem(await post(t, secret, { title: 7, pages: 1 }))).toMatchObject({ status: 400, field: 'title' })
    expect(await problem(await ask(t, secret, '/strips', { method: 'POST', body: '{' }))).toMatchObject({ status: 400, field: 'body', detail: 'The body is not JSON.' })
    expect(await problem(await ask(t, secret, '/strips?limit=many'))).toMatchObject({ status: 400, field: 'limit' })
    expect(await problem(await ask(t, secret, '/strips/nope'))).toMatchObject({ status: 400, field: 'id' })
    expect(await problem(await ask(t, secret, '/comics'))).toMatchObject({ status: 404, code: 'not_found' })
    expect(await problem(await ask(t, secret, '/strips', { method: 'PUT', body: '{}' }))).toMatchObject({ status: 404 })
    expect(await problem(await t.fetch('/api/v2/strips', { headers: { authorization: `Bearer ${secret}` } }))).toMatchObject({ status: 404 })
    expect(await problem(await t.fetch('/api/strips'))).toMatchObject({ status: 404 })
    expect(await problem(await post(t, secret, { title: 'x'.repeat(1024 * 1024 + 1), pages: 1 }))).toMatchObject({ status: 413, reason: 'oversized' })
  })

  test('answers a call by an endpoint\'s name, its input one JSON object as text', async () => {
    const { id } = await newKey()
    const asking = (route: string, input: object) => ({ caller: { kind: 'key', id }, asks: { route, body: JSON.stringify(input) } })
    const strip = JSON.parse((await t.mutation(anyApi.v1!.write!, asking('POST /strips', { title: 'Moon', pages: 1 }))).json) as { id: string }
    expect(JSON.parse((await t.query(anyApi.v1!.read!, asking('GET /strips/{id}', { id: strip.id }))).json)).toMatchObject({ title: 'Moon' })
    await expect(t.query(anyApi.v1!.read!, asking('POST /strips', {}))).rejects.toThrow('no such endpoint')
    await expect(t.query(anyApi.v1!.read!, asking('GET /strips/{id}', { $id: 1 }))).rejects.toThrow('This endpoint')
  })

  test('hands on the app\'s own refusal, and tells nothing of a crash', async () => {
    const { secret } = await newKey()
    const { id } = await (await post(t, secret, { title: 'Moon', pages: 1 })).json()
    await ask(t, secret, `/strips/${id}`, { method: 'DELETE' })
    expect(await problem(await ask(t, secret, `/strips/${id}`))).toEqual({ title: 'Bad Request', status: 400, code: 'no_strip', detail: 'There is no such strip.', strip: id })
    const broken = await problem(await ask(t, secret, '/broken'))
    expect(broken).toMatchObject({ status: 500, code: 'internal' })
    expect(JSON.stringify([broken, vi.mocked(console.error).mock.calls.map(call => call.map(String))])).not.toContain('do not tell')
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('api.failed'), expect.anything())
  })

  test('runs a write sent twice under one Idempotency-Key once', async () => {
    const { secret } = await newKey()
    const headers = { 'idempotency-key': 'order-1' }
    const first = await post(t, secret, { title: 'Moon', pages: 1 }, headers)
    const second = await post(t, secret, { pages: 1, title: 'Moon' }, headers)
    expect(first.headers.get('idempotent-replayed')).toBeNull()
    expect(second.headers.get('idempotent-replayed')).toBe('true')
    expect(await second.json()).toEqual(await first.json())
    expect(handled).toBe(1)
    expect(await problem(await post(t, secret, { title: 'Sun', pages: 1 }, headers))).toMatchObject({ status: 422, code: 'invalid_input', reason: 'reused' })
    expect(await problem(await post(t, secret, { title: 'Sun', pages: 1 }, { 'idempotency-key': 'x'.repeat(256) }))).toMatchObject({ status: 400, field: 'Idempotency-Key' })
    // Another key's is another call.
    expect((await post(t, (await newKey()).secret, { title: 'Moon', pages: 1 }, headers)).headers.get('idempotent-replayed')).toBeNull()
  })

  test('holds a key to its limits, and says when to come back', async () => {
    const { secret } = await newKey()
    for (let made = 0; made < 3; made++) expect((await post(t, secret, { title: 'Moon', pages: 1 })).status).toBe(200)
    const refused = await post(t, secret, { title: 'Moon', pages: 1 })
    expect(await problem(refused)).toMatchObject({ status: 429, code: 'rate_limited', limit: 'stripWrite' })
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0)
    let status = 200
    for (let read = 0; read < 80 && status === 200; read++) status = (await ask(t, secret, '/me')).status
    expect(status).toBe(429)
    expect((await ask(t, (await newKey()).secret, '/me')).status).toBe(200)
  })
})

describe('the description of the API', () => {
  const read = (secret: string | null = null) => ask(t, secret, '/openapi.json')

  test('is there for anyone, on any site', async () => {
    const answer = await read()
    expect(answer.status).toBe(200)
    expect(answer.headers.get('access-control-allow-origin')).toBe('*')
    expect(answer.headers.get('cache-control')).toContain('public')
    const { info, servers, paths } = await answer.json()
    expect(info.title).toBe('Panels API')
    expect(servers).toEqual([{ url: 'https://app.example.com/api/v1' }])
    expect(paths['/strips'].post).toMatchObject({ 'operationId': 'postStrips', 'x-permission': 'strips:write' })
    expect((await t.fetch('/api/v2/openapi.json')).status).toBe(404)
  })

  test('can be kept to those who hold a key, or left out', async () => {
    t = app({ apiKeys: { openapi: 'key' } })
    ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
    expect((await read()).status).toBe(401)
    const answer = await read((await newKey()).secret)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('cache-control')).toBe('no-store')
    t = app({ apiKeys: { openapi: false } })
    ada = await asUser(t, { email: 'ada@example.com', name: 'Ada', workspace: true })
    expect((await read((await newKey()).secret)).status).toBe(404)
  })
})

describe('without the key of defineBackend', () => {
  test('there is no API, and making a key is refused', async () => {
    resetBackend()
    const backend = defineBackend({ permissions: PERMISSIONS })
    expect(() => backend.defineApi({} as never)).toThrow(/needs the `apiKeys` or the `agents` key/)
    resetBackend()
    expect(() => defineBackend({ apiKeys: {} })).toThrow(/needs `permissions` beside it/)
  })
})
