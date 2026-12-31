/// <reference types="vite/client" />
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { v } from 'convex/values'
import { Client, type OAuthClientInformationMixed, type OAuthClientProvider, type OAuthTokens, StreamableHTTPClientTransport, UnauthorizedError } from '@modelcontextprotocol/client'
import { agentsApp, type AgentsApp, api, asUser, type Person, REDIRECT, RESOURCE, SITE } from '../helpers/agents'

// A real assistant's client, the protocol's own, connects to an app from
// nothing but its address: it finds where to sign in, says who it is, sends
// its person to the consent page, exchanges the code and calls the app's
// tools, holding each answer to the shape the tool declares. Its
// requests go through the packaged router; nothing between them is written
// here.

const vStrip = v.object({ id: v.string(), title: v.string(), pages: v.optional(v.array(v.string())) })
const newApp = agentsApp({}, ({ defineApi, functions: { key } }) => ({
  v1: defineApi({
    'GET /strips': key.query({ permission: 'strips:read', summary: 'The newest strips', tool: true, args: { state: v.optional(v.union(v.literal('draft'), v.literal('done'))) }, returns: v.array(vStrip), handler: async (_ctx, { state }) => [{ id: '1', title: `Moon Cats, ${state ?? 'any'}` }] }),
    'PUT /strips/{id}': key.mutation({ permission: 'strips:write', summary: 'Rename a strip', tool: true, args: { id: v.string(), title: v.string() }, returns: vStrip, handler: async (_ctx, { id, title }) => ({ id, title, pages: [] }) }),
  }),
}))
let t: AgentsApp
let ada: Person

beforeEach(async () => {
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', SITE)
  vi.stubEnv('CONVEX_SITE_URL', 'https://example.convex.site')
  t = newApp()
  ada = await asUser(t, { name: 'Ada' })
})

/** What a client keeps between its steps, as a program on a desk does. */
class Desk implements OAuthClientProvider {
  information?: OAuthClientInformationMixed
  kept?: OAuthTokens
  sentTo?: URL
  verifier = ''
  redirectUrl = REDIRECT
  clientMetadata = { client_name: 'Desk Assistant', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }
  readonly clientMetadataUrl?: string
  constructor(clientMetadataUrl?: string) {
    this.clientMetadataUrl = clientMetadataUrl
  }

  state = () => 'state-of-the-desk'
  clientInformation = () => this.information
  saveClientInformation = (information: OAuthClientInformationMixed) => void (this.information = information)
  tokens = () => this.kept
  saveTokens = (tokens: OAuthTokens) => void (this.kept = tokens)
  redirectToAuthorization = (url: URL) => void (this.sentTo = url)
  saveCodeVerifier = (verifier: string) => void (this.verifier = verifier)
  codeVerifier = () => this.verifier
}

/** The app's address, answered by its backend: what the app's server forwards. */
const site = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const request = new Request(input, init)
  const url = new URL(request.url)
  expect(url.origin).toBe(SITE)
  return t.fetch(url.pathname + url.search, { method: request.method, headers: request.headers, ...(request.body ? { body: await request.text() } : {}) })
}

const transportOf = (desk: Desk) => new StreamableHTTPClientTransport(new URL(RESOURCE), { authProvider: desk, fetch: site })

/** Sign the client in, its person allowing everything it asks. Returns the address the consent page opened with. */
async function signIn(desk: Desk, permissions = ['strips:read']): Promise<URL> {
  const transport = transportOf(desk)
  await expect(new Client({ name: 'desk', version: '1.0.0' }).connect(transport)).rejects.toThrow(UnauthorizedError)
  const page = desk.sentTo!
  const review = await ada.action(api.backend.reviewConnection, { query: page.search.slice(1) })
  expect(review).toMatchObject({ kind: 'ask', app: { name: 'Desk Assistant' } })
  const { url } = await ada.mutation(api.backend.approveConnection, { requestId: review.requestId, workspaceId: ada.workspaceId, permissions })
  const answer = new URL(url).searchParams
  expect(answer.get('state')).toBe('state-of-the-desk')
  await transport.finishAuth(answer)
  return page
}

describe.each([
  ['the stateless protocol', { mode: { pin: '2026-07-28' } }, '2026-07-28'],
  ['the protocol before it', { mode: 'legacy' }, '2025-11-25'],
  ['whichever the server speaks', { mode: 'auto' }, '2026-07-28'],
] as const)('the protocol\'s own client, over %s', (_name, versionNegotiation, version) => {
  test('connects from the address alone, and calls a tool as the person who allowed it', async () => {
    const desk = new Desk()
    const page = await signIn(desk)
    expect(page.origin + page.pathname).toBe(`${SITE}/connect`)
    const client = new Client({ name: 'desk', version: '1.0.0' }, { versionNegotiation })
    await client.connect(transportOf(desk))
    expect(client.getNegotiatedProtocolVersion()).toBe(version)
    expect(client.getServerVersion()).toMatchObject({ name: 'app.example.com', title: 'Panels' })
    expect(client.getInstructions()).toBe('Comic strips the team draws.')
    const { tools } = await client.listTools()
    expect(tools.map(tool => tool.name)).toEqual(['whoami', 'getStrips'])
    const answer = await client.callTool({ name: 'whoami', arguments: {} })
    expect(answer.structuredContent).toMatchObject({ person: 'Ada', permissions: ['strips:read'] })
    await client.close()
  })

  test('uses the app\'s own tools, and reads why one refused', async () => {
    const desk = new Desk()
    await signIn(desk, ['strips:read', 'strips:write'])
    const client = new Client({ name: 'desk', version: '1.0.0' }, { versionNegotiation })
    await client.connect(transportOf(desk))
    const { tools } = await client.listTools()
    expect(tools.find(tool => tool.name === 'putStripsById')).toMatchObject({ title: 'Rename a strip', annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }, inputSchema: { required: ['id', 'title'] } })
    expect((await client.callTool({ name: 'getStrips', arguments: { state: 'draft' } })).structuredContent).toEqual({ result: [{ id: '1', title: 'Moon Cats, draft' }] })
    expect((await client.callTool({ name: 'putStripsById', arguments: { id: '1', title: 'Луна' } })).structuredContent).toEqual({ id: '1', title: 'Луна', pages: [] })
    const refused = await client.callTool({ name: 'putStripsById', arguments: { id: '1' } })
    expect(refused).toMatchObject({ isError: true, content: [{ type: 'text', text: expect.stringMatching(/^This endpoint needs `title`\./) }] })
    await client.close()
  })
})
