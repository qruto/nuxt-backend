import { Webhook } from 'standardwebhooks'
import { isLoopbackUrl } from '../core/loopback.js'
import { publicUrlProblem, resolveProblem } from '../core/public-url.js'
import { retryAfterOf, WEBHOOK_TIMEOUT_MS, type WebhookResult } from './rules.js'

// One request to a customer's address: signed, checked, timed. Every rule of
// `core/public-url.ts` is applied here, right before the request goes, whatever was
// checked when the address was saved.

/** One try to make. */
export interface WebhookRequest {
  url: string
  /** The event's id, the same on every try and for every address. */
  id: string
  /** The exact text that is signed and sent. */
  body: string
  /** The secrets to sign with: the current one, then a replaced one while it still counts. */
  secrets: readonly string[]
}

/** How a try ended. */
export interface WebhookAnswer {
  result: WebhookResult
  at: number
  duration: number
  status?: number
  /** How long the receiver asked to wait, in milliseconds. */
  retryAfterMs?: number
}

/**
 * The headers of one try, by the Standard Webhooks specification: the id,
 * the time of this try, and one signature for each secret, so a receiver
 * that still holds a replaced secret verifies too. A body is signed afresh
 * on every try, as a receiver refuses a signature over five minutes old.
 */
export function signedHeaders({ id, body, secrets }: Pick<WebhookRequest, 'id' | 'body' | 'secrets'>, now: number): Record<string, string> {
  const at = new Date(now)
  return {
    'content-type': 'application/json',
    'user-agent': 'Webhooks/1.0',
    'webhook-id': id,
    'webhook-timestamp': String(Math.floor(now / 1000)),
    'webhook-signature': secrets.map(secret => new Webhook(secret).sign(id, at, body)).join(' '),
  }
}

/** How an HTTP status reads. A redirect is a failure: following it would skip the address check. */
function resultOf(status: number): WebhookResult {
  if (status >= 200 && status < 300) return 'ok'
  // A runtime that hides a redirect it did not follow answers status 0.
  if (status === 0 || (status >= 300 && status < 400)) return 'redirect'
  return status === 410 ? 'gone' : 'status'
}

/** Whether a fetch ended because its time was up. */
function timedOut(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}

/** Why nothing may be sent to an address now, as a try's result, or `null`. */
export async function addressRefusal(url: string, options: { local: boolean, fetch?: typeof fetch }): Promise<WebhookResult | null> {
  if (publicUrlProblem(url, options)) return 'refused_address'
  if (isLoopbackUrl(url)) return null
  const problem = await resolveProblem(new URL(url).hostname, options.fetch)
  if (!problem) return null
  return problem === 'private_address' ? 'refused_address' : 'unresolved'
}

/**
 * Post one signed event. Never throws: what went wrong is the result. The
 * caller has asked {@link addressRefusal} for the address just before. The
 * answer's body is dropped unread, so the log can only ever say how an
 * address answered, never what.
 */
export async function postWebhook(request: WebhookRequest, fetcher: typeof fetch = fetch): Promise<WebhookAnswer> {
  const at = Date.now()
  try {
    const response = await fetcher(request.url, {
      method: 'POST',
      redirect: 'manual',
      headers: signedHeaders(request, at),
      body: request.body,
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    })
    const now = Date.now()
    await response.body?.cancel().catch(() => {})
    const retryAfterMs = retryAfterOf(response.headers.get('retry-after'), now)
    return { result: resultOf(response.status), at, duration: now - at, ...(response.status ? { status: response.status } : {}), ...(retryAfterMs ? { retryAfterMs } : {}) }
  }
  catch (error) {
    return { result: timedOut(error) ? 'timeout' : 'unreachable', at, duration: Date.now() - at }
  }
}
