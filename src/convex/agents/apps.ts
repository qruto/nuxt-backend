import { readCapped } from '../core/body.js'
import { liveSecrets, parseAuthSecret } from '../core/secrets.js'
import { publicUrlProblem, resolveProblem } from '../core/public-url.js'
import { base64url, sameText, taggedHmacKey } from '../core/tokens.js'

// Who an app that wants to connect says it is, and where its answer may go.
// An app names itself in one of two ways:
//
// - by a metadata document on its own site (OAuth Client ID Metadata
//   Documents): the client id is the document's address, so the site's name
//   proves who wrote it. Claude, ChatGPT and VS Code do so.
// - by registration (RFC 7591), which the spec keeps for clients that can do
//   no better. Anyone may register any name, so nothing is stored: the
//   client id carries what was registered, under a MAC of the auth secret. A
//   flood of registrations fills no table and spends no shared limit.
//
// Everything here reads what a stranger wrote.

/** An app that wants to connect: its id, its own name, the site that proves the name, and where its answers may go. */
export interface AgentApp {
  id: string
  name: string
  /** The site its metadata document is on. A registered app proves none. */
  host?: string
  redirectUris: string[]
}

/** The longest name shown, in characters. */
const NAME_MAX = 60
/** The most addresses an app may list, and the longest one. */
const REDIRECTS_MAX = 20
const REDIRECT_LENGTH_MAX = 1024
/** What a registration may take in its client id: some apps keep ids in short columns. */
const REGISTERED_REDIRECTS_MAX = 5
const REGISTERED_LENGTH_MAX = 1500

/** Characters that show nothing or turn the text around: a name made of them could pass for another. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu

/** An app's own name, fit to show on one line; `null` when nothing is left of it. */
export function appName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim()
  return [...name].slice(0, NAME_MAX).join('').trim() || null
}

// ── Where the answer goes ───────────────────────────────────────────────

/** The schemes a browser runs, shows or hands to something other than an app of the person's. */
const REFUSED_SCHEMES: ReadonlySet<string> = new Set(['about', 'blob', 'data', 'file', 'filesystem', 'ftp', 'http', 'intent', 'javascript', 'mailto', 'sms', 'tel', 'vbscript', 'view-source', 'ws', 'wss'])

const LOOPBACK: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/** An address as a URL, or `null`. */
function parsed(address: string): URL | null {
  try {
    return new URL(address)
  }
  catch {
    return null
  }
}

/** Whether an address is this machine's, over plain http: what a desktop app listens on. */
const isLoopback = (url: URL): boolean => url.protocol === 'http:' && LOOPBACK.has(url.hostname)

/**
 * Whether an app may have its answer sent to `address`: an `https` page, a
 * port on the person's own machine, or an app's own scheme (`cursor://…`).
 * Never one a browser would run or show, and never one with a fragment,
 * which would swallow the answer.
 */
export function isRedirectAddress(address: unknown): address is string {
  if (typeof address !== 'string' || address.length > REDIRECT_LENGTH_MAX || address.includes('#')) return false
  const url = parsed(address)
  if (!url || url.username || url.password) return false
  return url.protocol === 'https:' || isLoopback(url) || !REFUSED_SCHEMES.has(url.protocol.slice(0, -1).toLowerCase())
}

/** An address without its port, when it is this machine's: a desktop app takes whichever port is free (RFC 8252). */
function withoutLoopbackPort(address: string): string {
  const url = parsed(address)
  if (!url || !isLoopback(url)) return address
  url.port = ''
  return url.href
}

/** Whether `address` is one the app listed: the same text, a loopback address on any port. */
export function isListedRedirect(app: Pick<AgentApp, 'redirectUris'>, address: string): boolean {
  return isRedirectAddress(address) && app.redirectUris.some(listed => listed === address || withoutLoopbackPort(listed) === withoutLoopbackPort(address))
}

/**
 * Where an address leads, as a person reads it: a site by its name, or a
 * program on their own device (`local`), which is behind a port there or a
 * scheme of its own. A scheme is named by itself: what follows it in
 * `any-app://claude.ai/` is no site, only text the app chose.
 */
export function redirectPlace(address: string): { host: string, local: boolean } {
  const url = parsed(address)
  if (!url) return { host: '', local: false }
  const onSite = url.protocol === 'https:'
  return { host: onSite || isLoopback(url) ? url.host : url.protocol.slice(0, -1), local: !onSite }
}

/** The address with an answer's fields in its query. */
export function redirectWith(address: string, fields: Record<string, string | undefined>): string {
  const query = new URLSearchParams(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined)).toString()
  return `${address}${address.includes('?') ? '&' : '?'}${query}`
}

// ── Registered apps ─────────────────────────────────────────────────────

const REGISTERED = /^app\.([\w-]+)\.([\w-]{43})$/

async function mac(secret: string, payload: string): Promise<string> {
  const key = await taggedHmacKey(secret, 'nuxt-backend:agent-app:v1')
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))))
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/** What a registration asked for, checked: the app to answer it with, or the field that can't be taken. */
export async function registerApp(body: unknown, secret: string | undefined): Promise<AgentApp | { problem: 'invalid_redirect_uri' | 'invalid_client_metadata', message: string }> {
  const { redirect_uris: redirectUris, client_name: clientName } = (body ?? {}) as { redirect_uris?: unknown, client_name?: unknown }
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > REGISTERED_REDIRECTS_MAX || !redirectUris.every(isRedirectAddress)) {
    return { problem: 'invalid_redirect_uri', message: `redirect_uris takes 1 to ${REGISTERED_REDIRECTS_MAX} addresses: https, http on this machine, or the app's own scheme.` }
  }
  const secrets = parseAuthSecret(secret)
  if (!secrets) throw new Error('[nuxt-backend] AUTH_SECRET is not set, so no app can be registered. Set it on the deployment.')
  const name = appName(clientName) ?? 'MCP client'
  const payload = base64url(new TextEncoder().encode(JSON.stringify([name, ...redirectUris])))
  if (payload.length > REGISTERED_LENGTH_MAX) return { problem: 'invalid_client_metadata', message: 'The name and the redirect addresses are too long together.' }
  return { id: `app.${payload}.${await mac(secrets.current, payload)}`, name, redirectUris }
}

/** The app a registered client id carries, or `null` when this backend did not make it. */
async function registeredApp(id: string, secret: string | undefined): Promise<AgentApp | null> {
  const [, payload, signature] = REGISTERED.exec(id) ?? []
  if (!payload || !signature || payload.length > REGISTERED_LENGTH_MAX) return null
  const signed = await Promise.all(liveSecrets(parseAuthSecret(secret)).map(async each => sameText(await mac(each, payload), signature)))
  if (!signed.includes(true)) return null
  const [name, ...redirectUris] = JSON.parse(decoder.decode(Uint8Array.from(atob(payload.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0)))) as string[]
  return { id, name: name!, redirectUris }
}

// ── Apps with a metadata document ───────────────────────────────────────

/** How long the document may take, and how large it may be. */
const DOCUMENT_TIMEOUT_MS = 5_000
const DOCUMENT_MAX_BYTES = 16 * 1024

/** Whether a client id is the address of a metadata document: written the one way a URL parser writes it, on a public site, below its root. */
export function isDocumentAddress(id: string): boolean {
  const url = parsed(id)
  return url !== null && url.href === id && url.pathname !== '/' && url.port === '' && !id.includes('#') && publicUrlProblem(id) === null
}

/** The app a metadata document describes, or `null` when it is none, or not the one its address says. */
export function documentApp(id: string, document: unknown): AgentApp | null {
  if (typeof document !== 'object' || document === null) return null
  const { client_id: named, client_name: clientName, redirect_uris: redirectUris } = document as Record<string, unknown>
  const name = appName(clientName)
  if (named !== id || !name || !Array.isArray(redirectUris) || redirectUris.length > REDIRECTS_MAX) return null
  const usable = redirectUris.filter(isRedirectAddress)
  return usable.length > 0 ? { id, name, host: new URL(id).hostname, redirectUris: usable } : null
}

/**
 * Fetch an app's metadata document. The address is a stranger's, so nothing
 * but a public site is asked, a redirect is not followed, and the caller
 * learns only that it did not work.
 */
async function fetchedApp(id: string, fetcher: typeof fetch): Promise<AgentApp | null> {
  if (!isDocumentAddress(id) || await resolveProblem(new URL(id).hostname, fetcher) !== null) return null
  try {
    const response = await fetcher(id, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS) })
    if (response.status !== 200 || !/^application\/(?:[\w.-]+\+)?json\b/i.test(response.headers.get('content-type') ?? '')) return null
    const text = await readCapped(response, DOCUMENT_MAX_BYTES)
    return text === null ? null : documentApp(id, JSON.parse(text))
  }
  catch {
    return null
  }
}

/** The app a client id names: read off the id, or fetched from the address it is. `null` when there is none to trust. */
export async function appById(id: string, secret: string | undefined, fetcher: typeof fetch = fetch): Promise<AgentApp | null> {
  return id.startsWith('https://') ? await fetchedApp(id, fetcher) : await registeredApp(id, secret)
}
