import type { Auth } from 'convex/server'
import { identityOf, type ProgramCaller, programOf } from '../core/caller.js'
import { type BillingLaunch, billingLaunch } from './launch.js'
import { DEFAULT_ADMIN_ROLES } from '../core/constants.js'
import { packagedBuilders, type PackagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import { type AdapterFindOne, type Administrators, callerRefusal, createAccessReads, requireAdministratorInPerson, requireAdministratorNow } from '../core/policy.js'
import { createBillingActivity, type RecordBillingEffect } from './activity.js'
import { adapterOf, type BillingAdapter, type SoldBenefit, soldGrants } from './adapter.js'
import { BILLING_CAPABILITIES, requireCapability } from './providers/capabilities.js'
import type { BillingCapabilities } from './providers/provider.js'
import { type BillingReads, createBillingReads } from './reads.js'
import type { RunQueryCtx, RunWriteCtx } from './types/base.js'
import type { CatalogIds, CreditMeterConfig, SettleOutcome, SpendCreditsOptions } from './types/records.js'
import type { BillingDomain } from './types/surface.js'
import type { BillingAccessRule, BillingComponents, BillingEntity, BillingEntityCtx, SetupBillingConfig } from './types/setup.js'
import { backendEnvironment, readEnv } from '../core/delivery.js'
import { billingEnvironment } from '../core/environment.js'
import { backendError, getBackendError } from '../core/errors.js'

/** The refusals that say who the caller is, which a resolver of the app's own may answer with. */
const CALLER_REFUSALS = new Set(['unauthenticated', 'forbidden', 'no_workspace'])

/** What a workspace member who manages none of its billing reads when they try to. */
const NOT_BILLING_MANAGER = 'Your role in this workspace doesn\'t include its billing. Ask its owner or an admin.'

/** Each billing instance's meter lookup: `jobs.define` refuses a count meter with it. */
export const BILLING_METERS = new WeakMap<object, BillingContext['resolveMeter']>()

/** Each billing instance's settle, with what it did to the balance: the AI kit's low-balance hooks read it. */
export const BILLING_SETTLE = new WeakMap<object, (...args: Parameters<BillingDomain['settleSpend']>) => Promise<SettleOutcome | undefined>>()

/** Each billing instance's `billTo`: a guest job claimed at sign-up moves to the account's billing entity with it. */
export const BILLING_TO = new WeakMap<object, BillingContext['billTo']>()

/** Each billing instance's `sold`: the job queue tells the component which plans grant its tiers' features. */
export const BILLING_SOLD = new WeakMap<object, BillingContext['sold']>()

/**
 * Who each of the package's billing calls is for: the runtime rows every
 * packaged billing function checks its caller against. The probe suite's policy registry mirrors them.
 *
 * - `read`: the plan, features, credits and usage — any member, an
 *   impersonating administrator included;
 * - `spend`: credits, through `spendCredits` and the AI kit — any member,
 *   never an impersonating administrator;
 * - `checkout`: a checkout link — the billing managers, never an
 *   impersonating administrator;
 * - `portal`: the customer portal, where the plan, the payment method and
 *   the invoices change — the billing managers, in person;
 * - `change`: the plan's lifecycle — the billing managers, in person;
 * - `records`: orders and invoices — the billing managers;
 * - `provider`: the provider client's own checkout and portal actions,
 *   which the package never mounts, held to the strictest row should one
 *   ever run.
 */
export const BILLING_ACCESS = {
  read: { access: 'member' },
  spend: { access: 'member', impersonation: 'refused' },
  checkout: { access: 'manage', impersonation: 'refused' },
  portal: { access: 'manage', impersonation: 'refused' },
  change: { access: 'manage', impersonation: 'refused' },
  records: { access: 'manage' },
  provider: { access: 'manage', impersonation: 'refused' },
} as const satisfies Record<string, BillingAccessRule>

/**
 * The provider paginates by page number, so the opaque `cursor` this package
 * hands out is just that number as a string — kept opaque at the boundary so
 * the pagination scheme can change without a breaking argument change.
 */
export function resolvePage(options: { cursor?: string, page?: number }): number {
  const fromCursor = options.cursor === undefined ? Number.NaN : Number(options.cursor)
  const page = Number.isInteger(fromCursor) ? fromCursor : options.page
  // A malformed cursor or page reads as "the first page" rather than an error:
  // pagination tokens are opaque, so a stale one should not break the view.
  return Number.isFinite(page) ? Math.max(1, Math.trunc(page!)) : 1
}

/** Clamp a page size to the provider's accepted 1–100 window. */
export function resolveLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) return 10
  return Math.min(Math.max(Math.trunc(limit!), 1), 100)
}

/**
 * What the billing modules share, resolved once per billing instance: the
 * configuration with its env-var fallbacks, the provider client, the component
 * handles, and the guards every provider call goes through.
 */
export interface BillingContext {
  components: BillingComponents
  config: SetupBillingConfig
  billTo: 'workspace' | 'user'
  accessToken: string | undefined
  environment: 'sandbox' | 'production'
  webhookSecret: string | undefined
  /** The generated catalog's ids in force: the environment's. */
  catalogIds: CatalogIds | undefined
  products: Record<string, string> | undefined
  /** The product ids of retired plans: still a subscriber's plan, never sold again. */
  retiredProductIds: Set<string>
  /** The catalog's free plan, its key and its product; `null` when it sells none. */
  freePlan: { key: string, productId: string } | null
  creditMeters: Record<string, CreditMeterConfig>
  meterNameById: Map<string, string>
  resolveMeter: (event: Pick<SpendCreditsOptions, 'meter' | 'meterId'>) => (CreditMeterConfig & { key?: string }) | null
  resolveEntity: (ctx: BillingEntityCtx) => Promise<BillingEntity | null>
  requireEntity: (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule) => Promise<BillingEntity>
  allowedEntity: (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule) => Promise<BillingEntity | null>
  /** Whether a person's role in a workspace includes its billing (`billing:manage`), read now; `null` for a non-member. */
  managesBilling: (ctx: RunQueryCtx, userId: string, workspaceId: string) => Promise<boolean | null>
  /** The caller's account as the user table holds it now (role, ban), read once per call; `null` once it is deleted or the session has ended. */
  caller: (ctx: RunQueryCtx, identity: { subject: string }) => Promise<{ role: string, banned: boolean } | null>
  /**
   * The provider `BILLING_PROVIDER` names (Polar when it names none),
   * whose records the backend keeps: its adapter, the catalog's products
   * and the ids in force.
   */
  adapter: BillingAdapter
  /** What each of the catalog's products and owned packs grants now, by product id: what `currentGrants` reads a held plan by. */
  sold: ReadonlyMap<string, SoldBenefit[]>
  /** The entity's subscriptions, products and customer, on every provider. */
  reads: BillingReads
  /** The provider's column of `BILLING_CAPABILITIES`: what `getBilling` returns and the server checks. */
  capabilities: BillingCapabilities
  /** Refuse `operation` where the provider's `name` capability is none of `accepts` (any but `none`/`false` without them): `unavailable`, reason `provider_unsupported`. */
  requireCapability: <Name extends Exclude<keyof BillingCapabilities, 'checkedAt'>>(name: Name, operation: string, accepts?: ReadonlyArray<BillingCapabilities[Name]>) => void
  cache: BillingComponents['backend']['billing']
  webhookLog: BillingComponents['backend']['webhooks']
  requireProviderAccess: (operation: string) => void
  /** Whether billing sells on this deployment yet: read once, at setup. */
  launch: BillingLaunch
  /**
   * Refuse a sale while billing is not launched (`unavailable`, reason
   * `not_launched`), else while no token is set (`not_configured`).
   */
  requireLaunched: (operation: string) => void
  /**
   * Spend `billingSync` under `key`: the billing entity for the calls its
   * managers make at the provider, the person for their own (a gift, a sync).
   */
  throttle: (ctx: RunWriteCtx, key: string, what: string) => Promise<void>
  /**
   * Spend `billingSync` keyed by the signed-in caller alone: for a way out
   * (a cancellation, the EU withdrawal) and a member's sync, so no one else
   * in the entity can drain the bucket that would refuse it.
   */
  throttleCaller: (ctx: RunWriteCtx & { auth?: Auth }, what: string) => Promise<void>
  /**
   * The package's builders over billing: each function's policy is checked
   * before it runs, an `entity` policy through {@link requireEntity}, an
   * `admin` one through the one administrators list, and a `user` write
   * spends the shared `write` limit.
   */
  fn: PackagedBuilders
  /**
   * The one administrator check, for a domain method an app calls from a
   * function of its own (`billing.refundOrder`): an administrator by the
   * list `admin` names, the role read fresh, in person; with
   * `recentSignIn`, signed in within the last ten minutes. Answers the
   * administrator's id.
   */
  requireAdministrator: (ctx: RunQueryCtx & { auth?: Auth }, what: string, options?: { recentSignIn?: true }) => Promise<string>
  /** Record a billing event for one entity on the shared event path, never failing the caller. */
  recordEvent: RecordBillingEffect
  /**
   * Whether an account's erasure is deleting a billing entity (`account.forget`
   * marks it before any provider call): no free plan starts for it, and the
   * provider's deliveries about it sync and record nothing, so the erasure
   * leaves nothing behind.
   */
  entityDeleting: (ctx: RunQueryCtx, entityId: string) => Promise<boolean>
}

/** The catalog's free plan by its key and its monthly product, as `billing sync` wrote it; `null` without one. */
function freePlanIds(catalogIds: CatalogIds | undefined): BillingContext['freePlan'] {
  const key = catalogIds?.free
  const productId = key ? catalogIds?.plans?.[key]?.month : undefined
  return key && productId ? { key, productId } : null
}

export function createBillingContext(components: BillingComponents, config: SetupBillingConfig): BillingContext {
  const billTo = config.billTo ?? 'workspace'
  // Service-neutral config: explicit values win, then the BILLING_* env vars
  // — passed explicitly to the provider client so its own service-named env
  // fallbacks never engage. The billing environment is the deployment's:
  // the provider's production only on a `production` BACKEND_ENVIRONMENT.
  const environment = billingEnvironment(backendEnvironment())
  const accessToken = config.accessToken ?? readEnv('BILLING_ACCESS_TOKEN')
  const webhookSecret = config.webhookSecret ?? readEnv('BILLING_WEBHOOK_SECRET')
  // The catalog in code and the provider's ids billing sync wrote.
  const adapter = adapterOf(config, readEnv('BILLING_PROVIDER'), environment, accessToken)

  // The ids in force (billing.generated.ts, the environment's), and named credit meters; explicit config wins over them.
  const catalogIds = adapter.ids
  const products = catalogIds?.products
  const retiredProductIds = new Set((catalogIds?.retired ?? []).flatMap(key => Object.values(catalogIds?.plans?.[key] ?? {})))
  const freePlan = freePlanIds(catalogIds)
  const creditMeters: Record<string, CreditMeterConfig> = { ...catalogIds?.meters, ...config.credits }
  const meterNameById = new Map(Object.entries(creditMeters).map(([key, meter]) => [meter.meterId, key]))

  /** Resolve a spend's target meter from its friendly name or raw meter id. */
  const resolveMeter = (event: Pick<SpendCreditsOptions, 'meter' | 'meterId'>): (CreditMeterConfig & { key?: string }) | null => {
    if (event.meter) {
      const found = creditMeters[event.meter]
      // A catalog not synced yet: nothing can be bought or spent until it is.
      if (!found) {
        throw backendError(
          'not_ready',
          { reason: 'no_catalog' },
          `[nuxt-backend] Unknown credit meter '${event.meter}' — declare it under \`credits\` in the catalog `
          + 'or generate it with `nuxt-backend billing sync`.',
        )
      }
      return { key: event.meter, ...found }
    }
    if (event.meterId) {
      // Or by the provider's own id of it, as an app may name the meter.
      const key = meterNameById.get(event.meterId) ?? adapter.meterKeys.get(event.meterId)
      return key ? { key, ...creditMeters[key]! } : { meterId: event.meterId }
    }
    return null
  }

  /**
   * Resolve the billing entity: `billing.resolveEntity` when given,
   * else identity claims — the active workspace (org mode) or the signed-in
   * user (user mode) — or the program that calls: its workspace, or the
   * account behind it. Claims carry `email` and `activeOrganizationId` via
   * this package's JWT payload. Every Convex context has `auth`, and an
   * internal call with no caller has a `null` identity: the default resolves
   * it to nobody, and a custom resolver is handed the context to do the same.
   */
  const resolveEntity = async (ctx: BillingEntityCtx, rule?: BillingAccessRule): Promise<BillingEntity | null> => {
    const program = programOf(ctx)
    if (config.resolveEntity) return config.resolveEntity(program ? { ...ctx, program } : ctx, rule)
    if (program) return { id: billTo === 'workspace' ? program.workspace.id : program.userId, kind: billTo, email: '' }
    const identity = await identityOf(ctx)
    if (!identity) return null
    const claims = identity as unknown as Record<string, unknown>
    const entityId = billTo === 'workspace'
      ? (typeof claims.activeOrganizationId === 'string' ? claims.activeOrganizationId : null)
      : identity.subject
    if (!entityId) return null
    return { id: entityId, kind: billTo, email: typeof claims.email === 'string' ? claims.email : '' }
  }

  const reads = createAccessReads(components.backend.adapter.findOne as AdapterFindOne)

  /**
   * The entity a call acts for, or the refusal, decided in this order: a
   * caller nobody signed in as (a hand-built context with no `auth`
   * included) is `unauthenticated`; a session or token the rule refuses is
   * `forbidden` (`impersonating`);
   * an account deleted or a session ended since its token was minted is
   * `unauthenticated`, a banned one `forbidden` (`banned`), read fresh; a signed-in caller
   * without an entity is `no_workspace`. With `billTo: 'workspace'` the
   * entity is a workspace, and the caller's membership is read fresh from
   * its member table, never from the token: someone removed is `forbidden`
   * (`not_member`) on their next call, and anything but `access: 'member'`
   * needs a role that holds `billing:manage` there (`not_billing_manager`). With
   * `billTo: 'user'` the caller is their own entity's manager, or your
   * `resolveEntity`, which gets the rule, decides. The detail names what the
   * default resolver reads; a custom one is the app's own, so it is only named.
   */
  /**
   * The entity the resolver names for this rule. A resolver's own refusal of
   * the caller (`unauthenticated`, `forbidden`, `no_workspace`) is the
   * decision: a read answers `null` for it like for any other. Anything
   * else — a crash, a service that is `unavailable`, a `rate_limited` —
   * stays a failure, never "no billing".
   */
  const resolveFor = async (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule): Promise<BillingEntity | Error | null> => {
    try {
      return await resolveEntity(ctx as BillingEntityCtx, rule)
    }
    catch (error) {
      if (error instanceof Error && CALLER_REFUSALS.has(getBackendError(error)?.code ?? '')) return error
      throw error
    }
  }

  const noEntity = (detail: string): Error => config.resolveEntity
    ? backendError('no_workspace', {}, '[nuxt-backend] Billing found no billing entity for this caller: `billing.resolveEntity` returned null.')
    : backendError('no_workspace', {}, detail)

  /**
   * The same for a call by an API key or a person's assistant, which was read
   * fresh as the call was let in: it spends and reads what its workspace pays for, and changes
   * nothing of how it pays.
   */
  const decideForProgram = async (ctx: RunQueryCtx & { auth?: Auth }, program: ProgramCaller, rule: BillingAccessRule): Promise<BillingEntity | Error> => {
    if (rule.access !== 'member') return backendError('forbidden', { reason: 'permission' }, '[nuxt-backend] Billing: an API key or an assistant reads and spends what its workspace pays for. Buying, and changing the plan, takes a person.')
    const entity = await resolveFor(ctx, rule)
    if (entity instanceof Error) return entity
    if (!entity) return noEntity('[nuxt-backend] Billing found no billing entity for this program.')
    if (billTo === 'workspace' && entity.id !== program.workspace.id) return backendError('forbidden', { reason: 'not_member' }, '[nuxt-backend] Billing: this program works in another workspace.')
    return entity
  }

  const decide = async (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule): Promise<BillingEntity | Error> => {
    // Fail closed on a rule the package does not know: a JavaScript caller
    // of `billing.requireEntity` is not held to the type.
    if (rule.access !== 'member' && rule.access !== 'manage') {
      return backendError('forbidden', { reason: 'permission' }, `[nuxt-backend] Billing: unknown access ${JSON.stringify(rule.access)} — use 'member' or 'manage'.`)
    }
    const program = programOf(ctx)
    if (program) return await decideForProgram(ctx, program, rule)
    const identity = await identityOf(ctx)
    const detail = billTo === 'workspace'
      ? '[nuxt-backend] Billing needs an active workspace — sign in (a personal workspace is created automatically) or activate one.'
      : '[nuxt-backend] Billing needs a signed-in user.'
    if (!identity) return backendError('unauthenticated', {}, detail)
    const refused = callerRefusal(identity as unknown as Record<string, unknown>, rule, 'Billing')
    if (refused) return refused
    const account = await reads.caller(ctx, identity, rule.reread)
    if (!account) return backendError('unauthenticated', {}, '[nuxt-backend] Billing: this session has ended.')
    if (account.banned) return backendError('forbidden', { reason: 'banned' }, '[nuxt-backend] Billing: this account is banned.')
    const entity = await resolveFor(ctx, rule)
    if (entity instanceof Error) return entity
    if (!entity) return noEntity(detail)
    if (billTo !== 'workspace') return entity
    const manages = await reads.memberHolds(ctx, identity.subject, entity.id, 'billing:manage', rule.reread)
    if (manages === null) return backendError('forbidden', { reason: 'not_member' }, '[nuxt-backend] Billing: the caller is no member of this workspace (any more).')
    if (rule.access !== 'member' && !manages) {
      return backendError('forbidden', { reason: 'not_billing_manager', message: NOT_BILLING_MANAGER }, `[nuxt-backend] ${NOT_BILLING_MANAGER}`)
    }
    return entity
  }

  const isRefusal = (decided: BillingEntity | Error): decided is Error => decided instanceof Error

  /** The entity a call acts for under `rule`, or the refusal thrown (see {@link decide}). */
  const requireEntity = async (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule): Promise<BillingEntity> => {
    const decided = await decide(ctx as RunQueryCtx & { auth?: Auth }, rule)
    if (isRefusal(decided)) throw decided
    return decided
  }

  /**
   * The same decision for a reactive read: `null` for whoever it refuses,
   * so a client subscribed through a sign-out, a removal or a reconnect
   * settles instead of retrying a throw.
   */
  const allowedEntity = async (ctx: RunQueryCtx & { auth?: Auth }, rule: BillingAccessRule): Promise<BillingEntity | null> => {
    const decided = await decide(ctx, rule)
    return isRefusal(decided) ? null : decided
  }

  const cache = components.backend.billing
  const webhookLog = components.backend.webhooks

  /**
   * Operations that *write* at the provider fail loudly without a token —
   * silently doing nothing with someone's money would be worse than an error.
   * Reads degrade to `null` instead (see `getOrders` / `getInvoiceUrl`), so a
   * mid-configuration deployment still renders.
   */
  const requireProviderAccess = (operation: string): void => {
    if (accessToken) return
    throw backendError(
      'unavailable',
      { service: 'billing', reason: 'not_configured' },
      `[nuxt-backend] Billing ${operation} needs the BILLING_ACCESS_TOKEN env var — `
      + 'set it on the deployment (`npx nuxt-backend doctor` lists what is missing).',
    )
  }

  const launch = billingLaunch({ environment, accessToken, products })
  const notLaunchedBecause = { no_access_token: 'no BILLING_ACCESS_TOKEN', no_catalog: 'no production catalog: run `npx nuxt-backend billing sync --prod`' } as const

  /**
   * A sale (a checkout, a gift checkout, a switch to a paid plan) on a
   * production deployment whose billing is not launched yet is refused as
   * `unavailable`, reason `not_launched`, which reads "Plans open soon",
   * where a missing token anywhere else stays a setup error.
   */
  const requireLaunched = (operation: string): void => {
    if (!launch.launched) {
      throw backendError(
        'unavailable',
        { service: 'billing', reason: 'not_launched' },
        `[nuxt-backend] Billing ${operation}: billing is not launched on this deployment yet (${notLaunchedBecause[launch.reason]}).`,
      )
    }
    requireProviderAccess(operation)
  }

  /**
   * Throttle one live provider fan-out per billing entity against the shared
   * `billingSync` limit. A no-op until a limiter is configured, so the
   * zero-config scaffold behaves exactly as before. The limiter throws its own
   * `RateLimited` error (`throws: true`), which `getBackendError` reads as
   * `rate_limited`; a structural limiter that answers `{ ok: false }`
   * instead gets the same code from here.
   */
  const throttle = async (ctx: RunWriteCtx, key: string, what: string): Promise<void> => {
    if (!config.rateLimiter) return
    const { ok, retryAfter } = await config.rateLimiter.limit(ctx, 'billingSync', { key, throws: true })
    // A structural limiter may answer a wait that is no number: refuse without one.
    if (!ok) throw backendError('rate_limited', { limit: 'billingSync', retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined }, `[nuxt-backend] Too many ${what} — try again shortly.`)
  }

  const throttleCaller: BillingContext['throttleCaller'] = async (ctx, what) => {
    const subject = (await identityOf(ctx))?.subject
    // Every caller here passed the entity check, so signed in: a missing subject refuses as one would.
    if (!subject) throw backendError('unauthenticated', {}, `[nuxt-backend] ${what}: sign in first.`)
    await throttle(ctx, subject, what)
  }

  const administrators: Administrators = { roles: config.adminRoles ?? DEFAULT_ADMIN_ROLES, userIds: config.adminUserIds ?? [] }
  const fn = packagedBuilders({
    components: components as never,
    administrators,
    rateLimiter: config.rateLimiter as PackagedRateLimiter | undefined,
    requireEntity: requireEntity as never,
  })

  const requireAdministrator: BillingContext['requireAdministrator'] = (ctx, what, options) =>
    (options?.recentSignIn ? requireAdministratorInPerson : requireAdministratorNow)(ctx as never, reads, administrators, what)

  const entityDeleting = async (ctx: RunQueryCtx, entityId: string): Promise<boolean> => await ctx.runQuery(components.backend.account.isDeleting, { entityId })

  return {
    components,
    config,
    billTo,
    accessToken,
    environment,
    webhookSecret,
    catalogIds,
    products,
    retiredProductIds,
    freePlan,
    creditMeters,
    meterNameById,
    resolveMeter,
    resolveEntity,
    requireEntity,
    allowedEntity,
    managesBilling: (ctx, userId, workspaceId) => reads.memberHolds(ctx, userId, workspaceId, 'billing:manage'),
    caller: (ctx, identity) => reads.caller(ctx, identity),
    adapter,
    sold: soldGrants(adapter.products, adapter.catalog),
    reads: createBillingReads(adapter, components),
    capabilities: BILLING_CAPABILITIES[adapter.name],
    requireCapability: (name, operation, accepts) => requireCapability(adapter.name, name, operation, accepts),
    cache,
    webhookLog,
    requireProviderAccess,
    launch,
    requireLaunched,
    throttle,
    throttleCaller,
    fn,
    requireAdministrator,
    recordEvent: createBillingActivity(components, billTo, config.audit, entityDeleting),
    entityDeleting,
  }
}
