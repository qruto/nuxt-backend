import {
  actionGeneric,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  mutationGeneric,
  queryGeneric,
  type RegisteredAction,
  type RegisteredMutation,
  type RegisteredQuery,
} from 'convex/server'
import type { GenericValidator, Infer, ObjectType, PropertyValidators, VObject } from 'convex/values'
import { type CallerCtx, identityOf } from './caller.js'
import { type AuthorizationComponents, type AuthorizationCtx, createAuthorization } from './authorization.js'
import { RECENT_SIGN_IN_TTL } from './constants.js'
import { backendError, getBackendError } from './errors.js'
import { OWN_RANKS } from './roles.js'
import { type AdapterFindOne, type Administrators, createAccessReads, type Policy, refuseStaleSignIn, requireAdministratorNow } from './policy.js'

// The one builder the package makes its own functions with. Each function
// names its policy beside its `args` and `returns`, all three required by
// type, and the policy is checked before the handler runs: who may call it
// (`access`), whether an administrator acting as someone may, how recent a
// sign-in it takes, and the plan feature it needs. The policy rides on the
// registered function (`Symbol.for('nuxt-backend.policy')`), so the manifest lists it and the probe
// suite holds every packaged function to it.
//
// Impersonation is one rule, not a choice: while an administrator
// impersonates a person, every `admin`, `sensitive` and `recentSignIn`
// policy refuses as `forbidden`, reason `impersonating`.
//
// A query whose `returns` admits `null` answers a caller its policy refuses
// with `null`, as the package's reads always have: a reactive client settles
// on it instead of retrying, and the next sign-in reruns the query. An
// administrator's read, any other query, and every mutation and action throw
// the refusal: the console reads `forbidden` from the query's error.
//
// A `user` or `member` write spends the shared `write` limit, keyed by the
// account, unless it says `limit: false`: the account's defence and its ways
// out spend nothing (a write that is a way out one way and not the other,
// such as leaving a topic and joining it, gives `limit` a test of its
// arguments: it spends when that says so), so a stolen session that drains the bucket cannot keep
// the person from signing it out. The registered function carries what it
// spends (`Symbol.for('nuxt-backend.spends')`), and the sensitive-action
// table is held to it.

type Kind = 'query' | 'mutation' | 'action'

/** A function's arguments: a record of validators, or one `v.object`. */
type ArgsValidator = PropertyValidators | VObject<Record<string, unknown>, PropertyValidators, 'required', string>
/** What a function's handler receives for its `args`. */
type ArgsOf<A extends ArgsValidator> = A extends PropertyValidators ? ObjectType<A> : A extends GenericValidator ? Infer<A> : never

/** What a packaged function's policy is checked against. */
export interface PackagedDeps {
  /** The `backend` component, whose auth adapter every fresh check reads through. */
  components: AuthorizationComponents
  /** Who counts as an administrator: the admin roles and the accounts named by id. Default `admin`, nobody by id. */
  administrators?: Administrators
  /** The plan-feature check a `feature` policy asks; without it, defining one throws. */
  requireFeature?: (ctx: AuthorizationCtx, feature: string) => Promise<void>
  /**
   * The billing entity check an `entity` policy asks (billing's
   * `requireEntity`): `member` for anyone in the entity, `manage` for a
   * billing manager of it, either refusing an administrator's visit where
   * the rule says. Without it, defining one throws.
   */
  requireEntity?: (ctx: AuthorizationCtx, rule: { access: 'member' | 'manage', impersonation?: 'refused' }) => Promise<unknown>
  /**
   * The backend's one rate limiter: every `user` and `member` mutation and
   * action spends its `write` limit, keyed by the caller, as an app's own
   * writes do. Without it, the package's writes spend only what their
   * handlers ask.
   */
  rateLimiter?: PackagedRateLimiter | undefined
}

/** A rate limiter that defines the `write` limit. */
export interface PackagedRateLimiter {
  limit: (ctx: never, name: never, ...options: never) => Promise<unknown>
}

/** A packaged function's definition: its policy, its validators and its handler. */
export interface PackagedDefinition<K extends Kind, Ctx, A extends ArgsValidator, R extends GenericValidator> {
  policy: Policy<K>
  /**
   * `false` for a write that spends no `write`: the account's defence and
   * its ways out (signing a device out, withdrawing a consent, an export with
   * its own cap), which a stolen session draining the bucket must not block,
   * and a metered AI call, which spends its own named limit instead.
   * A test of the arguments for a write that is a way out only one way: it
   * spends `write` when the test answers `true` (joining a topic), and
   * nothing otherwise (leaving it).
   */
  limit?: false | ((args: ArgsOf<A>) => boolean)
  args: A
  returns: R
  handler: (ctx: Ctx, args: ArgsOf<A>) => Infer<R> | Promise<Infer<R>>
}

type Visibility<P> = P extends { access: 'internal' } ? 'internal' : 'public'

const POLICY = Symbol.for('nuxt-backend.policy')
/** Where the builder keeps the limit a function spends: `'write'`, or `null` for none. */
const SPENDS = Symbol.for('nuxt-backend.spends')

/**
 * The id of the account a packaged function runs for, once its policy let
 * the caller through: the token's subject.
 *
 * @internal
 */
export async function callerId(ctx: CallerCtx): Promise<string> {
  const identity = await identityOf(ctx)
  if (!identity) throw backendError('unauthenticated', {}, '[nuxt-backend] sign in first.')
  return identity.subject
}

/**
 * The caller's active workspace, once a `member` policy let them into it.
 *
 * @internal
 */
export async function activeWorkspaceId(ctx: CallerCtx): Promise<string> {
  return (await identityOf(ctx) as unknown as { activeOrganizationId: string }).activeOrganizationId
}

/** A policy's optional fields, whatever its access and kind. */
function guardsOf(policy: Policy<Kind>): { recentSignIn?: true | number, sensitive?: true, feature?: string, permission?: string, entity?: 'read' | 'manage' } {
  return policy as never
}

/** A recent sign-in a policy asks, in milliseconds: `true` is the package's ten minutes. */
function signInWindow(policy: Policy<Kind>): number | undefined {
  const window = guardsOf(policy).recentSignIn
  return window === true ? RECENT_SIGN_IN_TTL : window
}

/** Refuse a policy that cannot work when the function is defined, so the push fails rather than its first call. */
function checkPolicy(policy: Policy<Kind>, kind: Kind, deps: PackagedDeps, name: string): void {
  const access = (policy as { access?: unknown })?.access
  if (!['public', 'internal', 'user', 'member', 'admin'].includes(access as string)) {
    throw new TypeError(`[nuxt-backend] ${name}: a policy's access is 'public', 'internal', 'user', 'member' or 'admin', not ${JSON.stringify(access)}.`)
  }
  checkSignInWindow(guardsOf(policy).recentSignIn, kind, name)
  checkEntity((policy as { entity?: unknown }).entity, access, deps, name)
  checkPermission(guardsOf(policy).permission, access, name)
  if (guardsOf(policy).feature !== undefined && !deps.requireFeature) {
    throw new TypeError(`[nuxt-backend] ${name}: a feature policy needs billing.`)
  }
}

/** Refuse a recent sign-in a query asks, or one that is no window. */
function checkSignInWindow(window: true | number | undefined, kind: Kind, name: string): void {
  if (window === undefined) return
  if (kind === 'query') throw new TypeError(`[nuxt-backend] ${name}: recentSignIn is for mutations and actions: a query is not rerun as time passes.`)
  if (window !== true && (!Number.isFinite(window) || window <= 0)) throw new TypeError(`[nuxt-backend] ${name}: recentSignIn is true or a number of milliseconds above 0, not ${String(window)}.`)
}

/** Refuse a permission outside a `member` policy, or one that is none of the package's own: its functions name no permission of the app's. */
function checkPermission(permission: unknown, access: unknown, name: string): void {
  if (permission === undefined) return
  if (access !== 'member' || !OWN_RANKS.has(permission as string)) throw new TypeError(`[nuxt-backend] ${name}: a policy's permission is one of ${[...OWN_RANKS.keys()].join(', ')}, on a 'member' policy, not ${JSON.stringify(permission)}.`)
}

/** Refuse an entity policy that is not a `user` one, names no access, or has no billing to check it. */
function checkEntity(entity: unknown, access: unknown, deps: PackagedDeps, name: string): void {
  if (entity === undefined) return
  if (access !== 'user' || (entity !== 'read' && entity !== 'manage')) throw new TypeError(`[nuxt-backend] ${name}: a policy's entity is 'read' or 'manage', on a 'user' policy, not ${JSON.stringify(entity)}.`)
  if (!deps.requireEntity) throw new TypeError(`[nuxt-backend] ${name}: an entity policy needs billing.`)
}

/**
 * Check a policy against the caller, or throw the refusal: `unauthenticated`
 * for nobody signed in, `forbidden` with its reason for anyone the access
 * leaves out, `reauthentication_required` for an old sign-in. Every function
 * reads the account and the session fresh but a `user` query, which trusts the token's
 * claims.
 */
async function enforce(ctx: AuthorizationCtx, policy: Policy<Kind>, kind: Kind, deps: Required<Pick<PackagedDeps, 'administrators'>> & PackagedDeps, name: string): Promise<void> {
  if (policy.access === 'public' || policy.access === 'internal') return
  const within = signInWindow(policy)
  if (policy.access === 'admin') {
    // In person always: an administrator acting as someone is refused here, whatever the function.
    await requireAdministratorNow(ctx, readsOf(deps.components), deps.administrators, name)
    if (within !== undefined) refuseStaleSignIn(await identityClaims(ctx), within, name)
    return
  }
  const claims = await admittedClaims(ctx, policy, kind, deps, within)
  const { feature } = guardsOf(policy)
  if (feature !== undefined) await deps.requireFeature!(ctx, feature)
  refuseStaleSignIn(claims, within, name)
}

/** The token's claims, as the caller's session holds them. */
async function identityClaims(ctx: AuthorizationCtx): Promise<Record<string, unknown>> {
  return ((await identityOf(ctx)) ?? {}) as Record<string, unknown>
}

/** The claims of the caller a `user` or `member` policy admits, or the refusal: a workspace's member, the billing entity's, or a signed-in account. */
async function admittedClaims(ctx: AuthorizationCtx, policy: Policy<Kind>, kind: Kind, deps: PackagedDeps, within: number | undefined): Promise<Record<string, unknown>> {
  const { sensitive, permission, entity } = guardsOf(policy)
  const visit = within !== undefined || sensitive === true ? { impersonation: 'refused' as const } : {}
  if (entity !== undefined) {
    // The billing entity's own check: signed in, not banned, and in the entity (a billing manager of it for `manage`), read fresh.
    await deps.requireEntity!(ctx, { access: entity === 'read' ? 'member' : 'manage', ...visit })
    return identityClaims(ctx)
  }
  const authorization = authorizationOf(deps.components)
  const rule = { fresh: kind !== 'query', ...visit }
  if (policy.access === 'member') return (await authorization.requireWorkspace(ctx, { ...rule, ...(permission ? { permission } : {}) })).user.claims
  return (await authorization.requireUser(ctx, rule)).claims
}

// One authorization and one set of reads per component handle: the reads
// memoize per call, so every check of one invocation shares them.
const authorizations = new WeakMap<object, ReturnType<typeof createAuthorization>>()
const readSets = new WeakMap<object, ReturnType<typeof createAccessReads>>()
function authorizationOf(components: AuthorizationComponents) {
  let found = authorizations.get(components)
  if (!found) authorizations.set(components, found = createAuthorization(components))
  return found
}
function readsOf(components: AuthorizationComponents) {
  let found = readSets.get(components)
  if (!found) readSets.set(components, found = createAccessReads(components.backend.adapter.findOne as AdapterFindOne))
  return found
}

/** The codes that refuse a caller for who they are: a read answers them `null` where its validator lets it. */
const READ_REFUSALS = new Set(['unauthenticated', 'forbidden', 'no_workspace'])

/** Whether a return validator takes `null`: `v.null()`, or a union with it. `v.any()` does not count: a read says so. */
function admitsNull(validator: GenericValidator): boolean {
  const { kind, members } = validator as { kind: string, members?: GenericValidator[] }
  return kind === 'null' || (kind === 'union' && (members ?? []).some(admitsNull))
}

/** Whether a function spends `write`: a `user` or `member` mutation or action that does not opt out. */
function spendsWrite(kind: Kind, policy: Policy<Kind>, limit: Limit): boolean {
  return kind !== 'query' && (policy.access === 'user' || policy.access === 'member') && limit !== false
}

/** A definition's `limit`: none said, `false`, or a test of the arguments. */
type Limit = false | ((args: never) => boolean) | undefined

/** Mark a registered function with the policy it checks and the limit it spends (`write` for one that may). */
function marked<F extends object>(fn: F, kind: Kind, definition: { policy: Policy<Kind>, limit?: Limit }): F {
  Object.defineProperty(fn, POLICY, { value: definition.policy, enumerable: false })
  Object.defineProperty(fn, SPENDS, { value: spendsWrite(kind, definition.policy, definition.limit) ? 'write' : null, enumerable: false })
  return fn
}

/**
 * The package's builders over one domain's dependencies: `query`,
 * `mutation` and `action`, each taking `{ policy, args, returns, handler }`.
 * A policy of `access: 'internal'` registers an internal function; every
 * other one a public function that checks its caller first. `name` names
 * the function in a refusal's log line.
 */
export function packagedBuilders(deps: PackagedDeps) {
  const resolved = { ...deps, administrators: deps.administrators ?? { roles: ['admin'], userIds: [] } }
  const wrap = <Ctx extends AuthorizationCtx, A, Out>(kind: Kind, name: string, definition: { policy: Policy<Kind>, limit?: false | ((args: A) => boolean), returns: GenericValidator, handler: (ctx: Ctx, args: A) => Out }) => {
    const { policy, handler } = definition
    // An administrator's read refuses in words: the console reads `forbidden` from `error`.
    const nullable = kind === 'query' && policy.access !== 'admin' && admitsNull(definition.returns)
    const spends = spendsWrite(kind, policy, definition.limit as Limit) && resolved.rateLimiter !== undefined
    const test = typeof definition.limit === 'function' ? definition.limit : undefined
    return async (ctx: Ctx, args: A) => {
      try {
        await enforce(ctx, policy, kind, resolved, name)
      }
      catch (error) {
        if (nullable && READ_REFUSALS.has(getBackendError(error)?.code ?? '')) return null
        throw error
      }
      if (spends && (!test || test(args))) await resolved.rateLimiter!.limit(ctx as never, 'write' as never, ...[{ key: await callerId(ctx), throws: true }] as never)
      return handler(ctx, args)
    }
  }

  function query<P extends Policy<'query'>, A extends ArgsValidator, R extends GenericValidator>(name: string, definition: PackagedDefinition<'query', GenericQueryCtx<GenericDataModel>, A, R> & { policy: P }): RegisteredQuery<Visibility<P>, ArgsOf<A>, Promise<Infer<R>>> {
    checkPolicy(definition.policy, 'query', resolved, name)
    const build = definition.policy.access === 'internal' ? internalQueryGeneric : queryGeneric
    return marked(build({ args: definition.args, returns: definition.returns, handler: wrap('query', name, definition) } as never), 'query', definition) as never
  }

  function mutation<P extends Policy<'mutation'>, A extends ArgsValidator, R extends GenericValidator>(name: string, definition: PackagedDefinition<'mutation', GenericMutationCtx<GenericDataModel>, A, R> & { policy: P }): RegisteredMutation<Visibility<P>, ArgsOf<A>, Promise<Infer<R>>> {
    checkPolicy(definition.policy, 'mutation', resolved, name)
    const build = definition.policy.access === 'internal' ? internalMutationGeneric : mutationGeneric
    return marked(build({ args: definition.args, returns: definition.returns, handler: wrap('mutation', name, definition) } as never), 'mutation', definition) as never
  }

  function action<P extends Policy<'action'>, A extends ArgsValidator, R extends GenericValidator>(name: string, definition: PackagedDefinition<'action', GenericActionCtx<GenericDataModel>, A, R> & { policy: P }): RegisteredAction<Visibility<P>, ArgsOf<A>, Promise<Infer<R>>> {
    checkPolicy(definition.policy, 'action', resolved, name)
    const build = definition.policy.access === 'internal' ? internalActionGeneric : actionGeneric
    return marked(build({ args: definition.args, returns: definition.returns, handler: wrap('action', name, definition) } as never), 'action', definition) as never
  }

  return { query, mutation, action }
}

/** The builders {@link packagedBuilders} makes. */
export type PackagedBuilders = ReturnType<typeof packagedBuilders>
