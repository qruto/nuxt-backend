import type { FunctionReference, GenericActionCtx, GenericDataModel, PaginationOptions, PaginationResult } from 'convex/server'
import type { GenericValidator, Infer } from 'convex/values'
import { validate } from 'convex-helpers/validators'
import { backendError } from '../core/errors.js'
import { eventNameProblem, type vWebhookDelivery, type vWebhookEndpoint, WEBHOOK_SECRET_OVERLAP_MS, WEBHOOK_TEST_EVENT } from './rules.js'

// Outgoing webhooks, the app's side: `backend.webhooks`. The app names its
// events once, in `defineBackend({ webhooks: { events } })`; a workspace
// gives an address for the ones it wants; and `send` tells every one of its
// addresses. The addresses, the log and the sending itself are the
// component's (`components/backend/outgoing.ts`). Nothing here checks who is
// calling: these are for the app's own functions, whose tier (`member`,
// with the roles it lets in) has decided that, and each takes the workspace
// it runs for.

/** An event an app sends: what it is called for a person choosing it, and the shape of its `data`. */
export interface WebhookEventDefinition {
  /** What it says happened, for the person who chooses it: text, or a label key (`webhooks.stripFinished`). */
  label: string
  /** The shape of its `data`. `send` refuses anything else, so a receiver can count on it. */
  data?: GenericValidator
}

/** `defineBackend({ webhooks })`: the events a workspace's address can listen to. */
export interface WebhooksOptions {
  /**
   * The events by name, each with its label, or with its label and the shape
   * of its `data`. A name is words of letters, digits and underscores joined
   * by dots, the thing first and what happened to it after:
   * `strip.finished`. A name receivers listen to never changes its meaning:
   * add another one.
   */
  events: Record<string, string | WebhookEventDefinition>
}

/** An event as `backend.webhooks.events` lists it. */
export interface WebhookEvent {
  type: string
  label: string
}

/** An address of a workspace: where its events go. */
export type WebhookEndpoint = Infer<typeof vWebhookEndpoint>

/** One event to one address, as the log reads it: where it stands, and every try. */
export type OutgoingDelivery = Infer<typeof vWebhookDelivery>

/** What {@link BackendWebhooks.send} takes. */
export interface WebhookSend {
  workspaceId: string
  /** One of the events `defineBackend` names. */
  type: string
  /** What the receiver gets, as JSON: an object of ids and plain values, 256 KiB at most and best under 20. */
  data: object
  /** Sends the event once, however often the same key is used: for a function that may run again. The log remembers it for 30 days. */
  key?: string
}

type ReadCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>
type WriteCtx = Pick<GenericActionCtx<GenericDataModel>, 'runMutation'>

/**
 * `backend.webhooks`: tell a customer's own systems what happened. Each
 * function runs in a function of your own, which decides who may call it, and
 * takes the workspace it runs for: pass `ctx.workspace.id`, never an id from
 * the arguments. A change of an address that is not that workspace's is
 * refused (`invalid_input` on `endpointId`), and its log reads as empty.
 */
export interface BackendWebhooks {
  /** The events of `defineBackend({ webhooks })`, for a page where a person chooses them. */
  events: readonly WebhookEvent[]
  /**
   * Send an event to every address of a workspace that listens to it. In a
   * mutation it goes out once the mutation commits, and not at all when it
   * fails. An address that does not answer `2xx` gets it again, up to ten
   * times over about three days. Answers how many addresses it goes to, with
   * no `eventId` when that is none.
   */
  send: (ctx: WriteCtx, event: WebhookSend) => Promise<{ eventId: string | null, deliveries: number }>
  /**
   * Add an address: public and `https`, 20 a workspace at most. Without
   * `events` it gets every one. The answer holds its signing `secret`, which
   * no other function shows: the person copies it into their system now.
   */
  addEndpoint: (ctx: WriteCtx, endpoint: { workspaceId: string, url: string, events?: readonly string[], description?: string }) => Promise<{ endpoint: WebhookEndpoint, secret: string }>
  /** The workspace's addresses, oldest first. */
  listEndpoints: (ctx: ReadCtx, of: { workspaceId: string }) => Promise<WebhookEndpoint[]>
  /**
   * Change an address, what it listens to, or its description (`null`
   * clears it). `paused: true` turns it off, and gives up what still waited
   * for it; `paused: false` turns it on, also one that was turned off for
   * failing.
   */
  updateEndpoint: (ctx: WriteCtx, change: { workspaceId: string, endpointId: string, url?: string, events?: readonly string[], description?: string | null, paused?: boolean }) => Promise<WebhookEndpoint>
  /** Remove an address, and its part of the log. */
  removeEndpoint: (ctx: WriteCtx, of: { workspaceId: string, endpointId: string }) => Promise<void>
  /**
   * A new signing secret for an address, shown once. The old one signs too
   * for `overlapMs`, a day unless you say otherwise and a week at most, so
   * the receiver changes over in its own time. `0` ends it at once: for a
   * secret that leaked.
   */
  rotateSecret: (ctx: WriteCtx, of: { workspaceId: string, endpointId: string, overlapMs?: number }) => Promise<{ secret: string }>
  /** Send a test event (`webhook.test`) to one address, whatever it listens to. Read how it went with `getDelivery`. */
  sendTest: (ctx: WriteCtx, of: { workspaceId: string, endpointId: string }) => Promise<{ deliveryId: string }>
  /** What was sent to an address, newest first: everything, or what has one `status`. The last 30 days, in pages of 100 at most. */
  listDeliveries: (ctx: ReadCtx, of: { workspaceId: string, endpointId: string, status?: OutgoingDelivery['status'], paginationOpts: PaginationOptions }) => Promise<PaginationResult<OutgoingDelivery>>
  /** One delivery with the text it sends, or `null` for one the log does not hold. */
  getDelivery: (ctx: ReadCtx, of: { workspaceId: string, deliveryId: string }) => Promise<(OutgoingDelivery & { body: string }) | null>
  /** Send a delivery again, under the same `webhook-id`, whatever became of it. */
  replay: (ctx: WriteCtx, of: { workspaceId: string, deliveryId: string }) => Promise<void>
  /** Send everything again that failed at one address since a time, in milliseconds: for a receiver that was down. */
  replayFailed: (ctx: WriteCtx, of: { workspaceId: string, endpointId: string, since: number }) => Promise<void>
}

/** The `backend` component, as outgoing webhooks read it. */
export interface WebhooksComponents {
  backend: unknown
}

type Ref<Kind extends 'query' | 'mutation', Args extends Record<string, unknown>, Returns> = FunctionReference<Kind, 'internal', Args, Returns>

type EndpointOf = { workspaceId: string, endpointId: string }

interface OutgoingRefs {
  send: Ref<'mutation', { workspaceId: string, type: string, body: string, key?: string }, { eventId: string | null, deliveries: number }>
  sendTest: Ref<'mutation', EndpointOf & { body: string }, { deliveryId: string }>
  addEndpoint: Ref<'mutation', { workspaceId: string, url: string, events: string[], description?: string, notice?: string }, { endpoint: WebhookEndpoint, secret: string }>
  listEndpoints: Ref<'query', { workspaceId: string }, WebhookEndpoint[]>
  updateEndpoint: Ref<'mutation', EndpointOf & { url?: string, events?: string[], description?: string | null, paused?: boolean, notice?: string }, WebhookEndpoint>
  removeEndpoint: Ref<'mutation', EndpointOf, null>
  rotateSecret: Ref<'mutation', EndpointOf & { overlapMs: number }, { secret: string }>
  listDeliveries: Ref<'query', EndpointOf & { status?: OutgoingDelivery['status'], paginationOpts: PaginationOptions }, PaginationResult<OutgoingDelivery>>
  getDelivery: Ref<'query', { workspaceId: string, deliveryId: string }, (OutgoingDelivery & { body: string }) | null>
  replay: Ref<'mutation', { workspaceId: string, deliveryId: string }, null>
  replayFailed: Ref<'mutation', EndpointOf & { since: number }, null>
}

/** The app's events, checked when `backend.ts` is evaluated: a name or a label that cannot work fails the push, naming the event. */
function checkedEvents({ events }: WebhooksOptions): Map<string, WebhookEventDefinition> {
  const checked = new Map(Object.entries(events ?? {}).map(([type, definition]) => [type, typeof definition === 'string' ? { label: definition } : definition]))
  if (checked.size === 0) throw new TypeError('[nuxt-backend] defineBackend: `webhooks.events` names no event. Name what your app tells other systems about, such as `\'strip.finished\': \'A comic strip is ready\'`.')
  for (const [type, definition] of checked) {
    const problem = eventNameProblem(type) ?? (typeof definition?.label === 'string' && definition.label.trim() ? null : 'needs a label: a person chooses events by it')
    if (problem) throw new TypeError(`[nuxt-backend] defineBackend: \`webhooks.events['${type}']\` ${problem}.`)
  }
  return checked
}

/** The body of an event, by the Standard Webhooks specification: what happened, when, and its data. */
const bodyOf = (type: string, data: object) => JSON.stringify({ type, timestamp: new Date().toISOString(), data })

/**
 * Build `backend.webhooks` from the app's events. `notice` answers the
 * handle of what tells a workspace that an address went off by itself: each
 * address keeps it.
 */
export function setupWebhooks(components: WebhooksComponents, options: WebhooksOptions, { notice = async () => undefined }: { notice?: () => Promise<string | undefined> } = {}): BackendWebhooks {
  const refs = (components.backend as { outgoing: OutgoingRefs }).outgoing
  const events = checkedEvents(options)

  /** The events an address asks for, or the refusal: a name the app does not send would never arrive. */
  const known = (asked: readonly string[]): string[] => {
    const unknown = asked.find(type => !events.has(type))
    if (unknown !== undefined) throw backendError('invalid_input', { field: 'events', reason: 'unknown' }, `[nuxt-backend] webhooks: the app sends no event of the name ${JSON.stringify(unknown)}.`)
    return [...asked]
  }

  /** The handle an address keeps, as an argument. */
  const noticed = async (): Promise<{ notice?: string }> => {
    const handle = await notice()
    return handle ? { notice: handle } : {}
  }

  /** The event's text, once its name and its data are what `defineBackend` says. */
  const bodyFor = (type: string, data: object): string => {
    const event = events.get(type)
    if (!event) throw new TypeError(`[nuxt-backend] webhooks.send: \`${type}\` is no event of this app. Name it under \`webhooks.events\` of defineBackend.`)
    if (event.data) validate(event.data, data, { throw: true })
    return bodyOf(type, data)
  }

  return {
    events: [...events].map(([type, { label }]) => ({ type, label })),
    send: async (ctx, { workspaceId, type, data, key }) => ctx.runMutation(refs.send, { workspaceId, type, body: bodyFor(type, data), ...(key === undefined ? {} : { key }) }),
    addEndpoint: async (ctx, { workspaceId, url, events: asked = [], description }) => ctx.runMutation(refs.addEndpoint, { workspaceId, url, events: known(asked), ...(description === undefined ? {} : { description }), ...await noticed() }),
    listEndpoints: async (ctx, { workspaceId }) => ctx.runQuery(refs.listEndpoints, { workspaceId }),
    updateEndpoint: async (ctx, { events: asked, ...change }) => ctx.runMutation(refs.updateEndpoint, { ...change, ...(asked ? { events: known(asked) } : {}), ...await noticed() }),
    removeEndpoint: async (ctx, { workspaceId, endpointId }) => void await ctx.runMutation(refs.removeEndpoint, { workspaceId, endpointId }),
    rotateSecret: async (ctx, { workspaceId, endpointId, overlapMs = WEBHOOK_SECRET_OVERLAP_MS }) => ctx.runMutation(refs.rotateSecret, { workspaceId, endpointId, overlapMs }),
    sendTest: async (ctx, { workspaceId, endpointId }) => ctx.runMutation(refs.sendTest, { workspaceId, endpointId, body: bodyOf(WEBHOOK_TEST_EVENT, {}) }),
    listDeliveries: async (ctx, { workspaceId, endpointId, status, paginationOpts }) => ctx.runQuery(refs.listDeliveries, { workspaceId, endpointId, paginationOpts, ...(status ? { status } : {}) }),
    getDelivery: async (ctx, { workspaceId, deliveryId }) => ctx.runQuery(refs.getDelivery, { workspaceId, deliveryId }),
    replay: async (ctx, { workspaceId, deliveryId }) => void await ctx.runMutation(refs.replay, { workspaceId, deliveryId }),
    replayFailed: async (ctx, { workspaceId, endpointId, since }) => void await ctx.runMutation(refs.replayFailed, { workspaceId, endpointId, since }),
  }
}
