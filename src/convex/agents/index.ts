import type { FunctionReference, HttpRouter, RegisteredAction, RegisteredMutation, RegisteredQuery } from 'convex/server'
import { httpActionGeneric } from 'convex/server'
import { v } from 'convex/values'
import { DEFAULT_BACKEND_PATHS, type BackendPaths } from '../core/paths.js'
import { readEnv } from '../core/delivery.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'
import type { AuthorizationComponents, AuthorizationCtx } from '../core/authorization.js'
import type { ProgramCaller } from '../core/caller.js'
import { callerId, packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import type { Permissions } from '../core/permissions.js'
import { permissionsHeld } from '../core/roles.js'
import { randomToken, sha256Hex } from '../core/tokens.js'
import type { EventTrail } from '../events/index.js'
import { appById, redirectPlace, redirectWith } from './apps.js'
import { answer, empty } from './http.js'
import type { AgentCaller, AgentEndpoint, AgentTool } from './mcp.js'
import { AGENT_SECRETS, type AgentCtx, type AgentDeps, register, resourceMetadata, revoke, serverMetadata, token } from './oauth.js'
import { type AgentServer, checkRequest, readRequest } from './requests.js'
import { appTools } from './tools.js'
import type { AgentAnswer, AgentApproval, AgentCheck, AgentConnection, AgentWorkspace, ConnectedAppRow } from './validators.js'

// AI assistants of the app's people: Claude, ChatGPT, Cursor and any other
// client of the Model Context Protocol connects to the app, and works there
// as the person who allowed it, in the one workspace they picked, with the
// permissions they left on. The person sees every connected app on one page
// and ends a connection at once.
//
// This is the app's half: the page's functions, the routes, and what an
// assistant's call runs as. The rows and the rules of their lives are the
// component's (components/backend/agents.ts).

/** How the app presents itself to a person's AI assistant. */
export interface AgentsOptions {
  /**
   * What the app is and what to use it for, in a few sentences: an assistant's
   * model reads it before it picks a tool. Plain text, at most 2,000 characters.
   */
  instructions?: string
  /**
   * The file whose endpoints an assistant can use: `'v1'`, the default, is
   * `backend/v1.ts` with what `backend.defineApi` returns there. Each of its
   * endpoints with `tool` is a tool.
   */
  tools?: string
}

/** An app that asks to be connected, or is, as a page names it. */
export interface AgentAppView {
  /** The name the app gives itself. */
  name: string
  /** The site that proves the name. `null` for an app that only registered: it could call itself anything. */
  host: string | null
}

/** A permission as a page lists it: the name code checks, and what a person reads (plain text or a label key). */
interface PermissionView {
  name: string
  label: string
}

/** Where the answer to a request goes. */
export interface AgentRedirect {
  /** The site's name, or an app's own scheme. */
  host: string
  /** A program on the person's own machine takes it. */
  local: boolean
}

/** A workspace the person can connect the app to. */
export interface ConnectableWorkspace {
  id: string
  name: string
  /** Which of the permissions the app asks for the person can give there: the ones their own role holds. */
  permissions: string[]
}

/** What the consent page shows for the link that opened it. */
export type ConnectionReview
  /** Ask the person. */
  = | { kind: 'ask', requestId: string, app: AgentAppView, redirect: AgentRedirect, permissions: PermissionView[], workspaces: ConnectableWorkspace[] }
  /** The app asked for something this backend can't give: `url` tells it so, once the person goes there. */
    | { kind: 'return', app: AgentAppView, redirect: AgentRedirect, url: string }
  /** The link itself is no good, or the person has no workspace to connect. */
    | { kind: 'refused', reason: 'bad_request' | 'unknown_app' | 'redirect_mismatch' | 'no_workspace' }

/** An app the person connected, as the Connected apps page lists it. */
export interface ConnectedApp {
  id: string
  app: AgentAppView
  workspace: { id: string, name: string }
  permissions: PermissionView[]
  /** When the person allowed it, epoch ms. */
  connectedAt: number
  /** When it last did something, to the hour. */
  lastUsedAt: number
  /** When it ends by itself, unless it is used before. */
  expiresAt: number
}

/** The apps a person connected, and where an app connects. */
export interface ConnectedApps {
  /** The address a person gives their assistant. */
  address: string
  apps: ConnectedApp[]
}

/** The public functions `backend/backend.ts` deploys. */
export interface AgentsApi {
  /** Read the request in the consent page's own query, and keep it for the person's answer. Spends `agentRequest`: an app's metadata document may be fetched for it. */
  reviewConnection: RegisteredAction<'public', { query: string }, Promise<ConnectionReview>>
  /** Allow it: the app acts for the person in that workspace, with those permissions. Answers where to send the browser next. Needs a recent sign-in, in person. */
  approveConnection: RegisteredMutation<'public', { requestId: string, workspaceId: string, permissions: string[] }, Promise<{ url: string }>>
  /** Refuse it. Answers where to send the browser next, `null` for a request that is over. */
  declineConnection: RegisteredMutation<'public', { requestId: string }, Promise<{ url: string | null }>>
  /** The caller's connected apps, the newest first, and the address an app connects to. `null` when nobody is signed in. */
  listConnectedApps: RegisteredQuery<'public', Record<string, never>, Promise<ConnectedApps | null>>
  /** End a connection at once. Its next call is refused. */
  disconnectApp: RegisteredMutation<'public', { connectionId: string }, Promise<null>>
}

/** What the domain hands the rest of the backend. */
export interface Agents {
  api: AgentsApi
  /** Mount the routes an assistant calls. */
  registerRoutes: (http: HttpRouter) => void
  /** The assistant a connection's id names, live now, for a call of the app's endpoints; `null` once it has ended. */
  program: (ctx: AuthorizationCtx, id: string) => Promise<ProgramCaller | null>
  /** End the connections to a workspace that was deleted, or one person's when they left it. */
  endIn: (ctx: { runMutation: AgentCtx['runMutation'] }, workspaceId: string, userId?: string) => Promise<void>
}

/** What the domain is built with. */
interface AgentsConfig extends AgentsOptions {
  audit: EventTrail
  paths?: Partial<BackendPaths>
  permissions: Permissions
  rateLimiter: PackagedRateLimiter
  /** The app's name (`brand.name`). Default: the host of `SITE_URL`. */
  name?: string
}

type AgentsRefs = AgentDeps['refs'] & {
  workspaces: FunctionReference<'query', 'internal', { userId: string }, AgentWorkspace[]>
  request: FunctionReference<'mutation', 'internal', { userId: string, app: { id: string, name: string, host?: string }, redirectUri: string, state?: string, codeChallenge: string, permissions: string[] }, string>
  approve: FunctionReference<'mutation', 'internal', { userId: string, requestId: string, workspaceId: string, permissions: string[], codeHash: string }, AgentApproval>
  decline: FunctionReference<'mutation', 'internal', { userId: string, requestId: string }, AgentAnswer | null>
  check: FunctionReference<'query', 'internal', { accessHash: string }, AgentCheck>
  connection: FunctionReference<'query', 'internal', { connectionId: string }, AgentCheck>
  touch: FunctionReference<'mutation', 'internal', { accessHash: string }, null>
  list: FunctionReference<'query', 'internal', { userId: string }, ConnectedAppRow[]>
  end: FunctionReference<'mutation', 'internal', { connectionId: string, userId?: string }, AgentConnection | null>
  endIn: FunctionReference<'mutation', 'internal', { workspaceId: string, userId?: string }, null>
}

const INSTRUCTIONS_MAX = 2000

/** The default `tools`. */
const TOOLS_FILE = 'v1'
/** A file of the app's backend, by its path without the ending. */
const FILE = /^\w+(?:\/\w+)*$/

const vAppView = v.object({ name: v.string(), host: v.union(v.string(), v.null()) })
const vRedirect = v.object({ host: v.string(), local: v.boolean() })
const vPermissionView = v.object({ name: v.string(), label: v.string() })
const vWorkspace = v.object({ id: v.string(), name: v.string() })
const vConnectionReview = v.union(
  v.object({ kind: v.literal('ask'), requestId: v.string(), app: vAppView, redirect: vRedirect, permissions: v.array(vPermissionView), workspaces: v.array(v.object({ ...vWorkspace.fields, permissions: v.array(v.string()) })) }),
  v.object({ kind: v.literal('return'), app: vAppView, redirect: vRedirect, url: v.string() }),
  v.object({ kind: v.literal('refused'), reason: v.union(v.literal('bad_request'), v.literal('unknown_app'), v.literal('redirect_mismatch'), v.literal('no_workspace')) }),
)
const vConnectedApps = v.object({
  address: v.string(),
  apps: v.array(v.object({
    id: v.string(),
    app: vAppView,
    workspace: vWorkspace,
    permissions: v.array(vPermissionView),
    connectedAt: v.number(),
    lastUsedAt: v.number(),
    expiresAt: v.number(),
  })),
})

const viewOf = ({ name, host }: { name: string, host?: string }): AgentAppView => ({ name, host: host ?? null })

/** What an app may learn of the person it acts for: who they are, where it acts, and what it may do there. The one tool every backend has. */
const WHOAMI: AgentTool = {
  name: 'whoami',
  title: 'Who am I',
  description: 'Returns the person this connection acts for, the workspace it acts in, and the permissions it holds there. Call it first when you need to know whose data you are working with.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
  run: async (_ctx, { userName, workspace, permissions }) => ({ person: userName, workspace: { name: workspace.name, slug: workspace.slug }, permissions: [...permissions] }),
}

/** Refuse options that cannot work when `backend.ts` is evaluated. */
function checkOptions({ instructions, tools }: AgentsOptions): void {
  if (instructions !== undefined && (typeof instructions !== 'string' || !instructions.trim() || instructions.length > INSTRUCTIONS_MAX)) {
    throw new TypeError(`[nuxt-backend] defineBackend: \`agents.instructions\` is a text of at most ${INSTRUCTIONS_MAX} characters.`)
  }
  if (tools !== undefined && (typeof tools !== 'string' || !FILE.test(tools))) {
    throw new TypeError('[nuxt-backend] defineBackend: `agents.tools` names the file that holds your endpoints, without its ending: \'v1\' for backend/v1.ts.')
  }
}

/** Why an approval did not go through, as the refusal the page shows. */
function approvalRefusal(reason: Extract<AgentApproval, { ok: false }>['reason']) {
  const refusals = {
    expired: () => backendError('invalid_input', { field: 'requestId', reason: 'connect_expired' }, '[nuxt-backend] approveConnection: this request ran out or was answered already.'),
    not_a_member: () => backendError('forbidden', { reason: 'not_member' }, '[nuxt-backend] approveConnection: the caller is not in this workspace.'),
    too_many: () => backendError('not_ready', { reason: 'connected_apps_full' }, '[nuxt-backend] approveConnection: the account has as many connected apps as it may.'),
  }
  return refusals[reason]()
}

/**
 * Build the domain: the consent page's functions, the Connected apps page's,
 * and the routes assistants call.
 *
 * @internal
 */
export function setupAgents(components: AuthorizationComponents, config: AgentsConfig): Agents {
  const { audit, permissions, rateLimiter } = config
  checkOptions(config)
  const refs = (components.backend as unknown as { agents: AgentsRefs }).agents
  const fn = packagedBuilders({ components, rateLimiter })
  const names = permissions.list.map(({ name }) => name)
  const connectPath = config.paths?.connect ?? DEFAULT_BACKEND_PATHS.connect
  const viewed = (held: readonly string[]): PermissionView[] => permissions.list.filter(({ name }) => held.includes(name)).map(({ name, label }) => ({ name, label }))

  /** Of these permissions, the ones someone's role lets them use in a workspace, and so give. A connection has no others, whenever it was allowed: a role that shrinks takes them away at once. */
  const heldBy = ({ role, made }: Pick<AgentWorkspace, 'role' | 'made'>, asked: readonly string[]): string[] =>
    permissionsHeld(role, new Set(made?.permissions), permissions.ranks).filter(name => permissions.has(name) && asked.includes(name))

  /** This backend as an assistant sees it: on the app's own address. Read per call, since the variable can change without a deploy. */
  const server = (): AgentServer => {
    const site = readEnv('SITE_URL')
    if (!site) throw backendError('unavailable', { service: 'agents', reason: 'unconfigured' }, '[nuxt-backend] SITE_URL is not set, so no assistant can find the app. Set it on the deployment.')
    const issuer = new URL(site).origin
    return { issuer, resource: `${issuer}/mcp`, permissions: names }
  }

  const record: AgentDeps['record'] = async (ctx, { type, connection: { id, userId, workspaceId, app }, byItself }) => {
    // The connection stands or is gone already: an event that can't be written must not undo it, nor fail the app's request.
    await audit.recordBackendEvent(ctx, { type, actor: byItself ? null : { userId }, subjectId: userId, entityId: workspaceId, targetId: id, data: { app: app.name, ...(app.host ? { host: app.host } : {}) } })
      .catch(error => logBackend('error', 'agents.event_unrecorded', `The ${type} event of a connected app was not recorded.`, error))
  }
  const deps: AgentDeps = { refs, record }

  const reviewConnection = fn.action('reviewConnection', {
    policy: { access: 'user', sensitive: true },
    // Its own limit, spent before an address is fetched for the caller.
    limit: false,
    args: { query: v.string() },
    returns: vConnectionReview,
    handler: async (ctx, { query }): Promise<ConnectionReview> => {
      const userId = await callerId(ctx)
      const raw = readRequest(query)
      if (!raw) return { kind: 'refused', reason: 'bad_request' }
      await rateLimiter.limit(ctx as never, 'agentRequest' as never, ...[{ key: userId, throws: true }] as never)
      const app = await appById(raw.clientId, readEnv('AUTH_SECRET'))
      if (!app) return { kind: 'refused', reason: 'unknown_app' }
      const checked = checkRequest(raw, app, server())
      if (!checked) return { kind: 'refused', reason: 'redirect_mismatch' }
      const about = { app: viewOf(app), redirect: redirectPlace(raw.redirectUri) }
      if (!checked.ok) return { kind: 'return', ...about, url: checked.url }
      const workspaces = await ctx.runQuery(refs.workspaces, { userId })
      if (workspaces.length === 0) return { kind: 'refused', reason: 'no_workspace' }
      const { state, codeChallenge, permissions: asked } = checked
      const { id, name, host } = app
      const requestId = await ctx.runMutation(refs.request, { userId, app: { id, name, ...(host ? { host } : {}) }, redirectUri: raw.redirectUri, ...(state === undefined ? {} : { state }), codeChallenge, permissions: asked })
      return { kind: 'ask', requestId, ...about, permissions: viewed(asked), workspaces: workspaces.map(({ id, name, ...held }) => ({ id, name, permissions: heldBy(held, asked) })) }
    },
  })

  const approveConnection = fn.mutation('approveConnection', {
    policy: { access: 'user', recentSignIn: true },
    args: { requestId: v.string(), workspaceId: v.string(), permissions: v.array(v.string()) },
    returns: v.object({ url: v.string() }),
    handler: async (ctx, { requestId, workspaceId, permissions: allowed }) => {
      const userId = await callerId(ctx)
      const workspace = (await ctx.runQuery(refs.workspaces, { userId })).find(({ id }) => id === workspaceId)
      const code = AGENT_SECRETS.code + randomToken()
      // Only what the page showed: a role that grows later adds nothing to what was allowed.
      const result = await ctx.runMutation(refs.approve, { userId, requestId, workspaceId, permissions: workspace ? heldBy(workspace, allowed) : [], codeHash: await sha256Hex(code) })
      if (!result.ok) throw approvalRefusal(result.reason)
      return { url: redirectWith(result.redirectUri, { code, state: result.state, iss: server().issuer }) }
    },
  })

  const declineConnection = fn.mutation('declineConnection', {
    policy: { access: 'user', sensitive: true },
    limit: false,
    args: { requestId: v.string() },
    returns: v.object({ url: v.union(v.string(), v.null()) }),
    handler: async (ctx, { requestId }) => {
      const found = await ctx.runMutation(refs.decline, { userId: await callerId(ctx), requestId })
      return { url: found && redirectWith(found.redirectUri, { error: 'access_denied', state: found.state, iss: server().issuer }) }
    },
  })

  const listConnectedApps = fn.query('listConnectedApps', {
    policy: { access: 'user' },
    args: {},
    returns: v.union(vConnectedApps, v.null()),
    handler: async (ctx): Promise<ConnectedApps> => {
      const rows = await ctx.runQuery(refs.list, { userId: await callerId(ctx) })
      return {
        address: server().resource,
        apps: rows.map(({ id, app, workspace, permissions: held, createdAt, lastUsedAt, expiresAt }) => ({ id, app: viewOf(app), workspace: { id: workspace.id, name: workspace.name }, permissions: viewed(heldBy(workspace, held)), connectedAt: createdAt, lastUsedAt, expiresAt })),
      }
    },
  })

  const disconnectApp = fn.mutation('disconnectApp', {
    policy: { access: 'user', sensitive: true },
    limit: false,
    args: { connectionId: v.string() },
    returns: v.null(),
    handler: async (ctx, { connectionId }) => {
      const ended = await ctx.runMutation(refs.end, { connectionId, userId: await callerId(ctx) })
      if (ended) await record(ctx, { type: 'agent.disconnected', connection: ended })
      return null
    },
  })

  /** Who an access token acts for. One whose person lost their access ends its connection here. */
  const authenticate: AgentEndpoint['authenticate'] = async (ctx, given) => {
    if (!given.startsWith(AGENT_SECRETS.access)) return null
    const accessHash = await sha256Hex(given)
    const found = await ctx.runQuery(refs.check, { accessHash })
    if (!found.ok) {
      const ended = found.end ? await ctx.runMutation(refs.end, { connectionId: found.end }) : null
      if (ended) await record(ctx, { type: found.reason === 'reused' ? 'agent.token_reused' : 'agent.disconnected', connection: ended, byItself: true })
      return null
    }
    if (found.touch) await ctx.runMutation(refs.touch, { accessHash })
    return callerOf(found)
  }

  const callerOf = ({ connection, user, workspace: { role, made, ...workspace } }: Extract<AgentCheck, { ok: true }>): AgentCaller =>
    ({ kind: 'agent', id: connection.id, name: connection.app.name, workspace, permissions: heldBy({ role, made }, connection.permissions), allowable: heldBy({ role, made }, names), userId: user.id, userName: user.name })

  /** Spent per person, not per connection: connecting one more assistant gives nobody more calls. */
  const spend: AgentEndpoint['spend'] = async (ctx, { userId }) => {
    const { ok, retryAfter } = await rateLimiter.limit(ctx as never, 'agentCall' as never, ...[{ key: userId }] as never) as { ok: boolean, retryAfter?: number }
    return ok ? null : retryAfter ?? 60_000
  }

  /** Every tool: the package's one, then the app's. */
  const tools: AgentEndpoint['tools'] = async (ctx, name) => name === WHOAMI.name ? [WHOAMI] : [WHOAMI, ...await appTools(ctx, config.tools ?? TOOLS_FILE)]

  /** Mount one route, and the preflight a browser sends before it. */
  const mount = (http: HttpRouter, path: string, method: 'GET' | 'POST', handle: (ctx: AgentCtx, request: Request) => Promise<Response> | Response): void => {
    http.route({ path, method, handler: httpActionGeneric(async (ctx, request) => handle(ctx, request)) })
    http.route({ path, method: 'OPTIONS', handler: httpActionGeneric(async () => empty(204)) })
  }

  return {
    api: { reviewConnection, approveConnection, declineConnection, listConnectedApps, disconnectApp },
    endIn: async (ctx, workspaceId, userId) => void await ctx.runMutation(refs.endIn, { workspaceId, ...(userId === undefined ? {} : { userId }) }),
    async program(ctx, id) {
      const found = await ctx.runQuery(refs.connection, { connectionId: id })
      return found.ok ? callerOf(found) : null
    },
    registerRoutes(http) {
      mount(http, '/.well-known/oauth-authorization-server', 'GET', () => serverMetadata(server(), connectPath))
      mount(http, '/.well-known/oauth-protected-resource', 'GET', () => resourceMetadata(server()))
      mount(http, '/.well-known/oauth-protected-resource/mcp', 'GET', () => resourceMetadata(server()))
      mount(http, '/oauth/register', 'POST', (_ctx, request) => register(request, readEnv('AUTH_SECRET')))
      mount(http, '/oauth/token', 'POST', (ctx, request) => token(ctx, request, server(), deps))
      mount(http, '/oauth/revoke', 'POST', (ctx, request) => revoke(ctx, request, deps))
      mount(http, '/mcp', 'POST', async (ctx, request) => {
        const { handleMcp } = await import('./mcp.js')
        const at = server()
        return handleMcp(ctx, request, { server: at, title: config.name?.trim() || new URL(at.issuer).host, ...(config.instructions ? { instructions: config.instructions } : {}), tools, authenticate, spend })
      })
      // No stream is offered, and there is no session to end: an older client tries both, and goes on without them.
      for (const method of ['GET', 'DELETE'] as const) http.route({ path: '/mcp', method, handler: httpActionGeneric(async () => answer({ error: 'method_not_allowed' }, 405, { Allow: 'POST' })) })
    },
  }
}
