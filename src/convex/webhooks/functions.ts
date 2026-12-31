import { createFunctionHandle, type GenericDataModel, type GenericQueryCtx, makeFunctionReference, paginationOptsValidator, paginationResultValidator, type PaginationOptions, type PaginationResult, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { type Infer, v } from 'convex/values'
import type { AuthorizationComponents } from '../core/authorization.js'
import { whereExported, RECORD_WEBHOOK_OFF_FUNCTION } from '../core/function-names.js'
import { logBackend } from '../core/log.js'
import { activeWorkspaceId, packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import type { Audit } from '../events/index.js'
import { type BackendWebhooks, type OutgoingDelivery, setupWebhooks, type WebhooksOptions } from './index.js'
import { vWebhookDelivery, vWebhookDeliveryStatus, vWebhookEndpoint, WEBHOOK_ENDPOINTS_MAX, WEBHOOK_SECRET_OVERLAP_MAX_MS, WEBHOOK_SECRET_OVERLAP_MS, webhookName } from './rules.js'

// The functions behind the Webhooks section of the settings page: a
// workspace says which of its own systems hear what happens in the app, and
// reads what was sent to them. Each is `backend.webhooks` for the caller's
// active workspace, for whoever's role holds `webhooks:manage`, and what
// they change is on the activity trail.
//
// What an address gets is the workspace's data, so adding one, moving one
// and reading a new secret take a recent sign-in, in person. Turning one
// off, or taking it away, is how a leak is stopped, and waits for nothing.

/** What a role holds for its members to manage the workspace's webhooks. */
const MANAGE = 'webhooks:manage'

/** How long a replaced secret still signs, by the name the page offers it under. */
const OVERLAPS = { none: 0, day: WEBHOOK_SECRET_OVERLAP_MS, week: WEBHOOK_SECRET_OVERLAP_MAX_MS } as const

const vOverlap = v.union(v.literal('none'), v.literal('day'), v.literal('week'))

/** How long an address's old secret signs beside the new one: `none` for one that leaked. */
export type WebhookSecretOverlap = Infer<typeof vOverlap>

const vEndpointList = v.object({
  endpoints: v.array(vWebhookEndpoint),
  events: v.array(v.object({ type: v.string(), label: v.string() })),
  max: v.number(),
})

/** The webhooks page: the workspace's addresses, oldest first, the events the app sends, and how many addresses a workspace may have. */
export type WebhookEndpointList = Infer<typeof vEndpointList>

const vNewSecret = v.object({ id: v.string(), secret: v.string() })

/** An address and its new signing secret: the only time the secret is ever read. */
export type NewWebhookSecret = Infer<typeof vNewSecret>

const vDeliveryPage = paginationResultValidator(vWebhookDelivery)
const vDeliveryWithBody = vWebhookDelivery.extend({ body: v.string() })

/** The functions `backend/backend.ts` deploys. */
export interface OutgoingWebhooksApi {
  /** The active workspace's addresses, for whoever's role holds `webhooks:manage`; `null` for anyone else. */
  listWebhookEndpoints: RegisteredQuery<'public', Record<string, never>, Promise<WebhookEndpointList | null>>
  /** Add an address, answering its signing secret once. Without `events` it gets every one. In person, with a recent sign-in. */
  addWebhookEndpoint: RegisteredMutation<'public', { url: string, events?: string[], description?: string }, Promise<NewWebhookSecret>>
  /** Change where an address leads, what it listens to (`[]` for every event) or its description (`null` clears it). In person, with a recent sign-in. */
  updateWebhookEndpoint: RegisteredMutation<'public', { id: string, url?: string, events?: string[], description?: string | null }, Promise<null>>
  /** Give an address a new signing secret, answered once; the old one signs beside it for the overlap. In person, with a recent sign-in. */
  replaceWebhookSecret: RegisteredMutation<'public', { id: string, overlap: WebhookSecretOverlap }, Promise<NewWebhookSecret>>
  /** Turn an address off, which gives up what waits for it, or on again, whatever it went off for. In person. */
  setWebhookPaused: RegisteredMutation<'public', { id: string, paused: boolean }, Promise<null>>
  /** Remove an address, and the log of what was sent to it. In person. */
  removeWebhookEndpoint: RegisteredMutation<'public', { id: string }, Promise<null>>
  /** Send the test event to one address, whatever it listens to. In person. */
  testWebhookEndpoint: RegisteredMutation<'public', { id: string }, Promise<{ deliveryId: string }>>
  /** What was sent to one address in the last 30 days, newest first: everything, or what has one `status`. `null` for whoever may not manage the webhooks. */
  listWebhookDeliveries: RegisteredQuery<'public', { endpointId: string, status?: OutgoingDelivery['status'], paginationOpts: PaginationOptions }, Promise<PaginationResult<OutgoingDelivery> | null>>
  /** One delivery with the text it sends; `null` for one the log does not hold, and for whoever may not manage the webhooks. */
  getWebhookDelivery: RegisteredQuery<'public', { id: string }, Promise<Infer<typeof vDeliveryWithBody> | null>>
  /** Send one delivery again, whatever became of it. In person. */
  replayWebhookDelivery: RegisteredMutation<'public', { id: string }, Promise<null>>
  /** Send everything the log says failed at one address again. In person. */
  replayWebhookFailures: RegisteredMutation<'public', { endpointId: string }, Promise<null>>
  /** Internal: tells a workspace that an address went off by itself. The component calls it. */
  recordWebhookOff: RegisteredMutation<'internal', { workspaceId: string, endpointId: string, name: string, reason: 'gone' | 'failing' }, Promise<null>>
}

/** Outgoing webhooks as `defineBackend` wires them: `backend.webhooks`, and the page's functions. */
export interface OutgoingWebhooks {
  webhooks: BackendWebhooks
  api: OutgoingWebhooksApi
}

/**
 * The handle of `recordWebhookOff`, which each address keeps, so that the
 * component can tell the app when one goes off by itself. One that can't be
 * made is logged: the address is added all the same.
 */
function noticeHandle(): () => Promise<string | undefined> {
  // A handle names the function, so one per isolate does.
  let handle: Promise<string> | undefined
  return async () => {
    try {
      return await (handle ??= createFunctionHandle(makeFunctionReference<'mutation'>(RECORD_WEBHOOK_OFF_FUNCTION)))
    }
    catch (error) {
      handle = undefined
      logBackend('warn', 'webhook.notice_failed', `No workspace hears of an address that goes off by itself: ${whereExported(RECORD_WEBHOOK_OFF_FUNCTION)}.`, error)
      return undefined
    }
  }
}

/** Build outgoing webhooks from the app's events. */
export function setupOutgoingWebhooks(components: AuthorizationComponents, options: WebhooksOptions, { audit, rateLimiter }: { audit: Pick<Audit, 'recordBackendEvent'>, rateLimiter: PackagedRateLimiter }): OutgoingWebhooks {
  const webhooks = setupWebhooks(components, options, { notice: noticeHandle() })
  const fn = packagedBuilders({ components, rateLimiter })
  const manages = { access: 'member', permission: MANAGE } as const

  type Changed = 'webhook.added' | 'webhook.moved' | 'webhook.updated' | 'webhook.secret_replaced' | 'webhook.paused' | 'webhook.resumed' | 'webhook.removed'
  /** What someone did to an address, on the workspace's trail. */
  const record = async (ctx: Parameters<Audit['recordBackendEvent']>[0], workspaceId: string, { type, endpoint }: { type: Changed, endpoint: { id: string, url: string, description?: string } }): Promise<void> => {
    await audit.recordBackendEvent(ctx, { type, entityId: workspaceId, targetId: endpoint.id, data: { label: webhookName(endpoint) } })
  }
  /** One address of the workspace as it is now: what a change is told apart from, and what the trail names. */
  const endpointOf = async (ctx: Pick<GenericQueryCtx<GenericDataModel>, 'runQuery'>, workspaceId: string, id: string) =>
    (await webhooks.listEndpoints(ctx, { workspaceId })).find(endpoint => endpoint.id === id)

  const listWebhookEndpoints = fn.query('listWebhookEndpoints', {
    policy: manages,
    args: {},
    returns: v.union(vEndpointList, v.null()),
    handler: async (ctx): Promise<WebhookEndpointList> => ({
      endpoints: await webhooks.listEndpoints(ctx, { workspaceId: await activeWorkspaceId(ctx) }),
      events: [...webhooks.events],
      max: WEBHOOK_ENDPOINTS_MAX,
    }),
  })

  const addWebhookEndpoint = fn.mutation('addWebhookEndpoint', {
    policy: { ...manages, recentSignIn: true },
    args: { url: v.string(), events: v.optional(v.array(v.string())), description: v.optional(v.string()) },
    returns: vNewSecret,
    handler: async (ctx, asked): Promise<NewWebhookSecret> => {
      const workspaceId = await activeWorkspaceId(ctx)
      const { endpoint, secret } = await webhooks.addEndpoint(ctx, { workspaceId, ...asked })
      await record(ctx, workspaceId, { type: 'webhook.added', endpoint })
      return { id: endpoint.id, secret }
    },
  })

  const updateWebhookEndpoint = fn.mutation('updateWebhookEndpoint', {
    policy: { ...manages, recentSignIn: true },
    args: { id: v.string(), url: v.optional(v.string()), events: v.optional(v.array(v.string())), description: v.optional(v.union(v.string(), v.null())) },
    returns: v.null(),
    handler: async (ctx, { id, ...change }) => {
      const workspaceId = await activeWorkspaceId(ctx)
      const before = await endpointOf(ctx, workspaceId, id)
      const after = await webhooks.updateEndpoint(ctx, { workspaceId, endpointId: id, ...change })
      await record(ctx, workspaceId, { type: before?.url === after.url ? 'webhook.updated' : 'webhook.moved', endpoint: after })
      return null
    },
  })

  const replaceWebhookSecret = fn.mutation('replaceWebhookSecret', {
    policy: { ...manages, recentSignIn: true },
    args: { id: v.string(), overlap: vOverlap },
    returns: vNewSecret,
    handler: async (ctx, { id, overlap }): Promise<NewWebhookSecret> => {
      const workspaceId = await activeWorkspaceId(ctx)
      const { secret } = await webhooks.rotateSecret(ctx, { workspaceId, endpointId: id, overlapMs: OVERLAPS[overlap] })
      await record(ctx, workspaceId, { type: 'webhook.secret_replaced', endpoint: (await endpointOf(ctx, workspaceId, id))! })
      return { id, secret }
    },
  })

  const setWebhookPaused = fn.mutation('setWebhookPaused', {
    policy: { ...manages, sensitive: true },
    // Turning one off is how a leak stops: a drained bucket never keeps it going.
    limit: ({ paused }) => !paused,
    args: { id: v.string(), paused: v.boolean() },
    returns: v.null(),
    handler: async (ctx, { id, paused }) => {
      const workspaceId = await activeWorkspaceId(ctx)
      const endpoint = await webhooks.updateEndpoint(ctx, { workspaceId, endpointId: id, paused })
      await record(ctx, workspaceId, { type: paused ? 'webhook.paused' : 'webhook.resumed', endpoint })
      return null
    },
  })

  const removeWebhookEndpoint = fn.mutation('removeWebhookEndpoint', {
    policy: { ...manages, sensitive: true },
    limit: false,
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const workspaceId = await activeWorkspaceId(ctx)
      const endpoint = await endpointOf(ctx, workspaceId, id)
      // Removed already, by someone else or a second press: as gone as asked.
      if (!endpoint) return null
      await webhooks.removeEndpoint(ctx, { workspaceId, endpointId: id })
      await record(ctx, workspaceId, { type: 'webhook.removed', endpoint })
      return null
    },
  })

  const testWebhookEndpoint = fn.mutation('testWebhookEndpoint', {
    policy: { ...manages, sensitive: true },
    args: { id: v.string() },
    returns: v.object({ deliveryId: v.string() }),
    handler: async (ctx, { id }): Promise<{ deliveryId: string }> => webhooks.sendTest(ctx, { workspaceId: await activeWorkspaceId(ctx), endpointId: id }),
  })

  const listWebhookDeliveries = fn.query('listWebhookDeliveries', {
    policy: manages,
    args: { endpointId: v.string(), status: v.optional(vWebhookDeliveryStatus), paginationOpts: paginationOptsValidator },
    returns: v.union(vDeliveryPage, v.null()),
    handler: async (ctx, asked): Promise<PaginationResult<OutgoingDelivery>> => webhooks.listDeliveries(ctx, { workspaceId: await activeWorkspaceId(ctx), ...asked }),
  })

  const getWebhookDelivery = fn.query('getWebhookDelivery', {
    policy: manages,
    args: { id: v.string() },
    returns: v.union(vDeliveryWithBody, v.null()),
    handler: async (ctx, { id }): Promise<Infer<typeof vDeliveryWithBody> | null> => webhooks.getDelivery(ctx, { workspaceId: await activeWorkspaceId(ctx), deliveryId: id }),
  })

  const replayWebhookDelivery = fn.mutation('replayWebhookDelivery', {
    policy: { ...manages, sensitive: true },
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      await webhooks.replay(ctx, { workspaceId: await activeWorkspaceId(ctx), deliveryId: id })
      return null
    },
  })

  const replayWebhookFailures = fn.mutation('replayWebhookFailures', {
    policy: { ...manages, sensitive: true },
    args: { endpointId: v.string() },
    returns: v.null(),
    handler: async (ctx, { endpointId }) => {
      // From the start of the log: it holds 30 days.
      await webhooks.replayFailed(ctx, { workspaceId: await activeWorkspaceId(ctx), endpointId, since: 0 })
      return null
    },
  })

  const recordWebhookOff = fn.mutation('recordWebhookOff', {
    policy: { access: 'internal' },
    args: { workspaceId: v.string(), endpointId: v.string(), name: v.string(), reason: v.union(v.literal('gone'), v.literal('failing')) },
    returns: v.null(),
    handler: async (ctx, { workspaceId, endpointId, name, reason }) => {
      await audit.recordBackendEvent(ctx, { type: 'webhook.off', actor: null, entityId: workspaceId, targetId: endpointId, data: { label: name, reason } })
      return null
    },
  })

  return {
    webhooks,
    api: { listWebhookEndpoints, addWebhookEndpoint, updateWebhookEndpoint, replaceWebhookSecret, setWebhookPaused, removeWebhookEndpoint, testWebhookEndpoint, listWebhookDeliveries, getWebhookDelivery, replayWebhookDelivery, replayWebhookFailures, recordWebhookOff } as OutgoingWebhooksApi,
  }
}
