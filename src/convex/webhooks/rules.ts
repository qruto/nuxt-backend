import { v } from 'convex/values'

// What the app and the component both read of outgoing webhooks: the event
// names, the limits, how long a failed delivery is tried and what an
// attempt can end as. Pure: no Convex, no network.

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** The most addresses a workspace has: every event is written once for each that listens. */
export const WEBHOOK_ENDPOINTS_MAX = 20

/** The largest body sent, in bytes: an event says what happened, and names what to read for the rest. */
export const WEBHOOK_BODY_MAX = 256 * 1024

/** How long the log keeps an event and its deliveries, and so how long one can be sent again. */
export const WEBHOOK_LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** How long a replaced secret signs beside the new one, unless the app says otherwise, and at most. */
export const WEBHOOK_SECRET_OVERLAP_MS = DAY
export const WEBHOOK_SECRET_OVERLAP_MAX_MS = 7 * DAY

/** What people call an address: its description, or its host. Never the rest of it, which may hold a secret of the receiver's. */
export function webhookName({ url, description }: { url: string, description?: string }): string {
  return description ?? new URL(url).host
}

/** The secret prefix of the Standard Webhooks specification. */
const SECRET_PREFIX = 'whsec_'

/** A new signing secret: 32 random bytes, as the specification writes them. */
export function newWebhookSecret(): string {
  return `${SECRET_PREFIX}${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`
}

/** How long a receiver has to answer: the low end of what the Standard Webhooks specification asks. */
export const WEBHOOK_TIMEOUT_MS = 15 * 1000

/**
 * The wait before each next try of a delivery that failed: ten tries over
 * about three days, the schedule of the Standard Webhooks specification.
 */
const RETRY_WAITS = [5 * SECOND, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR, 14 * HOUR, 20 * HOUR, 24 * HOUR] as const

/** How many times a delivery is tried before it counts as failed. */
export const WEBHOOK_TRIES = RETRY_WAITS.length + 1

/** The longest a receiver's `Retry-After` is followed. */
const RETRY_AFTER_MAX_MS = DAY

/** An address that has answered nothing well for this long is turned off. */
export const WEBHOOK_FAILING_MAX_MS = 5 * 24 * 60 * 60 * 1000

/** After this many failures in a row, of any deliveries, an address is only tried now and then until one goes through. */
export const WEBHOOK_STRUGGLING_AFTER = 5

/** Two failures further apart than this are not one run of them. */
const FAILING_GAP_MS = 2 * DAY

/** The most deliveries of one address in flight at once. */
const BATCH_MAX = 10

/** How often a struggling address is tried. */
const STRUGGLING_WAIT_MS = 10 * MINUTE

/** A wait with up to a tenth more at random, so deliveries that failed together do not come back together. */
const jittered = (wait: number, random: number) => Math.round(wait * (1 + random / 10))

/**
 * When a delivery that failed is tried again, or `null` when it was the last
 * try. `tries` counts the ones made, `retryAfterMs` is what the receiver
 * asked for: it can ask for a longer wait, never a shorter one.
 */
export function nextTry(tries: number, now: number, retryAfterMs = 0, random = Math.random()): number | null {
  const wait = RETRY_WAITS[tries - 1]
  if (wait === undefined) return null
  return now + Math.max(jittered(wait, random), Math.min(retryAfterMs, RETRY_AFTER_MAX_MS))
}

/** How an address has been answering: the tries that failed in a row, since when, and until when nothing goes to it. */
export interface WebhookHealth {
  failures: number
  failingSince?: number
  lastFailureAt?: number
  holdUntil?: number
}

/**
 * An address's health after a round of tries. One that went through makes it
 * well again. A failure counts, and after {@link WEBHOOK_STRUGGLING_AFTER} in
 * a row the address is held back between tries; so it is for as long as it
 * asked (`Retry-After`). A run of failures starts afresh after two quiet
 * days, so an address that gets an event a month is not judged by two of
 * them. A try cut short on this side says nothing about the address.
 */
export function healthAfter(before: WebhookHealth, answers: ReadonlyArray<{ result: WebhookResult, retryAfterMs?: number }>, now: number): WebhookHealth {
  const asked = Math.min(Math.max(0, ...answers.map(answer => answer.retryAfterMs ?? 0)), RETRY_AFTER_MAX_MS)
  const held = (wait: number) => (wait > 0 ? { holdUntil: now + wait } : {})
  if (answers.some(answer => answer.result === 'ok')) return { failures: 0, ...held(asked) }
  const failed = answers.filter(answer => answer.result !== 'interrupted').length
  if (failed === 0) return before
  const goesOn = before.lastFailureAt !== undefined && now - before.lastFailureAt <= FAILING_GAP_MS
  const failures = (goesOn ? before.failures : 0) + failed
  return {
    failures,
    failingSince: goesOn ? before.failingSince ?? now : now,
    lastFailureAt: now,
    ...held(Math.max(asked, failures >= WEBHOOK_STRUGGLING_AFTER ? STRUGGLING_WAIT_MS : 0)),
  }
}

/** How many deliveries one round takes: one while the address is struggling, to see if it is back. */
export const batchFor = (failures: number): number => failures >= WEBHOOK_STRUGGLING_AFTER ? 1 : BATCH_MAX

/** The wait a `Retry-After` header asks for, in milliseconds: seconds, or an HTTP date. 0 without one. */
export function retryAfterOf(header: string | null, now: number): number {
  if (!header) return 0
  const seconds = Number(header)
  const wait = Number.isFinite(seconds) ? seconds * SECOND : Date.parse(header) - now
  return Number.isFinite(wait) ? Math.max(wait, 0) : 0
}

/**
 * An event's name as the Standard Webhooks specification writes one: words
 * of letters, digits and underscores, joined by dots (`strip.finished`).
 */
const EVENT_NAME = /^\w+(?:\.\w+)*$/

/** The longest name an event has. */
const EVENT_NAME_MAX = 128

/** The event `backend.webhooks.sendTest` sends, whichever events an address listens to. No app event may take the name. */
export const WEBHOOK_TEST_EVENT = 'webhook.test'

/** Why a name can't be an event's, or `null`. */
export function eventNameProblem(name: string): string | null {
  if (name === WEBHOOK_TEST_EVENT) return `\`${WEBHOOK_TEST_EVENT}\` is the test event the package sends itself`
  if (name.length > EVENT_NAME_MAX) return `is longer than ${EVENT_NAME_MAX} characters`
  return EVENT_NAME.test(name) ? null : 'needs words of letters, digits and underscores joined by dots, such as `strip.finished`'
}

/**
 * How one try ended. `ok` is any `2xx`. The rest are failures: `status` the
 * receiver answered another status, `redirect` it answered a redirect, which
 * is never followed, `gone` it answered `410`, which turns the address off,
 * `timeout` it took longer than fifteen seconds, `unreachable` no connection
 * (no server, a certificate that does not match), `refused_address` the
 * address leads, or now resolves, to a network that is not public,
 * `unresolved` its host has no address or could not be looked up, and
 * `interrupted` the try was cut short on this side, so whether it arrived is
 * not known.
 */
const WEBHOOK_RESULTS = ['ok', 'status', 'redirect', 'gone', 'timeout', 'unreachable', 'refused_address', 'unresolved', 'interrupted'] as const

/** One of {@link WEBHOOK_RESULTS}. */
export type WebhookResult = typeof WEBHOOK_RESULTS[number]

export const vWebhookResult = v.union(...WEBHOOK_RESULTS.map(result => v.literal(result)))

/** Where a delivery stands: waiting for its first or next try, received, or given up. */
export const vWebhookDeliveryStatus = v.union(v.literal('pending'), v.literal('delivered'), v.literal('failed'))

/** One try of a delivery, as the log keeps it. */
export const vWebhookAttempt = v.object({
  at: v.number(),
  /** How long the receiver took, in milliseconds. */
  duration: v.number(),
  result: vWebhookResult,
  /** The HTTP status, when it answered. */
  status: v.optional(v.number()),
})

/** Why an address is off: `paused` by the workspace, `gone` after a `410`, `failing` after five days with nothing received. */
export const vWebhookOff = v.union(v.literal('paused'), v.literal('gone'), v.literal('failing'))

/** Why nothing is sent to an address, as its workspace reads it: also `copied`, on a deployment that holds a copy of production's data. */
const vWebhookSilent = v.union(...vWebhookOff.members, v.literal('copied'))

/** An address as its workspace reads it. */
export const vWebhookEndpoint = v.object({
  id: v.string(),
  url: v.string(),
  /** The events it listens to; empty for every event. */
  events: v.array(v.string()),
  description: v.optional(v.string()),
  /** Set while nothing is sent to it, with why. */
  off: v.optional(vWebhookSilent),
  /** Since when nothing was received, once five tries in a row failed: after five days of that it goes off. */
  failingSince: v.optional(v.number()),
  createdAt: v.number(),
})

/** A delivery as the log lists it: one event to one address. */
export const vWebhookDelivery = v.object({
  id: v.string(),
  endpointId: v.string(),
  /** The event's id, the `webhook-id` header of every try. */
  eventId: v.string(),
  type: v.string(),
  status: vWebhookDeliveryStatus,
  createdAt: v.number(),
  /** When it is tried next, while it is `pending`. */
  nextTryAt: v.optional(v.number()),
  /** Its latest tries, oldest first. */
  attempts: v.array(vWebhookAttempt),
})

/** The most tries of a delivery the log keeps: the latest ones, once replays add to the ten. */
export const WEBHOOK_ATTEMPTS_KEPT = 20
