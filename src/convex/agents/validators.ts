import { type Infer, v } from 'convex/values'
import { vMadeRole } from '../auth/validators.js'

// What the component says of a connected app, read by both halves: the
// component's functions return it, the routes and the pages' functions take it.

/**
 * An app a person connects over MCP, as it named itself. `id` is its OAuth
 * `client_id`. `host` is there when that id is the address of a metadata
 * document on the app's own site, which proves the name: an app without one
 * could call itself anything.
 */
export const vAgentApp = v.object({
  id: v.string(),
  name: v.string(),
  host: v.optional(v.string()),
})

/** The person's role in a workspace, now, and what it holds where the workspace made it. */
const vHeld = { role: v.string(), made: vMadeRole }

/** A connection: whose it is, where it acts, and what it may do. */
export const vAgentConnection = v.object({
  id: v.string(),
  userId: v.string(),
  workspaceId: v.string(),
  app: vAgentApp,
  permissions: v.array(v.string()),
})
export type AgentConnection = Infer<typeof vAgentConnection>

/** Where a person's answer goes, and the app's own value that goes with it. */
export const vAgentAnswer = v.object({ redirectUri: v.string(), state: v.optional(v.string()) })
export type AgentAnswer = Infer<typeof vAgentAnswer>

/** What allowing a request gave: where the answer goes, or why it could not be allowed. */
export const vAgentApproval = v.union(
  v.object({ ok: v.literal(true), ...vAgentAnswer.fields }),
  v.object({ ok: v.literal(false), reason: v.union(v.literal('expired'), v.literal('not_a_member'), v.literal('too_many')) }),
)
export type AgentApproval = Infer<typeof vAgentApproval>

/**
 * What exchanging a code or a refresh token gave. `ended` names the
 * connection that ended over it: the code or the token turned up twice.
 */
export const vAgentTokens = v.union(
  v.object({
    ok: v.literal(true),
    connection: vAgentConnection,
    /** How long the access token works, in seconds. */
    expiresIn: v.number(),
  }),
  v.object({
    ok: v.literal(false),
    reason: v.union(v.literal('unknown'), v.literal('mismatch'), v.literal('expired'), v.literal('access_lost'), v.literal('reused'), v.literal('too_many')),
    ended: v.optional(vAgentConnection),
  }),
)
export type AgentTokens = Infer<typeof vAgentTokens>

/** Who an access token acts for, and where, or why it does not. */
export const vAgentCheck = v.union(
  v.object({
    ok: v.literal(true),
    connection: vAgentConnection,
    user: v.object({ id: v.string(), name: v.string() }),
    workspace: v.object({ id: v.string(), slug: v.string(), name: v.string(), ...vHeld }),
    /** The use is worth writing down: `touch` is called next. */
    touch: v.boolean(),
  }),
  v.object({
    ok: v.literal(false),
    reason: v.union(v.literal('unknown'), v.literal('expired'), v.literal('reused'), v.literal('banned'), v.literal('access_lost')),
    /** The connection to end over it: its token is a copy, or its person has no access any more. */
    end: v.optional(v.string()),
  }),
)
export type AgentCheck = Infer<typeof vAgentCheck>

/** One connected app, as its person's list shows it. */
export const vConnectedApp = v.object({
  id: v.string(),
  app: vAgentApp,
  workspace: v.object({ id: v.string(), name: v.string(), ...vHeld }),
  /** What the person allowed, whatever their role holds now. */
  permissions: v.array(v.string()),
  /** When the person allowed it, epoch ms. */
  createdAt: v.number(),
  /** When it last did something, to the hour. */
  lastUsedAt: v.number(),
  /** When it ends by itself, unless it is used before. */
  expiresAt: v.number(),
})
export type ConnectedAppRow = Infer<typeof vConnectedApp>

/** One of the person's workspaces, to pick from, with their role there. */
export const vAgentWorkspace = v.object({ id: v.string(), name: v.string(), ...vHeld })
export type AgentWorkspace = Infer<typeof vAgentWorkspace>
