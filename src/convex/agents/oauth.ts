import type { FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { readCapped } from '../core/body.js'
import { base64url, randomToken, sha256Hex } from '../core/tokens.js'
import { registerApp } from './apps.js'
import { answer, empty } from './http.js'
import { type AgentServer, isThisResource } from './requests.js'
import type { AgentConnection, AgentTokens } from './validators.js'

// The OAuth 2.1 routes an assistant signs in through: what it reads to find
// its way (RFC 9728, RFC 8414), where it registers when it has no metadata
// document (RFC 7591), where it exchanges its code and renews its tokens,
// and where it signs itself out (RFC 7009). The page a person answers on is
// the app's own (`/connect`): no route here acts on a cookie.
//
// Every app is a public client. A secret in a desktop program is no secret,
// so what proves the caller is the verifier only the app that started the
// request has (PKCE), and the token itself.

/** What the routes call: the component's half, and the app's own record of what happened. */
export interface AgentDeps {
  refs: {
    exchange: FunctionReference<'mutation', 'internal', { codeHash: string, appId: string, redirectUri?: string, codeChallenge: string, accessHash: string, refreshHash: string }, AgentTokens>
    refresh: FunctionReference<'mutation', 'internal', { token: string, appId: string, accessHash: string, refreshHash: string }, AgentTokens>
    revoke: FunctionReference<'mutation', 'internal', { tokenHash: string }, AgentConnection | null>
  }
  /** Tell the person's activity what happened to a connection. */
  record: (ctx: Pick<AgentCtx, 'runMutation' | 'auth'>, event: AgentEvent) => Promise<void>
}

/** What happened to a connection, for its person's activity. */
export interface AgentEvent {
  type: 'agent.connected' | 'agent.disconnected' | 'agent.token_reused'
  connection: AgentConnection
  /** The backend did it, not the person or an assistant they told to. */
  byItself?: true
}

/** The ctx of a route: an HTTP action's. */
export type AgentCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation' | 'auth'>

/** The most an OAuth request holds. */
const BODY_MAX = 16 * 1024
/** PKCE's verifier (RFC 7636 §4.1). */
const VERIFIER = /^[\w.~-]{43,128}$/

/** The kinds of secret the package makes for an assistant: each says what it is, to a person and to a scanner that looks for leaked ones. */
export const AGENT_SECRETS = { code: 'agc_', access: 'agt_', refresh: 'agr_' } as const

/** Metadata may be kept for a while: it changes with a deploy only. */
const KEPT = { 'Cache-Control': 'public, max-age=300' }

/** What the MCP endpoint is and who signs people in to it (RFC 9728). */
export function resourceMetadata(server: AgentServer): Response {
  return answer({
    resource: server.resource,
    authorization_servers: [server.issuer],
    bearer_methods_supported: ['header'],
    ...(server.permissions.length > 0 ? { scopes_supported: server.permissions } : {}),
  }, 200, KEPT)
}

/** Where an app signs its person in, and what that takes (RFC 8414). */
export function serverMetadata(server: AgentServer, connectPath: string): Response {
  const { issuer, permissions } = server
  return answer({
    issuer,
    authorization_endpoint: `${issuer}${connectPath}`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    ...(permissions.length > 0 ? { scopes_supported: permissions } : {}),
  }, 200, KEPT)
}

/** Register an app that has no metadata document. Nothing is kept: its id carries what it said. */
export async function register(request: Request, secret: string | undefined): Promise<Response> {
  const text = await readCapped(request, BODY_MAX)
  const app = await registerApp(parsedJson(text), secret)
  if ('problem' in app) return refuse(app.problem, app.message)
  return answer({
    client_id: app.id,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: app.name,
    redirect_uris: app.redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }, 201)
}

/** The body as JSON, `undefined` when it is none. */
function parsedJson(text: string | null): unknown {
  try {
    return text === null ? undefined : JSON.parse(text)
  }
  catch {
    return undefined
  }
}

/** An OAuth refusal: a code the app reads, and a sentence for whoever builds it. */
const refuse = (error: string, description: string, status = 400, headers?: Record<string, string>): Response =>
  answer({ error, error_description: description }, status, headers)

/** The request's form, or `null` when it is none, is too large or says a field twice. */
async function readForm(request: Request): Promise<URLSearchParams | null> {
  if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get('content-type') ?? '')) return null
  const text = await readCapped(request, BODY_MAX)
  if (text === null) return null
  const form = new URLSearchParams(text)
  const names = [...form.keys()].filter(name => name !== 'resource')
  return new Set(names).size === names.length ? form : null
}

/** PKCE's S256 challenge of a verifier. */
export async function challengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
}

/** Exchange a code, or a refresh token, for tokens. */
export async function token(ctx: AgentCtx, request: Request, server: AgentServer, deps: AgentDeps): Promise<Response> {
  const form = await readForm(request)
  const appId = form?.get('client_id')
  if (!form || !appId) return refuse('invalid_request', 'Send application/x-www-form-urlencoded with client_id, each field once.')
  if (!form.getAll('resource').every(resource => isThisResource(resource, server))) return refuse('invalid_target', `This server hands out tokens for ${server.resource} only.`)
  const pair = { access: AGENT_SECRETS.access + randomToken(), refresh: AGENT_SECRETS.refresh + randomToken() }
  const hashes = { accessHash: await sha256Hex(pair.access), refreshHash: await sha256Hex(pair.refresh) }
  switch (form.get('grant_type')) {
    case 'authorization_code': {
      const code = form.get('code')
      const verifier = form.get('code_verifier')
      if (!code || !verifier || !VERIFIER.test(verifier)) return refuse('invalid_request', 'Send code, and code_verifier of 43 to 128 characters.')
      const redirectUri = form.get('redirect_uri') ?? undefined
      const result = await ctx.runMutation(deps.refs.exchange, { codeHash: await sha256Hex(code), appId, ...(redirectUri === undefined ? {} : { redirectUri }), codeChallenge: await challengeOf(verifier), ...hashes })
      if (result.ok) await deps.record(ctx, { type: 'agent.connected', connection: result.connection })
      return await issued(ctx, result, pair, server, deps)
    }
    case 'refresh_token': {
      const refreshToken = form.get('refresh_token')
      if (!refreshToken) return refuse('invalid_request', 'Send refresh_token.')
      return await issued(ctx, await ctx.runMutation(deps.refs.refresh, { token: await sha256Hex(refreshToken), appId, ...hashes }), pair, server, deps)
    }
    default:
      return refuse('unsupported_grant_type', 'grant_type is authorization_code or refresh_token.')
  }
}

/** Answer with the new tokens, or with the one refusal that says nothing of why: a guess learns nothing from it. */
async function issued(ctx: AgentCtx, result: AgentTokens, pair: { access: string, refresh: string }, server: AgentServer, deps: AgentDeps): Promise<Response> {
  if (result.ok) {
    return answer({
      access_token: pair.access,
      token_type: 'Bearer',
      expires_in: result.expiresIn,
      refresh_token: pair.refresh,
      scope: declared(result.connection.permissions, server).join(' '),
    }, 200, { Pragma: 'no-cache' })
  }
  if (result.ended) await deps.record(ctx, { type: 'agent.token_reused', connection: result.ended, byItself: true })
  if (result.reason === 'too_many') return refuse('temporarily_unavailable', 'This connection renewed its tokens too often. Try again in an hour.', 429, { 'Retry-After': '3600' })
  return refuse('invalid_grant', 'This code or token does not work any more. Ask the person to connect again.')
}

/** The permissions a connection holds that the app still declares. */
export function declared(permissions: readonly string[], server: Pick<AgentServer, 'permissions'>): string[] {
  return server.permissions.filter(name => permissions.includes(name))
}

/** End the connection a token belongs to: the app signed itself out. It answers the same for a token it does not know (RFC 7009 §2.2). */
export async function revoke(ctx: AgentCtx, request: Request, deps: AgentDeps): Promise<Response> {
  const form = await readForm(request)
  const given = form?.get('token')
  if (!given) return refuse('invalid_request', 'Send application/x-www-form-urlencoded with token.')
  const ended = await ctx.runMutation(deps.refs.revoke, { tokenHash: await sha256Hex(given) })
  if (ended) await deps.record(ctx, { type: 'agent.disconnected', connection: ended })
  return empty(200)
}
