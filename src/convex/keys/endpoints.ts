import { type GenericMutationCtx, type GenericQueryCtx, internalMutationGeneric, internalQueryGeneric, type FunctionReference, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { type GenericValidator, type Infer, type ObjectType, type PropertyValidators, v } from 'convex/values'
import { validate } from 'convex-helpers/validators'
import type { AuthorizationCtx } from '../core/authorization.js'
import { actingAs, callerKey, type ProgramCaller } from '../core/caller.js'
import type { FunctionsRateLimiter } from '../core/functions.js'
import { type Permissions, requireDeclared } from '../core/permissions.js'
import type { RegisteredDataModel } from '../core/register.js'
import { sha256Hex } from '../core/tokens.js'
import { refuse } from './refusals.js'
import { type ApiEndpoints, type ApiRoute, type ApiRouteDescription, describeRoute, type Endpoint, type EndpointDefinition, matchRoute, readBody, readInput, readRoutes } from './routes.js'

// What other programs may call: `key.query` and `key.mutation` declare an
// endpoint, `defineApi` lists them, and the three internal functions it
// returns are the only way in. Each call reads its caller again in the
// transaction that does the work, so a key turned off a moment ago does
// nothing more, and a write and the record that it happened commit together.

/** Who calls an endpoint, as its handler reads it. */
export interface EndpointCaller {
  /**
   * The program that calls: a workspace's API key (`key`), or, for an
   * endpoint with `tool`, a person's AI assistant (`agent`). An assistant
   * acts for someone, whose account `userId` names.
   */
  caller: { kind: 'key', id: string, name: string } | { kind: 'agent', id: string, name: string, userId: string }
  /** The workspace it works in. Read and write nothing of another one. */
  workspace: ProgramCaller['workspace']
}

/** The ctx of a `key.query` handler. */
export type EndpointQueryCtx = GenericQueryCtx<RegisteredDataModel> & EndpointCaller

/** The ctx of a `key.mutation` handler. */
export type EndpointMutationCtx = GenericMutationCtx<RegisteredDataModel> & EndpointCaller

/** What `key.query` takes. */
export interface QueryEndpointOptions<Args extends PropertyValidators, Returns extends GenericValidator> extends EndpointDefinition {
  /** What it takes, from the path and the query string: text, numbers, true and false, and lists of them. */
  args: Args
  /** What it answers. An answer that does not match is a bug: it is logged, and the caller reads a 500, never the answer. */
  returns: Returns
  handler: (ctx: EndpointQueryCtx, args: ObjectType<Args>) => Infer<Returns> | Promise<Infer<Returns>>
}

/** What `key.mutation` takes. */
export interface MutationEndpointOptions<Args extends PropertyValidators, Returns extends GenericValidator> extends EndpointDefinition {
  /** What it takes, from the path, the query string and the JSON body, together. */
  args: Args
  /** What it answers; `v.null()` for nothing. */
  returns: Returns
  /** A limit it spends, a name of `limits`, counted per API key, and per person for their AI assistants together. It comes beside the ones every call spends. */
  limit?: string
  handler: (ctx: EndpointMutationCtx, args: ObjectType<Args>) => Infer<Returns> | Promise<Infer<Returns>>
}

/** The builder of endpoints, `backend.functions.key`. */
export interface KeyBuilder {
  /** An endpoint that only reads, for a `GET`. */
  query: <Args extends PropertyValidators, Returns extends GenericValidator>(definition: QueryEndpointOptions<Args, Returns>) => Endpoint<'query'>
  /** An endpoint that changes something, for every other method. Long work starts a job and answers its id. */
  mutation: <Args extends PropertyValidators, Returns extends GenericValidator>(definition: MutationEndpointOptions<Args, Returns>) => Endpoint<'mutation'>
}

/** Endpoints are declared here and checked where they are listed, where each has a name to be refused by. */
export const keyBuilder: KeyBuilder = {
  query: definition => ({ ...definition, kind: 'query' }) as Endpoint<'query'>,
  mutation: definition => ({ ...definition, kind: 'mutation' }) as Endpoint<'mutation'>,
}

/** Which program a call is made by: its kind and its id, read again before anything runs. */
const vProgram = v.object({ kind: v.string(), id: v.string() })

/** One call. */
const apiCallArgs = {
  caller: vProgram,
  /**
   * What it asks for: an HTTP request's parts, matched and read here since
   * only this file's functions know the list, or an endpoint by its name and
   * its input, one JSON object as text.
   */
  asks: v.union(
    v.object({
      method: v.string(),
      /** The path under the version: `/strips/abc`. */
      path: v.string(),
      /** The query string, each name with its value, in order. */
      query: v.array(v.array(v.string())),
      /** The body, as it came. */
      body: v.optional(v.string()),
    }),
    v.object({ route: v.string(), body: v.optional(v.string()) }),
  ),
  /** The `Idempotency-Key` it carried. */
  token: v.optional(v.string()),
}

/** One call of an endpoint, as `read` and `write` take it. */
export type ApiCall = ObjectType<typeof apiCallArgs>

const vApiAnswer = v.object({ json: v.string(), replayed: v.boolean() })

/** What an endpoint answered: the value as JSON, and whether it is the kept answer of an earlier write. */
export type ApiAnswer = Infer<typeof vApiAnswer>

/** What `defineApi` returns, for the app's file to export: the functions the package calls by that file's name. */
export interface Api {
  /** Answers every `GET` of the list. */
  read: RegisteredQuery<'internal', ApiCall, Promise<ApiAnswer>>
  /** Runs every other endpoint of the list. */
  write: RegisteredMutation<'internal', ApiCall, Promise<ApiAnswer>>
  /** The list itself, for the description of the API. */
  describe: RegisteredQuery<'internal', Record<string, never>, Promise<ApiRouteDescription[]>>
}

/** The `backend` component as the API calls it. */
export interface ApiRepliesRefs {
  reply: FunctionReference<'query', 'internal', { caller: string, token: string }, { request: string, reply: string } | null>
  keepReply: FunctionReference<'mutation', 'internal', { caller: string, token: string, request: string, reply: string }, null>
}

/** What an endpoint's call is checked against. */
export interface EndpointDeps {
  permissions: Permissions
  /** The live program an id names, read now, by its kind; `null` once it has ended. */
  programs: Readonly<Record<string, (ctx: AuthorizationCtx, id: string) => Promise<ProgramCaller | null>>>
  replies: ApiRepliesRefs
  /** The plan-feature check; without billing, an endpoint that names a feature is refused when it is listed. */
  billing?: { requireFeature: (ctx: AuthorizationCtx, feature: string) => Promise<void> }
  limiter: FunctionsRateLimiter
  /** Every limit the backend defines. */
  limitNames: readonly string[]
  /** The app's own `internalMutation`, so its triggers hear of what an endpoint writes. */
  internalMutation?: typeof internalMutationGeneric
  /** The app wraps its writes and gave no `internalMutation`: an endpoint's writes would pass its triggers by. */
  missesInternalMutation?: boolean
}

/** What a failed check of a value says: where, and what was expected. */
interface Mismatch { path?: string, expected?: string, got?: string }

/** Check an input against what the endpoint takes, or refuse it by its field. */
function checkInput(ctx: GenericQueryCtx<RegisteredDataModel>, endpoint: Endpoint, input: unknown): void {
  try {
    validate(v.object(endpoint.args), input, { throw: true, db: ctx.db as never })
  }
  catch (error) {
    const { path, expected, got } = error as Mismatch
    const detail = expected === 'nothing' ? `takes no \`${path}\`` : got === 'undefined' ? `needs \`${path}\`` : `takes ${expected} for \`${path}\`, not ${got}`
    throw refuse('invalid_input', { field: path || 'body' }, `This endpoint ${detail}.`)
  }
}

/** Where an answer leaves what its endpoint declares; `null` when it keeps to it. */
function mismatchOf(ctx: GenericQueryCtx<RegisteredDataModel>, { endpoint }: ApiRoute, value: unknown): Mismatch | null {
  try {
    validate(endpoint.returns, value, { throw: true, db: ctx.db as never })
    return null
  }
  catch (error) {
    return error as Mismatch
  }
}

/** The JSON of an answer, held to what the endpoint says it returns: a field it does not declare never leaves. */
function answerOf(ctx: GenericQueryCtx<RegisteredDataModel>, route: ApiRoute, value: unknown): string {
  const mismatch = mismatchOf(ctx, route, value ?? null)
  // Never what it held: the value may be anyone's data, and this goes to the logs and the error reports.
  if (mismatch) throw new Error(`[nuxt-backend] ${route.name} returned something its \`returns\` does not declare${mismatch.path ? ` at ${mismatch.path}` : ''}: expected ${mismatch.expected}.`)
  return JSON.stringify(value ?? null)
}

/** An input as text that is the same whatever order its fields came in, to tell a repeat of a request by. */
const fingerprint = (input: unknown): string => JSON.stringify(input, (_field, value: unknown) =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value)

/** Who calls, as a handler reads it: of a key, not who made it, since it stands for its workspace. */
const callerOf = ({ kind, id, name, userId }: ProgramCaller): EndpointCaller['caller'] => kind === 'agent' ? { kind, id, name, userId } : { kind, id, name }

/** Whose limit a call spends: a key's own, and a person's for all their assistants, since connecting one more must not give them more. */
const spenderOf = (program: ProgramCaller): string => program.kind === 'agent' ? program.userId : callerKey(program)

/** What a program is called in a refusal it reads. */
const PROGRAM_WORDS = { key: 'key', agent: 'connection' } as const

/** What is wrong with an endpoint this backend cannot serve, or nothing. */
function unservable({ feature, limit, kind }: Endpoint, deps: EndpointDeps): string | undefined {
  if (feature !== undefined && !deps.billing) return 'names a `feature`, which needs the `billing` key of defineBackend'
  if (limit !== undefined && kind === 'query') return 'names a `limit`: only a key.mutation spends one, and every call spends `apiKey` and `apiWorkspace` already'
  if (limit !== undefined && !deps.limitNames.includes(limit)) return `names the limit ${JSON.stringify(limit)}, which is none of this backend's: name one of \`limits\` in defineBackend, or a default`
  if (kind === 'mutation' && deps.missesInternalMutation) return 'writes, and defineBackend\'s `builders` has no `internalMutation`: add your wrapped one, so your triggers hear of what an API call writes'
  return undefined
}

/**
 * The list of what other programs may call, `backend.defineApi`. Its three
 * functions are internal: no browser reaches them, and the package calls
 * them by the name of the file that exports them.
 */
export function defineApi(endpoints: ApiEndpoints, deps: EndpointDeps): Api {
  const routes = readRoutes(endpoints)
  for (const { name, endpoint } of routes) {
    requireDeclared(deps.permissions, endpoint.permission, `defineApi: ${JSON.stringify(name)}`)
    const problem = unservable(endpoint, deps)
    if (problem) throw new TypeError(`[nuxt-backend] defineApi: ${JSON.stringify(name)} ${problem}.`)
  }

  /** The endpoint a call asks for, with its input; one of another kind is as unknown as none. */
  const find = ({ asks }: ApiCall, kind: Endpoint['kind']): { route: ApiRoute, input: () => unknown } => {
    const found = 'route' in asks
      ? { route: routes.find(({ name }) => name === asks.route), params: {} }
      : matchRoute(routes, asks.method, asks.path)
    const route = found?.route
    if (!route || route.endpoint.kind !== kind) throw refuse('not_found', {}, 'There is no such endpoint.')
    return { route, input: () => 'route' in asks ? readBody(asks.body) : readInput(route, found.params, asks.query, asks.body) }
  }

  /** The program that calls, live now and allowed to; the ctx its call runs with. */
  const admit = async <Ctx extends AuthorizationCtx>(ctx: Ctx, { kind, id }: ApiCall['caller']) => {
    const program = await (Object.hasOwn(deps.programs, kind) ? deps.programs[kind]!(ctx, id) : null)
    if (!program) throw refuse('unauthenticated', {}, `The ${kind === 'agent' ? PROGRAM_WORDS.agent : PROGRAM_WORDS.key} does not work any more.`)
    return { program, acting: Object.assign(actingAs(ctx, program), { caller: callerOf(program), workspace: { ...program.workspace } }) }
  }

  const requireAllowed = (program: ProgramCaller, { permission, tool }: Endpoint): void => {
    // An assistant reaches what the app offers assistants, and nothing else of the list.
    if (program.kind === 'agent' && !tool) throw refuse('not_found', {}, 'There is no such tool.')
    if (!program.permissions.includes(permission)) throw refuse('forbidden', { reason: 'permission', permission }, `The ${PROGRAM_WORDS[program.kind]} does not have the permission ${permission}.`)
  }

  const run = async (acting: AuthorizationCtx & EndpointCaller, route: ApiRoute, input: unknown): Promise<string> => {
    const ctx = acting as unknown as EndpointQueryCtx
    checkInput(ctx, route.endpoint, input)
    return answerOf(ctx, route, await route.endpoint.handler(ctx as never, input as never))
  }

  const read = internalQueryGeneric({
    args: apiCallArgs,
    returns: vApiAnswer,
    handler: async (ctx, call): Promise<ApiAnswer> => {
      const { program, acting } = await admit(ctx, call.caller)
      const { route, input } = find(call, 'query')
      requireAllowed(program, route.endpoint)
      if (route.endpoint.feature !== undefined) await deps.billing!.requireFeature(acting, route.endpoint.feature)
      return { json: await run(acting, route, input()), replayed: false }
    },
  })

  const write = (deps.internalMutation ?? internalMutationGeneric)({
    args: apiCallArgs,
    returns: vApiAnswer,
    handler: async (ctx: GenericMutationCtx<RegisteredDataModel>, call: ApiCall): Promise<ApiAnswer> => {
      const { program, acting } = await admit(ctx, call.caller)
      const { route, input: readFrom } = find(call, 'mutation')
      requireAllowed(program, route.endpoint)
      const input = readFrom()
      const { token } = call
      const caller = callerKey(program)
      // A repeat is answered before the plan and the limits are asked: what it asks for happened already.
      const request = token === undefined ? '' : await sha256Hex(fingerprint([route.name, input]))
      const kept = token === undefined ? null : await ctx.runQuery(deps.replies.reply, { caller, token })
      if (kept) {
        if (kept.request !== request) throw refuse('invalid_input', { field: 'Idempotency-Key', reason: 'reused' }, 'This Idempotency-Key was used for another request.')
        return { json: kept.reply, replayed: true }
      }
      const { feature, limit } = route.endpoint
      if (feature !== undefined) await deps.billing!.requireFeature(acting, feature)
      if (limit !== undefined) await deps.limiter.limit(ctx as never, limit as never, { key: spenderOf(program), throws: true } as never)
      const json = await run(acting, route, input)
      if (token !== undefined) await ctx.runMutation(deps.replies.keepReply, { caller, token, request, reply: json })
      return { json, replayed: false }
    },
  } as never)

  const describe = internalQueryGeneric({ args: {}, returns: v.any(), handler: async () => routes.map(describeRoute) })

  return { read, write, describe } as unknown as Api
}
