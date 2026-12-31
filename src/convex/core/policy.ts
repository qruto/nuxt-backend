import type { Auth, FunctionReference, GenericActionCtx, GenericDataModel } from 'convex/server'
import { type CallerCtx, identityOf } from './caller.js'
import { identitySessionId } from '../auth/identity.js'
import { AUTH_TIME_CLAIM, IMPERSONATED_BY_CLAIM, RECENT_SIGN_IN_TTL, SIGN_IN_METHOD_CLAIM } from './constants.js'
import { backendEnvironment, readEnv } from './delivery.js'
import { requiresPasskeyOnlyAdmins } from './environment.js'
import { backendError } from './errors.js'
import { isBuiltInRole, OWN_PERMISSIONS, type OwnPermission, type PermissionRanks, permissionsHeld, ranksAtLeast, rolesOf } from './roles.js'

// Who may call what. Every gated function of the package names its row —
// the access it needs, whether an administrator impersonating the caller may
// call it, and how recent a sign-in it takes (its row of the
// sensitive-action table) — and refuses through
// here, so a refusal reads the same wherever it comes from. Membership,
// roles and the session itself are read fresh from the component's tables,
// never from the token: a removed member, a demoted admin or a device signed
// out is refused on the next call, not when the token expires. The runtime rows live beside the functions they gate
// (`BILLING_ACCESS` in billing, the tiers of
// `backend.functions`, each auth function's own); the probe suite's registry
// (test/convex-component/authorization-policies/) mirrors them for every
// public function the scaffold ships, and calls each one as every kind of
// caller.

/**
 * What guards a signed-in caller's function beyond its access: `sensitive`
 * refuses a session an administrator opened by impersonating the person;
 * `recentSignIn`, on a mutation or an action, takes a sign-in from the last
 * ten minutes (`true`) or the last that many milliseconds, and refuses a
 * visit too. A query is not rerun as time passes, so it takes no window.
 */
type PolicyGuards<Kind extends 'query' | 'mutation' | 'action'> = { sensitive?: true }
  & (Kind extends 'query' ? unknown : { recentSignIn?: true | number })

/**
 * Who may call a function, and what else it takes: one type for the
 * package's functions and an app's own, discriminated on `access`.
 *
 * - `'public'`: anyone, signed in or not.
 * - `'user'`: a signed-in person; `entity` acts for the billing entity
 *   (`'read'`: anyone in it, `'manage'`: someone who manages its billing).
 * - `'member'`: a member of the active workspace, read fresh; `permission`
 *   narrows it to those whose role there holds it.
 * - `'admin'`: an administrator, role read fresh, in person: an
 *   administrator acting as someone is refused.
 * - `'internal'`: the package, your backend code and `npx convex run`.
 *
 * `feature` is a feature the caller's plan must include (`feature_required`).
 */
export type Policy<Kind extends 'query' | 'mutation' | 'action' = 'mutation'>
  = | { access: 'public' | 'internal' }
    | ({ access: 'user', entity?: 'read' | 'manage', feature?: string } & PolicyGuards<Kind>)
    | ({ access: 'member', permission?: string, feature?: string } & PolicyGuards<Kind>)
    | ({ access: 'admin' } & PolicyGuards<Kind>)

/**
 * How a session was opened, for the functions that refuse some kinds. An
 * impersonated session may read but not spend or change billing. The rule
 * a {@link Policy} is checked by.
 */
export interface CallerRule {
  /** A session an administrator opened by impersonating the caller: `'allowed'` unless refused. */
  impersonation?: 'allowed' | 'refused'
  /**
   * How recent a sign-in it takes, in milliseconds since the person signed
   * in to the session (`RECENT_SIGN_IN_TTL`, the package's ten minutes, for
   * its own): the one unit of every window the package takes. An older one is refused as `reauthentication_required`, and
   * so is a token that names no session or carries no `authTime`; an
   * administrator's visit is refused as `forbidden` (reason
   * `impersonating`): no sign-in of the person's own stands behind it. A
   * mutation's or an action's rule only: a query is not rerun as time passes.
   */
  recentSignIn?: number
}

type AdapterWhere = Array<{ field: string, value: string | number | boolean | null }>
/** The component adapter's `findOne`, the read every fresh check goes through. */
export type AdapterFindOne = FunctionReference<'query', 'internal', { model: string, where?: AdapterWhere }, unknown>

/** A context that can run the adapter's queries. */
type ReadCtx = { runQuery: GenericActionCtx<GenericDataModel>['runQuery'] }

/** Whether a role list (Better Auth stores several comma-separated) holds one of `required`. */
export function hasAnyRole(roles: string, required: string | readonly string[]): boolean {
  const wanted = typeof required === 'string' ? [required] : required
  return roles.split(',').some(role => wanted.includes(role.trim()))
}

/** Who the admin plugin counts as an administrator: its admin roles, and the accounts it names by id. */
export interface Administrators {
  roles: readonly string[]
  userIds: readonly string[]
}

/** Whether an account is an administrator: it holds one of the admin roles, or the admin plugin names it by id. */
export function isAdministrator(account: { id: string, role?: unknown }, administrators: Administrators): boolean {
  if (administrators.userIds.includes(account.id)) return true
  return typeof account.role === 'string' && hasAnyRole(account.role, administrators.roles)
}

/**
 * The refusal of a caller the rule refuses, by the claims of its token: a
 * session an administrator opened by impersonating them (`forbidden`,
 * reason `impersonating`); `null` for anyone it lets through. `what` names
 * the call in the deployment log.
 */
export function callerRefusal(claims: Record<string, unknown>, rule: CallerRule, what: string): Error | null {
  // Anything but an explicit 'allowed' refuses: a misspelt rule fails closed.
  const refusesImpersonation = rule.impersonation !== undefined && rule.impersonation !== 'allowed'
  if (refusesImpersonation && typeof claims[IMPERSONATED_BY_CLAIM] === 'string') {
    return backendError('forbidden', { reason: 'impersonating' }, `[nuxt-backend] ${what}: an administrator acting as this account cannot do this.`)
  }
  return rule.recentSignIn === undefined ? null : signInRefusal(claims, rule.recentSignIn, what)
}

/**
 * The refusal of a caller whose sign-in is older than `ttl` milliseconds, by the
 * claims of its token; `null` for a recent one. Fails closed: an
 * administrator's visit, a token that names no session and one without
 * `authTime` are never a recent sign-in.
 */
export function signInRefusal(claims: Record<string, unknown>, ttl: number, what: string): Error | null {
  if (typeof claims[IMPERSONATED_BY_CLAIM] === 'string') {
    return backendError('forbidden', { reason: 'impersonating' }, `[nuxt-backend] ${what}: needs the account's own recent sign-in, which an administrator acting as it cannot give.`)
  }
  const authTime = claims[AUTH_TIME_CLAIM]
  const fresh = typeof claims.sessionId === 'string' && typeof authTime === 'number' && Number.isFinite(authTime)
    && Date.now() - authTime <= ttl
  if (fresh) return null
  return backendError('reauthentication_required', {}, `[nuxt-backend] ${what}: needs a sign-in from the last ${Math.ceil(ttl / 1000)} seconds; sign in again, then retry.`)
}

/**
 * Throw {@link signInRefusal}'s refusal when `ttl` names a window, in milliseconds, and
 * the caller's sign-in is older. The checks that read a role or a
 * membership make this one last: someone who may not act at all is told so,
 * never asked to sign in again first.
 */
export function refuseStaleSignIn(claims: Record<string, unknown>, ttl: number | undefined, what: string): void {
  const refused = ttl === undefined ? null : signInRefusal(claims, ttl, what)
  if (refused) throw refused
}

/**
 * The id of the account an account's own call is for, or the refusal: nobody
 * signed in (`unauthenticated`), or an administrator acting as the account
 * (`forbidden`, `impersonating`). `what` names the call in the message.
 */
export async function ownCaller(ctx: CallerCtx, what: string): Promise<string> {
  const identity = await identityOf(ctx)
  if (!identity) throw backendError('unauthenticated', {}, `[nuxt-backend] ${what}: sign in first.`)
  refuseCaller(identity as unknown as Record<string, unknown>, { impersonation: 'refused' }, what)
  return identity.subject
}

/** Throw {@link callerRefusal}'s refusal, if the rule refuses the caller. */
export function refuseCaller(claims: Record<string, unknown>, rule: CallerRule, what: string): void {
  const refused = callerRefusal(claims, rule, what)
  if (refused) throw refused
}

/** A membership as a check takes it: the workspace, and the role there as the member table holds it. */
export interface HeldRole {
  workspaceId: string
  role: string
}

/** A role a workspace made, as a fresh check reads it. */
export interface WorkspaceRoleNow {
  name: string
  permissions: readonly string[]
}

/** An account as a fresh check reads it. */
export interface AccountNow {
  role: string
  banned: boolean
  /** Whether it signs in with passkeys only, refusing sign-in codes. */
  passkeyOnly: boolean
}

/**
 * The refusal of an administrator who may not act as one here. On a
 * `sandbox` deployment and on a preview with a public dev inbox
 * (`requiresPasskeyOnlyAdmins`), administrators use a passkey: the account
 * is passkey-only AND this very session was signed in to with a passkey
 * (the `signInMethod` claim, the session's own) — `forbidden`, reason
 * `passkey_only_admin`, otherwise. A session a code opened stays a code's
 * session, whether the account turned passkey-only or took the role before
 * it or after. `null` everywhere else. Every admin gate of the package asks this one rule:
 * the tiers, the console's reads and writes, billing's, the audit trail's,
 * the health detail's, and (by the session row) Better Auth's `/admin/*`.
 */
export function passkeyOnlyAdminRefusal(account: { passkeyOnly?: boolean | null }, signInMethod: unknown, what: string): Error | null {
  if (!requiresPasskeyOnlyAdmins(backendEnvironment(), readEnv('EMAIL_DEV_INBOX'))) return null
  if (account.passkeyOnly === true && signInMethod === 'passkey') return null
  return backendError('forbidden', { reason: 'passkey_only_admin' }, `[nuxt-backend] ${what}: on a sandbox deployment, or a preview with a public dev inbox, an administrator signs in with a passkey, on an account that signs in with passkeys only. Add a passkey to this account, turn on passkey-only sign-in, then sign in with the passkey.`)
}

/** The session's own sign-in method, as its token's claims say; none for an administrator's visit. */
export function claimedSignInMethod(claims: Record<string, unknown>): unknown {
  return typeof claims[IMPERSONATED_BY_CLAIM] === 'string' ? null : claims[SIGN_IN_METHOD_CLAIM]
}

/** The rows each invocation's checks have read, by its ctx: every domain's checks share them. */
const readOnce = new WeakMap<object, Map<string, Promise<unknown>>>()

/** A read of an invocation: the first one's answer to every later check, unless it asks to read again. */
function once<T>(ctx: ReadCtx, key: string, reread: boolean | undefined, read: () => Promise<T>): Promise<T> {
  let byKey = readOnce.get(ctx)
  if (!byKey) readOnce.set(ctx, byKey = new Map())
  if (reread || !byKey.has(key)) byKey.set(key, read())
  return byKey.get(key) as Promise<T>
}

/**
 * The reads a fresh check makes, through the component's auth adapter. Each
 * is made once per function invocation: a function that checks the same
 * caller twice (a checkout checks who is asking before and after its input)
 * reads the member table once, and sees the row as it was at that first
 * read. Pass `reread: true` to read again, after the same call changed the
 * membership or the role it checks.
 */
export function createAccessReads(findOne: AdapterFindOne) {
  /** The account as the user table holds it now: its app-wide role (`'user'` when unset), ban and passkey-only switch; `null` once it is deleted. */
  const account = (ctx: ReadCtx, userId: string, reread?: boolean): Promise<AccountNow | null> =>
    once(ctx, `user:${userId}`, reread, async () => {
      const user = await ctx.runQuery(findOne, { model: 'user', where: [{ field: '_id', value: userId }] }) as { role?: string | null, banned?: boolean | null, passkeyOnly?: boolean | null } | null
      return user ? { role: user.role || 'user', banned: user.banned === true, passkeyOnly: user.passkeyOnly === true } : null
    })

  /** A role a workspace made, as its table holds it now; `null` once it is deleted, and for a name no workspace's role has. */
  const workspaceRole = (ctx: ReadCtx, workspaceId: string, role: string, reread?: boolean): Promise<WorkspaceRoleNow | null> =>
    once(ctx, `role:${workspaceId}:${role}`, reread, async () => {
      const row = await ctx.runQuery(findOne, {
        model: 'organizationRole',
        where: [{ field: 'organizationId', value: workspaceId }, { field: 'role', value: role }],
      }) as { name?: string | null, permissions?: readonly string[] | null } | null
      return row ? { name: row.name ?? role, permissions: row.permissions ?? [] } : null
    })

  /** What the roles of a membership a workspace made hold; nothing is read for the built-in ones. */
  const granted = async (ctx: ReadCtx, { workspaceId, role }: HeldRole, reread?: boolean): Promise<Set<string>> => {
    const made = await Promise.all(rolesOf(role).filter(name => !isBuiltInRole(name)).map(name => workspaceRole(ctx, workspaceId, name, reread)))
    return new Set(made.flatMap(found => [...found?.permissions ?? []]))
  }

  return {
    account,
    workspaceRole,
    /**
     * Whether a membership may do one of the package's own things
     * (`billing:manage`): its built-in role ranks high enough, or a role
     * its workspace made holds the permission.
     */
    holds: async (ctx: ReadCtx, membership: HeldRole, permission: OwnPermission, reread?: boolean): Promise<boolean> =>
      rolesOf(membership.role).some(name => ranksAtLeast(name, OWN_PERMISSIONS[permission]))
      || (await granted(ctx, membership, reread)).has(permission),
    /** Every permission a membership holds, of the ones `ranks` names, in its order. */
    held: async (ctx: ReadCtx, membership: HeldRole, ranks: PermissionRanks, reread?: boolean): Promise<string[]> =>
      permissionsHeld(membership.role, await granted(ctx, membership, reread), ranks),
    /**
     * The account of the caller a token names, as {@link AccountNow}; `null`
     * once it is deleted, or once the session the token was made for has
     * ended (signed out here or from another device). Fails closed: a token
     * that names no session has none. The session's own end needs no check:
     * its token never outlives it (`sessionClaims`).
     */
    caller: async (ctx: ReadCtx, identity: { subject: string }, reread?: boolean): Promise<AccountNow | null> => {
      const sessionId = identitySessionId(identity)
      if (!sessionId) return null
      const [found, holder] = await Promise.all([
        account(ctx, identity.subject, reread),
        once(ctx, `session:${sessionId}`, reread, async () => {
          const session = await ctx.runQuery(findOne, { model: 'session', where: [{ field: '_id', value: sessionId }] }) as { userId?: string } | null
          return session?.userId ?? null
        }),
      ])
      return holder === identity.subject ? found : null
    },
    /** The caller's role in a workspace, as the member table holds it now; `null` when they are no member of it. */
    memberRole: (ctx: ReadCtx, userId: string, workspaceId: string, reread?: boolean): Promise<string | null> =>
      once(ctx, `member:${workspaceId}:${userId}`, reread, async () => {
        const member = await ctx.runQuery(findOne, {
          model: 'member',
          where: [{ field: 'organizationId', value: workspaceId }, { field: 'userId', value: userId }],
        }) as { role?: string | null } | null
        return member ? member.role || 'member' : null
      }),
    /** Whether a person may do one of the package's own things in a workspace, their membership and role read now; `null` when they are no member of it. */
    async memberHolds(ctx: ReadCtx, userId: string, workspaceId: string, permission: OwnPermission, reread?: boolean): Promise<boolean | null> {
      const role = await this.memberRole(ctx, userId, workspaceId, reread)
      return role === null ? null : this.holds(ctx, { workspaceId, role }, permission, reread)
    },
    /** A workspace's slug and name, as the workspace table holds them now; `null` once it is deleted. */
    workspace: (ctx: ReadCtx, workspaceId: string, reread?: boolean): Promise<{ slug: string, name: string } | null> =>
      once(ctx, `workspace:${workspaceId}`, reread, async () => {
        const workspace = await ctx.runQuery(findOne, { model: 'organization', where: [{ field: '_id', value: workspaceId }] }) as { slug?: string | null, name?: string | null } | null
        return workspace ? { slug: workspace.slug ?? '', name: workspace.name ?? '' } : null
      }),
  }
}

/**
 * Whether the caller is an administrator now, in person: a person's own
 * live session (never an administrator acting as someone), whose account is live and is an administrator, its role read
 * fresh, and where administrators use a passkey, passkey-only and signed in to with one ({@link passkeyOnlyAdminRefusal}). A read of the package's
 * own that is for administrators refuses anyone else as `forbidden` instead (`policy: 'admin'`).
 */
export async function isAdministratorNow(
  ctx: ReadCtx & { auth: Auth },
  reads: Pick<ReturnType<typeof createAccessReads>, 'caller'>,
  administrators: Administrators,
  what: string,
): Promise<boolean> {
  const identity = await identityOf(ctx)
  if (!identity) return false
  if (callerRefusal(identity as unknown as Record<string, unknown>, { impersonation: 'refused' }, what)) return false
  const account = await reads.caller(ctx, identity)
  return Boolean(account && !account.banned && isAdministrator({ id: identity.subject, role: account.role }, administrators) && !passkeyOnlyAdminRefusal(account, claimedSignInMethod(identity as unknown as Record<string, unknown>), what))
}

/**
 * Refuse a read by anyone but an administrator now, in person:
 * `unauthenticated` for nobody signed in, a deleted account and a session
 * that has ended; `forbidden` for an administrator acting as someone
 * (`impersonating`) and anyone without an admin role (`admin_only`), or
 * an administrator who must use a passkey here (`passkey_only_admin`). No
 * recent sign-in: a read changes nothing. Answers the administrator's
 * account id.
 */
export async function requireAdministratorNow(
  ctx: ReadCtx & { auth: Auth },
  reads: Pick<ReturnType<typeof createAccessReads>, 'caller'>,
  administrators: Administrators,
  what: string,
): Promise<string> {
  const identity = await identityOf(ctx)
  if (!identity) throw backendError('unauthenticated', {}, `[nuxt-backend] ${what} is for administrators: sign in as one.`)
  // In person first: a visit is refused as `impersonating`, whoever's account it is.
  const userId = await ownCaller(ctx, what)
  if (!await isAdministratorNow(ctx, reads, administrators, what)) {
    // An administrator who must use a passkey here is told so: the read is the one isAdministratorNow made.
    const account = await reads.caller(ctx, identity)
    if (!account) throw backendError('unauthenticated', {}, `[nuxt-backend] ${what}: this session has ended.`)
    const passkey = !account.banned && isAdministrator({ id: userId, role: account.role }, administrators) ? passkeyOnlyAdminRefusal(account, claimedSignInMethod(identity as unknown as Record<string, unknown>), what) : null
    throw passkey ?? backendError('forbidden', { reason: 'admin_only' }, `[nuxt-backend] ${what} is for administrators.`)
  }
  return userId
}

/**
 * Refuse a change by anyone but an administrator now, in person and
 * recently signed in: `unauthenticated`; `forbidden` for an administrator
 * acting as someone (`impersonating`) and anyone without an admin role
 * (`admin_only`); then, for an administrator, `reauthentication_required`.
 * Answers the administrator's account id.
 */
export async function requireAdministratorInPerson(
  ctx: ReadCtx & { auth: Auth },
  reads: Pick<ReturnType<typeof createAccessReads>, 'caller'>,
  administrators: Administrators,
  what: string,
): Promise<string> {
  const userId = await requireAdministratorNow(ctx, reads, administrators, what)
  refuseStaleSignIn(((await identityOf(ctx)) ?? {}) as Record<string, unknown>, RECENT_SIGN_IN_TTL, what)
  return userId
}
