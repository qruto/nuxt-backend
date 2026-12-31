import type { FunctionArgs } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { addressProblem } from '../../core/address.js'
import { isSandboxAddress } from '../../core/delivery.js'
import { isLive } from '../../core/environment.js'
import { sendArgs, vSandboxMessage } from '../../email/validators.js'
import { deliveryFields, type DeliveryStatus, vEmailStatus } from '../../email/status.js'
import { backendError } from '../../core/errors.js'
import { components, internal } from './_generated/api.js'
import { action, type ActionCtx, env, internalAction, internalMutation, internalQuery, type MutationCtx, mutation, query } from './_generated/server.js'
import { logBackend } from '../../core/log.js'
import { contactById, inTopic, leftAllEmail } from './preferences.js'
import { createSandboxInboxCache, readSandboxMail, SandboxInboxError } from '../../email/sandbox-inbox.js'
import { verifiedWebhookId } from '../../core/webhook-signatures.js'

/**
 * Email sending, served by the `backend` component itself via the nested Resend
 * component. Consumers get transactional email out of the box: mount `backend`
 * and set `EMAIL_API_KEY` — no extra component to install or wire.
 *
 * Configuration comes from the env vars declared on this component in
 * `convex.config.ts` and forwarded by the mounting app. They are read here
 * type-safely via the generated `env`:
 * - `EMAIL_API_KEY` — the provider API key (required on deploy; absent in
 *   tests/previews ⇒ defensive no-op, logs instead)
 * - `EMAIL_FROM` — default From address (falls back to the provider's onboarding sender)
 * - `BACKEND_ENVIRONMENT` — test mode everywhere but `production`: only the
 *   provider's test addresses receive mail. `production` delivers to
 *   arbitrary recipients
 * - `EMAIL_WEBHOOK_SECRET` — verifies delivery/bounce/open webhooks
 *
 * The component's functions are called as they are: its own client class
 * would bring its webhook library into every function here, and the
 * package verifies webhooks itself.
 */
const provider = components.resend.lib

/** What every send tells the provider component: the key, the mode, and how it tries a batch the provider did not take again. */
function deliveryOptions(): FunctionArgs<typeof provider.sendEmail>['options'] {
  return { apiKey: env.EMAIL_API_KEY ?? '', testMode: !isLive(env.BACKEND_ENVIRONMENT), initialBackoffMs: 30_000, retryAttempts: 5 }
}

const vSendArgs = v.object(sendArgs)

/** What a send that waits carries, so its release asks the person's choice again: the contact, and the topic it goes under (none for an invitation, which asks whether they left all email). */
const vHold = v.object({ contactId: v.string(), topic: v.optional(v.object({ key: v.string(), subscribedByDefault: v.boolean() })) })

/** How long the email records are kept: see `defineBackend({ email: { retention } })`. */
export const vEmailRetention = v.object({
  /** After an email's final status: delivered, bounced, failed or cancelled. */
  finalizedMs: v.optional(v.number()),
  /** After an email was created, when it never got a final status. */
  abandonedMs: v.optional(v.number()),
})

/**
 * Record the app's email retention, which every send carries, when it
 * differs from the one on record: the maintenance pass prunes by it. One
 * row, written only on a change, so sends do not contend on it.
 */
async function recordRetention(ctx: MutationCtx, retention: Infer<typeof vEmailRetention> | undefined): Promise<void> {
  // No retention is no opinion: a send made without the email domain (a workflow
  // step calling the component directly) leaves the app's setting alone.
  if (retention === undefined) return
  const current = await ctx.db.query('emailSettings').first()
  const wanted = { finalizedMs: retention.finalizedMs, abandonedMs: retention.abandonedMs }
  if (current?.finalizedMs === wanted.finalizedMs && current?.abandonedMs === wanted.abandonedMs) return
  if (!current && wanted.finalizedMs === undefined && wanted.abandonedMs === undefined) return
  if (current) await ctx.db.patch('emailSettings', current._id, wanted)
  else await ctx.db.insert('emailSettings', wanted)
}

/** Whether the provider can send to an address, a bare one or `Name <address>`. In test mode a reserved domain passes here: it is no test address, which is refused as such. */
function sendable(address: string): boolean {
  const problem = addressProblem((/^[^<>\r\n]*<([^<>]+)>$/.exec(address.trim())?.[1] ?? address).trim())
  return problem === null || (problem === 'reserved' && !isLive(env.BACKEND_ENVIRONMENT))
}

/**
 * A message without the addresses the provider would refuse, or `null` when
 * nobody is left to send it to. One address it refuses makes it refuse the
 * whole request, so none gets that far; a log line and no throw, so a bad
 * address never undoes the write that sends the email.
 */
function withSendableAddresses(args: Infer<typeof vSendArgs>): Infer<typeof vSendArgs> | null {
  const all = [args.to, args.cc ?? [], args.bcc ?? [], args.replyTo ?? []].flat()
  if (all.every(sendable)) return args
  // No address: logs are kept, and it can name a person.
  logBackend('error', 'email.invalid_address', 'An email named an address the email provider refuses (not an address, or a domain kept for examples and tests): it goes without that address, or not at all when nobody else is left to send it to.')
  const { to, cc, bcc, replyTo, ...message } = args
  const kept = (field: string | string[] | undefined) => (field === undefined ? [] : [field].flat().filter(sendable))
  if (kept(to).length === 0) return null
  return { ...message, to: kept(to), ...(kept(cc).length ? { cc: kept(cc) } : {}), ...(kept(bcc).length ? { bcc: kept(bcc) } : {}), ...(kept(replyTo).length ? { replyTo: kept(replyTo) } : {}) }
}

/**
 * A send mutation: it takes what `send` takes, plus the app's retention
 * and, read by a secret email only, when its secret stops working (`send`
 * ignores it: a record outlives its secret). It first picks
 * the sender and stops without an API key (returning `null`). `deliver` hands
 * the message on and returns the email's id, or `null` for one with no record.
 */
function sendMutation(deliver: (ctx: MutationCtx, args: Infer<typeof vSendArgs>, from: string, expiresAt: number | undefined) => Promise<string | null>) {
  return mutation({
    args: { ...sendArgs, retention: v.optional(vEmailRetention), expiresAt: v.optional(v.number()), deliverAt: v.optional(v.number()), hold: v.optional(vHold) },
    returns: v.union(v.string(), v.null()),
    handler: async (ctx, { retention, expiresAt, deliverAt, hold, ...args }) => {
      await recordRetention(ctx, retention)
      const from = args.from ?? env.EMAIL_FROM ?? 'onboarding@resend.dev'
      if (!env.EMAIL_API_KEY) {
        // No recipient or subject: logs are kept, and both can name a person.
        logBackend('warn', 'email.skipped_no_api_key', 'Email skipped: the required EMAIL_API_KEY env var is missing on this deployment.')
        return null
      }
      // Held by the person's quiet hours: kept in a table erasure reaches, and
      // handed on at their end by its row id, so no address or body waits in
      // a scheduled function's arguments. No email id until then.
      if (deliverAt !== undefined && deliverAt > Date.now()) {
        const id = await ctx.db.insert('heldEmails', { message: args, from, email: heldAddress(args), deliverAt, ...(hold ? { hold } : {}) })
        await ctx.scheduler.runAt(deliverAt, internal.email.sendHeld, { id })
        return null
      }
      return await deliver(ctx, args, from, expiresAt)
    },
  })
}

/**
 * Enqueue a transactional email through the nested Resend component.
 *
 * Exposed as a `public` component function so the parent app (e.g. the auth
 * flows, or the email domain) can call it via `components.backend.email.send`.
 * Component functions are only reachable through the parent — never directly by
 * browser clients.
 */
export const send = sendMutation((ctx, args, from) => enqueue(ctx, args, from))

/**
 * Hand a message to the nested provider component, which sends it in a batch
 * and tracks its delivery, and check afterwards that the batch was not
 * refused (`checkBatch`). Every email with a record passes here. `null` when
 * the provider takes none of its recipients' addresses.
 */
export async function enqueue(ctx: MutationCtx, message: Infer<typeof vSendArgs>, from: string): Promise<string | null> {
  const args = withSendableAddresses(message)
  if (!args) return null
  const common = {
    from,
    to: listOf(args.to) ?? [],
    cc: listOf(args.cc),
    bcc: listOf(args.bcc),
    replyTo: args.replyTo,
    headers: args.headers,
    // A repeated key returns the first send's id instead of a second email.
    ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
  }
  const emailId = await ctx.runMutation(provider.sendEmail, {
    options: deliveryOptions(),
    ...common,
    ...(args.template ? { subject: args.subject, template: args.template } : { subject: args.subject ?? '', html: args.html, text: args.text }),
  })
  await ctx.scheduler.runAfter(BATCH_CHECK_MS, internal.email.checkBatch, { emailId, check: 1 })
  return emailId
}

/** One address or several, as a list; `undefined` for none given. */
function listOf(addresses: string | string[] | undefined): string[] | undefined {
  return typeof addresses === 'string' ? [addresses] : addresses
}

/** The address a held send is erased by: its first recipient, as accounts write it. */
function heldAddress(message: Infer<typeof vSendArgs>): string {
  const to = Array.isArray(message.to) ? message.to[0] : message.to
  return (to ?? '').trim().toLowerCase()
}

/**
 * A send the quiet hours held, at their end: handed on as it was asked for,
 * unless its row is gone (its person was erased) or they left the topic, or
 * for an invitation all email, meanwhile. The row goes either way.
 */
export const sendHeld = internalMutation({
  args: { id: v.id('heldEmails') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get('heldEmails', id)
    if (!row) return null
    await ctx.db.delete('heldEmails', id)
    const { message: args, from, hold } = row
    if (!env.EMAIL_API_KEY) return null
    if (hold) {
      const contact = await contactById(ctx, hold.contactId)
      // An erased person's contact is gone: nothing goes.
      if (!contact) return null
      if (hold.topic ? !await inTopic(ctx, contact, hold.topic) : leftAllEmail(contact)) {
        logBackend('info', 'email.skipped_unsubscribed', `An email${hold.topic ? ` under the ${hold.topic.key} topic` : ''} that waited for its time was not sent: its recipient unsubscribed meanwhile.`)
        return null
      }
    }
    await enqueue(ctx, args, from)
    return null
  },
})

// --- Refused batches -------------------------------------------------------------
//
// The provider component sends up to a hundred waiting emails, whoever they
// are for, in one request, which the provider refuses whole when it refuses
// one email of it; the component then marks every one of them failed and
// tries none again. So each email is looked at a few seconds after it was
// queued, and one that failed with its batch is sent once more in a request
// of its own, under the same record: only the refused email stays failed.

/** When an email's batch is first checked, long enough for it to have been sent; each next check waits twice as long. */
const BATCH_CHECK_MS = 5000

/** The most checks of one email: about six hours, past every retry the provider component makes. */
const BATCH_CHECKS = 12

/** What the provider component notes on each email of a batch refused for its content, rather than for the key, a limit or an outage. A 451 it tries again first, and then notes by its body. */
const BATCH_REFUSED = /^Resend API error: (?:(?:400|403|413|422) |\{.*"statusCode":451\b)/s

/** Where a queued email stands: still to be sent, failed with its batch, or neither. */
async function batchState(ctx: MutationCtx | ActionCtx, emailId: string): Promise<'waiting' | 'refused' | 'settled'> {
  const email = await ctx.runQuery(provider.getStatus, { emailId })
  if (email?.status === 'waiting' || email?.status === 'queued') return 'waiting'
  return email?.status === 'failed' && BATCH_REFUSED.test(email.errorMessage ?? '') ? 'refused' : 'settled'
}

/** Look at an email's batch: refused, the email goes on its own, at a moment before the next check, so a hundred of them do not go at once. */
export const checkBatch = internalMutation({
  args: { emailId: v.string(), check: v.number() },
  returns: v.null(),
  handler: async (ctx, { emailId, check }) => {
    const state = await batchState(ctx, emailId)
    if (state === 'settled') return null
    const next = BATCH_CHECK_MS * 2 ** check
    if (state === 'refused') await ctx.scheduler.runAfter(Math.random() * next, internal.email.sendAlone, { emailId })
    if (check < BATCH_CHECKS) await ctx.scheduler.runAfter(next, internal.email.checkBatch, { emailId, check: check + 1 })
    return null
  },
})

/** Send an email that failed with its batch, on its own. A try worth repeating is left to the next check; the key keeps two from sending twice. */
export const sendAlone = internalAction({
  args: { emailId: v.string() },
  returns: v.null(),
  handler: async (ctx, { emailId }) => {
    if (!env.EMAIL_API_KEY || await batchState(ctx, emailId) !== 'refused') return null
    const email = await ctx.runQuery(provider.get, { emailId })
    if (!email) return null
    const response = await postEmail(`alone:${emailId}`, email)
    if (!response || isPassing(response.status)) return null
    const answer = await response.text()
    await ctx.runMutation(internal.email.settleAlone, { emailId, ...(response.ok ? { resendId: providerId(answer) } : { refusal: `${response.status} ${answer}` }) })
    return null
  },
})

/** The id in the provider's answer to a send. */
function providerId(answer: string): string | undefined {
  try {
    const { id } = JSON.parse(answer) as { id?: unknown }
    return typeof id === 'string' ? id : undefined
  }
  catch {
    return undefined
  }
}

/** Write what came of an email sent on its own to its record, unless an earlier try already did. */
export const settleAlone = internalMutation({
  args: { emailId: v.string(), resendId: v.optional(v.string()), refusal: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { emailId, resendId, refusal }) => {
    if (await batchState(ctx, emailId) !== 'refused') return null
    if (refusal === undefined) {
      await ctx.runMutation(provider.updateManualEmail, { emailId, status: 'sent', ...(resendId ? { resendId } : {}) })
      return null
    }
    await ctx.runMutation(provider.updateManualEmail, { emailId, status: 'failed', errorMessage: `The email provider refused it: ${refusal}` })
    logBackend('warn', 'email.refused', 'The email provider refused an email; the others of its batch were sent without it. Its delivery status holds the provider\'s answer.')
    return null
  },
})

// --- Secret emails -------------------------------------------------------------
//
// A sign-in code is a credential for as long as
// it is valid, and an email record keeps its body for days. So such an email
// takes its own path and leaves no record: the message waits in
// `secretOutbox` only until the provider's API answers, and the row is
// deleted then, whatever the answer. A failure leaves a log line, never a
// status: nothing reads a secret email's status. A watchdog re-runs a
// delivery that never settled, and each row also expires on its own at
// SECRET_OUTBOX_TTL_MS, with the maintenance pass as a backstop.

/** The provider's single-send endpoint. */
const PROVIDER_SEND_URL = 'https://api.resend.com/emails'

/**
 * The longest a secret email waits in the outbox: its code has expired by
 * then, so a row still there is deleted, unsent.
 */
export const SECRET_OUTBOX_TTL_MS = 15 * 60 * 1000

/** When the watchdog checks that a delivery settled, and runs it again if not. */
const SECRET_WATCHDOG_MS = 60 * 1000

/** The first retry's wait; each next one doubles, up to SECRET_RETRY_CAP_MS. */
const SECRET_RETRY_BASE_MS = 1000

/** The longest wait between two attempts, unless the provider asks for more. */
const SECRET_RETRY_CAP_MS = 2 * 60 * 1000

/** A Retry-After header's wait in milliseconds: seconds, or an HTTP date; 0 without one. */
function retryAfterMs(header: string | null): number {
  if (!header?.trim()) return 0
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const at = Date.parse(header)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0
}

/** The wait before attempt `attempts + 1`: the provider's Retry-After or a doubling backoff, whichever is longer, plus up to a quarter of jitter. */
export function secretRetryDelay(attempts: number, retryAfter: string | null, random: () => number = Math.random): number {
  const asked = retryAfterMs(retryAfter)
  const backoff = Math.min(SECRET_RETRY_BASE_MS * 2 ** (attempts - 1), SECRET_RETRY_CAP_MS)
  const wait = Math.max(asked, backoff)
  return Math.round(wait + wait * 0.25 * random())
}

/** Every recipient is one of the provider's test addresses: all test mode delivers to. */
function onlySandboxAddresses(args: Infer<typeof vSendArgs>): boolean {
  const all = [args.to, args.cc ?? [], args.bcc ?? []].flat()
  return all.every(address => isSandboxAddress(address))
}

/**
 * Send an email that carries a secret: a sign-in or verification code.
 * Takes what `send` takes and returns `null`: the
 * email leaves no record, so it has no id and no status. A caller-supplied
 * `idempotencyKey` dedupes against a message still waiting, and only then.
 * `expiresAt` is when the secret stops working: the message is not sent
 * after it (nor after SECRET_OUTBOX_TTL_MS). Called by `sendTemplate` for the `otp` template.
 */
export const sendSecret = sendMutation(async (ctx, args, from, secretExpiresAt) => {
  if (!args.template && (args.subject === undefined || (args.html === undefined && args.text === undefined))) {
    throw new Error('A secret email needs a subject and html or text, or a template.')
  }
  if (!isLive(env.BACKEND_ENVIRONMENT) && !onlySandboxAddresses(args)) {
    // What the provider component refuses in test mode, refused the same way.
    throw new Error('Test mode is enabled, but an address is not one of the provider\'s sandbox addresses. Only a production deployment (BACKEND_ENVIRONMENT=production) delivers to real inboxes.')
  }
  const { idempotencyKey, ...message } = args
  if (idempotencyKey !== undefined) {
    const waiting = await ctx.db.query('secretOutbox').withIndex('idempotencyKey', q => q.eq('idempotencyKey', idempotencyKey)).first()
    if (waiting) return null
  }
  const now = Date.now()
  const expiresAt = Math.min(now + SECRET_OUTBOX_TTL_MS, secretExpiresAt ?? Number.POSITIVE_INFINITY)
  const recipients = Array.isArray(message.to) ? message.to : [message.to]
  const id = await ctx.db.insert('secretOutbox', {
    message: { ...message, from },
    ...(recipients.length === 1 ? { recipient: recipients[0]!.trim().toLowerCase() } : {}),
    attempts: 0,
    generation: 0,
    nextAttemptAt: now,
    expiresAt,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  })
  await ctx.scheduler.runAfter(0, internal.email.deliverSecret, { id, generation: 0 })
  await ctx.scheduler.runAfter(SECRET_WATCHDOG_MS, internal.email.watchSecret, { id })
  await ctx.scheduler.runAt(expiresAt, internal.email.expireSecret, { id })
  return null
})

/** The outbox row `deliverSecret` sends, or `null` once it is gone or its secret expired by `now`. */
export const secretInOutbox = internalQuery({
  args: { id: v.id('secretOutbox'), now: v.number() },
  returns: v.union(v.object({ message: vSendArgs, attempts: v.number(), generation: v.number() }), v.null()),
  handler: async (ctx, { id, now }) => {
    const row = await ctx.db.get('secretOutbox', id)
    if (!row || row.expiresAt <= now) return null
    return { message: row.message, attempts: row.attempts, generation: row.generation }
  },
})

/** What a request to the provider reads of a message: one to send, or a queued email's record. */
type ProviderMessage = Pick<Infer<typeof vSendArgs>, 'from' | 'to' | 'cc' | 'bcc' | 'subject' | 'html' | 'text' | 'template' | 'replyTo' | 'headers'>

/** The provider API's request body for one message. */
function providerPayload(message: ProviderMessage): Record<string, unknown> {
  return Object.fromEntries(Object.entries({
    from: message.from,
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    subject: message.subject,
    html: message.html,
    text: message.text,
    template: message.template,
    reply_to: message.replyTo,
    headers: message.headers && Object.fromEntries(message.headers.map(header => [header.name, header.value])),
  }).filter(([, value]) => value !== undefined))
}

/** One attempt's outcome: sent, refused for good, or worth another try after `delay` ms. */
type Attempt = { outcome: 'sent' } | { outcome: 'refused', reason: string } | { outcome: 'retry', reason: string, delay: number }

/** Post one message to the provider under an idempotency key; `null` when the request itself failed. */
async function postEmail(key: string, message: ProviderMessage): Promise<Response | null> {
  try {
    return await fetch(PROVIDER_SEND_URL, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.EMAIL_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify(providerPayload(message)),
    })
  }
  catch {
    return null
  }
}

/** Whether an answer may be another one on a later try: a rate limit, a conflicting request with the same key (the provider is still handling it), a server error. */
function isPassing(status: number): boolean {
  return status === 409 || status === 429 || status >= 500
}

/** One attempt at a secret email. A passing answer or a network failure is worth another try. */
async function attemptSecret(id: string, message: Infer<typeof vSendArgs>, attempts: number): Promise<Attempt> {
  const response = await postEmail(id, message)
  if (!response) return { outcome: 'retry', reason: 'the request failed', delay: secretRetryDelay(attempts + 1, null) }
  if (response.ok) return { outcome: 'sent' }
  const reason = `the provider answered ${response.status}`
  if (isPassing(response.status)) {
    return { outcome: 'retry', reason, delay: secretRetryDelay(attempts + 1, response.headers.get('retry-after')) }
  }
  return { outcome: 'refused', reason }
}

/**
 * Hand one secret email to the provider. The row's id is the idempotency
 * key, so a retry or the watchdog never sends twice. Each run carries the
 * row's `generation`: a run of an older one (a chain the watchdog or a
 * retry replaced) stops at once, so two chains never run side by side.
 * Whatever happens, the row is deleted at the end, unless another attempt
 * is scheduled (only while it can still run before the secret expires) or
 * a newer chain owns the row.
 */
export const deliverSecret = internalAction({
  args: { id: v.id('secretOutbox'), generation: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, generation }) => {
    const row = await ctx.runQuery(internal.email.secretInOutbox, { id, now: Date.now() })
    if (!row || row.generation !== generation) return null
    let handedOn = false
    let failure: string | undefined = 'it was never sent'
    try {
      if (!env.EMAIL_API_KEY) {
        failure = 'EMAIL_API_KEY is not set'
        return null
      }
      const attempt = await attemptSecret(id, row.message, row.attempts)
      failure = attempt.outcome === 'sent' ? undefined : attempt.reason
      if (attempt.outcome === 'retry') {
        handedOn = (await ctx.runMutation(internal.email.retrySecret, { id, generation, delay: attempt.delay })) !== 'expired'
      }
    }
    finally {
      if (!handedOn) await ctx.runMutation(internal.email.dropSecret, { id, ...(failure !== undefined ? { failure } : {}) })
    }
    return null
  },
})

/**
 * Schedule another attempt as a new generation: `scheduled`, or `expired`
 * when it could not run before the secret expires, or `stale` when the
 * caller's chain was already replaced (the newer one carries on).
 */
export const retrySecret = internalMutation({
  args: { id: v.id('secretOutbox'), generation: v.number(), delay: v.number() },
  returns: v.union(v.literal('scheduled'), v.literal('expired'), v.literal('stale')),
  handler: async (ctx, { id, generation, delay }) => {
    const row = await ctx.db.get('secretOutbox', id)
    if (!row || row.generation !== generation) return 'stale'
    if (row.expiresAt <= Date.now() + delay) return 'expired'
    const next = generation + 1
    await ctx.db.patch('secretOutbox', id, { attempts: row.attempts + 1, generation: next, nextAttemptAt: Date.now() + delay })
    await ctx.scheduler.runAfter(delay, internal.email.deliverSecret, { id, generation: next })
    return 'scheduled'
  },
})

/** Delete a secret email's row; with a `failure`, log that it was not delivered (no address, no provider words). */
export const dropSecret = internalMutation({
  args: { id: v.id('secretOutbox'), failure: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { id, failure }) => {
    if (!(await ctx.db.get('secretOutbox', id))) return null
    await ctx.db.delete('secretOutbox', id)
    if (failure !== undefined) logBackend('warn', 'email.secret_failed', `A secret email was not delivered: ${failure}.`)
    return null
  },
})

/**
 * The watchdog, every SECRET_WATCHDOG_MS while the row waits: an attempt
 * that was due a while ago and never settled (its run was lost) gets
 * another run. One that is waiting out a retry is left to it.
 */
export const watchSecret = internalMutation({
  args: { id: v.id('secretOutbox') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const row = await ctx.db.get('secretOutbox', id)
    if (!row) return null
    if (row.nextAttemptAt + SECRET_WATCHDOG_MS / 2 < Date.now()) {
      // A new generation: the lost run, should it surface, stops.
      const generation = row.generation + 1
      await ctx.db.patch('secretOutbox', id, { generation, nextAttemptAt: Date.now() })
      await ctx.scheduler.runAfter(0, internal.email.deliverSecret, { id, generation })
    }
    await ctx.scheduler.runAfter(SECRET_WATCHDOG_MS, internal.email.watchSecret, { id })
    return null
  },
})

/** A row's own expiry, run at its `expiresAt`: still there, it is deleted unsent. */
export const expireSecret = internalMutation({
  args: { id: v.id('secretOutbox') },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    if (!(await ctx.db.get('secretOutbox', id))) return null
    await ctx.db.delete('secretOutbox', id)
    logBackend('warn', 'email.secret_failed', 'A secret email was not delivered: its code expired first.')
    return null
  },
})

/** Reads within a few seconds share the provider's list and each body, so open pages, whatever addresses they ask, cost the provider (10 requests a second a team) one list and a retrieval per email between them. */
const inboxCache = createSandboxInboxCache()

/**
 * A test address's inbox: the mail test mode sent to it within the last hour,
 * newest first, read back from the email provider's own log of sent email
 * with the deployment's `EMAIL_API_KEY` (a key restricted to sending cannot
 * read it). Empty for any address that is not a provider test address, for
 * every address once test mode is off, and without a key. Nothing is kept
 * here: the provider's log is the inbox. A read is a list of the newest sent
 * emails and a retrieval of the newest one's body, and the answer is shared
 * for five seconds by everyone who asks for the address.
 * Exposed to the app as `components.backend.email.inbox`, and to the CLI as
 * `nuxt-backend email inbox`; the app decides whether to publish it
 * (`backend:getSandboxInbox`).
 */
export const inbox = action({
  args: { address: v.string() },
  returns: v.array(vSandboxMessage),
  handler: async (_ctx, { address }) => {
    // Only a deployment that says it is no production one: unset reads nothing either.
    if (env.BACKEND_ENVIRONMENT === undefined || isLive(env.BACKEND_ENVIRONMENT)) return []
    if (!isSandboxAddress(address) || !env.EMAIL_API_KEY) return []
    try {
      return await readSandboxMail({ apiKey: env.EMAIL_API_KEY, address, cache: inboxCache })
    }
    catch (error) {
      if (!(error instanceof SandboxInboxError)) throw error
      throw backendError('unavailable', { service: 'email', reason: 'provider_refused' }, `[nuxt-backend] ${error.message}`)
    }
  },
})

interface ProviderDelivery {
  status: DeliveryStatus
  errorMessage?: string | null
  bounced?: boolean
  complained: boolean
  failed?: boolean
  deliveryDelayed?: boolean
  opened?: boolean
  clicked?: boolean
}

function delivery(email: ProviderDelivery) {
  return {
    status: email.status,
    errorMessage: email.errorMessage ?? null,
    bounced: Boolean(email.bounced),
    complained: email.complained,
    failed: Boolean(email.failed),
    deliveryDelayed: Boolean(email.deliveryDelayed),
    opened: Boolean(email.opened),
    clicked: Boolean(email.clicked),
  }
}

/**
 * Note an email sequence by its workflow's name, with `sweepAt` as the next
 * time its finished runs are removed. `false`, and nothing written, while an
 * earlier time is still ahead: that sweep covers them.
 */
export const noteSequence = mutation({
  args: { name: v.string(), sweepAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { name, sweepAt }) => {
    const settings = await ctx.db.query('emailSettings').first()
    const noted = settings?.sequences ?? []
    if (noted.some(sequence => sequence.name === name && sequence.sweepAt > Date.now())) return false
    const sequences = [...noted.filter(sequence => sequence.name !== name), { name, sweepAt }]
    if (settings) await ctx.db.patch('emailSettings', settings._id, { sequences })
    else await ctx.db.insert('emailSettings', { sequences })
    return true
  },
})

/** The workflow name of each email sequence the app has sent from. */
export const sequences = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const settings = await ctx.db.query('emailSettings').first()
    return (settings?.sequences ?? []).map(sequence => sequence.name)
  },
})

/** Delivery status for a sent email (waiting → queued → sent → delivered/bounced/…). */
export const status = query({
  args: { emailId: v.string() },
  returns: vEmailStatus,
  handler: async (ctx, args) => {
    const email = await ctx.runQuery(provider.getStatus, { emailId: args.emailId })
    return email && delivery(email)
  },
})

/** Every entry of `fields` that is not `undefined` — a return value carries no undefined fields. */
function defined<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<T>
}

/**
 * A sent email's record: what was sent (the same fields `send` takes, with
 * the recipients normalised to lists), its delivery state and its timestamps.
 */
export const get = query({
  args: { emailId: v.string() },
  returns: v.union(v.object({
    from: v.string(),
    to: v.array(v.string()),
    cc: v.optional(v.array(v.string())),
    bcc: v.optional(v.array(v.string())),
    subject: sendArgs.subject,
    replyTo: v.array(v.string()),
    html: sendArgs.html,
    text: sendArgs.text,
    template: sendArgs.template,
    headers: sendArgs.headers,
    ...deliveryFields,
    createdAt: v.number(),
    finalizedAt: v.number(),
  }), v.null()),
  handler: async (ctx, args) => {
    const email = await ctx.runQuery(provider.get, { emailId: args.emailId })
    if (!email) return null
    // The provider stores cc/bcc but leaves them out of its declared type.
    const copies = email as { cc?: string[], bcc?: string[] }
    return {
      from: email.from,
      to: email.to,
      replyTo: email.replyTo,
      ...delivery(email),
      createdAt: email.createdAt,
      finalizedAt: email.finalizedAt,
      ...defined({
        cc: copies.cc,
        bcc: copies.bcc,
        subject: email.subject,
        html: email.html,
        text: email.text,
        template: email.template,
        headers: email.headers,
      }),
    }
  },
})

/** Cancel a not-yet-sent email (no-op once Resend has sent it). */
export const cancel = mutation({
  args: { emailId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(provider.cancelEmail, { emailId: args.emailId })
    return null
  },
})

/**
 * A mutation that hands one of the provider's prune jobs to the scheduler and
 * returns at once: the provider batches and re-schedules itself until the
 * backlog is gone, so both prunes are safe to call from a cron.
 */
function scheduledCleanup(job: typeof provider.cleanupOldEmails) {
  return mutation({
    args: { olderThanMs: v.optional(v.number()) },
    returns: v.null(),
    handler: async (ctx, { olderThanMs }) => {
      await ctx.scheduler.runAfter(0, job, { olderThan: olderThanMs })
      return null
    },
  })
}

/**
 * Prune finalized emails (delivered, bounced, cancelled, failed …) older than
 * `olderThanMs` (the nested provider's default: 7 days) from the provider
 * component's tables. Scheduled rather than run inline — the provider batches
 * and re-schedules itself until the backlog is gone — so this returns at once
 * and is safe to call from a cron. Exposed as `components.backend.email.cleanup`.
 */
export const cleanup = scheduledCleanup(provider.cleanupOldEmails)

/**
 * Prune abandoned emails — created more than `olderThanMs` ago (the nested
 * provider's default: 30 days) and never finalized, e.g. because a delivery
 * webhook never arrived. Scheduled like {@link cleanup}. Exposed as
 * `components.backend.email.cleanupAbandoned`.
 */
export const cleanupAbandoned = scheduledCleanup(provider.cleanupAbandonedEmails)

/**
 * The event types the nested provider component tracks against sent-email
 * records (delivery status behind `useEmailStatus`). Everything else the
 * provider can send (`contact.*`, `domain.*`, scheduling events) is verified
 * here too and dispatched to the app's typed handlers — just not
 * status-tracked.
 */
const TRACKED_EMAIL_EVENTS = new Set([
  'email.sent',
  'email.delivered',
  'email.delivery_delayed',
  'email.complained',
  'email.bounced',
  'email.opened',
  'email.clicked',
  'email.failed',
])

/**
 * Verify, claim and track an email-provider event webhook. The mounting app
 * routes its public `/email/events` endpoint here (via
 * `backend.email.webhookHandler`), passing the raw body + headers.
 *
 * In order, nothing of the body read before its signature verifies (S6):
 *
 * - No `EMAIL_WEBHOOK_SECRET` → `503` (never silent acceptance).
 * - A signature that verifies under none of the rotation accept-list's
 *   secrets → `403`. The one webhook verifier (`core/webhook-signatures.ts`,
 *   Standard Webhooks, which Svix's scheme is) refuses a timestamp more than
 *   five minutes off either way, so a stale replay fails here.
 * - Verified: the delivery is claimed under its signed `svix-id` (S7,
 *   `webhooks.claim`). Claimed already and settled → `200`; claimed and
 *   still running → `409`, so the provider tries again later.
 * - Claimed now: the 8 status-tracked `email.*` types update the email's
 *   delivery record (making `useEmailStatus()` reactive), and it answers
 *   `202` with the parsed type, so the app layer dispatches its handlers
 *   and settles the claim. A tracking update that throws answers `500`
 *   with the claim still leased, for the app layer to give up.
 *
 * Every answer past the signature carries the verified id.
 */
const vWebhookAnswer = v.object({ status: v.number(), body: v.string(), type: v.optional(v.string()), deliveryId: v.optional(v.string()), lease: v.optional(v.number()) })

export const handleWebhook = action({
  args: { body: v.string(), headers: v.record(v.string(), v.string()) },
  returns: vWebhookAnswer,
  // Annotated: the answer carries the claim's lease, which TypeScript cannot infer through `internal`.
  handler: async (ctx, args): Promise<Infer<typeof vWebhookAnswer>> => {
    const secrets = (env.EMAIL_WEBHOOK_SECRET ?? '')
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean)
    if (secrets.length === 0) {
      return { status: 503, body: 'Webhook secret not configured' }
    }

    const deliveryId = verifiedWebhookId(secrets, args.body, args.headers)
    if (deliveryId === null) {
      return { status: 403, body: 'Invalid signature' }
    }

    // The verifier parses nothing, so the event is parsed here, from the
    // body it verified. An authentic body that is not JSON carries no event
    // type and takes the unknown-event path in the app layer.
    let payload: unknown
    try {
      payload = JSON.parse(args.body)
    }
    catch {
      // Authentic but not JSON: no event type.
    }

    const type = typeof (payload as { type?: unknown } | null)?.type === 'string'
      ? (payload as { type: string }).type
      : undefined
    const claimed = await ctx.runMutation(internal.webhooks.claim, { service: 'email', deliveryId, sender: 'resend', ...(type === undefined ? {} : { type }) })
    if (claimed.status === 'duplicate') return { status: 200, body: 'Already processed', type, deliveryId }
    if (claimed.status === 'in_flight') return { status: 409, body: 'Delivery in progress', type, deliveryId }
    const { lease } = claimed
    if (type && TRACKED_EMAIL_EVENTS.has(type)) {
      // The exact call the provider component's own webhook handler makes
      // after ITS verification — forwarding pre-verified events skips the
      // duplicate check (and its missing-secret throw). Pinned by tests.
      try {
        await ctx.runMutation(provider.handleEmailEvent, { event: payload })
      }
      catch (error) {
        logBackend('error', 'webhook.tracking_failed', 'An email delivery event could not update its email\'s status; the provider will send it again.', error)
        return { status: 500, body: '', type, deliveryId, lease }
      }
    }
    return { status: 202, body: '', type, deliveryId, lease }
  },
})
