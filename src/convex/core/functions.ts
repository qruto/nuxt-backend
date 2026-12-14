import { customAction, customCtx, customMutation, customQuery, type CustomBuilder, type CustomCtx, type Registration } from 'convex-helpers/server/customFunctions'
import type { ActionBuilder, ArgsArrayForOptionalValidator, ArgsArrayToObject, DefaultArgsForOptionalValidator, FunctionVisibility, GenericDataModel, MutationBuilder, QueryBuilder, ReturnValueForOptionalValidator } from 'convex/server'
import type { GenericValidator, PropertyValidators } from 'convex/values'
import { type Administrators, isAdministrator, refuseStaleSignIn } from './policy.js'
import { type AuthorizationComponents, type AuthorizationCtx, type AuthorizationUser, type CallerRule, createAuthorization, defineSetUserRole } from './authorization.js'
import { DEFAULT_ADMIN_ROLES, RECENT_SIGN_IN_TTL } from './constants.js'
import { packagedBuilders } from './packaged.js'
import { backendError } from './errors.js'
import { logBackend } from './log.js'
import { CALL_METHOD, deploymentAudience, isActionName, isProofFormat, proofSubject, proofVisitor, protectionEnv, TEST_CHALLENGE_SECRET_KEYS, verifyProof, VISITOR_METHOD } from './proof.js'
import { rememberVisitor } from './visitor.js'
import { reportingErrors } from './monitoring/index.js'

// The error catalog: throw a refusal by code, read one back from anything a call threw.
export { BACKEND_ERRORS, backendError, getBackendError } from './errors.js'
export type { BackendError, BackendErrorArgs, BackendErrorCode, BackendErrorData, BackendErrorPayload } from './errors.js'

/**
 * The sensitive-action table, and the one window a recent sign-in counts
 * in: every auth route and every public write the scaffold ships, with how
 * recent a sign-in it takes, whether an administrator impersonating the
 * account may, and the limits it spends.
 */
export { RECENT_SIGN_IN_TTL } from './constants.js'
export { SENSITIVE_ACTIONS } from './sensitive-actions.js'

// Data that ages out, and the token helpers: a secret in a table is stored as its hash.
export { defineRetention, scheduleRetention } from './retention.js'
export type { RetentionOptions, RetentionResult, RetentionSchedule } from './retention.js'
export { normalizeEmail, randomToken, sha256Hex } from './tokens.js'
export type { SensitiveAction, SensitiveLimit } from './sensitive-actions.js'
export type { AuthorizationComponents, AuthorizationCtx, AuthorizationUser as FunctionUser, AuthorizationWorkspace, CallerRule } from './authorization.js'

/** The workspace context the `member` builder injects as `ctx.workspace`. */
export interface FunctionWorkspace {
  id: string
  slug: string
  name: string
  /** The caller's role within the workspace: `owner`, `admin` or `member`. */
  role: string
}

/**
 * What a function of the `user`, `member` or `admin` builder declares
 * beside `args` and `handler`: the rest of its {@link Policy}, the
 * builder being its `access`, and the limit its writes spend.
 */
export interface FunctionDeclaration {
  /**
   * A sensitive action: `true` takes a sign-in from the last ten minutes
   * (`RECENT_SIGN_IN_TTL`), a number from the last that many milliseconds.
   * An older one is refused as `reauthentication_required`, which
   * `useReauthentication` answers by asking the person to sign in again; an
   * administrator's visit never passes. The `admin` builder's mutations
   * and actions take a recent sign-in unless they say `false`. A query
   * cannot take one: it is not rerun as time passes, so its window would
   * not hold, and defining one that says so throws.
   */
  recentSignIn?: boolean | number
  /**
   * A sensitive action: refused while an administrator impersonates the
   * person (`forbidden`, reason `impersonating`), for a function where a
   * person's money or access is at stake. Impersonation is no choice beyond
   * this: every `admin` function and every `recentSignIn` one refuses a
   * visit too, and everything else runs as the person.
   */
  sensitive?: true
  /**
   * A feature the caller's plan must include, matched as
   * `billing.requireFeature` matches it: anyone else is refused
   * `feature_required`, its `plans` the plans on sale that include it.
   * On the `user` and `member` builders; needs the `billing` key of
   * `defineBackend`.
   */
  feature?: string
  /**
   * The rate limit the function's mutations and actions spend, keyed by the
   * account: a name of `limits` (`DEFAULT_LIMITS` and yours), or `false`
   * for none. A `user` or `member` write spends `write` unless it says
   * otherwise; an `admin` write spends none.
   */
  limit?: string | false
}

/** What a function of the `member` builder declares: {@link FunctionDeclaration}, and the workspace roles that may call it. */
export interface MemberFunctionDeclaration extends FunctionDeclaration {
  /** The workspace roles that may call it, such as `['owner', 'admin']`; any member without it. Anyone else is refused `forbidden`, reason `workspace_role`. */
  roles?: readonly string[]
}

/** How recent a sign-in a function declared, in milliseconds, or none; `fallback` when it declared nothing. */
function signInWindow(declared: boolean | number | undefined, fallback: number | undefined): number | undefined {
  if (declared === undefined) return fallback
  if (declared === false) return undefined
  if (declared === true) return RECENT_SIGN_IN_TTL
  if (!Number.isFinite(declared) || declared <= 0) {
    throw new TypeError(`[nuxt-backend] recentSignIn is true, false or a number of milliseconds above 0, not ${String(declared)}.`)
  }
  return declared
}

/**
 * A builder of `backend.functions`: `{ args, returns, handler }` and the
 * declaration, `returns` required, as on the packaged builders. A function
 * says what it answers, so a client reads its type from the validator, and
 * Convex checks every answer against it.
 */
export type FunctionBuilder<FuncType extends 'query' | 'mutation' | 'action', Ctx, Visibility extends FunctionVisibility, Declared> = <
  // `void` as Convex's own builders take it: a function that names no `args`.
  // eslint-disable-next-line @typescript-eslint/no-invalid-void-type
  ArgsValidator extends PropertyValidators | void | GenericValidator,
  ReturnsValidator extends PropertyValidators | GenericValidator,
  ReturnValue extends ReturnValueForOptionalValidator<ReturnsValidator> = ReturnValueForOptionalValidator<ReturnsValidator>,
  OneOrZeroArgs extends ArgsArrayForOptionalValidator<ArgsValidator> = DefaultArgsForOptionalValidator<ArgsValidator>,
>(definition: { args?: ArgsValidator, returns: ReturnsValidator, handler: (ctx: Ctx, ...args: OneOrZeroArgs) => ReturnValue } & Declared) => Registration<FuncType, Visibility, ArgsArrayToObject<OneOrZeroArgs>, ReturnValue>

/** convex-helpers' custom builder as a {@link FunctionBuilder}: the same context and declaration, `returns` required. */
type RequiringReturns<Builder> = Builder extends CustomBuilder<infer FuncType, infer _Args, infer _Ctx, infer _MadeArgs, infer _InputCtx, infer Visibility, infer Declared>
  ? FunctionBuilder<FuncType, CustomCtx<Builder>, Visibility, Declared>
  : never

/** Which of the declaration's fields a builder takes beside the ones every builder does. */
interface TierFields { roles?: true, feature?: true, billing?: boolean, limits?: ReadonlySet<string> }

/**
 * A builder that checks the definition's declaration when the function is
 * defined, so a wrong one fails the push rather than its first call: a
 * window is `true`, `false` or milliseconds above 0, and a query takes none (it
 * is not rerun as time passes, and must not read the clock); `sensitive` is
 * `true`; `roles` and `feature` only where the builder takes them; a
 * `limit` a declared limit's name or `false`; and 0.6's `impersonation` names what took
 * its place.
 */
function checkingDeclaration<Builder>(builder: Builder, kind: 'query' | 'write', tier: string, fields: TierFields): RequiringReturns<Builder> {
  const build = builder as unknown as (definition: unknown) => unknown
  return ((definition: unknown) => {
    const declared = (typeof definition === 'object' && definition !== null ? definition : {}) as Declaration
    signInWindow(declared.recentSignIn, undefined)
    for (const check of DECLARATION_CHECKS) {
      const refusal = check(declared, { kind, tier, fields })
      if (refusal) throw new TypeError(`[nuxt-backend] ${refusal}`)
    }
    return build(definition)
  }) as unknown as RequiringReturns<Builder>
}

/** A declaration as written, 0.6's `impersonation` included. */
type Declaration = MemberFunctionDeclaration & { impersonation?: unknown }

/** Where a declaration is checked: the kind of function, its builder, and what that builder takes. */
interface DeclarationSite { kind: 'query' | 'write', tier: string, fields: TierFields }

/** Whether a value is a non-empty string. */
const named = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** Each check of a declaration: what is wrong with it, or nothing. */
const DECLARATION_CHECKS: ReadonlyArray<(declared: Declaration, site: DeclarationSite) => string | undefined> = [
  declared => 'impersonation' in declared
    ? 'impersonation is gone: while an administrator impersonates, every admin function refuses, and so does every one that says sensitive: true or recentSignIn. Say sensitive: true where it said impersonation: \'refused\', and nothing where it said \'allowed\'.'
    : undefined,
  (declared, { kind }) => kind === 'query' && declared.recentSignIn !== undefined && declared.recentSignIn !== false
    ? 'recentSignIn is for mutations and actions: a query is not rerun as time passes, so it cannot hold a window. Ask in the mutation or action the sensitive step runs in.'
    : undefined,
  declared => declared.sensitive !== undefined && declared.sensitive !== true
    ? `sensitive is true, or left out, not ${JSON.stringify(declared.sensitive)}.`
    : undefined,
  (declared, { tier, fields }) => {
    if (declared.roles === undefined) return undefined
    if (!fields.roles) return `roles are workspace roles, for the member builder: the ${tier} builder takes none.`
    const listed = Array.isArray(declared.roles) && declared.roles.length > 0 && declared.roles.every(named)
    return listed ? undefined : `roles is a list of workspace roles, such as ['owner', 'admin'], not ${JSON.stringify(declared.roles)}.`
  },
  (declared, { tier, fields }) => {
    if (declared.feature === undefined) return undefined
    if (!fields.feature) return `feature is for the user and member builders: the ${tier} builder takes none.`
    if (!named(declared.feature)) return `feature is a feature's catalog key, a non-empty string, not ${JSON.stringify(declared.feature) ?? String(declared.feature)}.`
    return fields.billing ? undefined : 'a function\'s feature needs billing: set the `billing` key of defineBackend in backend/backend.ts (see https://nuxt-backend.dev/docs/build/billing/subscriptions/feature-gating#enforce-it-on-the-server).'
  },
  (declared, { fields }) => {
    if (declared.limit === undefined || declared.limit === false) return undefined
    if (!named(declared.limit)) return `limit is the name of a limit, or false for none, not ${JSON.stringify(declared.limit)}.`
    return !fields.limits || fields.limits.has(declared.limit) ? undefined : `limit ${JSON.stringify(declared.limit)} is no limit of this backend: name one of \`limits\` in defineBackend, or a default (${[...fields.limits].join(', ')}).`
  },
]

/** A rate limiter compatible with `setupRateLimiter(...)` from `nuxt-backend/server`. */
export interface FunctionsRateLimiter {
  // A method signature, not a function-typed property: methods are compared
  // bivariantly, so `setupRateLimiter`'s limiter, whose names and options are
  // typed by its own limits, still assigns to this shape.
  limit(ctx: never, name: never, options?: never): Promise<unknown>
}

/** What a `feature` declaration needs of the app's billing: `setupBilling`'s return satisfies it. */
export interface FunctionsBilling {
  requireFeature(ctx: AuthorizationCtx, feature: string): Promise<void>
}

/** The generated `components` the tiers read the `backend` component's tables through. */
export type FunctionsComponents = AuthorizationComponents

export interface CreateFunctionsOptions {
  /** Your generated `components` (`./_generated/api`): the tiers read the `backend` component's tables. */
  components: FunctionsComponents
  /** The app's billing: a function's `feature` is checked against it. */
  billing?: FunctionsBilling
  /** Your `setupRateLimiter` instance, to guard the tiers' writes with `limits`. */
  rateLimiter?: FunctionsRateLimiter
  /**
   * The limit each builder's **mutations and actions** spend unless a
   * function names its own `limit` (keyed by user id; queries are reads and
   * spend none): `{ authed: 'write', workspace: 'write' }`.
   */
  limits?: Partial<Record<'authed' | 'workspace' | 'admin', string>>
  /** Every limit the rate limiter defines: a function's `limit` must name one, checked when it is defined. */
  limitNames?: readonly string[]
  /** Who passes the `admin` tier: the app-wide roles and the accounts named by id. Default the `admin` role, nobody by id. */
  administrators?: Administrators
}

type Builders<DM extends GenericDataModel> = {
  query: QueryBuilder<DM, 'public'>
  mutation: MutationBuilder<DM, 'public'>
  action: ActionBuilder<DM, 'public'>
}

type ActionHandler = (ctx: unknown, ...args: unknown[]) => Promise<unknown>

/**
 * A tier's action builder whose handlers report what they throw to the
 * monitoring service (`reportingErrors`), then rethrow it. Only an action
 * can post a report; the tier's own refusals happen before the handler and
 * are never reported. The builder's types pass through untouched.
 */
function reportingActions<Builder>(builder: Builder): Builder {
  const build = builder as unknown as (definition: unknown) => unknown
  return ((definition: ActionHandler | { handler: ActionHandler }) => typeof definition === 'function'
    ? build(reportingErrors(definition))
    : build({ ...definition, handler: reportingErrors(definition.handler) })) as unknown as Builder
}

/**
 * The app's function builders, `backend.functions`: `authed` (`user`),
 * `workspace` (`member`) and `admin`, each a
 * `{ query, mutation, action }` taking `{ args, returns, handler }`
 * ({@link FunctionBuilder}) that checks the caller before the handler
 * runs, against the policy its access and the function's declaration make
 * ({@link FunctionDeclaration}).
 *
 * The `workspace` builder verifies membership with a fresh member-table
 * read on every call (a removed member is locked out immediately, not at
 * token expiry), and its `roles` the member's role. The `admin` builder
 * reads the role fresh too, so a demoted admin is refused on their next
 * call. The mutations and actions of every builder read the account fresh,
 * so a ban or a deletion lands on the next write; `authed` queries read
 * the token's claims, which can lag by up to its 15-minute lifetime.
 *
 * Impersonation is one rule: while an administrator impersonates a person,
 * every `admin` function refuses, and so does every `sensitive` and
 * `recentSignIn` one (`forbidden`, reason `impersonating`). A function
 * asks for its recent sign-in last, of a caller its access and feature
 * already let in.
 *
 * Every builder's action reports a crash of its handler, or an
 * `unavailable` refusal, to the monitoring service `MONITORING_DSN` names,
 * then rethrows it. Pass your trigger-wrapped `mutation` to keep aggregate
 * triggers composing.
 *
 * `setUserRole` is the internal mutation that sets an app-wide role by
 * email: `npx nuxt-backend doctor --fix` runs it to make your first
 * administrator.
 */
export function createFunctions<DM extends GenericDataModel>(
  builders: Builders<DM>,
  options: CreateFunctionsOptions,
) {
  if (!options?.components?.backend?.adapter) {
    throw new TypeError('[nuxt-backend] createFunctions takes your generated components: createFunctions({ query, mutation, action }, { components }), with components from ./_generated/api.')
  }
  const authorization = createAuthorization(options.components)
  const administrators: Administrators = options.administrators ?? { roles: DEFAULT_ADMIN_ROLES, userIds: [] }
  const known = options.limitNames ? new Set(options.limitNames) : undefined
  for (const [tierName, limit] of Object.entries(options.limits ?? {})) {
    if (known && limit && !known.has(limit)) throw new TypeError(`[nuxt-backend] createFunctions: limits.${tierName} names ${JSON.stringify(limit)}, which the rate limiter does not define.`)
  }

  // The limit a write spends: the function's own, none for `false`, or its builder's.
  const consumeLimit = async (ctx: AuthorizationCtx, tierName: keyof NonNullable<CreateFunctionsOptions['limits']>, declared: FunctionDeclaration, user: AuthorizationUser) => {
    const name = declared.limit === false ? undefined : declared.limit ?? options.limits?.[tierName]
    if (!name || !options.rateLimiter) return
    await options.rateLimiter.limit(ctx as never, name as never, { key: user.id, throws: true } as never)
  }

  // A function's feature, checked once its access let the caller in.
  const requireFeature = async (ctx: AuthorizationCtx, feature: string | undefined) => {
    if (feature !== undefined) await options.billing!.requireFeature(ctx, feature)
  }

  // `write` is set for mutations and actions: a builder may hold them to
  // more than its reads. `resolve` checks the access, with the rule the
  // declaration makes (`inPerson` refuses an administrator's visit); the
  // feature comes next, and the recent sign-in last.
  const tier = <Extra extends { user: AuthorizationUser }, Declared extends FunctionDeclaration>(
    tierName: keyof NonNullable<CreateFunctionsOptions['limits']>,
    fields: TierFields,
    resolve: (ctx: AuthorizationCtx, write: boolean, rule: CallerRule & { fresh: boolean }, declared: Declared) => Promise<Extra>,
    writesSignIn?: number,
  ) => {
    const check = async (ctx: AuthorizationCtx, write: boolean, declared: Declared) => {
      const within = write ? signInWindow(declared.recentSignIn, writesSignIn) : undefined
      const inPerson = declared.sensitive === true || within !== undefined
      const extra = await resolve(ctx, write, { fresh: write, ...(inPerson ? { impersonation: 'refused' as const } : {}) }, declared)
      await requireFeature(ctx, declared.feature)
      refuseStaleSignIn(extra.user.claims, within, 'This function')
      if (write) await consumeLimit(ctx, tierName, declared, extra.user)
      return extra
    }
    fields = { ...fields, billing: options.billing !== undefined, ...(known ? { limits: known } : {}) }
    const name = tierName === 'authed' ? 'user' : tierName === 'workspace' ? 'member' : 'admin'
    return {
      query: checkingDeclaration(customQuery(builders.query, customCtx((ctx, declared: Declared) => check(ctx as AuthorizationCtx, false, declared))), 'query', name, fields),
      mutation: checkingDeclaration(customMutation(builders.mutation, customCtx((ctx, declared: Declared) => check(ctx as AuthorizationCtx, true, declared))), 'write', name, fields),
      action: checkingDeclaration(reportingActions(customAction(builders.action, customCtx((ctx, declared: Declared) => check(ctx as AuthorizationCtx, true, declared)))), 'write', name, fields),
    }
  }

  return {
    /**
     * Signed-in (and not banned): injects `ctx.user`. Its mutations and
     * actions read the account fresh, so a ban lands at once; its queries
     * read the token's claims.
     */
    authed: tier<{ user: AuthorizationUser }, FunctionDeclaration>('authed', { feature: true }, async (ctx, _write, rule) => ({ user: await authorization.requireUser(ctx, rule) })),
    /**
     * Workspace member (fresh check), of one of its `roles` when the
     * function names some: injects `ctx.user` + `ctx.workspace`
     * (`{ id, slug, name, role }`). Its writes read the account fresh too.
     */
    workspace: tier<{ user: AuthorizationUser, workspace: FunctionWorkspace }, MemberFunctionDeclaration>('workspace', { roles: true, feature: true }, async (ctx, _write, rule, { roles }) => {
      const { user, workspace } = await authorization.requireWorkspace(ctx, { ...rule, ...(roles ? { role: [...roles] } : {}) })
      return { user, workspace: workspace satisfies FunctionWorkspace }
    }),
    /**
     * An administrator (an admin role, read fresh, or an id `adminUserIds`
     * names), in person: injects
     * `ctx.user`. It refuses an impersonated session on every call, and its
     * mutations and actions take a sign-in from the last ten minutes unless
     * the function says `recentSignIn: false` (`reauthentication_required`).
     * On a `sandbox` deployment it refuses an administrator whose account
     * is not passkey-only (`forbidden`, reason `passkey_only_admin`).
     */
    admin: tier<{ user: AuthorizationUser }, FunctionDeclaration>('admin', {}, async (ctx, _write, rule) => {
      const { recentSignIn, ...caller } = rule
      const user = await authorization.requireUser(ctx, { ...caller, fresh: true, impersonation: 'refused' })
      if (!isAdministrator(user, administrators)) throw backendError('forbidden', { reason: 'role' }, 'Forbidden: missing required role')
      refuseStaleSignIn(user.claims, recentSignIn, 'This function')
      // A sandbox's administrator signs in with passkeys only: its public inbox shows codes.
      await authorization.requireAdminSignIn(ctx, user)
      return { user }
    }, RECENT_SIGN_IN_TTL),
    /**
     * The internal mutation that sets an app-wide role by email, never
     * callable from a browser: `npx nuxt-backend doctor --fix` runs it to
     * make your first administrator. A role it changes is recorded on the
     * activity trail as `admin.role_changed`.
     */
    setUserRole: defineSetUserRole(options.components, packagedBuilders({ components: options.components })),
  }
}

// --- Bot protection ----------------------------------------------------------
// For the calls that never pass through the app's server: the challenge
// answer the deployment verifies with the provider, and `verifyHuman`. The
// proof itself lives in ../proof.ts, which the app's server shares.

/** Where the challenge provider verifies an answer. */
const CHALLENGE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

/** How long a challenge verification may take before it counts as unavailable. */
const CHALLENGE_VERIFY_TIMEOUT_MS = 10_000

/** How the challenge provider answered, or that it could not be asked. */
type ChallengeCheck = { ok: true } | { ok: false, reason: 'refused' | 'action' | 'unavailable', codes?: string[] }

/**
 * Verify a challenge answer with the provider (a `fetch`, so a Convex action
 * or HTTP action, never a query or mutation). With `action`, the answer must
 * have been given by a widget for that action (the provider's test keys
 * answer without one, so they skip it). A provider that cannot be
 * reached, or answers nothing readable, is `unavailable`, and the answer is
 * not taken.
 */
async function verifyChallenge(secretKey: string, token: string, { action, remoteIp }: { action?: string, remoteIp?: string } = {}): Promise<ChallengeCheck> {
  let answer: { 'success'?: unknown, 'action'?: unknown, 'error-codes'?: unknown }
  try {
    const response = await fetch(CHALLENGE_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret: secretKey, response: token, ...(remoteIp ? { remoteip: remoteIp } : {}) }),
      ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(CHALLENGE_VERIFY_TIMEOUT_MS) } : {}),
    })
    if (!response.ok) return { ok: false, reason: 'unavailable' }
    answer = await response.json() as typeof answer
  }
  catch {
    return { ok: false, reason: 'unavailable' }
  }
  const codes = Array.isArray(answer['error-codes']) ? answer['error-codes'].filter((code): code is string => typeof code === 'string') : []
  if (answer.success !== true) return { ok: false, reason: 'refused', codes }
  // The provider's test keys answer for every widget with no action of its own.
  if (action && answer.action !== action && !TEST_CHALLENGE_SECRET_KEYS.includes(secretKey)) return { ok: false, reason: 'action' }
  return { ok: true }
}

/** Whether a function's ctx may `fetch`: an action's or an HTTP action's, which can run other actions. */
function canFetch(ctx: object): boolean {
  return typeof (ctx as { runAction?: unknown }).runAction === 'function'
}

/**
 * Check a proof for a call, or refuse it. A proof for a call that named no
 * subject is bound to the browser: its visitor, kept for `jobs.enqueue` in
 * the same call. It never passes for a named subject, nor a subject's for
 * a visitor (each is signed under its own method).
 */
async function verifyCallProof(ctx: object, proofSecret: string | undefined, token: string, { action, subject }: { action: string, subject?: string }): Promise<void> {
  const visitor = proofVisitor(token)
  const audience = deploymentAudience()
  const target = visitor
    ? { method: VISITOR_METHOD, path: action, audience, subject: visitor }
    : { method: CALL_METHOD, path: action, audience, subject: proofSubject(subject) }
  const refusal = !proofSecret ? 'no PROTECTION_PROOF_SECRET' : visitor && proofSubject(subject) ? 'bound to a browser, not to the subject' : undefined
  const check = refusal ? null : await verifyProof(proofSecret!, token, target)
  if (check?.ok) {
    if (visitor) rememberVisitor(ctx, visitor)
    return
  }
  logBackend('warn', 'protection.refused', `A ${action} call's proof was refused (${check ? check.reason : refusal}).`)
  throw notHuman(`The ${action} call's proof was refused.`)
}

/** The refusal of a call that passed no bot check, as a person reads it. */
function notHuman(detail: string) {
  return backendError('forbidden', { reason: 'bot_check' }, detail)
}

/**
 * Check that a call comes from a person, in a function of your own: a
 * waitlist join, a contact form, a referral claim, any call that reaches the
 * deployment over the live connection and never through the app's server.
 * The client gets the token from `useHumanCheck().token(action, subject)`
 * and passes it along with the call.
 *
 * It accepts either:
 * - a proof the app's server signed for this `action` (and `subject`, when
 *   one is named) and this deployment after its own bot check passed (on
 *   Vercel, BotID), under `PROTECTION_PROOF_SECRET`, at most a minute old;
 * - a challenge answer, given for this `action` and verified with the
 *   provider under `PROTECTION_CHALLENGE_SECRET_KEY`. That takes a `fetch`,
 *   which Convex runs in actions only, and off Vercel no proof is signed:
 *   check in an action, as below, which works on every host.
 *
 * A proof for a call that names no subject is bound to the browser that
 * asked for it, by the visitor cookie the proof route sets: `jobs.enqueue`
 * in the same function puts a signed-out caller's guest job under that
 * visitor (`defineJobQueue({ guest })`).
 *
 * With neither secret set, the deployment checks nobody and every call
 * passes: bot protection is missing (`nuxt-backend doctor --prod` says so).
 * Anything else is refused as `forbidden` with reason `bot_check`; a
 * provider that cannot be reached as `unavailable` (`provider_refused`).
 *
 * @guarantee A token passes for the one action (and subject) it was given for, and a proof for a minute on its own deployment.
 * @guarantee Without a secret on the deployment, no token is ever required.
 *
 * @example
 * ```ts
 * import { verifyHuman } from 'nuxt-backend/server'
 *
 * export const joinWaitlist = action({
 *   args: { email: v.string(), human: v.optional(v.union(v.string(), v.null())) },
 *   handler: async (ctx, { email, human }) => {
 *     await verifyHuman(ctx, human, { action: 'waitlist', subject: email })
 *     await ctx.runMutation(internal.waitlist.insert, { email })
 *   },
 * })
 * ```
 */
export async function verifyHuman(ctx: object, token: string | null | undefined, { action, subject }: { action: string, subject?: string }): Promise<void> {
  if (!isActionName(action)) {
    throw new TypeError(`[nuxt-backend] verifyHuman: "${action}" is no action name — up to 32 letters, digits, "_" and "-".`)
  }
  const { proofSecret, challengeSecretKey } = protectionEnv()
  if (!proofSecret && !challengeSecretKey) return
  if (!token) throw notHuman(`The ${action} call carried no bot-check token.`)
  if (isProofFormat(token)) return await verifyCallProof(ctx, proofSecret, token, { action, subject })
  if (!challengeSecretKey) throw notHuman(`The ${action} call carried a challenge answer, and the deployment verifies none.`)
  if (!canFetch(ctx)) {
    logBackend('warn', 'protection.refused', `A ${action} challenge answer reached a query or mutation, which cannot verify one: verify it in an action, or pass a proof.`)
    throw notHuman(`The ${action} call's challenge answer cannot be verified here.`)
  }
  const check = await verifyChallenge(challengeSecretKey, token, { action })
  if (check.ok) return
  if (check.reason === 'unavailable') {
    logBackend('warn', 'protection.challenge_unavailable', `The challenge provider could not verify a ${action} answer.`)
    throw backendError('unavailable', { service: 'protection', reason: 'provider_refused' }, 'The challenge provider could not be reached.')
  }
  logBackend('warn', 'protection.refused', `A ${action} challenge answer was refused (${check.reason}).`)
  throw notHuman(`The ${action} call's challenge answer was refused.`)
}
