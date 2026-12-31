import { vOnCompleteArgs, Workpool } from '@convex-dev/workpool'
import { type FunctionHandle, paginationOptsValidator, paginationResultValidator } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { components, internal } from './_generated/api.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { env, internalAction, internalMutation, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { isLive } from '../../core/environment.js'
import { backendError } from '../../core/errors.js'
import { logBackend } from '../../core/log.js'
import { isLoopbackUrl } from '../../core/loopback.js'
import { publicUrlProblem } from '../../core/public-url.js'
import { clip } from '../../core/text.js'
import { batchFor, healthAfter, newWebhookSecret, nextTry, vWebhookAttempt, vWebhookDelivery, vWebhookDeliveryStatus, vWebhookEndpoint, vWebhookResult, WEBHOOK_ATTEMPTS_KEPT, WEBHOOK_BODY_MAX, WEBHOOK_ENDPOINTS_MAX, WEBHOOK_FAILING_MAX_MS, WEBHOOK_LOG_RETENTION_MS, WEBHOOK_SECRET_OVERLAP_MAX_MS, WEBHOOK_STRUGGLING_AFTER, WEBHOOK_TEST_EVENT, type WebhookHealth, webhookName } from '../../webhooks/rules.js'

/**
 * Outgoing webhooks: the component's half of `backend.webhooks`. A workspace
 * gives an address and the events it wants there; the app sends an event, and
 * every address that listens gets it, signed, and tried again for about
 * three days until it answers `2xx`.
 *
 * `send` writes the event and one delivery for each address in the caller's
 * transaction, so an event is sent exactly when the work it tells of was
 * committed. Then each address has a line of its own (`outgoingLines`): one
 * round of deliveries at a time runs in a pool shared by all of them, and
 * goes to the end of the queue when more is due, so one customer's slow
 * server holds up nobody else's. A round is an action that reads what is due
 * (`take`), checks the address and posts; what it answers, or that it never
 * did, comes back through the pool (`settled`), which sets each delivery's
 * next try. Nothing runs while nothing is due.
 *
 * A delivery may arrive twice (an answer lost on the way back), and in any
 * order. Its `webhook-id` is the same on every try, for the receiver to tell.
 *
 * Every function here takes the workspace it runs for and refuses another
 * one's address or delivery as if it were not there.
 */

/** Requests to customers' servers: a pool of its own, so a slow one never holds up the package's other work. */
const pool = new Workpool(components.outgoingPool, { maxParallelism: 10, retryActionsByDefault: false })

/** Rows one batch of a longer write handles before it hands the rest to a fresh transaction. */
const BATCH = 200

/** The most deliveries one page of the log holds. */
const PAGE_MAX = 100

/** The longest description of an address. */
const DESCRIPTION_MAX = 200

/** A round that has not come back after this is taken for lost: far longer than an action runs. */
const LOST_ROUND_MS = 60 * 60 * 1000

type Endpoint = Doc<'outgoingEndpoints'>
type Line = Doc<'outgoingLines'>

/** Whether addresses on this machine are let through: only where the deployment itself runs on it. */
const onThisMachine = () => env.BACKEND_ENVIRONMENT === 'development' && isLoopbackUrl(env.CONVEX_CLOUD_URL)

/** What an address given here is marked with: `live` on production. */
const givenHere = () => (isLive(env.BACKEND_ENVIRONMENT) ? true as const : undefined)

/**
 * Why nothing is sent to an address, or `undefined`. One that was given on
 * production is off on every other deployment: a backup of production, put
 * into a dev deployment to try it, must not call real customers. Read at each
 * step and never written, so production sends again whatever its environment
 * said for a while.
 */
const offOf = ({ off, live }: Endpoint) => off ?? (live && !isLive(env.BACKEND_ENVIRONMENT) ? 'copied' as const : undefined)

/** Refuse an address nothing may be sent to. */
function checkUrl(url: string): void {
  const reason = publicUrlProblem(url, { local: onThisMachine() })
  if (reason) throw backendError('invalid_input', { field: 'url', reason }, `[nuxt-backend] webhooks: an address needs to be https on a public host (${reason}).`)
}

/** A description as it is kept: `undefined` for an empty one. */
const describedAs = (description: string | null | undefined) => (description?.trim() ? clip(description.trim(), DESCRIPTION_MAX) : undefined)

/** A workspace's own address, or `null`. */
async function ownEndpoint(ctx: QueryCtx, workspaceId: string, endpointId: string): Promise<Endpoint | null> {
  const id = ctx.db.normalizeId('outgoingEndpoints', endpointId)
  const endpoint = id ? await ctx.db.get('outgoingEndpoints', id) : null
  return endpoint?.workspaceId === workspaceId ? endpoint : null
}

/** A workspace's own address, or the refusal. */
async function endpointOf(ctx: QueryCtx, workspaceId: string, endpointId: string): Promise<Endpoint> {
  const endpoint = await ownEndpoint(ctx, workspaceId, endpointId)
  if (!endpoint) throw backendError('invalid_input', { field: 'endpointId', reason: 'unknown' }, '[nuxt-backend] webhooks: the workspace has no address with this id.')
  return endpoint
}

/** A workspace's own delivery with its address, or `null`. */
async function deliveryOf(ctx: QueryCtx, workspaceId: string, deliveryId: string): Promise<{ delivery: Doc<'outgoingDeliveries'>, endpoint: Endpoint } | null> {
  const id = ctx.db.normalizeId('outgoingDeliveries', deliveryId)
  const delivery = id ? await ctx.db.get('outgoingDeliveries', id) : null
  const endpoint = delivery ? await ctx.db.get('outgoingEndpoints', delivery.endpointId) : null
  return delivery && endpoint?.workspaceId === workspaceId ? { delivery, endpoint } : null
}

const endpointsOf = (ctx: QueryCtx, workspaceId: string) => ctx.db.query('outgoingEndpoints').withIndex('workspaceId', q => q.eq('workspaceId', workspaceId)).take(WEBHOOK_ENDPOINTS_MAX)

const lineOf = (ctx: QueryCtx, endpointId: Id<'outgoingEndpoints'>) => ctx.db.query('outgoingLines').withIndex('endpointId', q => q.eq('endpointId', endpointId)).unique()

/** An address as its workspace reads it: never its secret. */
async function readEndpoint(ctx: QueryCtx, endpoint: Endpoint): Promise<Infer<typeof vWebhookEndpoint>> {
  const { _id, _creationTime, url, events, description } = endpoint
  const off = offOf(endpoint)
  const { failures = 0, failingSince } = off ? {} : await lineOf(ctx, _id) ?? {}
  return {
    id: _id,
    url,
    events,
    ...(description ? { description } : {}),
    ...(off ? { off } : {}),
    ...(failingSince !== undefined && failures >= WEBHOOK_STRUGGLING_AFTER ? { failingSince } : {}),
    createdAt: _creationTime,
  }
}

/** A delivery as the log reads it. */
function readDelivery({ _id, _creationTime, endpointId, eventId, type, status, nextTryAt, attempts }: Doc<'outgoingDeliveries'>): Infer<typeof vWebhookDelivery> {
  return { id: _id, endpointId, eventId, type, status, createdAt: _creationTime, ...(nextTryAt === undefined ? {} : { nextTryAt }), attempts }
}

/** Add an address. Its signing secret is in the answer, and nowhere after it. */
export const addEndpoint = mutation({
  args: { workspaceId: v.string(), url: v.string(), events: v.array(v.string()), description: v.optional(v.string()), notice: v.optional(v.string()) },
  returns: v.object({ endpoint: vWebhookEndpoint, secret: v.string() }),
  handler: async (ctx, { workspaceId, url, events, description, notice }) => {
    checkUrl(url)
    const taken = await endpointsOf(ctx, workspaceId)
    if (taken.length >= WEBHOOK_ENDPOINTS_MAX) throw backendError('invalid_input', { field: 'url', reason: 'too_many_webhooks' }, `[nuxt-backend] webhooks: a workspace has at most ${WEBHOOK_ENDPOINTS_MAX} addresses.`)
    const secret = newWebhookSecret()
    const note = describedAs(description)
    const id = await ctx.db.insert('outgoingEndpoints', { workspaceId, url, events: [...new Set(events)], ...(note ? { description: note } : {}), secret, live: givenHere(), notice })
    await ctx.db.insert('outgoingLines', { endpointId: id, taken: [], failures: 0 })
    return { endpoint: await readEndpoint(ctx, (await ctx.db.get('outgoingEndpoints', id))!), secret }
  },
})

/** A workspace's addresses, oldest first. */
export const listEndpoints = query({
  args: { workspaceId: v.string() },
  returns: v.array(vWebhookEndpoint),
  handler: async (ctx, { workspaceId }) => Promise.all((await endpointsOf(ctx, workspaceId)).map(endpoint => readEndpoint(ctx, endpoint))),
})

/** Another server, or the old one said to be mended: its failures say nothing any more, and what waits goes out. */
async function startOver(ctx: MutationCtx, endpointId: Id<'outgoingEndpoints'>): Promise<void> {
  const line = await lineOf(ctx, endpointId)
  if (line) await ctx.db.patch('outgoingLines', line._id, { failures: 0, failingSince: undefined, lastFailureAt: undefined, holdUntil: undefined })
  await ctx.scheduler.runAfter(0, internal.outgoing.wake, { endpointIds: [endpointId] })
}

/**
 * Change an address, what it listens to or its description (`null` clears
 * it), or turn it off and on again with `paused`. Turning it on forgets how
 * it failed; what waited for it when it went off has been given up, and is
 * sent again with `replayFailed`. One that went off by itself is on again
 * once its URL is changed: that says nothing of the new one. One that came
 * with a copy of production's data is this deployment's own once it is turned
 * on or its URL is changed.
 */
export const updateEndpoint = mutation({
  args: { workspaceId: v.string(), endpointId: v.string(), url: v.optional(v.string()), events: v.optional(v.array(v.string())), description: v.optional(v.union(v.string(), v.null())), paused: v.optional(v.boolean()), notice: v.optional(v.string()) },
  returns: vWebhookEndpoint,
  handler: async (ctx, { workspaceId, endpointId, url, events, description, paused, notice }) => {
    const endpoint = await endpointOf(ctx, workspaceId, endpointId)
    const moved = url !== undefined && url !== endpoint.url
    if (moved) checkUrl(url)
    const turnsOn = paused === false || (moved && !paused && endpoint.off !== 'paused')
    await ctx.db.patch('outgoingEndpoints', endpoint._id, {
      ...(moved ? { url } : {}),
      ...(moved || turnsOn ? { live: givenHere() } : {}),
      ...(events ? { events: [...new Set(events)] } : {}),
      ...(description === undefined ? {} : { description: describedAs(description) }),
      ...(turnsOn ? { off: undefined } : {}),
      ...(notice ? { notice } : {}),
    })
    if (paused && !endpoint.off) await turnOff(ctx, endpoint, 'paused')
    if (moved || turnsOn) await startOver(ctx, endpoint._id)
    return readEndpoint(ctx, (await ctx.db.get('outgoingEndpoints', endpoint._id))!)
  },
})

/** Remove an address, and the log of what was sent to it. */
export const removeEndpoint = mutation({
  args: { workspaceId: v.string(), endpointId: v.string() },
  returns: v.null(),
  handler: async (ctx, { workspaceId, endpointId }) => {
    const { _id } = await endpointOf(ctx, workspaceId, endpointId)
    await dropEndpoint(ctx, _id)
    await ctx.scheduler.runAfter(0, internal.outgoing.dropDeliveries, { endpointId: _id })
    return null
  },
})

/** An address and its line go; its deliveries are the caller's to remove. */
async function dropEndpoint(ctx: MutationCtx, endpointId: Id<'outgoingEndpoints'>): Promise<void> {
  const line = await lineOf(ctx, endpointId)
  if (line) await ctx.db.delete('outgoingLines', line._id)
  await ctx.db.delete('outgoingEndpoints', endpointId)
}

/** The deliveries of an address that is gone, a batch at a time. */
export const dropDeliveries = internalMutation({
  args: { endpointId: v.id('outgoingEndpoints') },
  returns: v.null(),
  handler: async (ctx, { endpointId }) => {
    const rows = await ctx.db.query('outgoingDeliveries').withIndex('endpointId', q => q.eq('endpointId', endpointId)).take(BATCH)
    for (const row of rows) await ctx.db.delete('outgoingDeliveries', row._id)
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.outgoing.dropDeliveries, { endpointId })
    return null
  },
})

/**
 * Give an address a new signing secret, in the answer and nowhere after it.
 * The old one signs beside it for `overlapMs`, so a receiver changes over
 * without missing a delivery; `0` ends it now, for one that leaked.
 */
export const rotateSecret = mutation({
  args: { workspaceId: v.string(), endpointId: v.string(), overlapMs: v.number() },
  returns: v.object({ secret: v.string() }),
  handler: async (ctx, { workspaceId, endpointId, overlapMs }) => {
    const endpoint = await endpointOf(ctx, workspaceId, endpointId)
    const overlap = Math.min(Math.max(overlapMs, 0), WEBHOOK_SECRET_OVERLAP_MAX_MS)
    const secret = newWebhookSecret()
    await ctx.db.patch('outgoingEndpoints', endpoint._id, { secret, previousSecret: overlap > 0 ? { secret: endpoint.secret, until: Date.now() + overlap } : undefined })
    return { secret }
  },
})

/** Whether an address is to get an event. */
const listens = (endpoint: Endpoint, type: string) => !offOf(endpoint) && (endpoint.events.length === 0 || endpoint.events.includes(type))

/** Write one event and its delivery to each address, and wake their lines once this commits. */
async function sendTo(ctx: MutationCtx, event: { workspaceId: string, type: string, body: string, key?: string }, endpoints: Endpoint[]): Promise<Id<'outgoingEvents'>> {
  const eventId = await ctx.db.insert('outgoingEvents', { ...event, deliveries: endpoints.length })
  const now = Date.now()
  for (const { _id: endpointId } of endpoints) {
    await ctx.db.insert('outgoingDeliveries', { endpointId, eventId, type: event.type, status: 'pending', tries: 0, nextTryAt: now, attempts: [] })
  }
  await ctx.scheduler.runAfter(0, internal.outgoing.wake, { endpointIds: endpoints.map(endpoint => endpoint._id) })
  return eventId
}

const vSent = v.object({ eventId: v.union(v.string(), v.null()), deliveries: v.number() })

/**
 * Send an event to every address of the workspace that listens to it, in the
 * caller's transaction. Nothing is written when none does (`eventId: null`).
 * A second call with one `key` answers the first one's event and sends
 * nothing, for as long as the log keeps it.
 */
export const send = mutation({
  args: { workspaceId: v.string(), type: v.string(), body: v.string(), key: v.optional(v.string()) },
  returns: vSent,
  handler: async (ctx, { workspaceId, type, body, key }) => {
    if (new TextEncoder().encode(body).length > WEBHOOK_BODY_MAX) throw backendError('invalid_input', { field: 'data', reason: 'too_large' }, `[nuxt-backend] webhooks.send: an event is at most ${WEBHOOK_BODY_MAX / 1024} KiB. Send ids, and let the receiver read the rest.`)
    if (key !== undefined) {
      const sent = await ctx.db.query('outgoingEvents').withIndex('workspaceId_key', q => q.eq('workspaceId', workspaceId).eq('key', key)).first()
      if (sent) return { eventId: sent._id, deliveries: sent.deliveries }
    }
    const endpoints = (await endpointsOf(ctx, workspaceId)).filter(endpoint => listens(endpoint, type))
    if (endpoints.length === 0) return { eventId: null, deliveries: 0 }
    return { eventId: await sendTo(ctx, { workspaceId, type, body, ...(key === undefined ? {} : { key }) }, endpoints), deliveries: endpoints.length }
  },
})

/** Send the test event to one address, whatever it listens to. Refused (`not_ready`) while the address is off. */
export const sendTest = mutation({
  args: { workspaceId: v.string(), endpointId: v.string(), body: v.string() },
  returns: v.object({ deliveryId: v.string() }),
  handler: async (ctx, { workspaceId, endpointId, body }) => {
    const endpoint = await endpointOf(ctx, workspaceId, endpointId)
    refuseOff(endpoint)
    const eventId = await sendTo(ctx, { workspaceId, type: WEBHOOK_TEST_EVENT, body }, [endpoint])
    const delivery = await ctx.db.query('outgoingDeliveries').withIndex('eventId', q => q.eq('eventId', eventId)).unique()
    return { deliveryId: delivery!._id }
  },
})

/** Refuse a send to an address that is off. */
function refuseOff(endpoint: Endpoint): void {
  if (offOf(endpoint)) throw backendError('not_ready', { reason: 'webhook_off' }, '[nuxt-backend] webhooks: the address is off. Turn it on first (`updateEndpoint` with `paused: false`).')
}

/** The deliveries to one address, newest first, all of them or those of one status. An address the workspace does not have, or no longer has, was sent nothing: a page that shows its log as it goes reads that, not a refusal. */
export const listDeliveries = query({
  args: { workspaceId: v.string(), endpointId: v.string(), status: v.optional(vWebhookDeliveryStatus), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(vWebhookDelivery),
  handler: async (ctx, { workspaceId, endpointId, status, paginationOpts }) => {
    const _id = (await ownEndpoint(ctx, workspaceId, endpointId))?._id
    if (!_id) return { page: [], isDone: true, continueCursor: '' }
    const rows = ctx.db.query('outgoingDeliveries')
    const range = status
      ? rows.withIndex('endpointId_status', q => q.eq('endpointId', _id).eq('status', status))
      : rows.withIndex('endpointId', q => q.eq('endpointId', _id))
    const page = await range.order('desc').paginate({ ...paginationOpts, numItems: Math.max(1, Math.min(Math.floor(paginationOpts.numItems), PAGE_MAX)) })
    return { ...page, page: page.page.map(readDelivery) }
  },
})

/** One delivery with the exact text it sends, or `null` for one the log no longer holds. */
export const getDelivery = query({
  args: { workspaceId: v.string(), deliveryId: v.string() },
  returns: v.union(v.null(), vWebhookDelivery.extend({ body: v.string() })),
  handler: async (ctx, { workspaceId, deliveryId }) => {
    const found = await deliveryOf(ctx, workspaceId, deliveryId)
    const event = found ? await ctx.db.get('outgoingEvents', found.delivery.eventId) : null
    return found && event ? { ...readDelivery(found.delivery), body: event.body } : null
  },
})

/** A delivery starts over: due now, all its tries before it, under the same `webhook-id`. */
async function again(ctx: MutationCtx, deliveryId: Id<'outgoingDeliveries'>, now: number): Promise<void> {
  await ctx.db.patch('outgoingDeliveries', deliveryId, { status: 'pending', tries: 0, nextTryAt: now })
}

/** Send one delivery again, whatever became of it. */
export const replay = mutation({
  args: { workspaceId: v.string(), deliveryId: v.string() },
  returns: v.null(),
  handler: async (ctx, { workspaceId, deliveryId }) => {
    const found = await deliveryOf(ctx, workspaceId, deliveryId)
    if (!found) throw backendError('invalid_input', { field: 'deliveryId', reason: 'unknown' }, '[nuxt-backend] webhooks.replay: the log holds no delivery of the workspace with this id.')
    refuseOff(found.endpoint)
    await again(ctx, found.delivery._id, Date.now())
    await ctx.scheduler.runAfter(0, internal.outgoing.wake, { endpointIds: [found.endpoint._id] })
    return null
  },
})

/** Send every failed delivery to one address again, from `since` on: what it missed while it was down. */
export const replayFailed = mutation({
  args: { workspaceId: v.string(), endpointId: v.string(), since: v.number() },
  returns: v.null(),
  handler: async (ctx, { workspaceId, endpointId, since }) => {
    const endpoint = await endpointOf(ctx, workspaceId, endpointId)
    refuseOff(endpoint)
    await ctx.scheduler.runAfter(0, internal.outgoing.recover, { endpointId: endpoint._id, since, before: Date.now() })
    return null
  },
})

/** A batch of `replayFailed`: each leaves the failed ones, so the next batch reads from the start. */
export const recover = internalMutation({
  args: { endpointId: v.id('outgoingEndpoints'), since: v.number(), before: v.number() },
  returns: v.null(),
  handler: async (ctx, { endpointId, since, before }) => {
    const endpoint = await ctx.db.get('outgoingEndpoints', endpointId)
    if (!endpoint || offOf(endpoint)) return null
    const rows = await ctx.db.query('outgoingDeliveries').withIndex('endpointId_status', q => q.eq('endpointId', endpointId).eq('status', 'failed').gte('_creationTime', since).lte('_creationTime', before)).take(BATCH)
    const now = Date.now()
    for (const row of rows) await again(ctx, row._id, now)
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.outgoing.recover, { endpointId, since, before })
    await ctx.scheduler.runAfter(0, internal.outgoing.wake, { endpointIds: [endpointId] })
    return null
  },
})

/** Turn an address off, and give up what waits for it. */
async function turnOff(ctx: MutationCtx, endpoint: Endpoint, off: NonNullable<Endpoint['off']>): Promise<void> {
  await ctx.db.patch('outgoingEndpoints', endpoint._id, { off })
  await ctx.scheduler.runAfter(0, internal.outgoing.giveUp, { endpointId: endpoint._id })
}

/** What waits for an address that went off has failed, a batch at a time, until it is on again. */
export const giveUp = internalMutation({
  args: { endpointId: v.id('outgoingEndpoints') },
  returns: v.null(),
  handler: async (ctx, { endpointId }) => {
    const endpoint = await ctx.db.get('outgoingEndpoints', endpointId)
    if (!endpoint?.off) return null
    const rows = await ctx.db.query('outgoingDeliveries').withIndex('endpointId_status', q => q.eq('endpointId', endpointId).eq('status', 'pending')).take(BATCH)
    for (const row of rows) await ctx.db.patch('outgoingDeliveries', row._id, { status: 'failed', nextTryAt: undefined })
    if (rows.length === BATCH) await ctx.scheduler.runAfter(0, internal.outgoing.giveUp, { endpointId })
    return null
  },
})

/** The oldest due delivery of an address decides when its line goes on. */
const nextOf = (ctx: QueryCtx, endpointId: Id<'outgoingEndpoints'>) =>
  ctx.db.query('outgoingDeliveries').withIndex('endpointId_status_nextTryAt', q => q.eq('endpointId', endpointId).eq('status', 'pending')).first()

/**
 * Move a line on: a round into the pool when something is due, else a look
 * at the time the next try is, else nothing. `patch` is what the caller
 * changes of the line in the same write.
 */
async function advance(ctx: MutationCtx, line: Line, patch: Partial<Line> = {}): Promise<void> {
  const now = Date.now()
  const { endpointId, wakeAt, holdUntil } = { ...line, ...patch }
  const endpoint = await ctx.db.get('outgoingEndpoints', endpointId)
  const next = endpoint && !offOf(endpoint) ? await nextOf(ctx, endpointId) : null
  if (!next) return void await ctx.db.patch('outgoingLines', line._id, patch)
  const at = Math.max(next.nextTryAt ?? now, holdUntil ?? 0)
  if (at <= now) {
    await pool.enqueueAction(ctx, internal.outgoing.run, { endpointId }, { onComplete: internal.outgoing.settled, context: { endpointId } })
    return void await ctx.db.patch('outgoingLines', line._id, { ...patch, queuedAt: now })
  }
  // A look already scheduled for then, or before, is enough: it comes back here.
  if (wakeAt !== undefined && wakeAt > now && wakeAt <= at) return void await ctx.db.patch('outgoingLines', line._id, patch)
  await ctx.scheduler.runAt(at, internal.outgoing.wake, { endpointIds: [endpointId] })
  await ctx.db.patch('outgoingLines', line._id, { ...patch, wakeAt: at })
}

/** Look at the lines of some addresses: something was sent, or a next try is due. A line whose round is out goes on when it settles. */
export const wake = internalMutation({
  args: { endpointIds: v.array(v.id('outgoingEndpoints')) },
  returns: v.null(),
  handler: async (ctx, { endpointIds }) => {
    for (const endpointId of endpointIds) {
      const line = await lineOf(ctx, endpointId)
      if (line && (line.queuedAt === undefined || Date.now() - line.queuedAt > LOST_ROUND_MS)) await advance(ctx, line)
    }
    return null
  },
})

/**
 * After a backup was put back: give every address the app's `notice`, a page
 * at a time, and look at its line. No look that was scheduled is in a copy,
 * and a round that was out may never answer: its line goes on once it counts
 * as lost.
 */
export const resume = internalMutation({
  args: { notice: v.optional(v.string()), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { notice, cursor }) => {
    const { page, isDone, continueCursor } = await ctx.db.query('outgoingEndpoints').paginate({ cursor, numItems: BATCH })
    for (const { _id } of page) {
      await ctx.db.patch('outgoingEndpoints', _id, { notice })
      const line = await lineOf(ctx, _id)
      if (!line) continue
      await ctx.db.patch('outgoingLines', line._id, { wakeAt: undefined })
      await ctx.scheduler.runAt(line.queuedAt === undefined ? Date.now() : line.queuedAt + LOST_ROUND_MS + 1, internal.outgoing.wake, { endpointIds: [_id] })
    }
    if (!isDone) await ctx.scheduler.runAfter(0, internal.outgoing.resume, { notice, cursor: continueCursor })
    return null
  },
})

const vRound = v.object({
  url: v.string(),
  secrets: v.array(v.string()),
  local: v.boolean(),
  deliveries: v.array(v.object({ id: v.id('outgoingDeliveries'), eventId: v.string(), body: v.string() })),
})

/** What a round is to send: the oldest due deliveries, noted on the line, and what it takes to sign them. `null` when there is nothing to do. */
export const take = internalMutation({
  args: { endpointId: v.id('outgoingEndpoints') },
  returns: v.union(v.null(), vRound),
  handler: async (ctx, { endpointId }) => {
    const [endpoint, line] = await Promise.all([ctx.db.get('outgoingEndpoints', endpointId), lineOf(ctx, endpointId)])
    if (!endpoint || offOf(endpoint) || !line) return null
    const now = Date.now()
    const due = await ctx.db.query('outgoingDeliveries').withIndex('endpointId_status_nextTryAt', q => q.eq('endpointId', endpointId).eq('status', 'pending').lte('nextTryAt', now)).take(batchFor(line.failures))
    if (due.length === 0) return null
    await ctx.db.patch('outgoingLines', line._id, { taken: due.map(delivery => delivery._id) })
    const deliveries = await Promise.all(due.map(async delivery => ({ id: delivery._id, eventId: delivery.eventId, body: (await ctx.db.get('outgoingEvents', delivery.eventId))?.body ?? '' })))
    const { secret, previousSecret } = endpoint
    return { url: endpoint.url, secrets: [secret, ...(previousSecret && previousSecret.until > now ? [previousSecret.secret] : [])], local: onThisMachine(), deliveries }
  },
})

const vAnswer = vWebhookAttempt.extend({ id: v.id('outgoingDeliveries'), result: vWebhookResult, retryAfterMs: v.optional(v.number()) })
type Answer = Infer<typeof vAnswer>

/** One round to one address: check it, then post what is due, all at once. */
export const run = internalAction({
  args: { endpointId: v.id('outgoingEndpoints') },
  returns: v.array(vAnswer),
  handler: async (ctx, { endpointId }): Promise<Answer[]> => {
    const round: Infer<typeof vRound> | null = await ctx.runMutation(internal.outgoing.take, { endpointId })
    if (!round) return []
    // The signing library loads here alone, not with every query of this file.
    const { addressRefusal, postWebhook } = await import('../../webhooks/send.js')
    const { url, secrets, local, deliveries } = round
    const refusal = await addressRefusal(url, { local })
    return Promise.all(deliveries.map(async ({ id, eventId, body }) => ({ id, ...(refusal ? { result: refusal, at: Date.now(), duration: 0 } : await postWebhook({ url, id: eventId, body, secrets })) })))
  },
})

/** Write one try into the log, and what becomes of its delivery: received, tried again, or given up. */
async function settleOne(ctx: MutationCtx, { id, retryAfterMs, ...attempt }: Answer, now: number): Promise<void> {
  const delivery = await ctx.db.get('outgoingDeliveries', id)
  if (!delivery) return
  const attempts = [...delivery.attempts, attempt].slice(-WEBHOOK_ATTEMPTS_KEPT)
  const tries = delivery.tries + 1
  if (attempt.result === 'ok') return void await ctx.db.patch('outgoingDeliveries', id, { attempts, tries, status: 'delivered', nextTryAt: undefined })
  // Given up meanwhile (its address was turned off): the try is on record, and that is all.
  const next = delivery.status === 'pending' && attempt.result !== 'gone' ? nextTry(tries, now, retryAfterMs) : null
  await ctx.db.patch('outgoingDeliveries', id, { attempts, tries, status: next === null ? 'failed' : 'pending', nextTryAt: next ?? undefined })
}

/** Why an address goes off after a round, or `undefined`. */
function offAfter(answers: Answer[], { failingSince }: WebhookHealth, now: number): 'gone' | 'failing' | undefined {
  if (answers.some(answer => answer.result === 'gone')) return 'gone'
  return failingSince !== undefined && now - failingSince >= WEBHOOK_FAILING_MAX_MS ? 'failing' : undefined
}

/** Have the app tell the workspace that an address went off by itself. One that can't be told is logged, and off all the same. */
async function tellOff(ctx: MutationCtx, endpoint: Endpoint, reason: 'gone' | 'failing'): Promise<void> {
  if (!endpoint.notice) return
  try {
    await ctx.scheduler.runAfter(0, endpoint.notice as FunctionHandle<'mutation'>, { workspaceId: endpoint.workspaceId, endpointId: endpoint._id, name: webhookName(endpoint), reason })
  }
  catch (error) {
    logBackend('warn', 'webhook.notice_failed', `The webhook address ${endpoint._id} went off, and its workspace was not told.`, error)
  }
}

/** A round came back, or was lost on the way: the log, the address's health, and the line's next step. */
export const settled = internalMutation({
  args: vOnCompleteArgs(v.object({ endpointId: v.id('outgoingEndpoints') })),
  handler: async (ctx, { context: { endpointId }, result }) => {
    const [endpoint, line] = await Promise.all([ctx.db.get('outgoingEndpoints', endpointId), lineOf(ctx, endpointId)])
    // Removed while the round was out: its log went with it.
    if (!endpoint || !line) return
    const now = Date.now()
    const answers: Answer[] = result.kind === 'success' ? result.returnValue as Answer[] : line.taken.map(id => ({ id, result: 'interrupted', at: now, duration: 0 }))
    for (const answer of answers) await settleOne(ctx, answer, now)
    const health = healthAfter(line, answers, now)
    const off = endpoint.off ? undefined : offAfter(answers, health, now)
    if (off) {
      logBackend('warn', 'webhook.endpoint_off', `The webhook address ${endpointId} was turned off: ${off === 'gone' ? 'it answered 410' : 'nothing was received for five days'}.`)
      await turnOff(ctx, endpoint, off)
      await tellOff(ctx, endpoint, off)
    }
    const { failures, failingSince, lastFailureAt, holdUntil } = health
    await advance(ctx, line, { queuedAt: undefined, taken: [], failures, failingSince, lastFailureAt, holdUntil })
  },
})

/** An erased workspace's part, one batch: its addresses, their log and every event it sent. `true` while rows are left. */
export async function eraseOutgoing(ctx: MutationCtx, workspaceIds: readonly string[], budget: number): Promise<boolean> {
  let left = budget
  for (const workspaceId of workspaceIds) {
    for (const { _id } of await endpointsOf(ctx, workspaceId)) {
      const rows = await ctx.db.query('outgoingDeliveries').withIndex('endpointId', q => q.eq('endpointId', _id)).take(left)
      for (const row of rows) await ctx.db.delete('outgoingDeliveries', row._id)
      left -= rows.length
      if (left <= 0) return true
      await dropEndpoint(ctx, _id)
    }
    // Its bodies are the large part: a tenth of the rows, so a batch stays within what a transaction reads.
    const events = await ctx.db.query('outgoingEvents').withIndex('workspaceId_key', q => q.eq('workspaceId', workspaceId)).take(Math.min(left, EVENT_BATCH))
    for (const event of events) await ctx.db.delete('outgoingEvents', event._id)
    left -= events.length
    if (left <= 0 || events.length === EVENT_BATCH) return true
  }
  return false
}

/** Events one batch reads: up to a quarter of a megabyte each. */
const EVENT_BATCH = 20

/** The rows an event past its time takes with it: its deliveries, one for each address it went to. */
export async function dropEventDeliveries(ctx: MutationCtx, eventId: Id<'outgoingEvents'>): Promise<void> {
  for (const row of await ctx.db.query('outgoingDeliveries').withIndex('eventId', q => q.eq('eventId', eventId)).take(WEBHOOK_ENDPOINTS_MAX)) await ctx.db.delete('outgoingDeliveries', row._id)
}

/** Before when an event is past its time. */
export const outgoingLogEnd = (now: number): number => now - WEBHOOK_LOG_RETENTION_MS
