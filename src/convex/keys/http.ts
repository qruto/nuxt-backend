import { type GenericActionCtx, type GenericDataModel, httpActionGeneric, type HttpRouter, makeFunctionReference } from 'convex/server'
import { readEnv } from '../core/delivery.js'
import { ADMIT_API_KEY_FUNCTION } from '../core/function-names.js'
import { logBackend } from '../core/log.js'
import { reportError } from '../core/monitoring/index.js'
import { sha256Hex } from '../core/tokens.js'
import type { ApiAnswer, ApiCall } from './endpoints.js'
import { openApiDocument } from './openapi.js'
import { isMissingFunction, KEY_WORDS, type Refusal, refusal, refusalOf } from './refusals.js'
import { API_METHODS, type ApiRouteDescription, OPENAPI_PATH } from './routes.js'
import { isSecret } from './secret.js'

// The API over HTTP: `/api/v1/…` on the deployment. It reads who calls from
// the bearer token, hands the request to the app's list (`v1:read`,
// `v1:write`) and writes the answer. A refusal is a problem document
// (RFC 9457) with the package's own `code` and fields.

/** Where every version of the API is served. The auth routes keep `/api/auth/`, the longer prefix. */
const API_PREFIX = '/api/'

/** The longest body a request carries. */
const BODY_MAX_BYTES = 1024 * 1024

/** The longest `Idempotency-Key`. */
const TOKEN_MAX = 255

type Ctx = GenericActionCtx<GenericDataModel>

/** What the API's addresses are mounted with. */
export interface ApiOptions {
  /** The app's name, for the description's title. */
  title?: string
  /** Who reads the description. */
  openapi: 'public' | 'key' | false
}

/** The name HTTP gives a status, which is a problem's title. */
const TITLES: Record<number, string> = { 400: 'Bad Request', 401: 'Unauthorized', 402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict', 413: 'Content Too Large', 422: 'Unprocessable Content', 429: 'Too Many Requests', 500: 'Internal Server Error', 503: 'Service Unavailable' }

const HEADERS = { 'cache-control': 'no-store' }

/** A refusal, as a problem document. The fields come after the standard members, and never in place of one. */
function problem(status: number, code: string, detail: string, fields: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  const standard = { title: TITLES[status], status, detail, code }
  return new Response(JSON.stringify({ ...standard, ...fields, ...standard }), {
    status,
    headers: { ...HEADERS, 'content-type': 'application/problem+json', ...headers },
  })
}

const unauthenticated = (detail: string = KEY_WORDS.unauthenticated): Response => problem(401, 'unauthenticated', detail, {}, { 'www-authenticate': 'Bearer' })

/** A refusal, answered. */
function refused({ code, status, detail, fields }: Refusal): Response {
  if (code === 'unauthenticated') return unauthenticated(detail)
  const { retryAfter } = fields
  if (status !== 429 || typeof retryAfter !== 'number') return problem(status, code, detail, fields)
  return problem(status, code, detail, fields, { 'retry-after': String(Math.max(1, Math.ceil(retryAfter / 1000))) })
}

/** What an error thrown by the API's functions answers. A crash is reported, and says nothing of itself. */
async function failed(error: unknown, version: string): Promise<Response> {
  const found = refusalOf(error) ?? (isMissingFunction(error) ? refusal('not_found') : null)
  if (found) return refused(found)
  logBackend('error', 'api.failed', `A call of the API (${version}) failed; its caller read a 500.`, error)
  await reportError(error, { function: `api ${version}` })
  return problem(500, 'internal', 'Something went wrong on our side. It was not your request.')
}

/** The secret a request carries, or `undefined` for none and for what can't be one. The URL is never read: addresses land in logs. */
function secretOf(request: Request): string | undefined {
  const secret = /^Bearer +(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  return secret && isSecret(secret) ? secret : undefined
}

/** What a request asks for: `HEAD` is a `GET` whose answer Convex sends without its body. */
const methodOf = ({ method }: Request): string => method === 'HEAD' ? 'GET' : method

/** The `Idempotency-Key`, with or without the quotes the draft standard writes it in; `null` for one that can't be one. */
function tokenOf(request: Request): string | null | undefined {
  const value = request.headers.get('idempotency-key')?.trim()
  if (value === undefined) return undefined
  const token = /^"(.*)"$/.exec(value)?.[1] ?? value
  return token.length > 0 && token.length <= TOKEN_MAX ? token : null
}

/** A request's body, unless it is longer than one may be. */
async function bodyOf(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > BODY_MAX_BYTES) return null
  const body = await request.text()
  // A character takes at most three bytes in UTF-8, so only a long text is measured.
  return body.length * 3 > BODY_MAX_BYTES && new TextEncoder().encode(body).length > BODY_MAX_BYTES ? null : body
}

/** Why a key opened nothing. */
const ENDED = { unknown: undefined, revoked: 'This API key was turned off.', expired: 'This API key has expired.' } as const

/** The key a secret opens, a call of it counted; the answer that says why it opened nothing. */
async function admit(ctx: Ctx, secret: string | undefined): Promise<{ id: string } | Response> {
  if (!secret) return unauthenticated()
  const admitted = await ctx.runMutation(makeFunctionReference<'mutation'>(ADMIT_API_KEY_FUNCTION), { hash: await sha256Hex(secret) }) as { id: string } | { refused: keyof typeof ENDED }
  return 'refused' in admitted ? unauthenticated(ENDED[admitted.refused]) : admitted
}

/** The description of one version, which any page may read: a documentation page is often on another site. */
async function describe(ctx: Ctx, request: Request, version: string, { title, openapi }: ApiOptions): Promise<Response> {
  if (openapi === 'key') {
    const admitted = await admit(ctx, secretOf(request))
    if (admitted instanceof Response) return admitted
  }
  const routes = await ctx.runQuery(makeFunctionReference<'query'>(`${version}:describe`), {}) as ApiRouteDescription[]
  const document = openApiDocument(routes, { title: title ? `${title} API` : 'API', version, origin: readEnv('SITE_URL')?.replace(/\/+$/, '') ?? '' })
  return Response.json(document, { headers: { 'cache-control': openapi === 'key' ? 'no-store' : 'public, max-age=300', 'access-control-allow-origin': '*' } })
}

/** Answer one request to `/api/<version>/<path>`. */
async function answer(ctx: Ctx, request: Request, version: string, path: string): Promise<Response> {
  // Before the body is read: nobody without a key makes the backend read one.
  const secret = secretOf(request)
  if (!secret) return unauthenticated()
  const token = tokenOf(request)
  if (token === null) return problem(400, 'invalid_input', `An Idempotency-Key is 1 to ${TOKEN_MAX} characters.`, { field: 'Idempotency-Key' })
  const method = methodOf(request)
  const reads = method === 'GET'
  const body = reads ? undefined : await bodyOf(request)
  if (body === null) return problem(413, 'invalid_input', 'The body is longer than 1 MiB.', { field: 'body', reason: 'oversized' })

  const admitted = await admit(ctx, secret)
  if (admitted instanceof Response) return admitted

  const call: ApiCall = {
    caller: { kind: 'key', id: admitted.id },
    asks: { method, path, query: [...new URL(request.url).searchParams], ...(body ? { body } : {}) },
    ...(token !== undefined && !reads ? { token } : {}),
  }
  const { json, replayed }: ApiAnswer = reads
    ? await ctx.runQuery(makeFunctionReference<'query'>(`${version}:read`), call)
    : await ctx.runMutation(makeFunctionReference<'mutation'>(`${version}:write`), call)
  const headers = { ...HEADERS, ...(replayed ? { 'idempotent-replayed': 'true' } : {}) }
  if (json === 'null') return new Response(null, { status: 204, headers })
  return new Response(json, { status: 200, headers: { ...headers, 'content-type': 'application/json' } })
}

/** Mount the API on the app's router. */
export function mountApi(http: HttpRouter, options: ApiOptions): void {
  const handler = httpActionGeneric(async (ctx, request) => {
    const [, version, path = '/'] = /^\/api\/(v\d{1,4})(\/.*)?$/.exec(new URL(request.url).pathname) ?? []
    if (!version) return refused(refusal('not_found'))
    try {
      if (path === OPENAPI_PATH && methodOf(request) === 'GET' && options.openapi) return await describe(ctx, request, version, options)
      return await answer(ctx, request, version, path)
    }
    catch (error) {
      return failed(error, version)
    }
  })
  for (const method of API_METHODS) http.route({ pathPrefix: API_PREFIX, method, handler })
}
