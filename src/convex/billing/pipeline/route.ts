import { logBackend } from '../../core/log.js'
import { readCappedBody, type WebhookNote } from '../../core/webhook-guard.js'
import type { BillingProvider } from '../providers/provider.js'
import { StaleDelivery } from '../providers/http.js'
import type { VerifiedDelivery } from '../providers/records.js'
import { BillingHttpError } from '../providers/types.js'
import type { ApplicableEvent, ApplyDeliveryArgs, ApplyDeliveryResult, DeliveredEvent, Refetch, UnreadableEvent } from './apply.js'
import { deliveredEvents, readOf } from './deliver.js'

// The one billing webhook route. In order: the signature, from the raw
// body and with no request made (a forged body costs one HMAC); the
// mutation, which answers a duplicate, applies, or asks for reads; the
// reads, from the provider inside the deadline the provider's own timeout
// leaves (past it, 503 and nothing written, so the provider retries); the
// mutation again with them. An event the adapter could not read is
// answered 2xx and logged with its object, and that object is read by id
// in its place where the event names one (rule 18). Only the deadline, a
// key the provider rejects (401, 403) and a read failure a retry may pass
// (`retryable`: a timeout, 408, 429, 5xx) answer 503; a read that failed for
// good (an answer the adapter cannot read, another 4xx, an API the provider
// lacks) is logged the same way as an unreadable event, with its object, and
// answered 2xx.

/** What a product's paid order grants, and which products are free: the catalog, as the mutation takes it. */
export interface DeliveryCatalog {
  free: string[]
  /** `monthUnits`: what one month of a yearly plan is worth, which is all its trial grants. */
  credits: Array<{ productId: string, meterId: string, units: number, monthUnits?: number, source: 'plan' | 'pack', rollover: boolean }>
  /** The products that sell a feature or a plan for good, each with its pack's catalog key: who pays for one owns it. */
  owned: Array<{ productId: string, pack: string }>
}

/** The outcomes the route logs itself: before any signature verified, or a signed delivery outside the provider's time window (`stale`). */
type Refusal = 'missing_secret' | 'oversized' | 'invalid_signature' | 'stale'

/** What the route runs with, bound to the app's deployment by its caller. */
export interface BillingRoute {
  provider: Pick<BillingProvider, 'name' | 'verifyWebhook' | 'getSubscription' | 'getOrder' | 'getRefund'>
  /** The signing secrets that verify (`BILLING_WEBHOOK_SECRET`'s accept-list). None: 503, mounted but not configured. */
  secrets: readonly string[]
  catalog: DeliveryCatalog
  /** The component's `pipeline.applyDelivery`, with the outbox runner's handle. */
  apply: (args: Omit<ApplyDeliveryArgs, 'service'> & { type?: string, catalog: DeliveryCatalog }) => Promise<ApplyDeliveryResult>
  /** The component's `webhooks.record`, for a request refused before its signature verified. */
  refuse: (outcome: Refusal, deliveryId: string, note?: WebhookNote) => Promise<void>
  /** How long the reads may take, from the request's arrival. 8 s by default: Polar gives a delivery 10, Stripe and Dodo more. */
  deadlineMs?: number
  now?: () => number
}

/** Rounds of reads one delivery may ask for: an order read can ask for its subscription, a refund for its order. */
const ROUNDS = 3

const DEADLINE_MS = 8000

/** The answer past the deadline, or when a read failed in a way a retry may pass: nothing was written or claimed. */
const RETRY = (): Response => new Response('Provider read did not finish: retry later', { status: 503, headers: { 'retry-after': '30' } })

class Deadline extends Error {}

/** `work`, or a {@link Deadline} once `until` passed. */
async function within<T>(work: Promise<T>, until: number, now: () => number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Deadline()), Math.max(0, until - now()))
  })
  try {
    return await Promise.race([work, late])
  }
  finally {
    clearTimeout(timer)
  }
}

/** The id a refused request is tallied under: the delivery id its headers claim, unverified. */
const claimedId = (headers: Headers): string => headers.get('webhook-id') ?? headers.get('svix-id') ?? `none:${Date.now()}`

/** Answer one billing delivery. */
export async function handleBillingDelivery(request: Request, route: BillingRoute): Promise<Response> {
  const now = route.now ?? Date.now
  const receivedAt = now()
  const delivery = await verified(request, route, receivedAt)
  if (delivery instanceof Response) return delivery
  const type = [...new Set(delivery.events.map(event => event.type))].join(',')
  const loop: ReadLoop = {
    provider: route.provider,
    apply: args => route.apply({ ...args, type, catalog: route.catalog }),
    now,
    until: receivedAt + (route.deadlineMs ?? DEADLINE_MS),
  }
  const result = await readAndApply(loop, delivery, receivedAt)
  return result === 'retry' ? RETRY() : answerOf(result)
}

/** The delivery, verified; or the answer to a request refused before it could run, tallied. */
async function verified(request: Request, route: BillingRoute, receivedAt: number): Promise<VerifiedDelivery | Response> {
  if (route.secrets.length === 0) {
    await route.refuse('missing_secret', claimedId(request.headers))
    return new Response('Billing webhook secret is not set', { status: 503 })
  }
  const body = await readCappedBody(request)
  if (body === null) {
    await route.refuse('oversized', claimedId(request.headers))
    return new Response('Payload too large', { status: 413 })
  }
  try {
    const delivery = await route.provider.verifyWebhook(body, request.headers, route.secrets, receivedAt)
    if (delivery) return delivery
  }
  catch (error) {
    if (!(error instanceof StaleDelivery)) throw error
    // A code, not the error's message: the log is read in a browser (S9).
    await route.refuse('stale', error.deliveryId, 'outside_window')
    return new Response('Delivery outside the time window', { status: 403 })
  }
  await route.refuse('invalid_signature', claimedId(request.headers))
  return new Response('Invalid signature', { status: 403 })
}

/** What a delivery the mutation finished with is answered. A refused or unreadable one is logged unclaimed: 2xx all the same, as the provider can do nothing about it. */
function answerOf(result: ApplyDeliveryResult): Response {
  if (result.duplicate) return new Response('Already processed', { status: 200 })
  return result.claimed ? new Response('OK', { status: 200 }) : new Response('Accepted, logged unclaimed', { status: 202 })
}

/** What the read loop runs with: the mutation, the provider's reads, the clock and the deadline. */
export interface ReadLoop {
  provider: Pick<BillingProvider, 'name' | 'getSubscription' | 'getOrder' | 'getRefund'>
  apply: (args: Omit<ApplyDeliveryArgs, 'service'>) => Promise<ApplyDeliveryResult>
  now: () => number
  /** When the reads must have finished; none, no deadline. */
  until?: number
  /** Each read as it starts: the object, and the time its state is versioned by when it carries none of its own (rule 4). */
  onRead?: (asked: Refetch, startedAt: number) => void
}

/** Whether the provider rejected the key: revoked, expired, or without the right to read. It says nothing of the object, which reads once the key is mended. */
const keyRejected = (error: unknown): boolean => error instanceof BillingHttpError && (error.statusCode === 401 || error.statusCode === 403)

/** Whether a read failure may pass on a retry: a timeout, 408, 429, 5xx, or a rejected key. Anything else failed for good. */
const retryable = (error: unknown): boolean => error instanceof BillingHttpError && (error.retryable || keyRejected(error))

/**
 * The HTTP action's part of a delivery: call the mutation, read from the
 * provider what it asks for, and call it again with the reads, until it
 * wrote. `retry` when the deadline passed, a read failed in a way a retry
 * may pass, or the reads asked for more rounds than {@link ROUNDS}: nothing
 * was written or claimed. A read that failed for good joins the delivery's
 * unreadable events with its object (`kind`), which the mutation asks for
 * no more.
 */
export async function readAndApply(loop: ReadLoop, delivery: VerifiedDelivery, receivedAt: number): Promise<ApplyDeliveryResult | 'retry'> {
  const sorted = deliveredEvents(delivery)
  const unreadable: UnreadableEvent[] = [...sorted.unreadable]
  // What an unreadable event names is read by id, as a refetch of its own.
  const events: DeliveredEvent[] = [...sorted.events, ...sorted.unreadableReads.map(asked => ({ type: 'refetch' as const, provider: delivery.provider, ...asked }))]
  const reads: ApplicableEvent[] = []
  for (let round = 0; round <= ROUNDS; round++) {
    const result = await loop.apply({ provider: delivery.provider, deliveryId: delivery.deliveryId, receivedAt, events, reads, unreadable })
    if (result.refetch.length === 0) return result
    if (round === ROUNDS) break
    const work = Promise.all(result.refetch.map(asked => readOne(loop, asked, sorted.historic)))
    try {
      for (const answer of await (loop.until === undefined ? work : within(work, loop.until, loop.now))) {
        if ('lost' in answer) lose(unreadable, answer.lost)
        else reads.push(answer)
      }
    }
    catch {
      break
    }
  }
  return 'retry'
}

/** Note a read that failed for good: on the unreadable event that named its object, or as one of its own. */
function lose(unreadable: UnreadableEvent[], lost: Refetch): void {
  const named = unreadable.find(event => event.objectId === lost.id && event.kind === undefined)
  if (named) named.kind = lost.kind
  else unreadable.push({ providerType: `${lost.kind} read`, objectId: lost.id, kind: lost.kind })
}

/** One read, versioned by when it started where the object carries no time; `lost` when it failed for good. A failure a retry may pass throws. */
async function readOne(loop: ReadLoop, asked: Refetch, historic: readonly string[]): Promise<ApplicableEvent | { lost: Refetch }> {
  const startedAt = loop.now()
  loop.onRead?.(asked, startedAt)
  try {
    return await readOf(loop.provider, asked, { startedAt, history: asked.kind === 'order' && historic.includes(asked.id) })
  }
  catch (error) {
    if (keyRejected(error)) logBackend('error', 'billing.key_rejected', 'The billing provider rejected BILLING_ACCESS_TOKEN, so what a delivery is about could not be read. Nothing of the delivery was applied; it applies when it comes again, once the key works.', error)
    if (retryable(error)) throw error
    return { lost: asked }
  }
}
