import type { UserIdentity } from 'convex/server'

// Who a function runs for, answered in one place. A call is made by a
// person, whose session token Convex checked, or by a program: a
// workspace's API key (keys/) or a person's AI assistant (agents/), which
// the package checked itself. A program has no identity, so every check that
// needs a person refuses it by itself: an assistant acts for someone, and is
// never taken for them by accident.
//
// Nothing else in the package reads `ctx.auth.getUserIdentity()`: a check
// written against the token alone would have to learn of every later kind
// of caller on its own. The linter holds src/convex to it.

/** A program's call: what it is, the workspace it works in, and what it may do there, all read fresh for this call. */
export interface ProgramCaller {
  /** `key`: a workspace's API key. `agent`: a person's AI assistant, connected over MCP. */
  kind: 'key' | 'agent'
  /** The id of the key, or of the connection. */
  id: string
  /** The name its workspace gave the key, or the assistant gives itself. */
  name: string
  /** The one workspace it works in. */
  workspace: { id: string, slug: string, name: string }
  /** What it may do, each a name of `permissions` in `defineBackend`. */
  permissions: readonly string[]
  /** The account behind it: who made the key, or the person the assistant acts for. It pays for the calls with `billTo: 'user'`. */
  userId: string
}

/** A person's call, by the session its token names. */
export interface PersonCaller {
  kind: 'person'
  /** The token's claims. */
  identity: UserIdentity
}

/** Who a function runs for. */
export type Caller = PersonCaller | ProgramCaller

/** What a caller is read from: any Convex ctx, one built by hand with no `auth` included. */
export interface CallerCtx {
  auth?: { getUserIdentity: () => Promise<UserIdentity | null> }
}

/** Where a ctx keeps the program it runs for. A symbol, so a wrapper that spreads the ctx (triggers, a custom ctx) carries it on. */
const PROGRAM: unique symbol = Symbol('nuxt-backend.program')

/** The auth of a call with nobody signed in. */
const NOBODY = { getUserIdentity: async () => null }

/**
 * The ctx a program's call runs with: the same one, its caller the program
 * and nobody signed in. A key travels as a bearer token, which Convex would
 * read as a session's, so the call's own `auth` is never asked.
 */
export function actingAs<Ctx extends object>(ctx: Ctx, caller: ProgramCaller): Ctx {
  return { ...ctx, auth: NOBODY, [PROGRAM]: caller }
}

/** The program a call is made by, or `undefined`. */
export function programOf(ctx: object): ProgramCaller | undefined {
  return (ctx as { [PROGRAM]?: ProgramCaller })[PROGRAM]
}

/**
 * The one id a program is known by where an account's would stand: who
 * acted on the audit trail, whose a kept answer is, whose limit is spent.
 * `key:<id>` or `agent:<id>`, which no account's id reads like.
 */
export function callerKey({ kind, id }: Pick<ProgramCaller, 'kind' | 'id'>): string {
  return `${kind}:${id}`
}

/** Whether an id is a program's ({@link callerKey}), not an account's. */
export function isCallerKey(id: string): boolean {
  return id.startsWith('key:') || id.startsWith('agent:')
}

/**
 * The one id a call's caller is known by: the account's for a person, a
 * program's own ({@link callerKey}); `undefined` with neither, as in a
 * scheduled function. What asks whose something is asks this: a program read
 * as nobody would pass for the app itself.
 */
export async function callerIdOf(ctx: CallerCtx): Promise<string | undefined> {
  const program = programOf(ctx)
  return program ? callerKey(program) : (await identityOf(ctx))?.subject
}

/** The id of the API key a call is made by, whose monthly cap its credits count against; `undefined` for anyone else. */
export function apiKeyOf(ctx: object): string | undefined {
  const program = programOf(ctx)
  return program?.kind === 'key' ? program.id : undefined
}

/** The account a call is made by or for: the person, or the one an assistant acts for. `undefined` for an API key, which stands for its workspace and not for who made it. */
export function personOf(caller: Caller): string | undefined {
  if (caller.kind === 'person') return caller.identity.subject
  return caller.kind === 'agent' ? caller.userId : undefined
}

/** The claims of the person a call is made by; `null` with nobody signed in, and for a program. */
export async function identityOf(ctx: CallerCtx): Promise<UserIdentity | null> {
  return await ctx.auth?.getUserIdentity() ?? null
}

/** Who a call is made by; `null` with nobody signed in and no program. */
export async function callerOf(ctx: CallerCtx): Promise<Caller | null> {
  const program = programOf(ctx)
  if (program) return program
  const identity = await identityOf(ctx)
  return identity && { kind: 'person', identity }
}
