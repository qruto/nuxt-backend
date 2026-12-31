import { readCapped } from '../core/body.js'
import type { ProgramCaller } from '../core/caller.js'
import { logBackend } from '../core/log.js'
import { reportError } from '../core/monitoring/index.js'
import { refusalOf } from '../keys/refusals.js'
import { answer, empty } from './http.js'
import type { AgentCtx } from './oauth.js'
import type { AgentServer } from './requests.js'
import { AGENT_WORDS, refusalText } from './tools.js'

// The MCP endpoint: tools over HTTP, one request and one answer at a time.
// It speaks the stateless protocol of 2026-07-28 and the ones before it,
// which open with `initialize`; no session is kept for either, so any copy
// of the backend answers any request. Prompts, resources and server-sent
// events are not offered: an app gives its assistants tools.

/** Who an assistant's call is made for: the connection, its person, the one workspace it acts in, and what it may do, read fresh. */
export interface AgentCaller extends ProgramCaller {
  kind: 'agent'
  /** The person it acts for, by name. */
  userName: string
  /** What the person could allow it now, by their role in the workspace: what it may do, and what it could ask for. */
  allowable: readonly string[]
}

/** One thing an assistant can do. */
export interface AgentTool {
  name: string
  title: string
  /** What it does and when to use it: what the assistant's model reads. */
  description: string
  inputSchema: Record<string, unknown>
  /** What it answers, when that is known. */
  outputSchema?: Record<string, unknown>
  /** Whether it only reads, destroys something, or reaches outside the app. */
  annotations: { readOnlyHint: boolean, destructiveHint?: boolean, idempotentHint?: boolean, openWorldHint: boolean }
  /** The permission a connection needs for it; anyone connected may use one without. */
  permission?: string
  run: (ctx: AgentCtx, caller: AgentCaller, input: Record<string, unknown>) => Promise<Record<string, unknown>>
}

/** What the endpoint needs beside the request. */
export interface AgentEndpoint {
  server: AgentServer
  /** The app's name, as an assistant shows it. */
  title: string
  /** What the app is, for the assistant's model. */
  instructions?: string
  /** The tools, or the one a call names when that is all there is to find. */
  tools: (ctx: AgentCtx, name?: string) => Promise<readonly AgentTool[]>
  /** Who the bearer token acts for, or `null` for one that does not work. */
  authenticate: (ctx: AgentCtx, token: string) => Promise<AgentCaller | null>
  /** Spend one tool call; how long to wait, in milliseconds, when the person's assistants made too many. */
  spend: (ctx: AgentCtx, caller: AgentCaller) => Promise<number | null>
}

/** The stateless protocol, and the ones that open with `initialize`, the newest first. */
const MODERN = '2026-07-28'
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26']
const MCP_VERSIONS: readonly string[] = [MODERN, ...LEGACY]
/** The one old version that sends several messages in one request. */
const BATCHING = '2025-03-26'
const BATCH_MAX = 20

/** The prefix of the protocol's own fields in `_meta`. */
const META = 'io.modelcontextprotocol/'
/** How long an assistant may keep what it read of the server. */
const LIST_TTL_MS = 5 * 60 * 1000
/** The most one request holds. */
const BODY_MAX = 1024 * 1024

const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const UNKNOWN_METHOD = -32601
const INVALID_PARAMS = -32602
const HEADER_MISMATCH = -32020
const UNSUPPORTED_VERSION = -32022

/** What one message came to: a result, an error, or a permission the connection lacks. */
type Outcome
  = | { result: Record<string, unknown> }
    | { code: number, message: string, status?: number, data?: Record<string, unknown> }
    | { lacks: string }

type Id = string | number

/** One authenticated request. */
interface Call {
  ctx: AgentCtx
  endpoint: AgentEndpoint
  caller: AgentCaller
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isId = (value: unknown): value is Id => typeof value === 'string' || typeof value === 'number'

const failed = (id: Id | null, code: number, message: string, data?: Record<string, unknown>) => ({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } })

/** The challenge a request without a working token gets: where to read how to sign in (RFC 9728 §5.1). */
function challenge({ resource, permissions }: AgentServer, fields: Record<string, string>): string {
  const metadata = `${new URL(resource).origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`
  const scope = fields.scope ?? permissions.join(' ')
  return `Bearer ${Object.entries({ ...fields, resource_metadata: metadata, ...(scope ? { scope } : {}) }).map(([name, value]) => `${name}="${value}"`).join(', ')}`
}

/** Whether a page may call: none is behind the request, or a page on the web; a page of this machine only while the app runs here too. */
function isAllowedOrigin(origin: string | null, issuer: string): boolean {
  if (origin === null || origin === issuer) return true
  const url = URL.canParse(origin) ? new URL(origin) : null
  if (!url) return false
  const local = (host: string): boolean => ['localhost', '127.0.0.1', '[::1]'].includes(host) || host.endsWith('.localhost')
  // A server on this machine is out of the web's reach, and a page of the web that names it is an attack on it (DNS rebinding).
  return local(new URL(issuer).hostname) ? local(url.hostname) : url.protocol === 'https:' || local(url.hostname)
}

/** Answer one request to the MCP endpoint. */
export async function handleMcp(ctx: AgentCtx, request: Request, endpoint: AgentEndpoint): Promise<Response> {
  const { server } = endpoint
  if (!isAllowedOrigin(request.headers.get('origin'), server.issuer)) return answer(failed(null, INVALID_REQUEST, 'Origin not allowed'), 403)
  const authorization = request.headers.get('authorization')
  const token = /^Bearer +(\S+)$/i.exec(authorization ?? '')?.[1]
  const caller = token ? await endpoint.authenticate(ctx, token) : null
  if (!caller) {
    return answer({ error: authorization ? 'invalid_token' : 'unauthorized' }, 401, { 'WWW-Authenticate': challenge(server, authorization ? { error: 'invalid_token' } : {}) })
  }
  const text = await readCapped(request, BODY_MAX)
  if (text === null) return answer(failed(null, INVALID_REQUEST, 'Request too large'), 413)
  let body: unknown
  try {
    body = JSON.parse(text)
  }
  catch {
    return answer(failed(null, PARSE_ERROR, 'Parse error'), 400)
  }
  const call: Call = { ctx, endpoint, caller }
  const version = request.headers.get('mcp-protocol-version')
  return isModern(body, version) ? await answerModern(call, request, body) : await answerLegacy(call, body, version)
}

/** The protocol's fields a stateless request carries on itself. */
const metaOf = (body: unknown): Record<string, unknown> => {
  const params = isObject(body) ? body.params : undefined
  const meta = isObject(params) ? params._meta : undefined
  return isObject(meta) ? meta : {}
}

/** Whether a request speaks the stateless protocol: it says its version in itself, which none before does. */
const isModern = (body: unknown, version: string | null): boolean => version === MODERN || metaOf(body)[`${META}protocolVersion`] !== undefined

// ── 2026-07-28 ──────────────────────────────────────────────────────────

/** A header's text, which arrives in base64 when it holds more than plain ASCII. */
function headerText(value: string | null): string | null {
  const encoded = /^=\?base64\?(.*)\?=$/.exec(value ?? '')?.[1]
  if (encoded === undefined) return value
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded), char => char.charCodeAt(0)))
  }
  catch {
    return null
  }
}

/** What is wrong with a stateless request's own fields; `null` for a sound one. Its headers repeat the body for whatever routes on them, so the two must agree. */
function modernProblem(request: Request, body: { method: string, params: Record<string, unknown> }): Extract<Outcome, { code: number }> | null {
  const meta = metaOf(body)
  const version = meta[`${META}protocolVersion`]
  if (typeof version !== 'string' || !isObject(meta[`${META}clientCapabilities`])) {
    return { code: INVALID_PARAMS, message: `Missing _meta["${META}protocolVersion"] or _meta["${META}clientCapabilities"]`, status: 400 }
  }
  if (version !== MODERN) return unsupported(version)
  const repeated: Array<[string, unknown]> = [['MCP-Protocol-Version', version], ['Mcp-Method', body.method], ...(body.method === 'tools/call' ? [['Mcp-Name', body.params.name] as [string, unknown]] : [])]
  const differs = repeated.find(([name, value]) => headerText(request.headers.get(name)) !== value)
  return differs ? { code: HEADER_MISMATCH, message: `Header mismatch: ${differs[0]} is missing or not what the body says`, status: 400 } : null
}

const unsupported = (requested: string) => ({ code: UNSUPPORTED_VERSION, message: 'Unsupported protocol version', status: 400, data: { supported: MCP_VERSIONS, requested } })

/** Answer a request of the stateless protocol. */
async function answerModern(call: Call, request: Request, body: unknown): Promise<Response> {
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') return answer(failed(null, INVALID_REQUEST, 'Invalid Request'), 400)
  const { id, method } = body
  if (id === undefined) return empty(202)
  if (!isId(id)) return answer(failed(null, INVALID_REQUEST, 'Invalid Request'), 400)
  const params = isObject(body.params) ? body.params : {}
  const outcome = modernProblem(request, { method, params })
    ?? (method === 'server/discover'
      ? { result: { supportedVersions: MCP_VERSIONS, ...described(call.endpoint), ttlMs: LIST_TTL_MS, cacheScope: 'public' } }
      : await operate(call, method, params))
  if ('lacks' in outcome) return insufficient(call.endpoint.server, outcome.lacks)
  if ('code' in outcome) return answer(failed(id, outcome.code, outcome.message, outcome.data), outcome.status ?? 200)
  // The tools depend on what the connection may do, so only its own assistant keeps the list.
  const kept = method === 'tools/list' ? { ttlMs: LIST_TTL_MS, cacheScope: 'private' } : {}
  return answer({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...outcome.result, ...kept, _meta: { [`${META}serverInfo`]: serverInfo(call.endpoint) } } })
}

// ── The versions before ─────────────────────────────────────────────────

/** Answer a request of a protocol that opens with `initialize`: one message, or several in the version that allows it. */
async function answerLegacy(call: Call, body: unknown, version: string | null): Promise<Response> {
  if (version !== null && !LEGACY.includes(version)) {
    const { code, message, status, data } = unsupported(version)
    return answer(failed(null, code, message, data), status)
  }
  if (Array.isArray(body)) return answerBatch(call, body, version)
  const reply = await answerMessage(call, body)
  return reply instanceof Response ? reply : reply ? answer(reply) : empty(202)
}

/** Answer several messages in one array: whatever each of them gets, in the order they came. */
async function answerBatch(call: Call, body: unknown[], version: string | null): Promise<Response> {
  const allowed = (version === null || version === BATCHING) && body.length > 0 && body.length <= BATCH_MAX
  if (!allowed) return answer(failed(null, INVALID_REQUEST, 'Invalid Request'), 400)
  const replies: object[] = []
  for (const message of body) {
    const reply = await answerMessage(call, message)
    if (reply instanceof Response) return reply
    if (reply) replies.push(reply)
  }
  return replies.length > 0 ? answer(replies) : empty(202)
}

/** Answer one message; nothing for a notification or an answer to a question this server never asks. */
async function answerMessage(call: Call, message: unknown): Promise<object | Response | undefined> {
  if (!isObject(message) || message.jsonrpc !== '2.0') return failed(null, INVALID_REQUEST, 'Invalid Request')
  const { id, method } = message
  if (typeof method !== 'string' || id === undefined) return undefined
  if (!isId(id)) return failed(null, INVALID_REQUEST, 'Invalid Request')
  const params = isObject(message.params) ? message.params : {}
  const outcome = opening(call, method, params) ?? await operate(call, method, params)
  if ('lacks' in outcome) return insufficient(call.endpoint.server, outcome.lacks)
  return 'code' in outcome ? failed(id, outcome.code, outcome.message, outcome.data) : { jsonrpc: '2.0', id, result: outcome.result }
}

/** The handshake and the check that the server is there, which the stateless protocol dropped. */
function opening({ endpoint }: Call, method: string, { protocolVersion }: Record<string, unknown>): Outcome | undefined {
  if (method === 'ping') return { result: {} }
  if (method !== 'initialize') return undefined
  const version = LEGACY.includes(protocolVersion as string) ? protocolVersion : LEGACY[0]
  return { result: { protocolVersion: version, ...described(endpoint), serverInfo: serverInfo(endpoint) } }
}

// ── What every version offers ───────────────────────────────────────────

const serverInfo = ({ server, title }: AgentEndpoint) => ({ name: new URL(server.issuer).hostname, title, version: '1.0.0' })

const described = ({ instructions }: AgentEndpoint) => ({ capabilities: { tools: { listChanged: false } }, ...(instructions ? { instructions } : {}) })

const mayUse = (caller: AgentCaller, { permission }: AgentTool): boolean => permission === undefined || caller.permissions.includes(permission)

/** The connection lacks a permission: the assistant may ask its person for it (RFC 6750 §3.1). */
const insufficient = (server: AgentServer, permission: string): Response =>
  answer({ error: 'insufficient_scope' }, 403, { 'WWW-Authenticate': challenge(server, { error: 'insufficient_scope', scope: permission }) })

/** The tools: their list, and a call of one. */
async function operate(call: Call, method: string, params: Record<string, unknown>): Promise<Outcome> {
  const { ctx, endpoint, caller } = call
  if (method === 'tools/list') {
    const tools = (await endpoint.tools(ctx)).filter(tool => mayUse(caller, tool))
    return { result: { tools: tools.map(({ permission: _needs, run: _run, ...listed }) => listed) } }
  }
  if (method !== 'tools/call') return { code: UNKNOWN_METHOD, message: `Method not found: ${method}`, status: 404 }
  // Before the tools are read: a call that comes to nothing counts too.
  const wait = await endpoint.spend(ctx, caller)
  if (wait !== null) return { result: toldError(`Too many calls. Try again in ${Math.ceil(wait / 1000)} seconds.`) }
  const tool = typeof params.name === 'string' ? (await endpoint.tools(ctx, params.name)).find(({ name }) => name === params.name) : undefined
  if (!tool) return { code: INVALID_PARAMS, message: `Unknown tool: ${String(params.name)}` }
  if (mayUse(caller, tool)) return { result: await runTool(call, tool, params.arguments) }
  // Asking the person helps only while they may do it themselves.
  return caller.allowable.includes(tool.permission!) ? { lacks: tool.permission! } : { result: toldError('The person you act for may not do this in this workspace, so you can\'t either.') }
}

/** What a tool answers its assistant: the value as data, and as the text older ones read. */
const told = (value: Record<string, unknown>) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value })

/** A tool that did not work says so in its result, where the assistant's model reads it and can try another way. */
const toldError = (message: string) => ({ content: [{ type: 'text', text: message }], isError: true })

/** Run a tool. A refusal is told in words its model can act on; a crash is reported, and says nothing of itself. */
async function runTool({ ctx, caller }: Call, tool: AgentTool, input: unknown): Promise<Record<string, unknown>> {
  try {
    return told(await tool.run(ctx, caller, isObject(input) ? input : {}))
  }
  catch (error) {
    const refusal = refusalOf(error, AGENT_WORDS)
    if (refusal) return toldError(refusalText(refusal))
    const called = tool.name
    logBackend('error', 'agents.tool_failed', `The tool ${called} failed; the assistant that called it was told only that.`, error)
    await reportError(error, { function: `mcp ${called}` })
    return toldError('Something went wrong in the app. It was not your request.')
  }
}
