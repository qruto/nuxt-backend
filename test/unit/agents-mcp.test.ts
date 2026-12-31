import { ConvexError } from 'convex/values'
import { describe, expect, it, vi } from 'vitest'
import { type AgentCaller, type AgentEndpoint, type AgentTool, handleMcp } from '../../src/convex/agents/mcp'
import { backendError } from '#hub/errors'

// The MCP endpoint's own rules, over tools made up here: which protocol a
// request speaks, what it must say, and which tools a connection sees.
// test/convex-component/agents-client.test.ts connects the protocol's own
// client to a whole app.

const MODERN = '2026-07-28'
const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} }
const caller: AgentCaller = { kind: 'agent', id: 'c1', name: 'Desk', userId: 'u1', userName: 'Ada', workspace: { id: 'w1', slug: 'w', name: 'W' }, permissions: ['strips:read'], allowable: ['strips:read', 'strips:write'] }
const tool = (name: string, permission?: string): AgentTool => ({ name, title: name, description: name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, openWorldHint: false }, ...(permission ? { permission } : {}), run: vi.fn(async (_ctx, _caller, input) => ({ name, input })) })

const endpoint = (options: Partial<AgentEndpoint> = {}): AgentEndpoint => ({
  server: { issuer: 'https://app.example.com', resource: 'https://app.example.com/mcp', permissions: ['strips:read', 'strips:write'] },
  title: 'Panels',
  tools: async () => [tool('whoami'), tool('list_strips', 'strips:read'), tool('create_strip', 'strips:write')],
  authenticate: async (_ctx, token) => token === 'good' ? caller : null,
  spend: async () => null,
  ...options,
})

async function post(body: unknown, headers: Record<string, string | undefined> = {}, options?: Partial<AgentEndpoint>) {
  const given = Object.entries({ 'authorization': 'Bearer good', 'content-type': 'application/json', ...headers }).filter((entry): entry is [string, string] => entry[1] !== undefined)
  const response = await handleMcp({} as never, new Request('https://app.example.com/mcp', { method: 'POST', headers: given, body: typeof body === 'string' ? body : JSON.stringify(body) }), endpoint(options))
  const text = await response.text()
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }
}

/** One request of the stateless protocol, its headers saying what its body does. */
const modern = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string | undefined> = {}, options?: Partial<AgentEndpoint>) =>
  post({ jsonrpc: '2.0', id: 7, method, params: { _meta: META, ...params } }, { 'mcp-protocol-version': MODERN, 'mcp-method': method, ...(params.name ? { 'mcp-name': String(params.name) } : {}), ...headers }, options)

const old = (method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, options?: Partial<AgentEndpoint>) =>
  post({ jsonrpc: '2.0', id: 7, method, params }, headers, options)

describe('the stateless protocol', () => {
  it('says what the server is, to anyone\'s cache', async () => {
    const { status, body } = await modern('server/discover')
    expect(status).toBe(200)
    expect(body.result).toMatchObject({ resultType: 'complete', supportedVersions: [MODERN, '2025-11-25', '2025-06-18', '2025-03-26'], capabilities: { tools: { listChanged: false } }, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'app.example.com', title: 'Panels' } } })
  })

  it('lists the tools the connection may use, to its own cache', async () => {
    const { body } = await modern('tools/list')
    expect(body.result).toMatchObject({ cacheScope: 'private', ttlMs: 300_000 })
    expect(body.result.tools.map(({ name }: { name: string }) => name)).toEqual(['whoami', 'list_strips'])
    // What only the backend needs stays here.
    expect(Object.keys(body.result.tools[1]).sort()).toEqual(['annotations', 'description', 'inputSchema', 'name', 'title'])
  })

  it('runs a tool with what it is given', async () => {
    const { body } = await modern('tools/call', { name: 'list_strips', arguments: { page: 2 } })
    expect(body.result).toMatchObject({ resultType: 'complete', structuredContent: { name: 'list_strips', input: { page: 2 } }, content: [{ type: 'text', text: '{"name":"list_strips","input":{"page":2}}' }] })
  })

  it('refuses a request whose headers and body disagree', async () => {
    for (const headers of [{ 'mcp-method': 'tools/call' }, { 'mcp-method': undefined }, { 'mcp-protocol-version': undefined }]) {
      const { status, body } = await modern('tools/list', {}, headers)
      expect([status, body.error.code]).toEqual([400, -32020])
    }
    expect((await modern('tools/call', { name: 'list_strips' }, { 'mcp-name': 'create_strip' })).body.error.code).toBe(-32020)
    expect((await modern('tools/call', { name: 'list_strips' }, { 'mcp-name': `=?base64?${btoa('list_strips')}?=` })).status).toBe(200)
    expect((await modern('tools/call', { name: 'list_strips' }, { 'mcp-name': '=?base64?%?=' })).body.error.code).toBe(-32020)
  })

  it('refuses one that lacks what every request says, or speaks a version to come', async () => {
    expect((await modern('tools/list', { _meta: {} })).body.error).toMatchObject({ code: -32602 })
    expect(await modern('tools/list', { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } }, { 'mcp-protocol-version': '2030-01-01' })).toMatchObject({ status: 400, body: { id: 7, error: { code: -32022, data: { requested: '2030-01-01' } } } })
  })

  it('answers a method it has not with 404, a tool it has not with an error', async () => {
    expect(await modern('resources/list')).toMatchObject({ status: 404, body: { error: { code: -32601 } } })
    expect(await modern('tools/call', { name: 'drop_everything' })).toMatchObject({ status: 200, body: { error: { code: -32602 } } })
  })

  it('takes a notification and says nothing', async () => {
    expect(await post({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { _meta: META } }, { 'mcp-protocol-version': MODERN })).toMatchObject({ status: 202, body: null })
    expect((await post({ id: 1, method: 'tools/list', params: { _meta: META } }, { 'mcp-protocol-version': MODERN })).body.error.code).toBe(-32600)
    expect((await post({ jsonrpc: '2.0', id: {}, method: 'tools/list', params: { _meta: META } }, { 'mcp-protocol-version': MODERN })).body.error.code).toBe(-32600)
  })
})

describe('the versions before', () => {
  it('open with a handshake, in the version asked or the newest', async () => {
    expect((await old('initialize', { protocolVersion: '2025-06-18' })).body.result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { title: 'Panels' } })
    expect((await old('initialize', { protocolVersion: '2020-01-01' }, {}, { instructions: 'Comics.' })).body.result).toMatchObject({ protocolVersion: '2025-11-25', instructions: 'Comics.' })
    expect((await old('ping')).body).toEqual({ jsonrpc: '2.0', id: 7, result: {} })
  })

  it('answer an unknown method in the message, not the status', async () => {
    expect(await old('prompts/list')).toMatchObject({ status: 200, body: { error: { code: -32601 } } })
    expect(await old('tools/list', {}, { 'mcp-protocol-version': '2024-11-05' })).toMatchObject({ status: 400, body: { error: { code: -32022 } } })
  })

  it('take several messages in one request in the one version that had it', async () => {
    const batch = [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, 'nonsense']
    expect((await post(batch)).body).toMatchObject([{ id: 1 }, { id: 2 }, { error: { code: -32600 } }])
    expect((await post(batch, { 'mcp-protocol-version': '2025-11-25' })).status).toBe(400)
    expect((await post([])).status).toBe(400)
    expect((await post(Array.from({ length: 21 }, () => batch[0]))).status).toBe(400)
    expect((await post([batch[1]])).status).toBe(202)
  })

  it('take a notification and an answer to nothing', async () => {
    expect((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202)
    expect((await post({ jsonrpc: '2.0', id: 3, result: {} })).status).toBe(202)
    expect((await post({ jsonrpc: '2.0', id: null, method: 'ping' })).body.error.code).toBe(-32600)
  })
})

describe.each([['the stateless protocol', modern], ['the versions before', old]])('a tool, over %s', (_name, ask) => {
  it('the connection has no permission for is refused before it runs, and named', async () => {
    const tools = [tool('create_strip', 'strips:write')]
    const { status, headers } = await ask('tools/call', { name: 'create_strip' }, {}, { tools: async () => tools })
    expect(status).toBe(403)
    expect(headers.get('www-authenticate')).toBe('Bearer error="insufficient_scope", scope="strips:write", resource_metadata="https://app.example.com/.well-known/oauth-protected-resource/mcp"')
    expect(tools[0]!.run).not.toHaveBeenCalled()
  })

  it('past the connection\'s calls a minute is not run, and its assistant reads why', async () => {
    const tools = [tool('whoami')]
    const { body } = await ask('tools/call', { name: 'whoami' }, {}, { tools: async () => tools, spend: async () => 1500 })
    expect(body.result).toMatchObject({ isError: true, content: [{ text: 'Too many calls. Try again in 2 seconds.' }] })
    expect(tools[0]!.run).not.toHaveBeenCalled()
  })

  it('the person may not use either is refused in words: asking them again would not help', async () => {
    const tools = [tool('create_strip', 'strips:write')]
    const { status, body } = await ask('tools/call', { name: 'create_strip' }, {}, { tools: async () => tools, authenticate: async () => ({ ...caller, allowable: ['strips:read'] }) })
    expect(status).toBe(200)
    expect(body.result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('may not do this in this workspace') }] })
    expect(tools[0]!.run).not.toHaveBeenCalled()
  })

  it('that refuses says why, how long to wait, and its code', async () => {
    const refusing = async (error: unknown) => {
      const tools = [{ ...tool('whoami'), run: () => Promise.reject(error) }]
      const { body } = await ask('tools/call', { name: 'whoami' }, {}, { tools: async () => tools })
      expect(body.result.isError).toBe(true)
      return body.result.content[0].text
    }
    expect(await refusing(backendError('insufficient_credits', { balance: 2, need: 5 }))).toBe('The workspace does not have enough credits. The person can buy more in the app.\n{"code":"insufficient_credits","balance":2,"need":5}')
    expect(await refusing(backendError('rate_limited', { retryAfter: 1200, limit: 'draw' }))).toBe('Too many calls. Try again in 2 seconds.\n{"code":"rate_limited","limit":"draw"}')
    expect(await refusing(new ConvexError({ code: 'strip_locked', message: 'Someone else edits this strip.' }))).toBe('Someone else edits this strip.\n{"code":"strip_locked"}')
    expect(await refusing(new ConvexError('No.'))).toBe('No.\n{"code":"refused"}')
  })

  it('that crashes says nothing of why, and the app hears of it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const tools = [{ ...tool('whoami'), run: () => Promise.reject(new Error('the row of ada@example.com is odd')) }]
    const { status, body } = await ask('tools/call', { name: 'whoami' }, {}, { tools: async () => tools })
    expect(status).toBe(200)
    expect(body.result).toMatchObject({ isError: true, content: [{ text: 'Something went wrong in the app. It was not your request.' }] })
    expect(JSON.stringify(log.mock.calls)).toContain('agents.tool_failed')
    log.mockRestore()
  })
})

describe('a request that is none', () => {
  it('without a token that works learns where to sign in, before its body is read', async () => {
    expect(await post('{', { authorization: undefined })).toMatchObject({ status: 401, body: { error: 'unauthorized' } })
    expect(await post('{', { authorization: 'Bearer bad' })).toMatchObject({ status: 401, body: { error: 'invalid_token' } })
    expect(await post('{', { authorization: 'Basic Z29vZA==' })).toMatchObject({ status: 401 })
  })

  it('in no JSON, or too large', async () => {
    expect(await post('{')).toMatchObject({ status: 400, body: { error: { code: -32700 } } })
    expect(await post(JSON.stringify('x'.repeat(1024 * 1024)))).toMatchObject({ status: 413 })
  })

  it('from a page that hides where it is, or one over plain http', async () => {
    for (const origin of ['null', 'http://evil.example', 'file://']) expect((await post({}, { origin })).status, origin).toBe(403)
    for (const origin of ['https://app.example.com', 'https://claude.ai', 'http://localhost:6274']) expect((await old('ping', {}, { origin })).status, origin).toBe(200)
  })

  it('from the web to an app on this machine', async () => {
    const local = { server: { issuer: 'http://localhost:3000', resource: 'http://localhost:3000/mcp', permissions: [] } }
    expect((await old('ping', {}, { origin: 'https://evil.example' }, local)).status).toBe(403)
    for (const origin of ['http://localhost:6274', 'http://127.0.0.1:6274']) expect((await old('ping', {}, { origin }, local)).status, origin).toBe(200)
  })
})
