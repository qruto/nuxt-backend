import { markRateLimited } from '../rate-limit.js'
import type { BillingProviderOptions, CheckoutInput, ProviderProduct } from './provider.js'
import { type BillingProviderName, ProviderAnswerError, BillingHttpError } from './types.js'

// The one HTTP path every commerce adapter calls its provider through, and
// the signature primitives their webhooks need, on Web Crypto alone.

/** One request to a provider's API. */
export interface ProviderRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  /** A JSON body, or a form (Stripe) as `URLSearchParams`. */
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
  headers?: Record<string, string>
  /** Read the answer as bytes instead of JSON (an invoice PDF): only of the `types` named, and no more than `maxBytes`. */
  binary?: { types: readonly string[], maxBytes: number }
}

/** The most bytes an invoice the package reads may have: 5 MB. */
export const INVOICE_MAX_BYTES = 5 * 1024 * 1024

/** How a client waits, who hears why a request failed, and how a provider with error bodies of its own names a refusal (`codeOf`: else {@link errorCodeOf}). */
type ClientOptions = Pick<BillingProviderOptions, 'timeoutMs' | 'onRefusal'> & { codeOf?: (body: unknown) => string | undefined }

/** A JSON client bound to one provider's base URL and credentials. */
export type ProviderCall = <T = unknown>(operation: string, request: ProviderRequest) => Promise<T>

/** The provider's own error code, when its error body carries one, for the log; never its message. */
function errorCodeOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined
  const record = body as Record<string, unknown>
  const nested = typeof record.error === 'object' && record.error !== null ? record.error as Record<string, unknown> : record
  // Polar names the refusal in `error` itself, its `detail` the message.
  const code = nested.code ?? nested.type ?? record.code ?? record.error
  return typeof code === 'string' && code.length <= 80 ? code : undefined
}

/** The request's URL: `path` under `baseUrl`, with the query's defined values. */
function requestUrl(baseUrl: string, request: ProviderRequest): URL {
  const url = new URL(request.path.replace(/^\//, ''), baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`)
  for (const [key, value] of Object.entries(request.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url
}

/** The request's body and its content type: a form as Stripe takes it, anything else as JSON. */
function encodedBody(body: unknown): { body?: string, headers: Record<string, string> } {
  if (body === undefined) return { headers: {} }
  if (body instanceof URLSearchParams) return { body: body.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' } }
  return { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }
}

/**
 * The refusal a failed answer becomes: its status, and the provider's error
 * code when the body names one. A `429` carries the wait its `Retry-After`
 * asks for, server side only, for the code that paces many requests. The
 * body itself goes to `onRefusal` alone, never on the error.
 */
async function refusalOf(provider: BillingProviderName, operation: string, response: Response, { onRefusal, codeOf = errorCodeOf }: ClientOptions): Promise<BillingHttpError> {
  const body = await response.text().catch(() => '')
  let code: string | undefined
  try {
    code = codeOf(JSON.parse(body))
  }
  catch {
    // No JSON body: the status says enough.
  }
  const error = markRateLimited(new BillingHttpError(provider, operation, response.status, code), { statusCode: response.status, headers: response.headers })
  onRefusal?.(error, body)
  return error
}

/**
 * A binary answer's bytes, refused as unreadable when it says it is another
 * type, or is larger than the request bounds, by its length or by what
 * came: a file the package keeps never outgrows the bound.
 */
async function bytesOf(provider: BillingProviderName, operation: string, response: Response, { types, maxBytes }: NonNullable<ProviderRequest['binary']>): Promise<ArrayBuffer> {
  const given = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
  const length = Number(response.headers.get('content-length') ?? 0)
  if ((given && !types.includes(given)) || length > maxBytes) {
    await response.body?.cancel()
    throw new ProviderAnswerError(provider, operation, response.status)
  }
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength > maxBytes) throw new ProviderAnswerError(provider, operation, response.status)
  return bytes
}

/** A successful answer's body: bytes, nothing, or JSON. A body that is not JSON is an answer the adapter cannot read, and none of it is quoted. */
async function answerOf<T>(provider: BillingProviderName, operation: string, response: Response, binary: ProviderRequest['binary']): Promise<T> {
  if (binary) return await bytesOf(provider, operation, response, binary) as T
  const text = response.status === 204 ? '' : await response.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  }
  catch {
    throw new ProviderAnswerError(provider, operation, response.status)
  }
}

/**
 * The refusal a request with no answer becomes: status 0. Why goes to
 * `onRefusal` alone, as a refusal's body does: what `fetch` throws can name
 * the URL, and a customer search has an email in it.
 */
function unanswered(provider: BillingProviderName, operation: string, why: string, onRefusal: BillingProviderOptions['onRefusal']): BillingHttpError {
  const error = new BillingHttpError(provider, operation, 0)
  onRefusal?.(error, why)
  return error
}

/**
 * One exchange under a deadline: the request, and the reading of its
 * answer's body, which can stall after the headers arrived. No whole
 * answer in time (the connection failed, or `timeoutMs` passed and the
 * request was aborted) is a `BillingHttpError` with status 0, which is
 * retryable. Without a deadline the exchange runs as it always did, and a
 * failed connection throws what `fetch` throws.
 */
async function within<T>(provider: BillingProviderName, operation: string, { timeoutMs, onRefusal }: ClientOptions, exchange: (signal?: AbortSignal) => Promise<T>): Promise<T> {
  if (timeoutMs === undefined) return exchange()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(unanswered(provider, operation, `no answer in ${timeoutMs} ms`, onRefusal))
    }, timeoutMs)
  })
  try {
    return await Promise.race([exchange(controller.signal), deadline])
  }
  catch (error) {
    // The provider's own refusal, or an answer that cannot be read, as it is; anything else is no answer.
    if (error instanceof BillingHttpError) throw error
    throw unanswered(provider, operation, error instanceof Error ? error.message : 'no answer', onRefusal)
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * A client for `baseUrl`, sending `headers` (the credentials) with every
 * request. With `timeoutMs`, each request is aborted after that long.
 */
export function providerClient(
  provider: BillingProviderName,
  baseUrl: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch = globalThis.fetch,
  options: ClientOptions = {},
): ProviderCall {
  return async <T>(operation: string, request: ProviderRequest): Promise<T> => {
    const encoded = encodedBody(request.body)
    return within(provider, operation, options, async (signal) => {
      const response = await fetchImpl(requestUrl(baseUrl, request), {
        method: request.method,
        headers: { ...headers, ...encoded.headers, ...request.headers },
        body: encoded.body,
        ...(signal ? { signal } : {}),
      })
      if (!response.ok) throw await refusalOf(provider, operation, response, options)
      return answerOf<T>(provider, operation, response, request.binary)
    })
  }
}

/**
 * One segment of a request's path, from an id: percent-encoded, and never
 * empty, `.` or `..`, which a URL would resolve into another path.
 */
export function pathSegment(value: string): string {
  if (value === '' || value === '.' || value === '..') throw new TypeError('[nuxt-backend] A provider id cannot be empty, "." or "..".')
  return encodeURIComponent(value)
}

/**
 * A URL a provider answered with (a checkout page, a portal session, an
 * invoice), checked before it leaves the adapter for a browser: it must
 * parse, be `https:`, and carry no credentials. Anything else is an answer
 * the adapter cannot use, and the URL is not quoted.
 */
export function providerUrl(provider: BillingProviderName, operation: string, value: unknown): string {
  let url: URL | null = null
  try {
    url = typeof value === 'string' ? new URL(value) : null
  }
  catch {
    // Not a URL: refused below, like one of another kind.
  }
  if (!url || url.protocol !== 'https:' || url.username !== '' || url.password !== '') throw new ProviderAnswerError(provider, operation)
  return url.href
}

/** An id as an error may name it: a provider's own id, short and plain, or nothing. */
export function loggableId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\w-]{1,80}$/.test(value) ? value : undefined
}

/**
 * A nested object as Stripe's form encoding writes it:
 * `{ line_items: [{ price: 'p' }] }` → `line_items[0][price]=p`. Undefined
 * values are left out.
 */
export function stripeForm(value: Record<string, unknown>): URLSearchParams {
  const form = new URLSearchParams()
  const walk = (prefix: string, node: unknown): void => {
    if (node === undefined || node === null) return
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(`${prefix}[${index}]`, item))
      return
    }
    if (typeof node === 'object') {
      for (const [key, child] of Object.entries(node as Record<string, unknown>)) walk(prefix ? `${prefix}[${key}]` : key, child)
      return
    }
    form.append(prefix, String(node as string | number | boolean | bigint))
  }
  walk('', value)
  return form
}

const encoder = new TextEncoder()

/** HMAC-SHA256 of `message` under `key`, as bytes. */
async function hmacSha256(key: string | Uint8Array, message: string): Promise<Uint8Array> {
  const keyBytes = typeof key === 'string' ? encoder.encode(key) : key
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message)))
}

/** HMAC-SHA256 of `message` under `key`, as lowercase hex. */
export async function hmacSha256Hex(key: string | Uint8Array, message: string): Promise<string> {
  return Array.from(await hmacSha256(key, message), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** HMAC-SHA256 of `message` under `key`, as base64: how Standard Webhooks writes a signature. */
export async function hmacSha256Base64(key: string | Uint8Array, message: string): Promise<string> {
  return btoa(String.fromCharCode(...await hmacSha256(key, message)))
}

/** SHA-256 of `message`, as lowercase hex. */
export async function sha256Hex(message: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(message)))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Whether two strings are equal, in time that depends on their length alone. */
export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index++) difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return difference === 0
}

/** A metadata object reduced to its string values, as every provider's metadata is read. */
export function stringMetadata(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null) return {}
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string') out[key] = item
    else if (typeof item === 'number' || typeof item === 'boolean') out[key] = String(item)
  }
  return out
}

/** The metadata key every adapter stores the billing entity id under. */
export const ENTITY_METADATA_KEY = 'entity_id'

/** How long a checkout that starts a trial can be paid, where the adapter sets its end (Stripe, Dodo), as Polar's own hour. The owner's trial is held for longer (customers.ts `TRIAL_HOLD_MS`). */
export const TRIAL_CHECKOUT_MS = 60 * 60 * 1000

/** The metadata key a checkout carries its `billingCheckouts` key under. */
const CHECKOUT_METADATA_KEY = 'checkout_key'

/**
 * Whose a checkout is, for its metadata: the entity and the checkout's key,
 * which tells one the app opened from a sale outside it, and, where the
 * provider knows a customer by the address, from a claim the buyer wrote.
 * Written after the caller's keys, so none of them can replace it;
 * {@link claimOf} reads it back.
 */
export function claimFor({ entity, idempotencyKey }: Pick<CheckoutInput, 'entity' | 'idempotencyKey'>): Record<string, string> {
  return { [ENTITY_METADATA_KEY]: entity.id, [CHECKOUT_METADATA_KEY]: idempotencyKey }
}

/** What an object's metadata says of whose it is: the entity it names, and the key of the app's checkout it was paid through, where it carries one. */
export function claimOf(metadata: unknown): { entityId: string | null, checkoutKey?: string } {
  return { entityId: str(stringMetadata(metadata)[ENTITY_METADATA_KEY]), ...checkoutKeyOf(metadata) }
}

/** The key of the app's checkout an object was paid through, where its metadata carries one. */
export function checkoutKeyOf(metadata: unknown): { checkoutKey?: string } {
  const { [CHECKOUT_METADATA_KEY]: checkoutKey } = stringMetadata(metadata)
  return checkoutKey ? { checkoutKey } : {}
}

/** A field read as a string, or `null`. */
export function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** A field read as an object's `id` or as the id string itself (an expandable reference). */
export function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value || null
  if (typeof value === 'object' && value !== null) return str((value as { id?: unknown }).id)
  return null
}

/** A field read as a list of strings; anything else in it is left out. */
export function strs(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** Whether a listed endpoint's URL is `url`, a trailing slash aside. */
export function sameUrl(listed: unknown, url: string): boolean {
  return typeof listed === 'string' && listed.replace(/\/+$/, '') === url.replace(/\/+$/, '')
}

/** Whether a customer's address is this one, letter case aside. */
export function sameAddress(held: unknown, address: string | null): boolean {
  return typeof held === 'string' && held.toLowerCase() === address?.toLowerCase()
}

/** A field read as a finite number, or `null`. */
export function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Why the customer cancelled, for a subscription read; nothing when the provider names no reason. */
export const cancelReasonOf = (value: unknown): { cancellationReason?: string } => (typeof value === 'string' && value ? { cancellationReason: value } : {})

/** A subscription's `startedAt`: the first of these times the provider names, left out when it names none. */
export function startOf(...times: Array<number | null>): { startedAt?: number } {
  const startedAt = times.find(time => time !== null)
  return typeof startedAt === 'number' ? { startedAt } : {}
}

/** An ISO date or Unix seconds read as Unix milliseconds, or `null`. */
export function millis(value: unknown, unit: 'seconds' | 'iso' = 'iso'): number | null {
  if (unit === 'seconds') return typeof value === 'number' ? value * 1000 : null
  if (typeof value !== 'string') return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}

/** The providers' words for a subscription whose first payment never went through: it waits for one (Polar's and Stripe's `incomplete`, Dodo's `pending`), or was given up. */
const NEVER_STARTED: ReadonlySet<unknown> = new Set(['incomplete', 'incomplete_expired', 'pending', 'failed'])

/** How often a price is billed, from its unit and how many of them: `interval` for each month or year, `otherPeriod` for the rest, such as every 3 months. */
export function billedEvery(unit: string | null, count: number | null): Pick<ProviderProduct, 'interval' | 'otherPeriod'> {
  const every = unit?.toLowerCase()
  if (!every) return { interval: null }
  if (count !== null && count !== 1) return { interval: null, otherPeriod: `every ${count} ${every}s` }
  return every === 'month' || every === 'year' ? { interval: every } : { interval: null, otherPeriod: `every ${every}` }
}

/**
 * The trial's end a subscription is read with: `null` for one that never
 * started, whatever end the provider names. A trial counts as its owner's
 * one trial when it ran, so a declined card leaves it. The one place that
 * says so: the rows keep this end, and `trialAllowed` counts any that has one.
 */
export function trialEndOf(status: unknown, trialEnd: number | null): number | null {
  return NEVER_STARTED.has(status) ? null : trialEnd
}

/**
 * A delivery whose signature verified and whose own time is outside the
 * provider's window (Creem's `created_at`, as nothing else of its delivery
 * is signed with a time). The route logs it as `stale`, under its signed
 * id, instead of tallying it as a bad signature.
 */
export class StaleDelivery extends Error {
  override readonly name = 'StaleDelivery'
  readonly deliveryId: string
  constructor(deliveryId: string, sentAt: number, now: number) {
    super(`signed ${Math.round((now - sentAt) / 1000)} s before it was received, outside the window`)
    this.deliveryId = deliveryId
  }
}
