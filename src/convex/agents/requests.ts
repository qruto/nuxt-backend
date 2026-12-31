import { type AgentApp, isListedRedirect, redirectWith } from './apps.js'

// What an app asks for when it sends a person to the consent page: the
// OAuth 2.1 authorization request, read off the page's own query.
//
// A request whose app or address can't be trusted is never answered to that
// address. One that is wrong in another way has an answer for the app, but
// the page asks before it goes there: anyone can register an app with any
// address, and a page that forwarded by itself would send people wherever a
// link says.

/** The longest query read, and the longest value the app gets back. */
const QUERY_MAX = 8 * 1024
const STATE_MAX = 2048
/** PKCE's S256 challenge: a SHA-256 in base64url. */
const CHALLENGE = /^[\w-]{43}$/

/** A request as the page sent it, its fields read. */
export interface RawRequest {
  clientId: string
  redirectUri: string
  fields: URLSearchParams
}

/** The app and the address a request names, or `null` when it names none or one of them twice. */
export function readRequest(query: string): RawRequest | null {
  if (query.length > QUERY_MAX) return null
  const fields = new URLSearchParams(query)
  // RFC 6749 §3.1: a parameter is sent once. Only `resource` may repeat (RFC 8707).
  const names = [...fields.keys()].filter(name => name !== 'resource')
  if (new Set(names).size !== names.length) return null
  const clientId = fields.get('client_id')
  const redirectUri = fields.get('redirect_uri')
  return clientId && redirectUri ? { clientId, redirectUri, fields } : null
}

/** What this backend is, as a request names it. */
export interface AgentServer {
  /** The app's origin: the OAuth issuer. */
  issuer: string
  /** The MCP endpoint's address: what every token is for. */
  resource: string
  /** The permissions the app declares, by name. */
  permissions: readonly string[]
}

/** A request read against the app that sent it: what to ask the person, or what to tell the app. */
export type CheckedRequest
  = | { ok: true, state?: string, codeChallenge: string, permissions: string[] }
    | { ok: false, url: string }

/** Whether a `resource` names this server's MCP endpoint, with a trailing slash or without. */
export function isThisResource(resource: string, server: Pick<AgentServer, 'resource'>): boolean {
  return resource.replace(/\/$/, '') === server.resource
}

/** What is wrong with a request, as an OAuth error code; `null` for a sound one. */
function requestProblem(fields: URLSearchParams, asked: string[], known: string[], server: AgentServer): string | null {
  if (fields.get('response_type') !== 'code') return 'unsupported_response_type'
  if (!CHALLENGE.test(fields.get('code_challenge') ?? '') || fields.get('code_challenge_method') !== 'S256') return 'invalid_request'
  if ((fields.get('state')?.length ?? 0) > STATE_MAX) return 'invalid_request'
  if (!fields.getAll('resource').every(resource => isThisResource(resource, server))) return 'invalid_target'
  // The answer without a page: there is always one here.
  if (fields.get('prompt')?.split(' ').includes('none')) return 'consent_required'
  return asked.length > 0 && known.length === 0 && server.permissions.length > 0 ? 'invalid_scope' : null
}

/**
 * Check a request against its app. Of the permissions it asks for, the ones
 * the app declares are asked; with none named, every one is, and the person
 * takes out what they won't allow. `null` when the answer has no address the
 * app listed.
 */
export function checkRequest({ redirectUri, fields }: RawRequest, app: Pick<AgentApp, 'redirectUris'>, server: AgentServer): CheckedRequest | null {
  if (!isListedRedirect(app, redirectUri)) return null
  const asked = (fields.get('scope') ?? '').split(' ').filter(Boolean)
  const known = server.permissions.filter(name => asked.includes(name))
  const state = fields.get('state') ?? undefined
  const error = requestProblem(fields, asked, known, server)
  if (error) return { ok: false, url: redirectWith(redirectUri, { error, state: state && state.length <= STATE_MAX ? state : undefined, iss: server.issuer }) }
  return { ok: true, ...(state === undefined ? {} : { state }), codeChallenge: fields.get('code_challenge')!, permissions: asked.length > 0 ? known : [...server.permissions] }
}
