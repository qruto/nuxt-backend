import {
  actionGeneric,
  type ActionBuilder,
  componentsGeneric,
  type GenericActionCtx,
  type GenericMutationCtx,
  type HttpRouter,
  internalMutationGeneric,
  mutationGeneric,
  type MutationBuilder,
  queryGeneric,
  type QueryBuilder,
} from 'convex/server'
import type { ObjectType, PropertyValidators } from 'convex/values'
import { type Access, type AccessComponents, setupAccess } from './access/index.js'
import { setupWaitlist, type Waitlist } from './access/waitlist/index.js'
import { type Agents, type AgentsOptions, setupAgents } from './agents/index.js'
import * as packaged from './api.js'
import type { Ai, AiComponents, SetupAiConfig } from './ai/config.js'
import { defineJobQueue, type JobEnd, type JobQueue, type JobQueueOptions } from './ai/jobs/api.js'
import type { QueueOptions } from './ai/jobs/queue.js'
import { setupAi } from './ai/setup.js'
import { type Account, type AccountComponents, setupAccount, type SetupAccountOptions } from './auth/account/index.js'
import { moderationProcessorsOf } from './auth/account/legal.js'
import { type Admin, type AdminComponents, setupAdmin } from './auth/admin/index.js'
import { setupWebhookLog, type WebhookLogComponents } from './auth/admin/webhooks.js'
import { onEntityCreated } from './auth/entities.js'
import { type AuthInstance, setupAuth } from './auth/index.js'
import { type BackendWorkspaces, workspaceReads } from './auth/workspace-functions.js'
import type { AuthSetupComponents, SetupAuthOptions } from './auth/types.js'
import type { AccessOptions, AccountOptions, AdminOptions, AiOptions, AuthOptions, BillingOptions, EmailOptions, EventsOptions, NotificationsOptions, ReferralsOptions, StorageOptions } from './core/options.js'
import { setupBilling } from './billing/index.js'
import { type ReferralComponents, type ReferralsDomain, setupReferrals } from './billing/referrals/index.js'
import type { BillingComponents, BillingEvent, SetupBillingConfig } from './billing/types/setup.js'
import type { BillingDomain } from './billing/types/surface.js'
import { createAuthorization, type User, type Workspace } from './core/authorization.js'
import { DEFAULT_ADMIN_ROLES } from './core/constants.js'
import { dormant, DORMANT_ROUTES } from './core/dormant.js'
import { nameFunctionsUnderBackend } from './core/function-names.js'
import { createFunctions, type FunctionsComponents } from './core/functions.js'
import { logBackend } from './core/log.js'
import type { BackendPaths } from './core/paths.js'
import type { RegisteredDataModel } from './core/register.js'
import { checkPermissions, type PermissionDefinitions, setupPermissions } from './core/permissions.js'
import { DEFAULT_LIMITS, type RateLimitConfig, type RateLimiterComponents, setupRateLimiter } from './core/rate-limit.js'
import { claimBackend, type ForwardedFunction, isRegisteredFunction, type OptionalDomain, setBackend } from './core/registry.js'
import { type BackendWebhooks, setupWebhooks, type WebhooksComponents, type WebhooksOptions } from './webhooks/index.js'
import { leaveRooms, type BackendPresence, type PresenceComponents, type PresenceOptions, setupPresence } from './data/presence.js'
import { type BackendSearch, createSearch } from './data/search.js'
import { type RestoredComponents, setupRestored } from './data/restored.js'
import { setupStorage, type Storage, type StorageComponents } from './data/storage.js'
import { defineEmailSequence, type EmailSequenceStep, setupWorkflows, type WorkflowComponents } from './data/workflows.js'
import { type Email, type EmailComponents, type EmailEvent, setupEmail, type SetupEmailOptions } from './email/index.js'
import { type Notifications, type NotificationsComponents, setupNotifications } from './email/notifications/index.js'
import { type Audit, type AuditComponents, type BackendEvent, setupAudit, type SetupAuditOptions } from './events/index.js'
import { type Flags, type FlagsComponents, setupFlags } from './flags/index.js'
import { checkFlags, type FlagDefinitions } from './flags/rules.js'
import { setupLimits } from './core/limits.js'
import { type BackendRetention, createRetention } from './core/retention.js'
import { registerBackendRoutes, type RegisterBackendRoutesOptions } from './core/routes.js'
import { type Api, defineApi, type EndpointDeps, type KeyBuilder, keyBuilder } from './keys/endpoints.js'
import { type ApiKeys, type ApiKeysOptions, apiKeysRefs, setupApiKeys } from './keys/index.js'
import type { ApiEndpoints } from './keys/routes.js'

// `nuxt-backend/server`: the whole backend from one call in the app's
// `backend/backend.ts`. No type argument and no `components`: the component
// handles come from `componentsGeneric()`, by the names the managed
// `convex.config.ts` mounts them under, and the app's types from `Register`.
//
// The domains are still built by their `setup*` factories, in dependency
// order; the functions those build are collected under one namespace and
// reached through `nuxt-backend/api` (core/forward.ts). A domain whose
// functions become module-level definitions drops out of `collect` below.

/**
 * The app's types, with no type argument on the call. The generated
 * `backend/config.generated.ts` augments it with the app's data model:
 *
 * ```ts
 * declare module 'nuxt-backend/server' {
 *   interface Register { dataModel: DataModel }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface Register {}

/** What the generated `config.generated.ts` exports as `config`: the paths, the brand and the labels. */
interface BackendConfig {
  /** The app's paths, from nuxt.config. */
  paths?: Partial<BackendPaths>
  /** The brand every email carries. */
  brand?: SetupEmailOptions['brand']
  /** The app's own labels, by locale. */
  labels?: SetupEmailOptions['labels']
}

/** The ctx a hook runs with: the mutation or the action the event happened in. */
type BackendHookCtx = GenericMutationCtx<RegisteredDataModel> | GenericActionCtx<RegisteredDataModel>

/**
 * Every callback the package calls after something happened, by name. A
 * hook may return anything: what it returns is awaited and dropped.
 */
export interface BackendHooks {
  /**
   * After an account is created, after its welcome email. It can run twice:
   * key what it starts on `user.id`.
   *
   * @guarantee
   * - Runs: in the auth request that created the account (a mutation or action ctx), after its welcome email
   * - Delivery: once, or twice when it throws: Better Auth runs a failed after-hook a second time
   * - Order: after the account is created
   * - When it throws: run again once; a second throw fails the sign-up request, and the account stays created
   * - Idempotency: key what it starts on `user.id`, since it can run twice
   */
  'user:created'?: (ctx: BackendHookCtx, user: Pick<User, 'id' | 'email' | 'name'>) => unknown
  /**
   * After an account is deleted, whoever deletes it: the person, once the
   * grace period ends, an administrator, or your own server code.
   *
   * @guarantee
   * - Runs: in the account's erasure, in the background (an action ctx)
   * - Delivery: once per deletion, and again when it throws
   * - Order: after the providers' records and your own `account.sources` are erased
   * - When it throws: retried five times with a growing wait, then logged as `account.erasure_failed` and tried again hours later, with no `name`; the deletion stands
   * - Idempotency: make it safe to run again, by `user.id`
   */
  'user:deleted'?: (ctx: BackendHookCtx, user: Pick<User, 'id' | 'email' | 'name'>) => unknown
  /**
   * After a workspace is created: by the person (`userId`, its first owner),
   * or for them at their first sign-in, their personal one. Its owner's
   * `'member:added'` runs first.
   *
   * @guarantee
   * - Runs: in the auth request that created the workspace (a mutation or action ctx)
   * - Delivery: once per workspace; nothing runs it again when it throws
   * - Order: after the workspace and its owner's membership are written, and before billing starts its free plan
   * - When it throws: the request fails, the sign-in that made a personal workspace included; the workspace stays, and the next sign-in opens it
   * - Idempotency: key what it starts on `workspace.id`; schedule a function for work that must survive a failure
   */
  'workspace:created'?: (ctx: BackendHookCtx, event: { workspace: Omit<Workspace, 'role'>, userId: string }) => unknown
  /**
   * After a workspace is deleted, its members and invitations with it: erase
   * your own rows of it here. The package erases its own, and cancels or
   * deletes the provider's customer, in the background. It does not run for
   * the workspaces that go with a deleted account: `'user:deleted'` tells
   * you of that one.
   *
   * @guarantee
   * - Runs: in the auth request that deleted the workspace (a mutation or action ctx)
   * - Delivery: once per deletion; nothing runs it again when it throws
   * - Order: after the workspace is gone and its erasure has started
   * - When it throws: the request fails; the workspace stays deleted, and its erasure goes on
   * - Idempotency: make the erasure safe to run again, by `workspace.id`; schedule a function that erases in batches for more rows than one transaction holds
   */
  'workspace:deleted'?: (ctx: BackendHookCtx, event: { workspace: Omit<Workspace, 'role'>, userId: string }) => unknown
  /**
   * After an account joins a workspace: as its creator, through an accepted
   * invitation, or added by an owner or an administrator.
   *
   * @guarantee
   * - Runs: in the auth request that added the member (a mutation or action ctx)
   * - Delivery: once per membership; nothing runs it again when it throws
   * - Order: after the membership is written; a creator's runs before `'workspace:created'`
   * - When it throws: the request fails; the membership stays
   * - Idempotency: key what it starts on `workspace.id` and `userId`; schedule a function for work that must survive a failure
   */
  'member:added'?: (ctx: BackendHookCtx, event: { workspace: Omit<Workspace, 'role'>, userId: string, role: string }) => unknown
  /**
   * After a member is removed from a workspace, or leaves it. It does not
   * run for the members of a deleted workspace, nor for a deleted account:
   * `'workspace:deleted'` and `'user:deleted'` tell you of those.
   *
   * @guarantee
   * - Runs: in the auth request that removed the member (a mutation or action ctx)
   * - Delivery: once per removal; nothing runs it again when it throws
   * - Order: after the membership is gone
   * - When it throws: the request fails; the member stays removed
   * - Idempotency: make it safe to run again, by `workspace.id` and `userId`; schedule a function for work that must survive a failure
   */
  'member:removed'?: (ctx: BackendHookCtx, event: { workspace: Omit<Workspace, 'role'>, userId: string, role: string }) => unknown
  /**
   * After an event is recorded on the audit trail, the package's own and
   * yours: hand it to a chat channel, an analytics pipeline, a SIEM.
   * Every event costs an action call once this hook is declared.
   *
   * @guarantee
   * - Runs: in an action of its own, scheduled by the transaction that recorded the event, once it commits
   * - Delivery: at most once per event: nothing retries a run that fails, and the event stays recorded
   * - Order: scheduled in the order events are recorded; runs may overlap, so order across events is not kept
   * - When it throws: the failure is in the deployment's logs; the event and what recorded it stand
   * - Idempotency: key what it writes on `event.id`
   */
  'event:recorded'?: (ctx: GenericActionCtx<RegisteredDataModel>, event: BackendEvent) => unknown
  /**
   * After a job of the queue ended: done, failed, stalled or canceled.
   * Settle what your own rows say about it. Its credits are the queue's:
   * never settle them here. Needs the `ai` key.
   *
   * @guarantee
   * - Runs: in a mutation of its own, scheduled by the transaction that ended the job, once it commits
   * - Delivery: exactly once per run of a job, whichever way it ended, except a job erased with its owner's account, which ends unheard
   * - Order: after the job's row reads its end; a retried job's runs are heard in turn, `retries` counting up; ends of different jobs run in no set order
   * - When it throws: what it wrote is rolled back and the failure is in the deployment's logs; the job's end and the queue's handling of its credits stand
   * - Idempotency: an administrator's retry runs a failed job again, and it ends again: compare `retries` with the run you last recorded, and let a later run's end win
   */
  'job:ended'?: (ctx: GenericMutationCtx<RegisteredDataModel>, job: JobEnd) => unknown
  /**
   * After a metered AI call or a job's charge took the balance from above
   * `ai.credits.lowBalanceThreshold` to it or below. A later spend that
   * stays below is silent. Needs the `ai` key, and the threshold.
   *
   * @guarantee
   * - Runs: in the action that settled the spend; for a job canceled after it made something, in one of its own, scheduled by the charge
   * - Delivery: once per crossing of the threshold downwards; two spends that settle across it at the same moment can both report it
   * - Order: after the spend settles
   * - When it throws: logged as `ai.balance_hook_failed` and swallowed; the spend stays settled
   * - Idempotency: a notification needs none; key anything else on `entityId` and the day
   */
  'credits:low'?: (ctx: GenericActionCtx<RegisteredDataModel>, event: { entityId: string, userId?: string, apiKey?: string, meter?: string, meterId?: string, balance: number, previousBalance: number, spent: number, threshold?: number }) => unknown
  /**
   * After a metered AI call or a job's charge took the balance from above zero to zero or
   * below. Needs the `ai` key.
   *
   * @guarantee
   * - Runs: in the action that settled the spend; for a job canceled after it made something, in one of its own, scheduled by the charge
   * - Delivery: once per crossing from a positive balance to zero or below; two spends that settle across it at the same moment can both report it
   * - Order: after the spend settles, and after `'credits:low'` when one spend crosses both
   * - When it throws: logged as `ai.balance_hook_failed` and swallowed; the spend stays settled
   * - Idempotency: a notification needs none; key anything else on `entityId` and the day
   */
  'credits:exhausted'?: (ctx: GenericActionCtx<RegisteredDataModel>, event: { entityId: string, userId?: string, apiKey?: string, meter?: string, meterId?: string, balance: number, previousBalance: number, spent: number, threshold?: number }) => unknown
  /**
   * After a verified event of the email provider: a delivery, a bounce, a
   * contact, mail received. `event.type` narrows `event.data`. A type
   * newer than this package arrives too, outside `EMAIL_EVENTS`.
   *
   * @guarantee
   * - Runs: in the webhook's HTTP action, after the package updated the email's status, its preferences and its suppressions
   * - Delivery: at least once: a delivery that was processed is never run again, one that threw is delivered again
   * - Order: as the provider delivers: no order across events
   * - When it throws: logged as `handler_error`, answered 500, and the provider tries again
   * - Idempotency: key what it writes on `event.id`, the same on every delivery of one event
   */
  'email:event'?: (ctx: GenericActionCtx<RegisteredDataModel>, event: EmailEvent) => unknown
  /**
   * After a change of the billing records, on every provider, once
   * the package acted on it: a subscription's change, an order paid,
   * refunded or disputed. It runs from the outbox, so a throw, or a run
   * longer than two minutes, runs it again later with the same `event.id`:
   * key what it starts on that id, and schedule an action for long work.
   *
   * @guarantee
   * - Runs: in the action ctx of the billing outbox's runner, on every provider, after the delivery's mutation recorded the change
   * - Delivery: once per change of the records; again after a throw or a run of more than two minutes, with the same `event.id`
   * - Order: last of the change's steps, after the activity trail, the emails, gifts and referrals, so it reads the records as the package left them
   * - When it throws: the hook alone runs again, 30 s, 2 min, 10 min and 1 h later; each logs `billing.effect_failed`, and the fifth is the last. One still running after two minutes counts as failed, though it may finish on its own. The delivery itself is kept
   * - Idempotency: key what it starts on `event.id`, the same each time a change is heard
   */
  'billing:event'?: (ctx: GenericActionCtx<RegisteredDataModel>, event: BillingEvent) => unknown
}

/** Query, mutation and action builders of the app's own: triggers, a custom ctx. */
interface BackendBuilders {
  query: QueryBuilder<RegisteredDataModel, 'public'>
  mutation: MutationBuilder<RegisteredDataModel, 'public'>
  action: ActionBuilder<RegisteredDataModel, 'public'>
  /** What `backend.retention` deletes through: your trigger-wrapped `internalMutation`, when an aggregate counts a table it prunes. */
  internalMutation?: MutationBuilder<RegisteredDataModel, 'internal'>
}

/** Limit definitions, in the rate limiter's own shape. */
export type LimitsOptions = Record<string, RateLimitConfig>

/**
 * The options of {@link defineBackend}: the generated config, the hooks, the
 * limits, and each domain's own options under its name, without the
 * dependencies the package now hands over itself.
 */
export interface BackendOptions extends BackendConfig {
  /** Every callback the package calls after something happened. */
  hooks?: BackendHooks
  /** Your limit definitions, merged over `DEFAULT_LIMITS`. Checked when `backend.ts` is evaluated: one that cannot work fails the push, naming the limit. */
  limits?: LimitsOptions
  /**
   * What a holder may be allowed to do in your app, by name, with what a
   * person reads beside its checkbox: `{ 'strips:write': 'Create and change comic strips' }`.
   * One list for everything that is given some of them. Checked when
   * `backend.ts` is evaluated: a name that cannot work fails the push.
   */
  permissions?: PermissionDefinitions
  /** Sign-in: methods, gates, workspaces. */
  auth?: AuthOptions
  /** Account data: export, erasure, consents. */
  account?: AccountOptions
  /**
   * The admin console. With `reports`, the content duties: the report functions exist once it is set.
   * Its `adminRoles` and `adminUserIds` name the administrators of every domain: the console's tabs,
   * the event trail, flags, the webhook log, AI's costs and job queue, and who passes the `admin` builder.
   */
  admin?: AdminOptions
  /** Email: templates, topics, the theme. */
  email?: EmailOptions
  /** Notifications: which events notify, and on which channels. */
  notifications?: NotificationsOptions
  /** The event trail. */
  events?: EventsOptions
  /** Launch phases, invites, the waitlist. Without it the app is open: the one phase `public`. */
  access?: AccessOptions
  /** The app's flags, by key. Checked when `backend.ts` is evaluated: a key or a definition that cannot work fails the push, naming the flag. */
  flags?: FlagDefinitions
  /** Files: accepted types, sizes, quotas. */
  storage?: StorageOptions
  /** Billing. Optional: without it billing is not built, and its functions and its webhook answer `unavailable`. */
  billing?: BillingOptions
  /** AI. Optional, and needs `billing` beside it: without it, AI's functions and its stream answer `unavailable`. */
  ai?: AiOptions
  /** Referrals. Optional, and needs `billing` beside it: without it, the referral functions answer `unavailable`. */
  referrals?: ReferralsOptions
  /** Who is here. Optional, and needs `@convex-dev/presence` installed and mounted: without the key, the presence functions answer `unavailable`. */
  presence?: PresenceOptions
  /**
   * AI assistants: with the key, people connect Claude, ChatGPT, Cursor and other MCP clients to the app, each to
   * one workspace and with the `permissions` they allow. Without it, nothing answers an assistant.
   */
  agents?: AgentsOptions
  /**
   * API keys, so other programs can call this app: a workspace's owners and
   * admins make them, and `backend.defineApi` lists what they may call.
   * Optional, and needs `permissions` beside it: without the key, the key
   * functions answer `unavailable` and no address of the API is mounted.
   */
  apiKeys?: ApiKeysOptions
  /** Outgoing webhooks: the events your app tells its customers' own systems about. Optional: without the key, `backend.webhooks` answers `unavailable`. */
  webhooks?: WebhooksOptions
  /** Only query, mutation and action builders of your own. */
  builders?: BackendBuilders
  /**
   * Where the provider webhooks and the AI stream mount, when not at their
   * defaults (`/billing/events`, `/email/events`, `/ai/stream`). Point the
   * provider dashboards at the paths you set.
   */
  routes?: BackendRoutes
}

/** The paths of the routes an app may move: each a path on the deployment's `.convex.site` origin. */
interface BackendRoutes {
  /** The billing provider's webhook. Default `/billing/events`. */
  billing?: string
  /** The email provider's webhook. Default `/email/events`. */
  email?: string
  /** The AI stream. Default `/ai/stream`. */
  ai?: string
}

/** The app's own function builders, each named for who may call what it builds. */
interface BackendFunctions {
  /** A signed-in person: `ctx.user`. */
  user: ReturnType<typeof createFunctions<RegisteredDataModel>>['authed']
  /** A member of the active workspace: `ctx.user` and `ctx.workspace`. */
  member: ReturnType<typeof createFunctions<RegisteredDataModel>>['workspace']
  /** A person with the `admin` role. */
  admin: ReturnType<typeof createFunctions<RegisteredDataModel>>['admin']
  /** A program with an API key, or a person's AI assistant: `ctx.workspace` and `ctx.caller`. What it builds is an endpoint, for {@link Backend.defineApi}. */
  key: KeyBuilder
}

/** The auth instance and the factory of its Better Auth server, for an HTTP action of your own. */
type BackendAuth = AuthInstance<RegisteredDataModel>

/** The email domain, with the sequences it sends. */
interface BackendEmail extends Email {
  /** A durable email drip: an internal workflow of this app. Export what it returns from `backend.ts`. */
  defineSequence: <Args extends PropertyValidators>(options: { args: Args, steps: EmailSequenceStep<ObjectType<Args>>[] }) => ReturnType<typeof defineEmailSequence<Args>>
}

/** The AI domain, with the queue built on it. */
interface BackendAi extends Ai {
  /** {@inheritDoc defineJobQueue} */
  defineQueue: (options?: JobQueueOptions) => JobQueue
}

/** The access domain, with its waitlist. */
interface BackendAccess extends Access {
  /** The waitlist of the `early-access` phase. */
  waitlist: Waitlist
}

/**
 * What {@link defineBackend} returns: every domain, by name. An optional
 * domain is always here; while its key is out of the options it is not
 * built, and every member of it reads as a function that throws
 * `unavailable`, reason `unconfigured`.
 */
export interface Backend {
  /** The app's own function builders: `user`, `member`, `admin`, and `key` for the API. */
  functions: BackendFunctions
  /**
   * What other programs may call, by method and path. The file that holds the
   * list is its version: with the `apiKeys` key, `backend/v1.ts` is served at
   * `/api/v1`. With the `agents` key, each endpoint with `tool` is a tool of
   * people's AI assistants. Needs one of the two.
   *
   * @example
   * ```ts [backend/v1.ts]
   * import { v } from 'convex/values'
   * import { backend, key } from './backend'
   *
   * export const { read, write, describe } = backend.defineApi({
   *   'GET /strips': key.query({
   *     permission: 'strips:read',
   *     summary: 'The newest strips',
   *     args: {},
   *     returns: v.array(v.object({ id: v.id('strips'), title: v.string() })),
   *     handler: async (ctx) => {
   *       const strips = await ctx.db.query('strips').withIndex('workspaceId', q => q.eq('workspaceId', ctx.workspace.id)).order('desc').take(20)
   *       return strips.map(strip => ({ id: strip._id, title: strip.title }))
   *     },
   *   }),
   * })
   * ```
   */
  defineApi: (endpoints: ApiEndpoints) => Api
  /** The one rate limiter: the defaults and your `limits`. */
  limits: ReturnType<typeof setupRateLimiter<LimitsOptions>>
  /** The workflow manager durable work runs on. */
  workflows: ReturnType<typeof setupWorkflows>
  /** Search queries over your own tables: `define`. */
  search: BackendSearch<RegisteredDataModel>
  /** Rows of your own tables that age out: `define` a rule, `schedule` them in `backend/crons.ts`. */
  retention: BackendRetention<RegisteredDataModel>
  auth: BackendAuth
  /** Workspaces, read from your own functions: one, its members, a person's role in it, the ones they are in. */
  workspaces: BackendWorkspaces
  account: Account
  admin: Admin
  email: BackendEmail
  notifications: Notifications
  events: Audit
  access: BackendAccess
  flags: Flags<FlagDefinitions>
  storage: Storage<RegisteredDataModel>
  /** Outgoing webhooks: tell a customer's own systems what happened, signed and tried again. */
  webhooks: BackendWebhooks
  billing: BillingDomain
  ai: BackendAi
  referrals: ReferralsDomain
  /** Who is here: the rooms of `useRoomPresence`, and the presence component's client. */
  presence: BackendPresence
}

/** Every component handle the packaged code reads, by its fixed mount name. */
type AppComponents = AuthSetupComponents & AccountComponents & AdminComponents & AiComponents & AuditComponents
  & BillingComponents & EmailComponents & FlagsComponents & FunctionsComponents & NotificationsComponents
  & RateLimiterComponents & WebhookLogComponents & WebhooksComponents & WorkflowComponents & AccessComponents & StorageComponents & ReferralComponents & PresenceComponents & RestoredComponents

/**
 * Collect one domain's functions under the one namespace. A name two
 * domains share is an error here, not a function lost at the push, and so
 * is a member that is no function: an `api` holds what is deployed, and
 * nothing in it is skipped.
 */
function collect(into: Map<string, ForwardedFunction>, domain: string, functions: object): void {
  for (const [name, fn] of Object.entries(functions)) {
    if (!isRegisteredFunction(fn)) throw new TypeError(`[nuxt-backend] ${domain}'s \`${name}\` is no Convex function: a domain's \`api\` holds only what is deployed.`)
    const taken = into.get(name)
    if (taken) throw new Error(`[nuxt-backend] two packaged functions are named ${name}: ${taken.domain}'s and ${domain}'s. A name is unique across the package.`)
    into.set(name, { domain, fn })
  }
}

/** Collect each domain's `api`. An optional domain left out has none. */
function collectApis(into: Map<string, ForwardedFunction>, domains: Record<string, { api: object } | undefined>): void {
  for (const [name, domain] of Object.entries(domains)) if (domain) collect(into, name, domain.api)
}

/** The optional domains: each is built only once its key is in the options. */
const OPTIONAL_DOMAINS = ['billing', 'ai', 'referrals', 'presence', 'apiKeys', 'agents', 'webhooks'] as const satisfies readonly OptionalDomain[]

/** `backend.webhooks`, once the app names its events. */
const webhooksOf = (components: WebhooksComponents, options: WebhooksOptions | undefined): BackendWebhooks => options ? setupWebhooks(components, options) : dormant<BackendWebhooks>('webhooks')

/**
 * The app's limits, checked when `backend.ts` is evaluated. The names are
 * plain strings in the types (see {@link defineBackend}), so a definition
 * that cannot work is refused here, by name, and fails the push.
 */
function checkedLimits(limits: LimitsOptions = {}): LimitsOptions {
  for (const [name, limit] of Object.entries(limits)) {
    const config: Partial<RateLimitConfig> | undefined = limit
    const problem = config?.kind !== 'token bucket' && config?.kind !== 'fixed window'
      ? 'needs a `kind`: \'token bucket\' or \'fixed window\''
      : !(config.rate! > 0) || !(config.period! > 0)
          ? 'needs a `rate` and a `period` above zero'
          : undefined
    if (problem) throw new TypeError(`[nuxt-backend] defineBackend: \`limits.${name}\` ${problem}.`)
  }
  return limits
}

/** The limiter as the domains' own option types name it: each asks for the names it spends. */
type AnyLimiter = never

/**
 * The optional domains this call asks for. AI is metered in credits and a
 * referral is rewarded through billing, so either without `billing` is
 * refused here, when `backend.ts` is evaluated.
 */
function configuredDomains(options: BackendOptions): Set<OptionalDomain> {
  const configured = new Set<OptionalDomain>(OPTIONAL_DOMAINS.filter(domain => options[domain] !== undefined))
  const why = { ai: 'AI is metered in credits', referrals: 'a referral is rewarded through billing' } as const
  for (const domain of ['ai', 'referrals'] as const) {
    if (configured.has(domain) && !configured.has('billing')) throw new TypeError(`[nuxt-backend] defineBackend: \`${domain}\` needs the \`billing\` key beside it: ${why[domain]}.`)
  }
  return configured
}

/** A hook as a domain takes it: what it returns is awaited and dropped. */
function heard<Ctx, Event>(hook: ((ctx: Ctx, event: Event) => unknown) | undefined): ((ctx: Ctx, event: Event) => Promise<void>) | undefined {
  return hook && (async (ctx, event) => void await hook(ctx, event))
}

/** What the package itself ends when a workspace is deleted (no `userId`) or someone left it: their place in its presence room, the AI assistants connected to it. */
interface Ending {
  end: (ctx: BackendHookCtx, workspaceId: string, userId?: string) => Promise<unknown>
  /** Every one is a courtesy: the access is gone already, so its failure is logged, never the request's. */
  failed: (error: unknown) => void
}

/** The endings of the optional domains the app turned on. */
function endingsOf(presence: BackendPresence | undefined, agents: Agents | undefined): Ending[] {
  return [
    ...(presence
      ? [{
          end: (ctx: BackendHookCtx, workspaceId: string, userId?: string) => userId === undefined ? presence.removeRoom(ctx, `workspace:${workspaceId}`) : presence.removeRoomUser(ctx, `workspace:${workspaceId}`, userId),
          failed: (error: unknown) => logBackend('warn', 'presence.leave_failed', 'Someone who lost access to a workspace may still be listed in its presence room.', error),
        }]
      : []),
    ...(agents
      ? [{ end: agents.endIn, failed: (error: unknown) => logBackend('warn', 'agents.unended', 'The rows of the AI assistants of a workspace someone lost access to were not removed.', error) }]
      : []),
  ]
}

/** A workspace hook that first ends what the package holds for whoever lost access. */
function afterEndings<Event extends { workspace: { id: string }, userId: string }>(
  endings: Ending[],
  hook: ((ctx: BackendHookCtx, event: Event) => unknown) | undefined,
  whose: (event: Event) => string | undefined,
): ((ctx: BackendHookCtx, event: Event) => Promise<void>) | undefined {
  if (endings.length === 0) return heard(hook)
  return async (ctx, event) => {
    for (const { end, failed } of endings) await end(ctx, event.workspace.id, whose(event)).catch(failed)
    await hook?.(ctx, event)
  }
}

/**
 * The hook of a membership's end, which first tells the workspace of the
 * working API keys whose secret that member has read. A failure is logged,
 * never the request's: the member is gone either way.
 */
function withKeysWarning(apiKeys: ApiKeys | undefined, hook: BackendHooks['member:removed']): BackendHooks['member:removed'] {
  if (!apiKeys) return hook
  return async (ctx, event) => {
    await apiKeys.memberLeft(ctx, { workspaceId: event.workspace.id, userId: event.userId }).catch(error => logBackend('warn', 'api_keys.warning_failed', 'Someone who left a workspace may have read the secret of its API keys, and the workspace was not told.', error))
    await hook?.(ctx, event)
  }
}

/** The hooks auth calls in its own requests; one left out leaves auth its default. */
function authHooks(hooks: BackendHooks, endings: Ending[], apiKeys: ApiKeys | undefined): Pick<SetupAuthOptions<RegisteredDataModel>, 'onUserCreated' | 'onWorkspaceCreated' | 'onWorkspaceDeleted' | 'onMemberAdded' | 'onMemberRemoved'> {
  const named: Record<string, unknown> = {
    onUserCreated: heard(hooks['user:created']),
    onWorkspaceCreated: heard(hooks['workspace:created']),
    onMemberAdded: heard(hooks['member:added']),
    onWorkspaceDeleted: afterEndings(endings, hooks['workspace:deleted'], () => undefined),
    onMemberRemoved: afterEndings(endings, withKeysWarning(apiKeys, hooks['member:removed']), ({ userId }) => userId),
  }
  return Object.fromEntries(Object.entries(named).filter(([, hook]) => hook))
}

/** What an account's erasure runs of the app's: the presence rooms it leaves, and the `'user:deleted'` hook; one left out has nothing to run. */
function accountHooks(hooks: BackendHooks, presence: BackendPresence | undefined): Pick<SetupAccountOptions, 'leaveRooms' | 'onUserDeleted'> {
  const onUserDeleted = heard(hooks['user:deleted']) as SetupAccountOptions['onUserDeleted']
  return {
    ...(presence ? { leaveRooms: (ctx, erased) => leaveRooms(presence, ctx, erased) } : {}),
    ...(onUserDeleted ? { onUserDeleted } : {}),
  }
}

/** What each hook of an optional domain needs, so a hook that could never run fails the push instead of staying silent. */
const HOOK_DOMAINS = { 'billing:event': 'billing', 'job:ended': 'ai', 'credits:low': 'ai', 'credits:exhausted': 'ai' } as const

/** Refuse a hook that could never run: one whose domain is off, or `'credits:low'` with no threshold to cross. */
function checkedHooks(options: BackendOptions): BackendHooks {
  const hooks = options.hooks ?? {}
  for (const [hook, domain] of Object.entries(HOOK_DOMAINS) as Array<[keyof typeof HOOK_DOMAINS, OptionalDomain]>) {
    if (hooks[hook] && options[domain] === undefined) throw new TypeError(`[nuxt-backend] defineBackend: the \`'${hook}'\` hook needs the \`${domain}\` key: without it, it never runs.`)
  }
  if (hooks['credits:low'] && options.ai?.credits?.lowBalanceThreshold === undefined) throw new TypeError('[nuxt-backend] defineBackend: the `\'credits:low\'` hook needs `ai.credits.lowBalanceThreshold`: the balance it runs at.')
  return hooks
}

/** Refuse a lifecycle email whose starting event is recorded only with another option on: it could never be sent. */
function checkLifecycleEmails({ ai, billing, email }: BackendOptions): void {
  const { creditsLow, checkoutAbandoned } = email?.lifecycle ?? {}
  if (creditsLow !== undefined && ai?.credits?.lowBalanceThreshold === undefined) {
    throw new TypeError('[nuxt-backend] defineBackend: the `creditsLow` lifecycle email needs `ai.credits.lowBalanceThreshold`: the balance it is sent at.')
  }
  if (checkoutAbandoned !== undefined && !billing?.lifecycle?.abandonedCheckout) {
    throw new TypeError('[nuxt-backend] defineBackend: the `checkoutAbandoned` lifecycle email needs `billing.lifecycle.abandonedCheckout: true`: the event it starts from.')
  }
}

/**
 * What the access domain is built with. Access is always on here, so its
 * default must not close an app that never asked: no `access` key is the
 * one phase `public`. `access.waitlist` holds the rule and the questions.
 */
function accessParts(options: BackendOptions['access']) {
  const { waitlist: { questions, ...waitlistRule } = {}, ...rest } = options ?? {}
  return { questions, rule: options ? { ...rest, waitlist: waitlistRule } : { phases: ['public'] as const } }
}

/** How an endpoint's writes are built: with the app's own `internalMutation` where it has builders, so its triggers hear of them. */
function apiWrites(builders: BackendBuilders | undefined): Pick<EndpointDeps, 'internalMutation' | 'missesInternalMutation'> {
  if (!builders) return {}
  return builders.internalMutation ? { internalMutation: builders.internalMutation as EndpointDeps['internalMutation'] } : { missesInternalMutation: true }
}

/** The keys of the app's workspaces, once the `apiKeys` key is in the options. */
function apiKeysOf(components: AppComponents, { apiKeys, brand, billing }: BackendOptions, deps: Omit<Parameters<typeof setupApiKeys>[2], 'brandName' | 'makerPays'>): ApiKeys | undefined {
  return apiKeys && setupApiKeys(components, apiKeys, { ...deps, brandName: brand?.name, makerPays: billing?.billTo === 'user' })
}

/** What the router serves the API with; with no `apiKeys` key it mounts none. */
function apiRoute({ apiKeys, brand }: BackendOptions): Pick<RegisterBackendRoutesOptions, 'api'> {
  return apiKeys ? { api: { title: brand?.name, openapi: apiKeys.openapi ?? 'public' } } : {}
}

/** `backend.defineApi`: with neither API keys nor assistants it says what is missing, since nothing could call what it lists. */
function apiDefiner(apiKeys: ApiKeys | undefined, agents: Agents | undefined, deps: Omit<EndpointDeps, 'programs'>): Backend['defineApi'] {
  return (endpoints) => {
    if (!apiKeys && !agents) throw new TypeError('[nuxt-backend] defineApi needs the `apiKeys` or the `agents` key of defineBackend: without one nothing can call what it lists.')
    return defineApi(endpoints, { ...deps, programs: { ...(apiKeys ? { key: apiKeys.program } : {}), ...(agents ? { agent: agents.program } : {}) } })
  }
}

/** The `routes` key as the router takes it: only the paths the app set. */
function routePaths(routes: BackendRoutes = {}): { billingPath?: string, emailPath?: string, aiPath?: string } {
  return {
    ...(routes.billing ? { billingPath: routes.billing } : {}),
    ...(routes.email ? { emailPath: routes.email } : {}),
    ...(routes.ai ? { aiPath: routes.ai } : {}),
  }
}

/** The hook billing calls, as billing takes it: what it returns is dropped. */
function billingHooks(hooks: BackendHooks): SetupBillingConfig['hooks'] {
  const event = hooks['billing:event']
  return event ? { 'billing:event': async (ctx, billingEvent) => void await event(ctx as GenericActionCtx<RegisteredDataModel>, billingEvent) } : {}
}

/** Email's functions as this call deploys them: the contact form is a public write, there only for an app that asks for it with `email.contact`. */
function emailFunctions(api: Email['api'], options: BackendOptions['email']): object {
  const { submitContactMessage: _contactForm, ...rest } = api
  return options?.contact === undefined ? rest : api
}

/** Whether a workspace pays, so its roles may include its billing: the default of an app that sells. */
function sellsToWorkspaces(billing: BackendOptions['billing']): boolean {
  return billing !== undefined && billing.billTo !== 'user'
}

/**
 * Who counts as an administrator, named once under `admin`: every console
 * read, the AI costs and the job queue, the event trail, flags and the
 * webhook log let the same people in.
 */
function administratorsOf(admin: AdminOptions | undefined): { adminRoles: string[], adminUserIds: string[] } {
  return { adminRoles: [...(admin?.adminRoles ?? DEFAULT_ADMIN_ROLES)], adminUserIds: [...(admin?.adminUserIds ?? [])] }
}

/**
 * The whole backend, from one call in `backend/backend.ts`. With no options:
 * sign-in by email code and passkey, accounts, the admin console, email
 * (codes print in the dev console without a key), events, notifications,
 * flags, files, and open sign-up. Billing, AI and referrals are built once
 * their key is in the options, and AI and referrals need billing beside them.
 *
 * An app calls it once: a second call throws.
 *
 * It registers the instance the packaged functions (`nuxt-backend/api`) and
 * the packaged router (`nuxt-backend/http`) read, so every other entry file
 * imports `./backend` as a value.
 *
 * The call infers nothing from its options, on purpose: a hook reads
 * `backend` and `internal`, which this call's own result types, and a
 * signature that inferred from the options would close that cycle (TS7022).
 * So a flag key and a limit name are strings to the compiler, and are
 * checked when they are declared and when they are read.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export * from 'nuxt-backend/api'
 *
 * export const backend = defineBackend(config)
 * export const { user, member, admin } = backend.functions
 * ```
 *
 * @param options - The generated config, and what you set beside it.
 */
export function defineBackend(options: BackendOptions = {}): Backend {
  // One backend per app: the packaged functions and the packaged router read one instance.
  claimBackend()
  // The package calls its own functions by name, and every one is `backend:<name>` here.
  nameFunctionsUnderBackend()
  // The mount names are fixed: the managed convex.config.ts mounts them, so no handle is passed in.
  const components = componentsGeneric() as unknown as AppComponents
  const builders: BackendBuilders = options.builders ?? { query: queryGeneric, mutation: mutationGeneric, action: actionGeneric }
  const { paths, brand, labels } = options
  const configured = configuredDomains(options)
  const hooks = checkedHooks(options)
  checkLifecycleEmails(options)
  const administrators = administratorsOf(options.admin)

  const limits = setupRateLimiter(components, checkedLimits(options.limits))
  const limitNames = Object.keys({ ...DEFAULT_LIMITS, ...options.limits })
  const limiter = limits as AnyLimiter
  const workflows = setupWorkflows(components)
  // Bound late: the events domain needs the inbox, which needs this one. Read when an event is recorded, long after this call; every argument goes on, the package's own third included.
  const audit: NonNullable<SetupEmailOptions['audit']> = { recordBackendEvent: (...args) => events.recordBackendEvent(...args) }
  const email = setupEmail(components, { ...options.email, ...administrators, paths, brand, labels, rateLimiter: limiter, audit, onEvent: heard(hooks['email:event']) } as SetupEmailOptions)
  const notifications = setupNotifications(components, { ...options.notifications, email, paths, rateLimiter: limiter })
  const events = setupAudit(components, { ...options.events, ...administrators, notifications, rateLimiter: limiter, onEvent: heard(hooks['event:recorded']) } as SetupAuditOptions)
  // An optional domain is built only once its key is here. Building billing
  // reads the deployment's env (`BILLING_PROVIDER`, the provider's keys), and
  // an app without billing must not fail its push over a variable it never uses.
  const optional = <Domain>(name: OptionalDomain, build: () => Domain): Domain | undefined => configured.has(name) ? build() : undefined
  const billing = optional('billing', () => setupBilling(components, { ...options.billing, ...administrators, email, audit: events, paths, rateLimiter: limits, hooks: billingHooks(hooks) } as SetupBillingConfig))
  // Left out as a key, not passed as undefined: a factory reads an undefined dependency as an import cycle.
  const ownBilling = billing ? { billing } : {}
  const presence = optional('presence', () => setupPresence(components, options.presence))
  const permissions = checkPermissions(options.permissions)
  const apiKeys = apiKeysOf(components, options, { permissions, audit: events, rateLimiter: limiter, credits: configured.has('billing') })
  const account = setupAccount(components, { ...options.account, audit: events, ...ownBilling, email, paths, rateLimiter: limiter, ...accountHooks(hooks, presence) })
  const { questions, rule } = accessParts(options.access)
  // Bound late, as billing's own domains come after this one. Read when a sign-up is admitted.
  const access = setupAccess(components, { ...rule, ...administrators, workspaceLinks: options.auth?.workspaces?.inviteLink !== false, audit: events, email, paths, rateLimiter: limiter, referrals: () => referrals })
  const waitlist = setupWaitlist(components, { questions, access, email, paths, rateLimiter: limiter })
  const agents = optional('agents', () => setupAgents(components as never, { ...options.agents, audit: events, paths, permissions, rateLimiter: limiter, name: brand?.name }))
  const { authComponent, createAuth, ...authApi } = setupAuth<RegisteredDataModel>(components, builders.query, {
    ...options.auth,
    // Ban, impersonation and the session hook know the same administrators.
    admin: { ...options.auth?.admin, ...administrators },
    paths,
    email,
    rateLimiter: limiter,
    audit: events,
    account,
    access,
    ownerChanged: billing?.ownerChanged,
    roles: { permissions, billing: sellsToWorkspaces(options.billing), apiKeys: apiKeys !== undefined },
    ...authHooks(hooks, endingsOf(presence, agents), apiKeys),
  })
  // One shared limiter: a `user` or a `member` write spends `write`.
  const { authed, workspace, admin: adminTier, setUserRole } = createFunctions<RegisteredDataModel>(builders, { components, ...ownBilling, rateLimiter: limits, limits: { authed: 'write', workspace: 'write' }, administrators: { roles: administrators.adminRoles, userIds: administrators.adminUserIds }, limitNames, permissions: permissions.ranks, forward: events.forward })
  // The report emails and the appeal link of `admin.reports` go through this call's email and paths.
  const admin = setupAdmin<RegisteredDataModel>(components, { ...options.admin, email, audit: events, paths, rateLimiter: limiter })
  const webhookLog = setupWebhookLog(components, { ...administrators, ...routePaths(options.routes), audit: events })
  const limitReads = setupLimits(components, { limiter: limits, names: limitNames, ...ownBilling })
  const flags = setupFlags(components, { flags: checkFlags(options.flags ?? {}), audit: events, ...ownBilling, ...administrators })
  const storage = setupStorage<RegisteredDataModel>(components, { ...options.storage, ...ownBilling, rateLimiter: limiter })
  // What `backend.search` checks a signed-in caller with.
  const authorization = createAuthorization(components)
  const ai = billing && configured.has('ai') ? setupAi(components, { ...options.ai, ...administrators, billing, audit: events, rateLimiter: limits, hooks: { 'credits:low': heard(hooks['credits:low']), 'credits:exhausted': heard(hooks['credits:exhausted']) } } as SetupAiConfig) : undefined
  const referrals = billing && configured.has('referrals') ? setupReferrals(components, { ...options.referrals, billing }) : undefined
  // With no billing nothing starts a free plan: an entity made outside the auth routes queues no function by name.
  if (!billing) onEntityCreated(createAuth, async () => {})

  const forwarded = new Map<string, ForwardedFunction>()
  collect(forwarded, 'auth', { ...authApi, setUserRole })
  collect(forwarded, 'email', emailFunctions(email.api, options.email))
  collectApis(forwarded, { account, admin, webhooks: webhookLog, notifications, events, access, waitlist, flags, limits: limitReads, permissions: setupPermissions(components, permissions), restored: setupRestored(components), storage, billing, ai, referrals, presence, apiKeys, agents })

  setBackend({
    forwarded,
    registerRoutes(http: HttpRouter) {
      registerBackendRoutes(http, {
        auth: { authComponent, createAuth },
        // Billing left out: its webhook is mounted and refuses every delivery, signed or not, before reading it.
        billing: billing ?? DORMANT_ROUTES.billing,
        email,
        ai: ai ?? DORMANT_ROUTES.ai,
        storage,
        agents,
        ...apiRoute(options),
        administrators: { roles: administrators.adminRoles, userIds: administrators.adminUserIds },
        facts: {
          withdrawal: Boolean(billing && options.billing?.lifecycle?.withdrawal),
          moderation: ai ? moderationProcessorsOf(options.ai?.moderation) : [],
          // The inbox and the growth counts are in every backend.
          uses: ['notifications', 'analytics', ...(billing ? ['billing' as const] : []), ...(ai ? ['ai' as const] : [])],
        },
        ...routePaths(options.routes),
      })
    },
  // What `nuxt-backend/api` exports is what deploys: a function built here and missing there is refused.
  }, new Set(Object.keys(packaged)))

  return {
    functions: { user: authed, member: workspace, admin: adminTier, key: keyBuilder },
    defineApi: apiDefiner(apiKeys, agents, {
      permissions,
      replies: apiKeysRefs(components),
      ...ownBilling,
      limiter: limits,
      limitNames,
      ...apiWrites(options.builders),
    }),
    limits,
    workflows,
    search: createSearch<RegisteredDataModel>(builders.query, ctx => authorization.requireUser(ctx)),
    retention: createRetention<RegisteredDataModel>(builders.internalMutation ?? internalMutationGeneric),
    auth: { authComponent, createAuth },
    workspaces: workspaceReads(components, permissions.ranks),
    account,
    admin,
    email: Object.assign(email, {
      defineSequence: ((sequence: { args: PropertyValidators, steps: EmailSequenceStep<Record<string, unknown>>[] }) => defineEmailSequence(workflows, components, { ...sequence, email })) as unknown as BackendEmail['defineSequence'],
    }),
    notifications,
    events,
    access: Object.assign(access, { waitlist }),
    flags,
    storage,
    webhooks: webhooksOf(components, options.webhooks),
    billing: billing ?? dormant<BillingDomain>('billing'),
    ai: ai ? Object.assign(ai, { defineQueue: (queue: JobQueueOptions = {}) => defineJobQueue(components, { ...queue, ai, onJobEnd: hooks['job:ended'] as QueueOptions['onJobEnd'] }) }) : dormant<BackendAi>('ai'),
    referrals: referrals ?? dormant<ReferralsDomain>('referrals'),
    presence: presence ?? dormant<BackendPresence>('presence'),
  }
}

// What a function of the app's own reaches for beside the instance.
export { BACKEND_ERRORS, backendError, getBackendError } from './core/errors.js'
export { verifyHuman } from './core/functions.js'
export { checkIn, reportError } from './core/monitoring/index.js'
export { DEFAULT_LIMITS } from './core/rate-limit.js'
export { DAY, HOUR, MINUTE, SECOND } from '@convex-dev/rate-limiter'

// The types of functions, policies and monitoring, and the domain objects
// `Backend` is made of.
export type { Permission, PermissionDefinition, PermissionDefinitions } from './core/permissions.js'
export type { ProgramCaller } from './core/caller.js'
export type { Policy } from './core/policy.js'
export type { ApiKeysOptions } from './keys/index.js'
export type { Api, EndpointCaller, EndpointMutationCtx, EndpointQueryCtx, KeyBuilder, MutationEndpointOptions, QueryEndpointOptions } from './keys/endpoints.js'
export type { JsonSchema } from './keys/json-schema.js'
export type { ApiEndpoints, ApiRouteDescription, Endpoint, EndpointDefinition, ToolHints, WriteMethod } from './keys/routes.js'
export type { BackendError, BackendErrorCode, BackendErrorData, FunctionDeclaration, User, Workspace, RetentionOptions } from './core/functions.js'
export { withCheckIn, withReporting } from './core/monitoring/index.js'
export type { CheckInOptions, CronSchedule, ReportErrorOptions } from './core/monitoring/index.js'
