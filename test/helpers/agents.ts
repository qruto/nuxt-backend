/// <reference types="vite/client" />
import { anyApi, defineSchema, type GenericSchema } from 'convex/server'
import { asUser, backendTest } from 'nuxt-backend/test'
import * as packaged from 'nuxt-backend/api'
import router from 'nuxt-backend/http'
import { type Api, type Backend, type BackendOptions, defineBackend } from 'nuxt-backend/server'
import { challengeOf } from '../../src/convex/agents/oauth'

// An app whose people connect their AI assistants, run whole: one
// `defineBackend` call with the `agents` key, its functions by name, its
// routes through the packaged router.

export const SITE = 'https://app.example.com'
export const RESOURCE = `${SITE}/mcp`

/**
 * An app with the key, and two permissions to give. Once per test file: an
 * app has one backend. `define` makes the app's own files: `v1` is what its
 * `backend/v1.ts` exports.
 */
export function agentsApp(options: BackendOptions = {}, define?: (backend: Backend) => { v1: Api } & Record<string, object>, schema: GenericSchema = {}) {
  const backend = defineBackend({
    agents: { instructions: 'Comic strips the team draws.' },
    brand: { name: 'Panels' },
    permissions: { 'strips:read': 'Read comic strips', 'strips:write': 'Create and change comic strips' },
    ...options,
  })
  const files = Object.entries(define?.(backend) ?? {}).map(([name, exported]) => [`./${name}.js`, () => Promise.resolve({ ...exported })])
  return backendTest(defineSchema(schema), {
    './_generated/api.js': () => Promise.resolve({}),
    './backend.js': () => Promise.resolve(packaged),
    './http.js': () => Promise.resolve({ default: router }),
    ...Object.fromEntries(files),
  })
}

export type AgentsApp = ReturnType<ReturnType<typeof agentsApp>>
export type Person = Awaited<ReturnType<typeof asUser>>

export const api = anyApi as any

/** A verifier, as an app makes one for each request. */
const VERIFIER = 'a-verifier-only-the-app-that-asked-knows-0123456789'
export const REDIRECT = 'http://127.0.0.1:41999/callback'

/** Register an app the way a desktop program does. Returns its client id. */
export async function registered(t: AgentsApp, metadata: Record<string, unknown> = {}): Promise<string> {
  const response = await t.fetch('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Desk Assistant', redirect_uris: [REDIRECT], ...metadata }) })
  return (await response.json() as { client_id: string }).client_id
}

/** The query an app sends a person to the consent page with. */
export async function requestQuery(clientId: string, fields: Record<string, string | undefined> = {}): Promise<string> {
  const query = { response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: await challengeOf(VERIFIER), code_challenge_method: 'S256', state: 'state-1', resource: RESOURCE, ...fields }
  return new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => entry[1] !== undefined)).toString()
}

/** The person opens the page and allows what it asks. Returns the code the app gets, with the request's parts. */
export async function allowed(person: Person, clientId: string, options: { fields?: Record<string, string>, permissions?: string[], workspaceId?: string } = {}) {
  const review = await person.action(api.backend.reviewConnection, { query: await requestQuery(clientId, options.fields) })
  const { url } = await person.mutation(api.backend.approveConnection, {
    requestId: review.requestId,
    workspaceId: options.workspaceId ?? person.workspaceId,
    permissions: options.permissions ?? review.permissions.map(({ name }: { name: string }) => name),
  })
  return { review, url: new URL(url), code: new URL(url).searchParams.get('code')! }
}

export const form = (fields: Record<string, string>) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() })

export interface Tokens { access_token: string, refresh_token: string, expires_in: number, scope: string }

/** Ask the token route, and read its answer. */
export async function askTokens(t: AgentsApp, fields: Record<string, string>): Promise<{ status: number, body: Tokens & { error?: string } }> {
  const response = await t.fetch('/oauth/token', form(fields))
  return { status: response.status, body: await response.json() as Tokens & { error?: string } }
}

export const exchange = (t: AgentsApp, clientId: string, code: string, fields: Record<string, string> = {}) =>
  askTokens(t, { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: VERIFIER, redirect_uri: REDIRECT, resource: RESOURCE, ...fields })

export const renew = (t: AgentsApp, clientId: string, refreshToken: string) =>
  askTokens(t, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, resource: RESOURCE })

/** Connect an app for a person, start to end. */
export async function connected(t: AgentsApp, person: Person, options: Parameters<typeof allowed>[2] = {}) {
  const clientId = await registered(t)
  const { code } = await allowed(person, clientId, options)
  const { body } = await exchange(t, clientId, code)
  return { clientId, tokens: body }
}

/** Call the MCP endpoint in the protocol before the stateless one. */
export async function call(t: AgentsApp, token: string | undefined, method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const response = await t.fetch('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return { status: response.status, headers: response.headers, body: await response.json() as { result?: any, error?: any } }
}

export { asUser }
