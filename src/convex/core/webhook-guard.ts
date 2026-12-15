import type { FunctionReference } from 'convex/server'
import { logBackend } from './log.js'
import type { WebhookNote } from './webhook-notes.js'
import { reportError } from './monitoring/index.js'

/**
 * The fail-closed edge of the email webhook route (`/email/events`):
 * {@link handleWebhookDelivery} owns the secret check, the body size cap,
 * reading the body, the outcome log and the `webhook.rejected`
 * deployment-log line; the route supplies its signature check and claim
 * ({@link GuardedWebhook.verify}) and its handlers ({@link GuardedWebhook.run}).
 * `/billing/events` keeps the same policy on its own route
 * (`billing/pipeline/route.ts`), where the claim and the handlers are one
 * mutation, and shares {@link readCappedBody} and {@link WEBHOOK_BODY_LIMIT}.
 * Uniform policy (documented in the Webhooks guide):
 *
 * | condition                        | status | outcome            |
 * | -------------------------------- | ------ | ------------------ |
 * | secret env missing/empty         | 503    | `missing_secret`   |
 * | body over the cap                | 413    | `oversized`        |
 * | invalid/stale signature          | 403    | `invalid_signature`|
 * | redelivery of a settled claim    | 200    | `duplicate`        |
 * | redelivery while it runs         | 409    | `duplicate`        |
 * | authentic, type unknown          | 202    | `unknown_type`     |
 * | handler threw                    | 500    | `handler_error`    |
 * | success                          | 200    | `ok`               |
 *
 * Nothing of a body is read before its signature verifies (S6), and a
 * delivery is claimed by the id its signature covers, in one transaction,
 * before any of it runs (S7): a forged request naming a processed id is a
 * `403` like any other. One rule after that: throw ⇒ 5xx ⇒ the claim is
 * given up and the provider retries (built-ins are idempotent), and the
 * failure goes to the monitoring service (`MONITORING_DSN`); nothing is ever
 * silently swallowed. Deliberately NO rate limiting here — signature
 * verification is the gate, and a limiter would drop the legitimate retry
 * bursts that follow an incident.
 *
 * Every outcome is recorded, but only a delivery whose signature verified
 * gets a log row of its own: the component counts the requests answered
 * before verification (`missing_secret`, `oversized`, `invalid_signature`)
 * and the duplicates per service and outcome, so junk requests can neither
 * grow the log nor evict the claims. A row's note is one of
 * {@link WebhookNote}, never an error's message (S9). The log is
 * deployment-wide, so its reader (`listAdminWebhooks`) is admin-only.
 */

/**
 * How a webhook route answered a request, as its row of the delivery log
 * says: `ok` handled, `duplicate` a redelivery of one handled already (or
 * still running), `unknown_type` verified but of a type the route does not
 * parse, `handler_error` a handler threw (the provider retries), and
 * `invalid_signature`, `oversized` and `missing_secret` refused before
 * any signature verified. A billing delivery is also `unreadable` (an
 * event the adapter could not read, logged with its object) or `refused`
 * (its entity is not its customer's, S15): logged, never a claim; or
 * `stale`, signed but outside the provider's time window, tallied. An
 * email delivery the route could not verify at all, its check having failed
 * to run, is `unverified`: tallied, as nothing about it is known.
 */
export type WebhookOutcome
  = 'ok' | 'invalid_signature' | 'unknown_type' | 'handler_error' | 'duplicate' | 'oversized' | 'missing_secret' | 'unreadable' | 'refused' | 'stale' | 'unverified'

export type { WebhookNote } from './webhook-notes.js'

/** A row of the delivery log, as served to feeds. */
export interface WebhookDelivery {
  service: string
  deliveryId: string
  type?: string
  outcome: WebhookOutcome
  /** Why it did not run whole: a code such as `handler_threw`, or free text on a row written before 0.7. */
  note?: string
  /** The objects an `unreadable` billing delivery named, as `<type> <id>`, comma-separated. */
  objects?: string
  receivedAt: number
  /**
   * Set on a tally of requests answered before their signature verified:
   * how many it stands for (the latest one's id, type, note and time are the
   * row's own). It counts afresh after a day without one.
   */
  count?: number
  /** When an administrator last had the provider send it again (`replayWebhook`). */
  replayedAt?: number
}

/** `components.backend.webhooks` — the delivery log functions. */
export interface WebhookLogRefs {
  record: FunctionReference<'mutation', 'internal', {
    service: string
    deliveryId: string
    type?: string
    outcome: WebhookOutcome
    note?: WebhookNote
  }, null>
  settle: FunctionReference<'mutation', 'internal', {
    service: string
    deliveryId: string
    /** The lease the claim answered: a claim taken over since is not this request's to settle. */
    lease: number
    outcome: 'ok' | 'unknown_type' | 'handler_error'
    type?: string
    note?: WebhookNote
  }, null>
  listRecent: FunctionReference<'query', 'internal', { limit?: number }, WebhookDelivery[]>
}

/** Payloads are KB-scale; bound memory before any verification runs. In bytes, as delivered. */
export const WEBHOOK_BODY_LIMIT = 1024 * 1024

/**
 * Both webhook secret env vars accept a comma-separated accept-list
 * (`"whsec_new,whsec_old"`) for zero-downtime rotation; first entry primary.
 */
export function parseSecretList(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(entry => entry.trim()).filter(Boolean)
}

type GuardCtx = {
  runMutation: (ref: never, args: never) => Promise<unknown>
}

/** The routes behind the edge, each the service its deliveries are logged under. */
export type WebhookService = 'billing' | 'email'

/** A verified body as a route reads it. */
export interface ParsedWebhook {
  /** The event's `type` field, when the body is a JSON object that has one. */
  type?: string
  /** The parsed JSON, or the raw body when it is not JSON. */
  payload: unknown
}

/**
 * Read a verified delivery body: the event type and the payload the typed
 * handlers receive. Never throws — a body that is not JSON comes back as
 * the raw string with no type. Run only on a body whose signature verified.
 */
export function parseWebhookJson(body: string): ParsedWebhook {
  let payload: unknown
  try {
    payload = JSON.parse(body)
  }
  catch {
    return { payload: body }
  }
  const type = typeof payload === 'object' && payload !== null ? (payload as { type?: unknown }).type : undefined
  return typeof type === 'string' ? { type, payload } : { payload }
}

/** A delivery whose signature verified and that this request claimed: its signed id, and its event. */
export interface ClaimedWebhook extends ParsedWebhook {
  deliveryId: string
}

/**
 * What a route's signature check and claim made of a delivery that passed
 * the edge's own checks:
 *
 * - `claimed` — verified, and claimed by this request under its signed id:
 *   the edge runs it ({@link GuardedWebhook.run}) and settles the claim.
 * - `duplicate` — verified, and claimed already: settled (`200`) or still
 *   running (`inFlight`, `409`, so the provider tries again later).
 * - `invalid_signature` / `missing_secret` — refused before anything ran
 *   (`missing_secret` here is the route's own half missing a secret the app
 *   has).
 * - `handler_error` — something failed before the handlers could run. With a
 *   `deliveryId` and its `lease`, the delivery was claimed, and the edge
 *   gives the claim up. Without one, nothing was verified: it is tallied as
 *   `unverified`, never logged on a row of its own nor reported.
 *   With a `response`, that response goes back; without one, the edge throws,
 *   so the platform answers 500 and the provider retries.
 *
 * Refusals log no event type: nothing about an unverified body goes in the
 * delivery log.
 */
export type WebhookVerdict
  = | ({ outcome: 'claimed', lease?: number } & ClaimedWebhook)
    | { outcome: 'duplicate', deliveryId: string, inFlight?: boolean }
    | { outcome: 'invalid_signature' | 'missing_secret', response?: Response, note?: WebhookNote }
    | { outcome: 'handler_error', note: WebhookNote, response?: Response, deliveryId?: string, lease?: number, type?: string }

/** One inbound delivery and the route that verifies, claims and handles it. */
export interface GuardedWebhook<Ctx> {
  service: WebhookService
  /**
   * The id the request's headers claim, unverified: only the label a
   * request refused before its signature verified is counted under.
   */
  claimedId: string | null
  /**
   * The inbound request. The edge reads its body, once, and only after the
   * secret check and a `Content-Length` over the cap have had their say.
   */
  request: Request
  /** Whether the app has at least one secret to verify with; `false` answers 503. */
  secretsConfigured: boolean
  /**
   * Verify the signature of `body` (the request's, read by the edge, raw),
   * then claim the delivery under the id the signature covers, reading
   * nothing of the body before it verifies. A throw is `verify_threw`.
   */
  verify: (body: string) => Promise<WebhookVerdict>
  /**
   * Run the handlers of a delivery this request claimed: `ok`, or
   * `unknown_type` for a type the route does not handle. A throw is a
   * handler error: the edge gives up the claim, logs it with the event type
   * and rethrows, so the platform answers 500 and the provider retries
   * against the idempotent built-ins.
   */
  run: (event: ClaimedWebhook) => Promise<'ok' | 'unknown_type'>
  /**
   * Called for an authentic delivery whose type the route does not know. A
   * throw is a handler error like any other: logged with the type, rethrown.
   */
  onUnknownEvent?: (ctx: Ctx, event: { type?: string, payload: unknown }) => Promise<void>
}

const warnedMissingSecret = new Set<string>()
/** The refusals already explained in this isolate, as `<service>:<outcome>`. */
const loggedRefusals = new Set<string>()

const REFUSALS = {
  missing_secret: { status: 503, text: 'Webhook secret not configured' },
  oversized: { status: 413, text: 'Payload too large' },
  invalid_signature: { status: 403, text: 'Invalid signature' },
} as const

/**
 * The deployment-log line a refusal leaves: the route, the outcome and the
 * status, nothing from the body. Once per isolate for each route and outcome
 * — a refused request costs nothing to send, so a line per request would let
 * anyone flood the log; the delivery log counts every one of them.
 */
function logRejected(service: WebhookService, outcome: keyof typeof REFUSALS | 'unverified', status: number): void {
  const key = `${service}:${outcome}`
  if (loggedRefusals.has(key)) return
  loggedRefusals.add(key)
  logBackend('warn', 'webhook.rejected', `/${service}/events refused a delivery: ${outcome} (${status}). `
  + 'Further refusals like it are counted in the delivery log, not repeated here.')
}

/** The details a log row takes from the edge: the event type, and a note code. */
interface RowDetails {
  type?: string
  note?: WebhookNote
}

/** One delivery's log: its row in the delivery log, and the refusal that also writes the deployment-log line. */
interface DeliveryRecorder {
  /** Key what follows by the delivery's signed id, once it verified, and the lease its claim holds. */
  verified: (deliveryId: string, lease?: number) => void
  record: (outcome: WebhookOutcome, details?: RowDetails) => Promise<void>
  /** Settle the claim this request holds, by its lease: `ok` keeps it, anything else gives it up. Nothing without a lease. */
  settle: (outcome: 'ok' | 'unknown_type' | 'handler_error', details?: RowDetails) => Promise<void>
  refuse: (outcome: keyof typeof REFUSALS, response?: Response, note?: WebhookNote) => Promise<Response>
}

/** The recorder for one delivery; a log write that fails is reported and never fails the delivery. */
function deliveryRecorder(log: GuardCtx, refs: WebhookLogRefs, service: WebhookService, firstId: string): DeliveryRecorder {
  let deliveryId = firstId
  let lease: number | undefined
  // A log write that fails is logged and swallowed, a settle's included: the
  // answer to the provider follows what the handlers did, never the log. A
  // claim left unsettled keeps its lease until it lapses (LEASE_MS, 15
  // minutes): a redelivery meanwhile answers 409, and the next one after
  // takes the claim over and runs again, against handlers that are
  // idempotent. A tally or a refusal row that is lost only undercounts.
  const write = async (ref: unknown, args: Record<string, unknown>) => {
    try {
      await log.runMutation(ref as never, { service, deliveryId, ...args } as never)
    }
    catch (error) {
      logBackend('error', 'webhook.log_write_failed', `Webhook delivery log write failed (${service}).`, error)
    }
  }
  const record: DeliveryRecorder['record'] = (outcome, details) => write(refs.record, { type: details?.type, outcome, note: details?.note })
  const settle: DeliveryRecorder['settle'] = async (outcome, details) => {
    if (lease !== undefined) await write(refs.settle, { lease, type: details?.type, outcome, note: details?.note })
  }
  const refuse: DeliveryRecorder['refuse'] = async (outcome, response, note) => {
    const fallback = REFUSALS[outcome]
    const answer = response ?? new Response(fallback.text, { status: fallback.status })
    await record(outcome, note === undefined ? undefined : { note })
    logRejected(service, outcome, answer.status)
    return answer
  }
  const verified: DeliveryRecorder['verified'] = (id, held) => {
    deliveryId = id
    lease = held
  }
  return { verified, record, settle, refuse }
}

/**
 * The request's body as text, or `null` when it is over
 * {@link WEBHOOK_BODY_LIMIT}: refused on a declared `Content-Length` before
 * anything is read, and otherwise counted as it streams in (a chunked body,
 * or one that understated its length), the read cancelled the moment the
 * count passes the cap, so no more than the cap is ever held. Both webhook
 * routes read their body with it.
 */
export async function readCappedBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > WEBHOOK_BODY_LIMIT) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    total += read.value.byteLength
    if (total > WEBHOOK_BODY_LIMIT) {
      await reader.cancel()
      return null
    }
    chunks.push(read.value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** The answer before any route runs: 503 without a secret, 413 over the cap — or the body to verify. */
async function answerBeforeRoute<Ctx>(delivery: GuardedWebhook<Ctx>, logged: DeliveryRecorder): Promise<Response | string> {
  const { service } = delivery
  if (!delivery.secretsConfigured) {
    // This warning is the refusal's deployment-log line: no webhook.rejected beside it.
    if (!warnedMissingSecret.has(service)) {
      warnedMissingSecret.add(service)
      logBackend(
        'warn',
        'webhook.secret_missing',
        `/${service}/events got a delivery, but its webhook secret is not set on this deployment — `
        + 'rejecting all deliveries (503) until it is. Add the secret to .env.local and run `npx nuxt-backend env push`.',
      )
    }
    await logged.record('missing_secret')
    return new Response(REFUSALS.missing_secret.text, { status: REFUSALS.missing_secret.status })
  }
  const body = await readCappedBody(delivery.request)
  return body ?? logged.refuse('oversized')
}

/** Run a claimed delivery's handlers, settle its claim, and answer it. */
async function runClaimed<Ctx>(ctx: Ctx, delivery: GuardedWebhook<Ctx>, event: ClaimedWebhook, logged: DeliveryRecorder): Promise<Response> {
  const failed = async (error: unknown): Promise<never> => {
    await logged.settle('handler_error', { type: event.type, note: 'handler_threw' })
    await reportError(error, { function: `${delivery.service} webhook` })
    throw error
  }
  let ran: 'ok' | 'unknown_type'
  try {
    ran = await delivery.run(event)
  }
  catch (error) {
    return failed(error)
  }
  if (ran === 'ok') {
    await logged.settle('ok', { type: event.type })
    return new Response('OK', { status: 200 })
  }
  try {
    await delivery.onUnknownEvent?.(ctx, { type: event.type, payload: event.payload })
  }
  catch (error) {
    return failed(error)
  }
  await logged.settle('unknown_type', { type: event.type })
  return new Response('Accepted (unknown event type)', { status: 202 })
}

/** A route's verdict that something failed before the handlers ran: logged by its note, the claim given up. */
async function failedBeforeRun(service: WebhookService, verdict: Extract<WebhookVerdict, { outcome: 'handler_error' }>, logged: DeliveryRecorder): Promise<Response> {
  const failure = new Error(`[nuxt-backend] /${service}/events: ${verdict.note}`)
  if (verdict.deliveryId === undefined) {
    // Nothing verified: anyone could send it, so it costs one tally, no row and no report.
    await unverified(service, verdict.note, logged)
  }
  else {
    logged.verified(verdict.deliveryId, verdict.lease)
    await logged.settle('handler_error', { note: verdict.note, ...(verdict.type === undefined ? {} : { type: verdict.type }) })
    await reportError(failure, { function: `${service} webhook` })
  }
  if (verdict.response) return verdict.response
  throw failure
}

/** A request the route could not verify, its check having failed to run: tallied, with the deployment-log line once per isolate. */
async function unverified(service: WebhookService, note: WebhookNote, logged: DeliveryRecorder): Promise<void> {
  await logged.record('unverified', { note })
  logRejected(service, 'unverified', 500)
}

/**
 * Run one inbound delivery through the edge and answer it. In order: a
 * missing secret answers 503 (mounted-but-unconfigured is an explicit,
 * doctor-visible state — never silent acceptance), an oversized body 413
 * (on its declared length before it is read, else on the bytes read). Only
 * then does the route verify the raw body and claim the delivery under its
 * signed id: a redelivery of a settled claim answers 200, of a running one
 * 409, without running anything. A claimed delivery's handlers run, and its
 * claim is settled. The edge turns each verdict into the response, the
 * delivery-log row and, for a refusal, a `webhook.rejected` line in the
 * deployment log.
 */
export async function handleWebhookDelivery<Ctx>(
  ctx: Ctx,
  refs: WebhookLogRefs,
  delivery: GuardedWebhook<Ctx>,
): Promise<Response> {
  const log = ctx as unknown as GuardCtx
  const logged = deliveryRecorder(log, refs, delivery.service, delivery.claimedId ?? `none:${Date.now()}`)
  const body = await answerBeforeRoute(delivery, logged)
  if (typeof body !== 'string') return body

  let verdict: WebhookVerdict
  try {
    verdict = await delivery.verify(body)
  }
  catch (error) {
    await unverified(delivery.service, 'verify_threw', logged)
    throw error
  }

  switch (verdict.outcome) {
    case 'claimed': {
      const { deliveryId, type, payload } = verdict
      logged.verified(deliveryId, verdict.lease)
      return runClaimed(ctx, delivery, { deliveryId, ...(type === undefined ? {} : { type }), payload }, logged)
    }
    case 'duplicate':
      logged.verified(verdict.deliveryId)
      await logged.record('duplicate', verdict.inFlight ? { note: 'in_flight' } : undefined)
      return verdict.inFlight
        ? new Response('Delivery in progress', { status: 409 })
        : new Response('Already processed', { status: 200 })
    case 'handler_error':
      return failedBeforeRun(delivery.service, verdict, logged)
    default:
      return logged.refuse(verdict.outcome, verdict.response, verdict.note)
  }
}
