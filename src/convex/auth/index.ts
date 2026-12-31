import type { GenericCtx } from '@convex-dev/better-auth'
import { betterAuth } from 'better-auth/minimal'
import type { FunctionReference, GenericDataModel, QueryBuilder } from 'convex/server'
import { v } from 'convex/values'
import { identityOf } from '../core/caller.js'
import { backendError } from '../core/errors.js'
import { vAuthUser, vSignInAlert } from './validators.js'
import { packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import type { AuthBuildOptions, AuthIntegrations, AuthSetupComponents, OwnerChanged, Session, SetupAuthOptions, SignInAlert } from './types.js'
import { buildAuthOptions } from './better-auth-options.js'
import { type BackendPaths, resolveBackendPaths } from '../core/paths.js'
import { componentAdapterRefs, createAuthComponent, resolveIntegrations } from './component.js'
import { deletionGuardsOf, entityListenersOf } from './entities.js'
import { identitySessionId } from './identity.js'
import type { AuthRuntime } from './runtime.js'
import { assertInviteLinkOptions, workspaceFunctions } from './workspace-functions.js'
import { CUSTOM_ROLES_MAX, type RoleOptions, roleReads, workspaceRoleFunctions } from './workspace-roles.js'
import { userSessions } from './sessions.js'

/** The app's paths: the `paths` of the generated `config.generated.ts`. */

/** The consent check an app's own `lastLoginMethod` passes as `beforeStoreCookie`. */
export { storesLastSignInCookie } from './plugins.js'

// the auth domain is the entry's one builder: every auth instance is built
// through it. The public types live in types.ts and are re-exported in
// declaration order; the rest of the implementation sits next to this file,
// one responsibility per module.
export type { BackendWorkspaces } from './workspace-functions.js'
export type { WorkspaceRole, WorkspaceRoles } from './workspace-roles.js'
export type {
  InviteLink,
  InviteLinkOptions,
  InviteLinkPreview,
  JoinedWorkspace,
  ReceivedInvitation,
  WorkspaceCreateInput,
  WorkspaceInfo,
  WorkspaceInvitation,
  WorkspaceInviteInput,
  WorkspaceMember,
  WorkspaceOptions,
  WorkspacesView,
  SetupAuthOptions,
  AuthSetupComponents,
  Session,
  SignInAlert,
} from './types.js'
/** One of the caller's device sessions (`Session`). */
const vDeviceSession = v.object({ id: v.string(), userAgent: v.union(v.string(), v.null()), createdAt: v.number(), updatedAt: v.number(), expiresAt: v.number(), current: v.boolean() })

/** The app's paths the deployment links to and serves on (`BackendPaths`). */
const vBackendPaths = v.object({
  auth: v.string(),
  acceptInvitation: v.string(),
  keepAccount: v.string(),
  security: v.string(),
  waitlist: v.string(),
  login: v.string(),
  unsubscribe: v.string(),
  report: v.string(),
  settings: v.string(),
  privacy: v.string(),
  connect: v.string(),
})

/** `createAuth`: the auth instance for one request ctx. */
type AuthFactory<DM extends GenericDataModel> = (ctx: GenericCtx<DM>) => { api: { revokeSession: (input: { body: { token: string }, headers: Headers }) => Promise<unknown> } }

/** The auth instance: the component's client, and the factory of its Better Auth server. Named, so the declarations do not spell out every Better Auth endpoint. */
export interface AuthInstance<DM extends GenericDataModel> {
  authComponent: ReturnType<typeof createAuthComponent<DM>>
  createAuth: (ctx: GenericCtx<DM>) => ReturnType<typeof betterAuth<ReturnType<typeof buildAuthOptions>>>
}

/**
 * The app functions the auth domain returns for the scaffold to re-export,
 * following Convex's API remounting pattern for component client code.
 */
function authApi<DM extends GenericDataModel>(
  components: AuthSetupComponents,
  options: AuthBuildOptions<DM>,
  createAuth: AuthFactory<DM>,
  runtime: Omit<AuthRuntime<DM>, 'ctx'>,
  keepPath?: string,
  rateLimiter?: PackagedRateLimiter,
  ownerChanged?: OwnerChanged,
  roles: RoleOptions = {},
) {
  const authComponent = createAuthComponent<DM>(components.backend)
  const adapter = componentAdapterRefs(components)
  // Each function's policy is checked before its handler: a `user` write
  // reads the account and the session fresh, so one deleted, banned or signed
  // out since its token was minted is refused at once; a read trusts the
  // token's claims.
  const fn = packagedBuilders({ components: components as never, rateLimiter })

  // The signed-in account, without the hash of a passkey-only account's
  // recovery code: it is the server's alone, as Better Auth's own reads
  // never return it either.
  const getAuthUser = fn.query('getAuthUser', {
    policy: { access: 'user' },
    args: {},
    returns: vAuthUser,
    handler: async (ctx) => {
      const { recoveryCodeHash: _hash, ...user } = await authComponent.getAuthUser(ctx as never)
      return user
    },
  })

  // The paths the deployment links to and serves on, for diagnostics: each
  // must equal what nuxt.config declares, and only `nuxt-backend doctor` can
  // see both sides to compare them (`page-paths`). Equal whenever the
  // deployed code carries the generated paths file.
  // The keep link is built by the account domain from its own `paths`: the path it
  // really uses is reported, not the one auth domain was given.
  const paths: BackendPaths = { ...resolveBackendPaths(options.paths), ...(keepPath ? { keepAccount: keepPath } : {}) }
  const authConfig = fn.query('authConfig', {
    policy: { access: 'public' },
    args: {},
    returns: v.object({ paths: vBackendPaths }),
    handler: async () => ({ paths }),
  })

  // Name-only by design: an email change needs a code from each address,
  // so the profile page cannot move an account to an unproven address
  // through this mutation.
  const updateProfile = fn.mutation('updateProfile', {
    policy: { access: 'user' },
    args: { name: v.string() },
    returns: v.null(),
    handler: async (ctx, { name }) => {
      const identity = (await identityOf(ctx))!
      const trimmed = name.trim()
      if (!trimmed || trimmed.length > 256) {
        throw backendError('invalid_input', { field: 'name' }, 'Name must be 1-256 characters.')
      }
      await ctx.runMutation(adapter.updateOne, {
        input: {
          model: 'user',
          where: [{ field: '_id', value: identity.subject }],
          update: { name: trimmed, updatedAt: Date.now() },
        },
      })
      return null
    },
  })

  // The caller's device sessions, read from the session table the way
  // upstream's `safeGetAuthUser` reads it. Better Auth's /list-sessions is no
  // use here: it refuses any session older than `freshAge`, which the package
  // sets to RECENT_SIGN_IN_TTL (ten minutes), so a settings page would
  // break for everyone signed in more than ten minutes ago.
  // Rows carry ids, never tokens. `null` for a token that belongs to no
  // session.
  const listSessions = fn.query('listSessions', {
    policy: { access: 'user' },
    args: {},
    returns: v.union(v.array(vDeviceSession), v.null()),
    handler: async (ctx): Promise<Session[] | null> => {
      const identity = (await identityOf(ctx))!
      const sessionId = identitySessionId(identity)
      if (!sessionId) return null
      const rows = await userSessions(ctx, adapter, identity.subject)
      return rows.map(row => ({
        id: row._id,
        userAgent: row.userAgent ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        expiresAt: row.expiresAt,
        current: row._id === sessionId,
      }))
    },
  })

  // Sign one of the caller's sessions out, by id. The id is looked up among
  // the caller's own sessions, then Better Auth's /revoke-session does the
  // rest with headers built from the caller's session (`getAuth`), so its
  // ownership check, database hooks and secondary storage all apply. The
  // token never reaches the browser. Signing someone's devices out is theirs
  // to do: an administrator impersonating them is refused.
  const revokeSession = fn.mutation('revokeSession', {
    policy: { access: 'user', sensitive: true },
    // The account's defence: a stolen session that drained `write` cannot keep the person from signing it out.
    limit: false,
    args: { sessionId: v.string() },
    returns: v.null(),
    handler: async (ctx, { sessionId }) => {
      const identity = (await identityOf(ctx))!
      if (!identitySessionId(identity)) throw backendError('unauthenticated', {}, 'Sign in to manage your sessions.')
      const target = (await userSessions(ctx, adapter, identity.subject)).find(row => row._id === sessionId)
      if (!target) throw backendError('invalid_input', { field: 'sessionId' }, 'Session not found.')
      const { auth, headers } = await authComponent.getAuth(createAuth as never, ctx as unknown as GenericCtx<DM>)
      await (auth as unknown as ReturnType<AuthFactory<DM>>).api.revokeSession({ body: { token: target.token }, headers })
      return null
    },
  })

  // The caller's latest sign-ins from a new device, and with the recovery
  // code: the Alerts section of the security page. Each names its device
  // and, while it lasts, its session, which the section signs out. `[]`
  // from a backend component that keeps no devices.
  const devices = (components.backend as { devices?: { alerts: FunctionReference<'query', 'internal', { userId: string }, SignInAlert[]> } }).devices
  const listSignInAlerts = fn.query('listSignInAlerts', {
    policy: { access: 'user' },
    args: {},
    // `null` to a caller signed out, as every read of the account's own.
    returns: v.union(v.array(vSignInAlert), v.null()),
    handler: async (ctx): Promise<SignInAlert[] | null> => {
      const identity = (await identityOf(ctx))!
      return devices ? await ctx.runQuery(devices.alerts, { userId: identity.subject }) : []
    },
  })

  return {
    getAuthUser,
    authConfig,
    updateProfile,
    listSessions,
    revokeSession,
    listSignInAlerts,
    ...workspaceFunctions({ components, fn, options: options.workspaces, ranks: roles.permissions?.ranks, runtime, ownerChanged }),
    ...workspaceRoleFunctions({ components, fn, max: options.workspaces?.customRoles, ...roles, record: runtime.audit!.recordBackendEvent }),
  }
}

/** The `workspaces` options the auth domain reads; the organization plugin's own options pass through none. */
const WORKSPACE_KEYS = new Set(['invitationExpiresIn', 'inviteLink', 'customRoles', 'canCreate', 'canInvite'])

/** The shortest `invitationExpiresIn`: an hour. A length meant in seconds falls under it. */
const MIN_INVITATION_TTL = 60 * 60 * 1000

/** What replaces an organization plugin option that `workspaces` no longer passes through. */
const WORKSPACE_REPLACEMENTS: Readonly<Record<string, string>> = {
  organizationHooks: 'its invitation guard is `canInvite`, and its after-hooks are `hooks` of defineBackend',
  onCreate: 'it is `hooks[\'workspace:created\']` of defineBackend',
  onWorkspaceDeleted: 'it is `hooks[\'workspace:deleted\']` of defineBackend',
  onMemberAdded: 'it is `hooks[\'member:added\']` of defineBackend',
  onMemberRemoved: 'it is `hooks[\'member:removed\']` of defineBackend',
  sendInvitationEmail: 'the `invite` template sends it, yours under `email.templates`',
  invitationPath: 'set `backend.pages.acceptInvitation` in nuxt.config',
}

/**
 * Refuse a `workspaces` key the auth domain does not read: an option the
 * organization plugin took (a guard in `organizationHooks`, a limit) would
 * otherwise be dropped without a word, and a guard an app kept would fail
 * open.
 */
function assertWorkspaceOptions(workspaces: unknown): void {
  if (!workspaces || typeof workspaces !== 'object') return
  const { invitationExpiresIn, customRoles } = workspaces as { invitationExpiresIn?: number, customRoles?: number }
  if (invitationExpiresIn !== undefined && !(Number.isFinite(invitationExpiresIn) && invitationExpiresIn >= MIN_INVITATION_TTL)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ auth }): \`workspaces.invitationExpiresIn\` is a number of milliseconds, an hour at least, not ${invitationExpiresIn}: \`7 * DAY\`, with \`DAY\` from 'nuxt-backend/server'.`)
  }
  if (customRoles !== undefined && !(Number.isInteger(customRoles) && customRoles >= 0 && customRoles <= CUSTOM_ROLES_MAX)) {
    throw new TypeError(`[nuxt-backend] defineBackend({ auth }): \`workspaces.customRoles\` is how many roles a workspace makes of its own, from 0 to ${CUSTOM_ROLES_MAX}, not ${JSON.stringify(customRoles)}.`)
  }
  assertInviteLinkOptions((workspaces as { inviteLink?: unknown }).inviteLink)
  const unknown = Object.keys(workspaces).filter(key => !WORKSPACE_KEYS.has(key))
  if (unknown.length === 0) return
  const hints = unknown.map(key => WORKSPACE_REPLACEMENTS[key] ? `\`${key}\` (${WORKSPACE_REPLACEMENTS[key]})` : `\`${key}\``)
  throw new TypeError(
    `[nuxt-backend] defineBackend({ auth }): \`workspaces\` does not take ${hints.join(', ')}. It reads ${[...WORKSPACE_KEYS].join(', ')}; `
    + 'refuse a new workspace with `canCreate` and an invitation with `canInvite`, and react to workspace changes with the `\'workspace:created\'`, `\'workspace:deleted\'`, `\'member:added\'` and `\'member:removed\'` hooks.',
  )
}

/**
 * Check what the types cannot: an `authOptions.basePath`, which the auth
 * library's own type takes and the auth domain does not read, a
 * `workspaces` key it does not read either, and an invitation's length.
 */
function assertSetupOptions(options: unknown): void {
  const given = (options ?? {}) as { workspaces?: unknown, authOptions?: object }
  if (given.authOptions && 'basePath' in given.authOptions) {
    throw new TypeError('[nuxt-backend] defineBackend({ auth: { authOptions } }): `authOptions.basePath` is not read. Set the auth route with `backend.pages.auth` in nuxt.config, which the Nuxt module writes into config.generated.ts.')
  }
  assertWorkspaceOptions(given.workspaces)
}

/** The cross-component options. */
function integrationsOf<DM extends GenericDataModel>(options: SetupAuthOptions<DM>): AuthIntegrations<DM> {
  const { email, rateLimiter, onUserCreated, canSignIn, onWorkspaceCreated, onWorkspaceDeleted, onMemberAdded, onMemberRemoved, audit, account } = options
  return { email, rateLimiter, onUserCreated, canSignIn, onWorkspaceCreated, onWorkspaceDeleted, onMemberAdded, onMemberRemoved, audit, account }
}

/**
 * The app's auth, from one call: the auth instance factory and the functions
 * `nuxt-backend/api` deploys. `defineBackend` calls it with its `auth` key,
 * its other domains passed in, and holds the result as `backend.auth`. Every
 * auth email goes out through the `email` instance, with the templates it holds.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   auth: { canSignIn: async (ctx, { email }) => email.endsWith('@acme.com') },
 * })
 * ```
 */
export function setupAuth<
  DM extends GenericDataModel,
>(
  components: AuthSetupComponents,
  // The packaged builders make the functions; the app's builder is no longer read.
  _queryBuilder: QueryBuilder<DM, 'public'>,
  options: SetupAuthOptions<DM>,
): AuthInstance<DM> & ReturnType<typeof authApi<DM>> {
  assertSetupOptions(options)
  const { email: _email, rateLimiter: _rateLimiter, onUserCreated: _onUserCreated, canSignIn: _canSignIn, onWorkspaceCreated: _onWorkspaceCreated, onWorkspaceDeleted: _onWorkspaceDeleted, onMemberAdded: _onMemberAdded, onMemberRemoved: _onMemberRemoved, audit: _audit, account: _account, ownerChanged: _ownerChanged, roles, access, ...buildOptions } = options
  const authComponent = createAuthComponent<DM>(components.backend)
  const runtime = { ...resolveIntegrations(components, integrationsOf(options)), ...(access ? { access: access.gate } : {}), roleReads: roleReads(components, roles?.permissions), paths: resolveBackendPaths(options.paths) }

  // Every workspace and account it makes is told to billing's free plan: through
  // the listener `nuxt-backend/http` connects, else by its function's name.
  // A workspace that still bills is held from deletion by the guard it connects too.
  const createAuth = (ctx: GenericCtx<DM>) => betterAuth(buildAuthOptions(authComponent.adapter(ctx), buildOptions, { ctx, ...runtime, entityCreated: listened, entityDeleting: guarded }))
  const listened = entityListenersOf(createAuth)
  const guarded = deletionGuardsOf(createAuth)

  return {
    authComponent,
    createAuth,
    ...authApi(components, buildOptions, createAuth, runtime, options.account?.keepPath, options.rateLimiter as PackagedRateLimiter | undefined, options.ownerChanged, roles),
  }
}
