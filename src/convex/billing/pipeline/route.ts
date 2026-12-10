import { WEBHOOK_BODY_LIMIT } from '../../core/webhook-guard.js'
import type { BillingProvider } from '../providers/provider.js'
import type { BillingDelivery } from '../providers/records.js'
import { ProviderUnsupportedError } from '../providers/types.js'
import type { ApplicableEvent, ApplyDeliveryArgs, ApplyDeliveryResult, DeliveredEvent, Refetch, UnreadableEvent } from './apply.js'
import { deliveredEvents, readOf } from './deliver.js'

// The one billing webhook route. In order: the signature, from the raw
// body and with no request made (a forged body costs one HMAC); the
// mutation, which answers a duplicate, applies, or asks for reads; the
// reads, from the provider inside the deadline the provider's own timeout
// leaves (past it, 503 and nothing written, so the provider retries); the
// mutation again with them. An event the adapter could not read is
// answered 2xx and logged with its object, and that object is read by id
// in its place where the event names one (rule 18).

/** What a product's paid order grants, and which products are free: the catalog, as the mutation takes it. */
export interface DeliveryCatalog {
  free: string[]
  credits: Array<{ productId: string, meterId: string, units: number, source: 'plan' | 'pack', rollover: boolean }>
}

/** The outcomes the route logs itself: before any signature verified. */
type Refusal = 'missing_secret' | 'oversized' | 'invalid_signature'

/** What the route runs with, bound to the app's deployment by its caller. */
export interface BillingRoute {
  provider: Pick<BillingProvider, 'name' | 'verifyWebhook' | 'getSubscription' | 'getOrder' | 'getRefund'>
  /** The signing secrets that verify (`BILLING_WEBHOOK_SECRET`'s accept-list). None: 503, mounted but not configured. */
  secrets: readonly string[]
  catalog: DeliveryCatalog
  /** The component's `pipeline.applyDelivery`, with the outbox runner's handle. */
  apply: (args: Omit<ApplyDeliveryArgs, 'service'> & { type?: string, catalog: DeliveryCatalog }) => Promise<ApplyDeliveryResult>
  /** The component's `webhooks.record`, for a request refused before its signature verified. */
  refuse: (outcome: Refusal, deliveryId: string, note?: string) => Promise<void>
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

/** The raw body, or `null` past {@link WEBHOOK_BODY_LIMIT}: on its declared length before it is read, else on the bytes read. */
async function bodyOf(request: Request): Promise<string | null> {
  if (Number(request.headers.get('content-length') ?? 0) > WEBHOOK_BODY_LIMIT) return null
  const body = await request.text()
  return new TextEncoder().encode(body).byteLength > WEBHOOK_BODY_LIMIT ? null : body
}

/** The id a refused request is tallied under: the delivery id its headers claim, unverified. */
const claimedId = (headers: Headers): string => headers.get('webhook-id') ?? headers.get('svix-id') ?? `none:${Date.now()}`

/** Answer one billing delivery. */
export async function handleBillingDelivery(request: Request, route: BillingRoute): Promise<Response> {
  const now = route.now ?? Date.now
  const receivedAt = now()
  const delivery = await verified(request, route, receivedAt)
  return delivery instanceof Response ? delivery : applied(route, delivery, receivedAt, now)
}

/** The delivery, verified; or the answer to a request refused before any signature verified, tallied. */
async function verified(request: Request, route: BillingRoute, receivedAt: number): Promise<BillingDelivery | Response> {
  if (route.secrets.length === 0) {
    await route.refuse('missing_secret', claimedId(request.headers))
    return new Response('Billing webhook secret is not set', { status: 503 })
  }
  const body = await bodyOf(request)
  if (body === null) {
    await route.refuse('oversized', claimedId(request.headers))
    return new Response('Payload too large', { status: 413 })
  }
  const delivery = await route.provider.verifyWebhook(body, request.headers, route.secrets, receivedAt)
  if (delivery) return delivery
  await route.refuse('invalid_signature', claimedId(request.headers))
  return new Response('Invalid signature', { status: 403 })
}

/** Run a verified delivery through the mutation, reading what it asks for between the calls. */
async function applied(route: BillingRoute, delivery: BillingDelivery, receivedAt: number, now: () => number): Promise<Response> {
  const sorted = deliveredEvents(delivery)
  const reads = new Reads(route.provider, sorted.historic, receivedAt)
  const unreadable: UnreadableEvent[] = [...sorted.unreadable]
  // What an unreadable event names is read by id, as a refetch of its own.
  let events: DeliveredEvent[] = [...sorted.events, ...sorted.unreadableReads.map(asked => ({ type: 'refetch' as const, provider: delivery.provider, ...asked }))]
  const until = receivedAt + (route.deadlineMs ?? DEADLINE_MS)
  const type = [...new Set(delivery.events.map(event => event.type))].join(',')
  for (let round = 0; round <= ROUNDS; round++) {
    const result = await route.apply({ provider: delivery.provider, deliveryId: delivery.deliveryId, receivedAt, type, events, reads: reads.done, unreadable, catalog: route.catalog })
    if (result.refetch.length === 0) return answerOf(result)
    if (round === ROUNDS) break
    try {
      // A read the adapter cannot make: the event stays unread and is logged with its object.
      for (const asked of await within(reads.fetch(result.refetch), until, now)) {
        unreadable.push({ providerType: `${asked.kind} read`, objectId: asked.id })
        events = events.filter(event => !(event.type === 'refetch' && event.kind === asked.kind && event.id === asked.id))
      }
    }
    catch {
      break
    }
  }
  return RETRY()
}

/** What a delivery the mutation finished with is answered. A refused or unreadable one is logged unclaimed: 2xx all the same, as the provider can do nothing about it. */
function answerOf(result: ApplyDeliveryResult): Response {
  if (result.duplicate) return new Response('Already processed', { status: 200 })
  return result.claimed ? new Response('OK', { status: 200 }) : new Response('Accepted, logged unclaimed', { status: 202 })
}

/** The reads one delivery asked for, collected across its rounds. */
class Reads {
  readonly done: ApplicableEvent[] = []
  private readonly provider: BillingRoute['provider']
  private readonly historic: readonly string[]
  private readonly startedAt: number

  constructor(provider: BillingRoute['provider'], historic: readonly string[], startedAt: number) {
    this.provider = provider
    this.historic = historic
    this.startedAt = startedAt
  }

  /** Read each object asked for; answers the ones the adapter cannot read at all (`ProviderUnsupportedError`). Any other failure throws: a retry may pass. */
  async fetch(asked: Refetch[]): Promise<Refetch[]> {
    const lost: Refetch[] = []
    await Promise.all(asked.map(async (wanted) => {
      try {
        this.done.push(await readOf(this.provider, wanted, { startedAt: this.startedAt, history: this.historic.includes(wanted.id) }))
      }
      catch (error) {
        if (!(error instanceof ProviderUnsupportedError)) throw error
        lost.push(wanted)
      }
    }))
    return lost
  }
}
