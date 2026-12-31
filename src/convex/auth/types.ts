import type { createClient } from '@convex-dev/better-auth'
import type { BetterAuthOptions } from 'better-auth/minimal'
import type { admin } from 'better-auth/plugins'
import type { AnyComponents, AuthConfig, GenericActionCtx, GenericDataModel, GenericMutationCtx } from 'convex/server'
import type { Audit } from '../events/index.js'
import type { Account, AccountGate } from './account/index.js'
import type { AccessGate, AccessTicket } from '../access/tickets.js'
import type { Email } from '../email/index.js'
import type { EmailLifecycleRunner } from '../email/lifecycle/index.js'
import type { User, Workspace } from '../core/authorization.js'
import type { BackendPaths } from '../core/paths.js'
import type { RoleOptions } from './workspace-roles.js'

// The public types of `nuxt-backend/auth`, which the entry re-exports, plus
// the unexported helper types a public signature mentions
// (`PublicAuthComponentRef`). One file, in the order the API reference lists
// them: TypeDoc orders a page by declaring file, then position.

/**
 * A DataModel-independent Convex context that can run mutations / queries and
 * schedule work — what the auth email / rate-limit / lifecycle integrations
 * receive. Auth email flows execute inside a mutation/action, so the request
 * ctx is narrowed to one of these. Kept structural (rather than
 * `GenericMutationCtx<DM>`) so a context for *any* data model is assignable.
 */
export interface AuthMutationCtx {
  runMutation: GenericActionCtx<GenericDataModel>['runMutation']
  runQuery: GenericActionCtx<GenericDataModel>['runQuery']
  scheduler: GenericActionCtx<GenericDataModel>['scheduler']
}

/**
 * What the auth flows send their email through: the app's email
 * domain, which holds the templates and sends through the package's own
 * transport (the `backend` component's email module, on Resend). Restyle
 * the sign-in code, welcome and invitation emails there,
 * with `defineBackend({ email: { templates } })`.
 */
export type AuthEmail = Pick<Email, 'sendTemplate'> & { lifecycle?: EmailLifecycleRunner }

/**
 * Where the auth layer records its events (sign-ins, passkeys, workspace
 * invitations and roles, impersonations): the app's
 * events domain, from `nuxt-backend/events`.
 */
export type AuthAudit = Pick<Audit, 'recordBackendEvent'>

/**
 * What erases an account once it is deleted, and says whose deletion would
 * leave a workspace without an owner: the app's account domain,
 * from `nuxt-backend/auth`.
 */
export type AuthAccount = Pick<Account, 'forget' | 'soleOwnerships'> & Partial<Pick<Account, 'scheduleDeletion'>> & { gate?: AccountGate, keepPath?: string }

/**
 * The named rate limits the auth flows consult (a subset of the defaults):
 * code sends — per email (`emailOtp`, keyed by a SHA-256 of the address),
 * per visitor (`emailOtpClient`, once the app's server signs their address) and
 * deployment-wide (`emailOtpGlobal`, the backstop against mass probing;
 * `signUpOtpGlobal` in its place for an address with no account, while
 * `access` is wired) —
 * code checks per address (`emailOtpAttempt`, keyed the same way), the
 * privileged routes throttled per caller (`admin`, `invitation`,
 * `workspaceCreate` for a new workspace, `accountDelete` for an account's
 * own deletion, and `emailChange` for the code an email change sends to
 * the new address) with
 * a deployment-wide ceiling behind the last two (`invitationGlobal`,
 * `emailOtpGlobal`), and the routes anyone may call without a session: the passkey sign-in
 * challenge, per client address (`passkeySignIn`) and deployment-wide
 * (`passkeySignInGlobal`).
 */
export type AuthRateLimitName = 'emailOtp' | 'emailOtpClient' | 'emailOtpGlobal' | 'signUpOtpGlobal' | 'emailOtpAttempt' | 'emailChange' | 'admin' | 'invitation' | 'invitationGlobal' | 'workspaceCreate' | 'accountDelete' | 'passkeySignIn' | 'passkeySignInGlobal'

/**
 * Guards auth-sensitive flows. Satisfied by `backend.limits`, which seeds
 * these named limits.
 */
export interface AuthRateLimiter {
  // A method signature, not a function-typed property: methods are compared
  // bivariantly, so a limiter whose `ctx` is upstream's own union of
  // mutation and action contexts still assigns to this shape. The limiter
  // only runs functions, so it is not owed the scheduler.
  limit(
    ctx: Pick<AuthMutationCtx, 'runQuery' | 'runMutation'>,
    name: AuthRateLimitName,
    options?: { key?: string, throws?: boolean },
  ): Promise<{ ok: boolean, retryAfter?: number }>
  /** What {@link AuthRateLimiter.limit} would answer, spending nothing. Without it, a request its address's limit refuses still spends `emailOtpGlobal`. */
  check?(
    ctx: Pick<AuthMutationCtx, 'runQuery' | 'runMutation'>,
    name: AuthRateLimitName,
    options?: { key?: string },
  ): Promise<{ ok: boolean, retryAfter?: number }>
}

/**
 * Fired after a user is created — e.g. to kick off a welcome workflow.
 * Receives the full request ctx (a mutation or action ctx for your data model),
 * so it can `runMutation`, schedule work, or start a Workflow. Better Auth
 * runs an after-hook a second time when it throws, so make it safe to repeat.
 */
export type OnUserCreated<DM extends GenericDataModel = GenericDataModel>
  = (ctx: GenericMutationCtx<DM> | GenericActionCtx<DM>, user: Pick<User, 'id' | 'email' | 'name'>) => Promise<void>

/**
 * Where a `CanSignIn` verdict is being asked for:
 *
 * - `'sign-in'` — an OTP sign-in code was requested for the address, before
 *   anything is sent. `isNewUser` says whether the address has an account.
 * - `'user-create'` — an account is about to be created (any path).
 *   `isNewUser` is always `true`.
 * - `'session'` — a session is about to be created for an existing account
 *   (OTP verification, passkey sign-in, …). `isNewUser` is always `false`.
 * - `'email-change'` — a signed-in account asks to move to `email`, its new
 *   address: before a code goes to it, and again before the account moves.
 *   `isNewUser` is always `false`: the person already has an account.
 */
export type CanSignInPurpose = 'sign-in' | 'user-create' | 'session' | 'email-change'

/** What `CanSignIn` is asked about. */
export interface CanSignInInput {
  /** The address, as Better Auth holds it (lower-cased). */
  email: string
  /** `true` when no account exists for the address yet. */
  isNewUser: boolean
  purpose: CanSignInPurpose
  /**
   * At `user-create`, the ticket that admits the address while the app is
   * closed (the `access` key): `invite-code`, `access-link`,
   * `member-ticket`, `invitation`, `waitlist`, `workspace-invitation`, `gift`, `domain` or
   * `administrator`. `null` in an open phase, without `access`, for an
   * existing account and at the other purposes.
   */
  ticket: AccessTicket | null
}

/**
 * What a guard of yours answers (`canSignIn`, a workspace's `canCreate` and
 * `canInvite`): `true` to allow, or a refusal with an optional message shown
 * to the person as written. Without one, they read the package's label for
 * that refusal, in their language.
 */
export type GuardVerdict = true | { allowed: false, message?: string }

/**
 * Gate sign-in and account creation — e.g. an invite-only launch, an
 * allow-list, or a closed beta. Consulted (with the full request ctx, so it
 * can query the app's own tables) before an OTP is sent for a sign-in
 * request, before any account is created, before a session is created for an
 * existing account, and before an account moves to a new address (see
 * {@link CanSignInPurpose}). `useLoginFlow().error` shows a refusal: its
 * message, or without one the `errors.forbidden_sign_in_refused` label (in
 * English, "Sign-in is by invitation right now.").
 *
 * A refusal at `'sign-in'` answers whoever typed the address, so a gate that
 * refuses new addresses there tells anyone which addresses have an account.
 * To keep that private, allow every `'sign-in'` and refuse at
 * `'user-create'`: only the person holding the mailbox, who has the code,
 * reads that refusal.
 */
export type CanSignIn<DM extends GenericDataModel = GenericDataModel>
  = (ctx: GenericMutationCtx<DM> | GenericActionCtx<DM>, input: CanSignInInput) => Promise<GuardVerdict>

/**
 * The cross-component part of {@link SetupAuthOptions}: the `email`
 * instance every auth email goes out through (required), a `rateLimiter` to
 * throttle sending and checking codes and the privileged routes, `canSignIn`
 * to gate who may sign in or sign up, and `onUserCreated`
 * to run side effects (durable workflows, analytics, erasure) around the
 * account lifecycle. A code or an invitation the deployment cannot deliver —
 * no `EMAIL_API_KEY`, test mode, no `EMAIL_FROM` — is refused on the request,
 * with a message the form shows and the setting to change in the logs (a
 * `development` `BACKEND_ENVIRONMENT` echoes codes to the console instead).
 */
export interface AuthIntegrations<DM extends GenericDataModel = GenericDataModel> {
  /** The app's email domain: the sign-in codes and every other auth email go out through it. */
  email: AuthEmail
  rateLimiter?: AuthRateLimiter
  /** The app's `'user:created'` hook: after an account is created, after its welcome email. See {@link OnUserCreated}. @internal */
  onUserCreated?: OnUserCreated<DM>
  /**
   * Gate sign-in / sign-up (invite-only, allow-list, closed beta). See `CanSignIn`.
   *
   * @guarantee
   * - Runs: in the auth request (a mutation or action ctx), before the write it guards
   * - Delivery: every time the gate is asked: a code request, an account creation, each new session, and twice for an email change
   * - Order: before any write, so a refusal leaves nothing behind
   * - When it throws: the error propagates as thrown and fails the request; return `{ allowed: false }` to refuse with `forbidden`, reason `sign_in_refused`
   * - Idempotency: a read only: it runs several times for one sign-in
   */
  canSignIn?: CanSignIn<DM>
  /** The app's `'workspace:created'` hook. @internal */
  onWorkspaceCreated?: WorkspaceHook<WorkspaceEvent, DM>
  /** The app's `'workspace:deleted'` hook. @internal */
  onWorkspaceDeleted?: WorkspaceHook<WorkspaceEvent, DM>
  /** The app's `'member:added'` hook. @internal */
  onMemberAdded?: WorkspaceHook<WorkspaceMemberEvent, DM>
  /** The app's `'member:removed'` hook. @internal */
  onMemberRemoved?: WorkspaceHook<WorkspaceMemberEvent, DM>
  /**
   * The app's events domain: the auth layer
   * records its events through it, so they reach the `'event:recorded'` hook.
   * Every event is recorded without it too, through the component, and
   * never reaches the hook.
   */
  audit?: AuthAudit
  /**
   * The app's account domain: an
   * account's deletion (`/delete-user`,
   * `/admin/remove-user`) erases everything of it through it, the
   * providers' records and the app's own sources included, and is refused
   * while it is the only owner of a workspace others belong to. Without
   * it, the component's own tables are erased and the refusal holds; the
   * providers' records and the app's tables are left.
   */
  account?: AuthAccount
  /** Billing's part of a workspace's transfer. @internal */
  ownerChanged?: OwnerChanged
  /** The app's permissions, and whether a workspace pays: what the roles it makes may hold. @internal */
  roles?: RoleOptions
}

/** Billing's part of a workspace's transfer: the provider's customer follows its new owner. */
export type OwnerChanged = (ctx: AuthMutationCtx, change: { entityId: string, from: string }) => Promise<void>

/** What the auth domain reads of the access domain. */
export interface AuthAccess {
  gate: AccessGate
}

/** Options for the bundled admin plugin (roles, permissions, ban, impersonation). */
export type AdminPluginOptions = Parameters<typeof admin>[0]

/** What the `'workspace:created'` and `'workspace:deleted'` hooks receive: the workspace, and the account that made it (its first owner) or deleted it. */
export interface WorkspaceEvent {
  workspace: Omit<Workspace, 'role' | 'permissions'>
  userId: string
}

/** What the `'member:added'` and `'member:removed'` hooks receive. */
export interface WorkspaceMemberEvent {
  workspace: Omit<Workspace, 'role' | 'permissions'>
  userId: string
  /** The member's role: `owner`, `admin`, `member`, or the id of one the workspace made. */
  role: string
}

/** What {@link WorkspaceOptions.canCreate} is asked about. */
export interface WorkspaceCreateInput {
  /** The account that makes the workspace, and would own it. */
  userId: string
  /** Its address, lower-cased. */
  email: string
  name: string
  slug: string
}

/** What {@link WorkspaceOptions.canInvite} is asked about. */
export interface WorkspaceInviteInput {
  /** `email`: an invitation to one address. `link`: someone is joining through the workspace's invite link. */
  via: 'email' | 'link'
  /** The address invited, or the one of the account that joins, lower-cased. */
  email: string
  role: string
  workspaceId: string
  /** The account that invites, or made the link. */
  inviterId: string
}

/** A workspace. */
export interface WorkspaceInfo {
  id: string
  name: string
  slug: string
  /** The address of a picture. */
  logo: string | null
  /** Epoch ms. */
  createdAt: number
}

/** A workspace a person is in, and what they may do there. */
export interface JoinedWorkspace extends WorkspaceInfo {
  /** Their role: `owner`, `admin`, `member`, or the id of a role the workspace made. */
  role: string
  /** The name of the role the workspace made; `null` for a built-in one, which every page words itself. */
  roleName: string | null
  /** Everything the role lets them do, the app's permissions and the package's. */
  permissions: string[]
}

/** A member of a workspace, with their account. */
export interface WorkspaceMember {
  /** The membership's id, which a change of role, a removal or a hand-over names. */
  id: string
  userId: string
  /** `owner`, `admin`, `member`, or the id of a role the workspace made. */
  role: string
  /** When they joined, epoch ms. */
  joinedAt: number
  name: string
  email: string
  image: string | null
}

/** An invitation to a workspace, sent by email and not answered yet. */
export interface WorkspaceInvitation {
  id: string
  workspaceId: string
  /** The address it was sent to. */
  email: string
  /** The role the person gets on accepting: a built-in one, or the id of one the workspace made. */
  role: string
  /** Epoch ms. */
  expiresAt: number
  /** The account that sent it. */
  inviterId: string
}

/** An invitation the signed-in person has received. */
export interface ReceivedInvitation extends WorkspaceInvitation {
  workspaceName: string
  /** The name of the role, where the workspace made it; `null` for a built-in one. */
  roleName: string | null
}

/** A person's workspaces with what they may do in each, who is in the active one, and the invitations they have not answered: what `useWorkspace` reads. */
export interface WorkspacesView {
  workspaces: JoinedWorkspace[]
  /** The active workspace's members, and for whoever manages them the invitations it sent that give no more than their own role holds; `null` without one. */
  current: { id: string, members: WorkspaceMember[], invitations: WorkspaceInvitation[] } | null
  /** The invitations sent to the person's address, the expired ones too. */
  received: ReceivedInvitation[]
}

/** The invite link whoever manages a workspace's members can make (`auth.workspaces.inviteLink`). */
export interface InviteLinkOptions {
  /** How long a link works, in milliseconds, an hour at least. Default 7 days. */
  expiresIn?: number
  /** How many people join through one link, 1000 at most. Default 50. */
  maxUses?: number
}

/**
 * A workspace's invite link, as whoever manages its members reads it: `off` in an
 * app without them, `none` until someone makes one. A link that ended
 * (`expired`, `used-up`) stays readable until a new one takes its place.
 */
export type InviteLink
  = | { state: 'off' | 'none' }
    | {
      state: 'active' | 'expired' | 'used-up'
      /** What the link's address carries after the `#`: `/join#<token>`. */
      token: string
      /** How many people joined through it, and how many may. */
      uses: number
      maxUses: number
      /** Epoch ms. */
      expiresAt: number
      /** The account that made it. */
      createdBy: string
    }

/** Where an invite link leads, as anyone who holds it reads it. */
export interface InviteLinkPreview {
  status: 'valid' | 'expired' | 'used-up'
  workspace: { id: string, name: string, logo: string | null }
  /** Whether the signed-in caller is a member already. */
  member: boolean
}

/** A workspace hook: the request's Convex ctx (a mutation or action ctx), and the event. */
export type WorkspaceHook<E, DM extends GenericDataModel = GenericDataModel>
  = (ctx: GenericMutationCtx<DM> | GenericActionCtx<DM>, event: E) => Promise<void>

/**
 * Workspace options. Every account gets a personal workspace on its first
 * sign-in, set active, so a session always has an active workspace. Its
 * roles are the built-in `owner`, `admin` and `member`, and the ones it
 * makes of its own from the app's `permissions`.
 */
export interface WorkspaceOptions<DM extends GenericDataModel = GenericDataModel> {
  /** How long an invitation can be accepted, in milliseconds, an hour at least. Default 48 hours. */
  invitationExpiresIn?: number
  /**
   * How many roles a workspace makes of its own, 100 at most: a name, and
   * what its holders may do. Default 20; `0` turns them off, and the ones
   * made before stay until they are deleted.
   */
  customRoles?: number
  /**
   * The link whoever manages a workspace's members shares to let people in as
   * members: how long one works and how many people it takes. On by default,
   * with 7 days and 50 people; `false` turns links off, and the ones made
   * before stop working.
   */
  inviteLink?: InviteLinkOptions | false
  /**
   * Refuse a new workspace before it is made: `true` to allow, or
   * `{ allowed: false, message? }`, refused as `forbidden` with reason
   * `workspace_refused`, carrying your message. The personal workspace
   * every account starts with is never asked about.
   *
   * @guarantee
   * - Runs: in the request that creates the workspace (a mutation or action ctx), before it is stored
   * - Delivery: once per workspace asked for
   * - Order: before any write, so a refusal leaves nothing behind
   * - When it throws: the request fails and nothing is stored; return `{ allowed: false }` to refuse with `forbidden`, reason `workspace_refused`
   * - Idempotency: a read only
   */
  canCreate?: (ctx: GenericMutationCtx<DM> | GenericActionCtx<DM>, input: WorkspaceCreateInput) => Promise<GuardVerdict>
  /**
   * Refuse an invitation before it is stored or emailed, and a person an
   * invite link would let in (`via` says which): `true` to allow, or
   * `{ allowed: false, message? }`, refused as `forbidden` with reason
   * `invitation_refused`, carrying your message.
   *
   * @guarantee
   * - Runs: in the request that invites, or joins by the link (a mutation or action ctx), before anything is stored
   * - Delivery: once per invitation asked for, and once per person joining by a link
   * - Order: before any write, so a refusal leaves nothing behind
   * - When it throws: the request fails and nothing is stored or emailed; return `{ allowed: false }` to refuse with `forbidden`, reason `invitation_refused`
   * - Idempotency: a read only
   */
  canInvite?: (ctx: GenericMutationCtx<DM> | GenericActionCtx<DM>, input: WorkspaceInviteInput) => Promise<GuardVerdict>
}

/**
 * Everything the auth domain takes: the auth library's own options, the bundled
 * plugins' options, and the cross-component wiring of {@link AuthIntegrations}.
 */
export interface SetupAuthOptions<
  DM extends GenericDataModel = GenericDataModel,
> extends AuthIntegrations<DM> {
  /** Override the default auth config (e.g. to add custom providers) */
  authConfig?: AuthConfig
  /** Override Better Auth options (merged with defaults) */
  authOptions?: BetterAuthOptions
  /**
   * The app's paths, `config.paths` of the `config.generated.ts` the Nuxt module writes
   * from nuxt.config (`backend.pages`): the auth
   * routes' base path, and the pages the auth emails link to (an invitation,
   * a recovered passkey-only account, a waitlist place). A key left out takes
   * its page's default path.
   */
  paths?: Partial<BackendPaths>
  /** Admin plugin options: roles via `adminRoles`/`ac`, ban, impersonation. */
  admin?: AdminPluginOptions
  /** Workspace options: where invitation emails link, how long an invitation lasts, and the workspace hooks. */
  workspaces?: WorkspaceOptions<DM>
  /**
   * The app's access domain: the launch
   * phase and the tickets that admit a new address. Existing accounts
   * always sign in; `canSignIn` still runs after it, as your own veto.
   */
  access?: AuthAccess
}

/**
 * The options the auth domain builds the auth instance from, apart from the
 * cross-component wiring it resolves separately.
 */
export type AuthBuildOptions<DM extends GenericDataModel = GenericDataModel> = Omit<SetupAuthOptions<DM>, keyof AuthIntegrations | 'access'>

/** Component API shape expected by the Better Auth client. */
export type AuthComponentApi = Parameters<typeof createClient>[0]
export type PublicAuthComponentRef = AuthComponentApi | AnyComponents[string]

/**
 * The component handles the auth setup reads from your generated `components`
 * object. Pass the whole object — the `backend` key is picked structurally.
 *
 * `backend` is the package's all-in-one component: its `adapter` module is the
 * Better Auth CRUD surface. Auth email goes out through the `email` option
 * (see {@link AuthIntegrations}).
 */
export interface AuthSetupComponents {
  backend: PublicAuthComponentRef
}

/** One of the caller's latest sign-ins from a new device, as `listSignInAlerts` returns it. */
export interface SignInAlert {
  /** When the device signed in, epoch ms. */
  at: number
  /** The browser and the system, when the user agent named them. */
  browser?: string
  os?: string
  /** It signed in with the account's recovery code, which always counts as a new device. */
  recovery: boolean
  /** The session it opened. */
  sessionId?: string
  /** Every session the device opened from then on, that one first: compare with `listSessions` to sign the device out while they last. */
  sessionIds?: string[]
}

/** One of the caller's device sessions, as `listSessions` returns it. */
export interface Session {
  id: string
  userAgent: string | null
  createdAt: number
  updatedAt: number
  /** Epoch ms; a session past it no longer signs anyone in. */
  expiresAt: number
  /** Whether this is the session the caller is signed in with. */
  current: boolean
}
