/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric } from 'convex/server'
import { getBackendError } from '#hub/errors'
import { agentsApp, type AgentsApp, allowed, api, askTokens, asUser, call, connected, exchange, form, type Person, REDIRECT, registered, renew, requestQuery, SITE } from '../helpers/agents'

// The life of a connected AI assistant: how it comes to be, what ends it,
// and what a copy of a code or a token is worth. The routes and the pages'
// functions are called as an app and a person call them.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 11, 10, 12)

const newApp = agentsApp()
const component = (componentsGeneric() as any).backend
let t: AgentsApp
let ada: Person

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'], now: NOW })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', SITE)
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  for (const level of ['info', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = newApp()
  ada = await asUser(t, { name: 'Ada' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const refusal = async (promise: Promise<unknown>) => {
  const error = getBackendError(await promise.then(() => undefined, thrown => thrown))
  return error && { code: error.code, reason: (error.data as { reason?: string }).reason }
}
const whoami = async (token: string) => (await call(t, token, 'tools/call', { name: 'whoami', arguments: {} }))
const listed = async (person: Person = ada) => (await person.query(api.backend.listConnectedApps, {})).apps as Array<{ id: string }>
/** Let time pass, and a second more: each write of the test runtime moves its own clock a little. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms + 1000)
const events = async (type: string) => (await t.run(ctx => ctx.runQuery(component.audit.list, { view: { kind: 'subject', userId: ada.userId }, paginationOpts: { numItems: 50, cursor: null } }))).page.filter((row: { type: string }) => row.type === type)

describe('connecting', () => {
  test('the person sees who asks, where the answer goes and what they give, and the app gets just that', async () => {
    const clientId = await registered(t)
    const { review, url, code } = await allowed(ada, clientId, { fields: { scope: 'strips:write strips:read unheard:of' }, permissions: ['strips:read'] })
    expect(review).toMatchObject({
      kind: 'ask',
      // It registered itself, so no site proves the name.
      app: { name: 'Desk Assistant', host: null },
      redirect: { host: '127.0.0.1:41999', local: true },
      permissions: [{ name: 'strips:read', label: 'Read comic strips' }, { name: 'strips:write', label: 'Create and change comic strips' }],
      workspaces: [{ id: ada.workspaceId, name: 'Ada\'s workspace' }],
    })
    expect(url.origin + url.pathname).toBe(REDIRECT)
    expect(Object.fromEntries(url.searchParams)).toEqual({ code, state: 'state-1', iss: SITE })
    const { status, body } = await exchange(t, clientId, code)
    expect(status).toBe(200)
    expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'strips:read' })
    expect((await whoami(body.access_token)).body.result.structuredContent).toEqual({ person: 'Ada', workspace: { name: 'Ada\'s workspace', slug: expect.any(String) }, permissions: ['strips:read'] })
    expect(await ada.query(api.backend.listConnectedApps, {})).toMatchObject({ address: `${SITE}/mcp`, apps: [{ app: { name: 'Desk Assistant', host: null }, workspace: { name: 'Ada\'s workspace' }, permissions: [{ name: 'strips:read' }] }] })
    expect(await events('agent.connected')).toMatchObject([{ actor: { id: ada.userId }, workspace: { id: ada.workspaceId }, data: { app: 'Desk Assistant' } }])
  })

  test('nothing beyond the request can be allowed', async () => {
    const clientId = await registered(t)
    const { code } = await allowed(ada, clientId, { fields: { scope: 'strips:read' }, permissions: ['strips:read', 'strips:write', 'made:up'] })
    expect((await exchange(t, clientId, code)).body.scope).toBe('strips:read')
  })

  test('it takes a recent sign-in, in person, and the person who opened the page', async () => {
    const clientId = await registered(t)
    const { requestId } = await ada.action(api.backend.reviewConnection, { query: await requestQuery(clientId) })
    const approval = { requestId, workspaceId: ada.workspaceId, permissions: [] }
    const grace = await asUser(t)
    expect(await refusal(grace.mutation(api.backend.approveConnection, { ...approval, workspaceId: grace.workspaceId }))).toEqual({ code: 'invalid_input', reason: 'connect_expired' })
    // A workspace she is not in.
    expect(await refusal(ada.mutation(api.backend.approveConnection, { ...approval, workspaceId: grace.workspaceId }))).toEqual({ code: 'forbidden', reason: 'not_member' })
    later(9 * MINUTE)
    expect((await ada.mutation(api.backend.approveConnection, approval)).url).toContain('code=')
    // Answered once.
    expect(await refusal(ada.mutation(api.backend.approveConnection, approval))).toEqual({ code: 'invalid_input', reason: 'connect_expired' })
    later(2 * MINUTE)
    expect((await refusal(ada.mutation(api.backend.approveConnection, approval)))?.code).toBe('reauthentication_required')
    const visit = await asUser(t, { impersonatedBy: 'admin-1' })
    expect(await refusal(visit.action(api.backend.reviewConnection, { query: await requestQuery(clientId) }))).toEqual({ code: 'forbidden', reason: 'impersonating' })
  })

  test('a request waits ten minutes', async () => {
    const clientId = await registered(t)
    // Signed in again while the page was open, so only the request is old.
    const grace = await asUser(t, { signedInAt: NOW + 5 * MINUTE })
    const { requestId } = await grace.action(api.backend.reviewConnection, { query: await requestQuery(clientId) })
    later(10 * MINUTE)
    expect(await refusal(grace.mutation(api.backend.approveConnection, { requestId, workspaceId: grace.workspaceId, permissions: [] }))).toEqual({ code: 'invalid_input', reason: 'connect_expired' })
  })

  test('declining tells the app, and nothing else', async () => {
    const clientId = await registered(t)
    const { requestId } = await ada.action(api.backend.reviewConnection, { query: await requestQuery(clientId) })
    const { url } = await ada.mutation(api.backend.declineConnection, { requestId })
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ error: 'access_denied', state: 'state-1', iss: SITE })
    expect(await ada.mutation(api.backend.declineConnection, { requestId })).toEqual({ url: null })
  })

  test('a link that can\'t be trusted sends nobody anywhere', async () => {
    const clientId = await registered(t)
    const review = async (query: string) => ada.action(api.backend.reviewConnection, { query })
    expect(await review('')).toEqual({ kind: 'refused', reason: 'bad_request' })
    expect(await review(`${await requestQuery(clientId)}&client_id=another`)).toEqual({ kind: 'refused', reason: 'bad_request' })
    expect(await review(await requestQuery('app.bWFkZS11cA.x'))).toEqual({ kind: 'refused', reason: 'unknown_app' })
    expect(await review(await requestQuery(clientId, { redirect_uri: 'https://elsewhere.example.net/callback' }))).toEqual({ kind: 'refused', reason: 'redirect_mismatch' })
    const alone = await asUser(t, { workspace: false })
    expect(await alone.action(api.backend.reviewConnection, { query: await requestQuery(clientId) })).toEqual({ kind: 'refused', reason: 'no_workspace' })
  })

  test('one the backend can\'t serve has an answer for the app, which goes only once the person says so', async () => {
    const clientId = await registered(t)
    const answer = async (fields: Record<string, string | undefined>) => {
      const review = await ada.action(api.backend.reviewConnection, { query: await requestQuery(clientId, fields) })
      expect(review).toMatchObject({ kind: 'return', app: { name: 'Desk Assistant' }, redirect: { local: true } })
      return Object.fromEntries(new URL(review.url).searchParams)
    }
    expect(await answer({ response_type: 'token' })).toEqual({ error: 'unsupported_response_type', state: 'state-1', iss: SITE })
    expect(await answer({ code_challenge: undefined })).toMatchObject({ error: 'invalid_request' })
    expect(await answer({ code_challenge_method: 'plain' })).toMatchObject({ error: 'invalid_request' })
    expect(await answer({ resource: 'https://another.example.net/mcp' })).toMatchObject({ error: 'invalid_target' })
    expect(await answer({ scope: 'unheard:of' })).toMatchObject({ error: 'invalid_scope' })
    expect(await answer({ prompt: 'none' })).toMatchObject({ error: 'consent_required' })
  })

  test('one account opens the page only so often', async () => {
    const clientId = await registered(t)
    const query = await requestQuery(clientId)
    for (let opened = 0; opened < 10; opened++) await ada.action(api.backend.reviewConnection, { query })
    expect((await refusal(ada.action(api.backend.reviewConnection, { query })))?.code).toBe('rate_limited')
  })

  test('an app with nothing to give connects to who the person is', async () => {
    const { tokens } = await connected(t, ada, { permissions: [] })
    expect(tokens.scope).toBe('')
    expect((await whoami(tokens.access_token)).body.result.structuredContent).toMatchObject({ permissions: [] })
  })
})

describe('the code', () => {
  test('works once, for five minutes, for the app that asked', async () => {
    const clientId = await registered(t)
    const other = await registered(t, { client_name: 'Another' })
    const { code } = await allowed(ada, clientId)
    expect(await exchange(t, other, code)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect(await exchange(t, clientId, code, { code_verifier: 'somebody-elses-verifier-that-is-long-enough-012' })).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect(await exchange(t, clientId, code, { redirect_uri: 'http://127.0.0.1:1/callback' })).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect(await exchange(t, clientId, code, { resource: 'https://another.example.net/mcp' })).toMatchObject({ status: 400, body: { error: 'invalid_target' } })
    expect((await exchange(t, clientId, code)).status).toBe(200)
    const { code: late } = await allowed(ada, clientId)
    later(5 * MINUTE)
    expect(await exchange(t, clientId, late)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
  })

  test('used twice, it ends what it started: one of the two holders is not the app', async () => {
    const clientId = await registered(t)
    const { code } = await allowed(ada, clientId)
    const { body } = await exchange(t, clientId, code)
    expect(await exchange(t, clientId, code)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect((await whoami(body.access_token)).status).toBe(401)
    expect(await listed()).toEqual([])
    expect(await events('agent.token_reused')).toHaveLength(1)
  })
})

describe('the tokens', () => {
  test('an access token works for an hour, and its refresh token for the next', async () => {
    const { clientId, tokens } = await connected(t, ada)
    later(HOUR)
    expect((await whoami(tokens.access_token)).status).toBe(401)
    const next = await renew(t, clientId, tokens.refresh_token)
    expect(next).toMatchObject({ status: 200, body: { expires_in: 3600, scope: 'strips:read strips:write' } })
    expect((await whoami(next.body.access_token)).status).toBe(200)
    expect((await renew(t, await registered(t, { client_name: 'Another' }), next.body.refresh_token)).body.error).toBe('invalid_grant')
  })

  test('an app that renews twice in one moment keeps both answers', async () => {
    const { clientId, tokens } = await connected(t, ada)
    const [one, two] = [await renew(t, clientId, tokens.refresh_token), await renew(t, clientId, tokens.refresh_token)]
    expect((await whoami(one.body.access_token)).status).toBe(200)
    expect((await whoami(two.body.access_token)).status).toBe(200)
  })

  test('an app that never got the answer may ask again, and what was lost works no more', async () => {
    const { clientId, tokens } = await connected(t, ada)
    const lost = await renew(t, clientId, tokens.refresh_token)
    later(5 * MINUTE)
    const again = await renew(t, clientId, tokens.refresh_token)
    expect((await whoami(again.body.access_token)).status).toBe(200)
    // The lost answer turns up after all, in someone's hands: the connection ends.
    expect((await whoami(lost.body.access_token)).status).toBe(401)
    expect((await whoami(again.body.access_token)).status).toBe(401)
    expect(await events('agent.token_reused')).toHaveLength(1)
  })

  test('a used-up refresh token that comes back is a copy: the connection ends', async () => {
    const { clientId, tokens } = await connected(t, ada)
    const next = await renew(t, clientId, tokens.refresh_token)
    await whoami(next.body.access_token)
    later(2 * MINUTE)
    expect(await renew(t, clientId, tokens.refresh_token)).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect((await whoami(next.body.access_token)).status).toBe(401)
    expect((await renew(t, clientId, next.body.refresh_token)).body.error).toBe('invalid_grant')
  })

  test('a connection ends a month after its last use, and a year after it was allowed', async () => {
    const { clientId, tokens } = await connected(t, ada)
    later(30 * DAY)
    expect((await renew(t, clientId, tokens.refresh_token)).body.error).toBe('invalid_grant')
    const { clientId: busy, tokens: first } = await connected(t, await asUser(t))
    let kept = first
    for (let day = 0; day < 360; day += 20) {
      later(20 * DAY)
      kept = (await renew(t, busy, kept.refresh_token)).body
      expect(kept.access_token).toBeDefined()
    }
    later(5 * DAY)
    expect((await renew(t, busy, kept.refresh_token)).body.error).toBe('invalid_grant')
  })

  test('one that renews in a loop is told to wait', async () => {
    const { clientId, tokens } = await connected(t, ada)
    let kept = tokens
    for (let renewed = 1; renewed < 30; renewed++) kept = (await renew(t, clientId, kept.refresh_token)).body
    const refused = await t.fetch('/oauth/token', form({ grant_type: 'refresh_token', client_id: clientId, refresh_token: kept.refresh_token }))
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '3600'])
    later(HOUR)
    expect((await renew(t, clientId, kept.refresh_token)).status).toBe(200)
  })

  test('are kept as hashes, and answered to no cache', async () => {
    const clientId = await registered(t)
    const { code } = await allowed(ada, clientId)
    const response = await t.fetch('/oauth/token', form({ grant_type: 'authorization_code', client_id: clientId, code, code_verifier: 'a-verifier-only-the-app-that-asked-knows-0123456789' }))
    expect(response.headers.get('cache-control')).toBe('no-store')
    const { access_token: access, refresh_token: refresh } = await response.json() as { access_token: string, refresh_token: string }
    const rows = await (t as any).runInComponent('backend', async (ctx: any) => JSON.stringify([await ctx.db.query('agentTokens').collect(), await ctx.db.query('agentRequests').collect(), await ctx.db.query('agentConnections').collect()]))
    for (const secret of [code, access, refresh]) expect(rows).not.toContain(secret)
  })

  test('a request without what it takes is refused, and says what', async () => {
    expect(await askTokens(t, { grant_type: 'authorization_code' })).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await askTokens(t, { grant_type: 'password', client_id: 'x' })).toMatchObject({ status: 400, body: { error: 'unsupported_grant_type' } })
    expect(await askTokens(t, { grant_type: 'refresh_token', client_id: 'x' })).toMatchObject({ status: 400, body: { error: 'invalid_request' } })
    expect(await askTokens(t, { grant_type: 'refresh_token', client_id: 'x', refresh_token: 'agr_unknown' })).toMatchObject({ status: 400, body: { error: 'invalid_grant' } })
    expect((await t.fetch('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(400)
  })
})

describe('what ends a connection', () => {
  test('the person, at once, and only their own', async () => {
    const { clientId, tokens } = await connected(t, ada)
    const [{ id }] = await listed() as [{ id: string }]
    const grace = await asUser(t)
    await grace.mutation(api.backend.disconnectApp, { connectionId: id })
    expect((await whoami(tokens.access_token)).status).toBe(200)
    await ada.mutation(api.backend.disconnectApp, { connectionId: id })
    expect((await whoami(tokens.access_token)).status).toBe(401)
    expect((await renew(t, clientId, tokens.refresh_token)).body.error).toBe('invalid_grant')
    expect(await listed()).toEqual([])
    expect(await events('agent.disconnected')).toHaveLength(1)
    // Twice is no error, and no second event.
    await ada.mutation(api.backend.disconnectApp, { connectionId: id })
    expect(await events('agent.disconnected')).toHaveLength(1)
  })

  test.each(['access_token', 'refresh_token'] as const)('the app itself, by its %s', async (kind) => {
    const { tokens } = await connected(t, ada)
    expect((await t.fetch('/oauth/revoke', form({ token: tokens[kind] }))).status).toBe(200)
    expect((await whoami(tokens.access_token)).status).toBe(401)
    // A token nobody knows is answered the same.
    expect((await t.fetch('/oauth/revoke', form({ token: tokens[kind] }))).status).toBe(200)
    expect((await t.fetch('/oauth/revoke', form({}))).status).toBe(400)
  })

  test('leaving the workspace', async () => {
    const team = (await asUser(t)).workspaceId!
    const bob = await asUser(t, { workspace: team })
    const { clientId, tokens } = await connected(t, bob)
    const member = await t.run(ctx => ctx.runQuery(component.adapter.findOne, { model: 'member', where: [{ field: 'userId', value: bob.userId }] }))
    await t.run(ctx => ctx.runMutation(component.adapter.deleteOne, { input: { model: 'member', where: [{ field: '_id', value: member._id }] } }))
    expect(await listed(bob)).toEqual([])
    expect((await renew(t, clientId, tokens.refresh_token)).body.error).toBe('invalid_grant')
    expect((await whoami(tokens.access_token)).status).toBe(401)
    const left = await (t as any).runInComponent('backend', (ctx: any) => ctx.db.query('agentConnections').collect())
    expect(left).toEqual([])
  })

  test('a ban, while it lasts', async () => {
    const { tokens } = await connected(t, ada)
    const ban = (update: Record<string, unknown>) => t.run(ctx => ctx.runMutation(component.adapter.updateOne, { input: { model: 'user', where: [{ field: '_id', value: ada.userId }], update } }))
    await ban({ banned: true, banExpires: Date.now() + HOUR / 2 })
    expect((await whoami(tokens.access_token)).status).toBe(401)
    later(HOUR / 2)
    expect((await whoami(tokens.access_token)).status).toBe(200)
  })

  test('the account\'s erasure takes every row with it', async () => {
    await connected(t, ada)
    await ada.action(api.backend.reviewConnection, { query: await requestQuery(await registered(t)) })
    const grace = await asUser(t)
    await connected(t, grace)
    await t.mutation(component.account.forget, { userId: ada.userId, email: ada.email })
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    const rows = await (t as any).runInComponent('backend', async (ctx: any) => ({ connections: await ctx.db.query('agentConnections').collect(), tokens: await ctx.db.query('agentTokens').collect(), requests: await ctx.db.query('agentRequests').collect() }))
    expect(rows.connections.map((row: any) => row.userId)).toEqual([grace.userId])
    expect(rows.tokens).toHaveLength(1)
    expect(rows.requests.map((row: any) => row.userId)).toEqual([grace.userId])
  })
})

describe('the MCP endpoint', () => {
  test('tells whoever has no token where to sign in', async () => {
    const { status, headers } = await call(t, undefined, 'tools/list')
    expect(status).toBe(401)
    expect(headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${SITE}/.well-known/oauth-protected-resource/mcp", scope="strips:read strips:write"`)
    const wrong = await call(t, 'agt_made-up', 'tools/list')
    expect(wrong.status).toBe(401)
    expect(wrong.headers.get('www-authenticate')).toContain('error="invalid_token"')
    // A refresh token is no access token.
    const { tokens } = await connected(t, ada)
    expect((await call(t, tokens.refresh_token, 'tools/list')).status).toBe(401)
  })

  test('its metadata says what the clients look for', async () => {
    const read = async (path: string) => (await t.fetch(path)).json()
    const resource = { resource: `${SITE}/mcp`, authorization_servers: [SITE], scopes_supported: ['strips:read', 'strips:write'] }
    expect(await read('/.well-known/oauth-protected-resource/mcp')).toMatchObject(resource)
    expect(await read('/.well-known/oauth-protected-resource')).toMatchObject(resource)
    expect(await read('/.well-known/oauth-authorization-server')).toMatchObject({
      issuer: SITE,
      authorization_endpoint: `${SITE}/connect`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    })
  })

  test('one connection makes so many calls a minute, and its assistant is told to wait', async () => {
    const { tokens } = await connected(t, ada)
    for (let made = 0; made < 60; made++) await whoami(tokens.access_token)
    const { status, body } = await whoami(tokens.access_token)
    expect(status).toBe(200)
    expect(body.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^Too many calls\. Try again in \d+ seconds\.$/) }] })
    // Another connection is not held up.
    expect((await whoami((await connected(t, await asUser(t))).tokens.access_token)).body.result.isError).toBeUndefined()
  })

  test('is posted to, and offers no stream', async () => {
    const answer = await t.fetch('/mcp')
    expect([answer.status, answer.headers.get('allow')]).toEqual([405, 'POST'])
    expect((await t.fetch('/mcp', { method: 'OPTIONS' })).headers.get('access-control-allow-origin')).toBe('*')
  })
})
