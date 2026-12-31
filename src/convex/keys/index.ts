import { type FunctionReference, type GenericActionCtx, type GenericMutationCtx, type GenericDataModel, makeFunctionReference, type RegisteredAction, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { vKeyRefusal } from '../components/backend/schema.js'
import { type AuthorizationComponents, type AuthorizationCtx, createAuthorization, type Workspace } from '../core/authorization.js'
import type { ProgramCaller } from '../core/caller.js'
import { backendEnvironment } from '../core/delivery.js'
import { isLive } from '../core/environment.js'
import { backendError } from '../core/errors.js'
import { REMIND_API_KEY_FUNCTION, STORE_API_KEY_FUNCTION } from '../core/function-names.js'
import { packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import type { Permissions } from '../core/permissions.js'
import { sha256Hex } from '../core/tokens.js'
import type { Audit, AuditCtx } from '../events/index.js'
import { EVENT_LIST_MAX } from '../events/catalog.js'
import type { ApiRepliesRefs } from './endpoints.js'
import { newSecret, secretHint, secretPrefix } from './secret.js'

// The API keys of workspaces, the app's half: who makes one, gives it
// permissions, replaces its secret and turns it off. A key belongs to its
// workspace, where whoever holds `api-keys:manage` manages it, and outlives
// its maker's membership. Nobody makes a key, adds to one or reads the
// secret of one that may do more than their own role does. The rows live in the `backend` component
// (`components/backend/apiKeys.ts`); what a key may call is the app's own
// list (`endpoints.ts`).

/** API keys, the `apiKeys` key of `defineBackend`. `{}` turns them on; they need the app's `permissions`. */
export interface ApiKeysOptions {
  /**
   * What every secret starts with: a letter, then letters and digits, lower
   * case, at most 16. Default: the app's `brand.name`, so a key found in a
   * log says whose it is (`panels_live_…`).
   */
  prefix?: string
  /** How many working keys one workspace may have. Default `50`, at most `200`. */
  maxPerWorkspace?: number
  /**
   * The longest a key may work, in days: whoever makes it picks an end within
   * it. `false` also lets them make one that never ends. Default `365`.
   */
  maxDays?: number | false
  /**
   * Who reads the description of the API at `/api/v1/openapi.json`:
   * `'public'` (the default) for anyone, `'key'` for whoever sends a
   * working key, and `false` for no one, when it is not served at all.
   */
  openapi?: 'public' | 'key' | false
}

/** What a role holds for its members to manage the workspace's keys. */
const MANAGE = 'api-keys:manage'

const MAX_KEYS = 50
const MAX_KEYS_CEILING = 200
const MAX_DAYS = 365
/** The longest end there is, five years: Convex schedules nothing later, so no reminder could come before one. */
const MAX_DAYS_CEILING = 1825
const DAY = 24 * 60 * 60 * 1000

/** The longest name of a key. */
const NAME_MAX = 60

/** How many days before a key's end its workspace hears of it. */
const REMINDER_DAYS = [14, 3]

/** How long a replaced secret may work on, by the name the page offers it under. */
const OVERLAPS = { none: 0, day: DAY, week: 7 * DAY } as const

const vOverlap = v.union(v.literal('none'), v.literal('day'), v.literal('week'))

/** How long a replaced secret works on: `none` stops it at once, for one that leaked. The secret of a `stopped` key never works again, whatever is asked. */
export type ApiKeyOverlap = Infer<typeof vOverlap>

const vApiKey = v.object({
  id: v.string(),
  name: v.string(),
  permissions: v.array(v.string()),
  status: v.union(v.literal('active'), v.literal('stopped'), v.literal('expired'), v.literal('revoked')),
  start: v.string(),
  end: v.string(),
  creator: v.union(v.string(), v.null()),
  createdAt: v.number(),
  expiresAt: v.union(v.number(), v.null()),
  revokedAt: v.union(v.number(), v.null()),
  lastUsedAt: v.union(v.number(), v.null()),
  monthlyCredits: v.union(v.number(), v.null()),
  spent: v.number(),
  replaced: v.union(v.object({ end: v.string(), expiresAt: v.number(), lastUsedAt: v.union(v.number(), v.null()) }), v.null()),
})

/**
 * One key as whoever manages the workspace's keys sees it: never its secret.
 * `status` is `active` while it works; `stopped` when the account behind it
 * was banned, or left a workspace whose calls it pays for, until somebody
 * replaces the secret; `expired` and `revoked` once it ended, for 90 days.
 */
export type ApiKey = Infer<typeof vApiKey>

const vApiKeyList = v.object({
  keys: v.array(vApiKey),
  max: v.number(),
  maxDays: v.union(v.number(), v.null()),
  credits: v.boolean(),
  assignable: v.array(v.string()),
})

/** The keys page: the keys, how many may work at a time, the longest one may work in days (`null` for no end), whether calls can cost credits, so a monthly cap means something, and the permissions the caller may give a key (`assignable`): those their own role holds. */
export type ApiKeyList = Infer<typeof vApiKeyList>

const vNewKey = v.object({ id: v.string(), secret: v.string() })

/** A new key's id and its secret: the only time the secret is ever read. */
export type NewApiKey = Infer<typeof vNewKey>

/** The functions `backend/backend.ts` deploys. */
export interface ApiKeysApi {
  /** The active workspace's keys, for whoever's role holds `api-keys:manage`; `null` for anyone else. */
  listApiKeys: RegisteredQuery<'public', Record<string, never>, Promise<ApiKeyList | null>>
  /** Make a key, answering its secret once. It may do no more than its maker's role does. In person, with a recent sign-in. */
  createApiKey: RegisteredAction<'public', { name: string, permissions: string[], days?: number, monthlyCredits?: number }, Promise<NewApiKey>>
  /** Give a key a new secret and a new end; the old secret works on for the overlap. Refused for a key that may do more than the caller's role does. In person, with a recent sign-in. */
  replaceApiKey: RegisteredAction<'public', { id: string, overlap: ApiKeyOverlap, days?: number }, Promise<NewApiKey>>
  /** Change a key's name, permissions or monthly cap (`null` for none). It adds nothing the caller's role doesn't hold. In person, with a recent sign-in. */
  updateApiKey: RegisteredMutation<'public', { id: string, name?: string, permissions?: string[], monthlyCredits?: number | null }, Promise<null>>
  /** Turn a key off, for good and at once, whatever it may do. In person; it asks no recent sign-in, since it is how a leak is stopped. */
  revokeApiKey: RegisteredMutation<'public', { id: string }, Promise<null>>
  /** Internal: keeps what `createApiKey` and `replaceApiKey` made, checking the caller again in its own transaction. */
  storeApiKey: RegisteredMutation<'internal', StoreArgs, Promise<string>>
  /** Internal: finds the key a request's secret opens and spends the call's limits, for the API's route. */
  admitApiKey: RegisteredMutation<'internal', { hash: string }, Promise<{ id: string } | Infer<typeof vKeyRefusal>>>
  /** Internal: tells a workspace that a key ends soon; scheduled under this name when the key gets its end. */
  remindOfApiKey: RegisteredMutation<'internal', { id: string, expiresAt: number, days: number }, Promise<null>>
}

const vSecretParts = v.object({ hash: v.string(), start: v.string(), end: v.string() })

const storeArgs = {
  secret: vSecretParts,
  days: v.optional(v.number()),
  key: v.union(
    v.object({ name: v.string(), permissions: v.array(v.string()), monthlyCredits: v.optional(v.number()) }),
    v.object({ id: v.string(), overlap: vOverlap }),
  ),
}

/** What the actions hand the mutation: the secret's hash and hint, and the new key, or the one it is a new secret of. */
type StoreArgs = {
  secret: { hash: string, start: string, end: string }
  days?: number
  key: { name: string, permissions: string[], monthlyCredits?: number } | { id: string, overlap: ApiKeyOverlap }
}

interface KeyRow {
  id: string
  name: string
  permissions: string[]
  createdBy: string
  creator: string | null
  createdAt: number
  expiresAt: number | null
  monthlyCredits: number | null
  lastUsedAt: number | null
  revokedAt: number | null
  stopped: boolean
  spent: number
  start: string
  end: string
  replaced: ApiKey['replaced']
}

interface ApiKeysRefs {
  apiKeys: ApiRepliesRefs & {
    list: FunctionReference<'query', 'internal', { workspaceId: string, makerPays: boolean }, KeyRow[]>
    madeBy: FunctionReference<'query', 'internal', { workspaceId: string, userId: string }, Array<{ id: string, name: string }>>
    create: FunctionReference<'mutation', 'internal', { workspaceId: string, name: string, permissions: string[], createdBy: string, expiresAt?: number, monthlyCredits?: number, secret: StoreArgs['secret'], maxLive: number }, string | null>
    replace: FunctionReference<'mutation', 'internal', { workspaceId: string, id: string, secret: StoreArgs['secret'], overlap: number, by: string, expiresAt?: number, makerPays: boolean, withheld: string[] }, { name: string } | { refused: 'beyond' } | null>
    update: FunctionReference<'mutation', 'internal', { workspaceId: string, id: string, name?: string, permissions?: string[], monthlyCredits?: number | null }, { name: string, permissions: string[] } | null>
    revoke: FunctionReference<'mutation', 'internal', { workspaceId: string, id: string, by: string }, { name: string } | null>
    admit: FunctionReference<'mutation', 'internal', { hash: string }, { id: string, workspaceId: string } | Infer<typeof vKeyRefusal>>
    caller: FunctionReference<'query', 'internal', { id: string, makerPays: boolean }, { id: string, name: string, permissions: string[], createdBy: string, workspace: ProgramCaller['workspace'] } | null>
    ending: FunctionReference<'query', 'internal', { id: string, expiresAt: number }, { name: string, workspaceId: string } | null>
  }
}

/** The component functions keys and kept answers live behind. */
export function apiKeysRefs(components: { backend: unknown }): ApiKeysRefs['apiKeys'] {
  return (components.backend as ApiKeysRefs).apiKeys
}

/** What the keys are built with, beside their options. */
interface SetupApiKeysDeps {
  permissions: Permissions
  audit: Pick<Audit, 'recordBackendEvent'>
  rateLimiter: PackagedRateLimiter
  /** The app's name, for the secrets' prefix. */
  brandName?: string
  /** Whether calls can cost credits: the app has billing. */
  credits: boolean
  /** Whether a key's maker pays for its calls (`billing.billTo: 'user'`): it stops once they leave the workspace. */
  makerPays: boolean
}

/** The keys as `defineBackend` wires them. */
export interface ApiKeys {
  api: ApiKeysApi
  /** The working key an id names, as the caller of an endpoint; `null` once it ended. */
  program: (ctx: AuthorizationCtx, id: string) => Promise<ProgramCaller | null>
  /** Tell a workspace whose member just left which working keys that member has read the secret of. */
  memberLeft: (ctx: AuditCtx & Pick<AuthorizationCtx, 'runQuery'>, member: { workspaceId: string, userId: string }) => Promise<void>
}

/** The options, checked when `backend.ts` is evaluated: one that cannot work fails the push. */
function checkedOptions({ maxPerWorkspace = MAX_KEYS, maxDays = MAX_DAYS }: ApiKeysOptions, permissions: Permissions): { max: number, maxDays: number | false } {
  if (permissions.list.length === 0) throw new TypeError('[nuxt-backend] defineBackend: `apiKeys` needs `permissions` beside it: what a key may be allowed to do.')
  if (!Number.isInteger(maxPerWorkspace) || maxPerWorkspace < 1 || maxPerWorkspace > MAX_KEYS_CEILING) throw new TypeError(`[nuxt-backend] defineBackend: \`apiKeys.maxPerWorkspace\` is a whole number from 1 to ${MAX_KEYS_CEILING}, not ${String(maxPerWorkspace)}.`)
  if (maxDays !== false && (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > MAX_DAYS_CEILING)) throw new TypeError(`[nuxt-backend] defineBackend: \`apiKeys.maxDays\` is a whole number of days from 1 to ${MAX_DAYS_CEILING}, or false, not ${String(maxDays)}.`)
  return { max: maxPerWorkspace, maxDays }
}

const invalid = (field: string, reason: string, detail: string): Error => backendError('invalid_input', { field, reason }, `[nuxt-backend] ${detail}`)

const beyondOwnRole = (what: string, beyond?: string): Error =>
  backendError('forbidden', { reason: 'beyond_own_role' }, `[nuxt-backend] ${what}: a key can't be given, or its secret read, by someone whose own role holds less than it${beyond ? `: ${beyond}` : ''}.`)

/** A key's name as it is kept. */
function checkedName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > NAME_MAX) throw invalid('name', 'api_key_name', `A key's name is 1 to ${NAME_MAX} characters.`)
  return trimmed
}

/** The page's `status` of a row. */
function statusOf({ revokedAt, expiresAt, stopped }: KeyRow, now: number): ApiKey['status'] {
  if (revokedAt !== null) return 'revoked'
  if (expiresAt !== null && expiresAt <= now) return 'expired'
  return stopped ? 'stopped' : 'active'
}

/** Build the keys of the app's workspaces. */
export function setupApiKeys(components: AuthorizationComponents, options: ApiKeysOptions, deps: SetupApiKeysDeps): ApiKeys {
  const { permissions, audit, rateLimiter, credits, makerPays } = deps
  const { max, maxDays } = checkedOptions(options, permissions)
  const prefix = secretPrefix(options.prefix, deps.brandName)
  const refs = apiKeysRefs(components)
  const authorization = createAuthorization(components, permissions.ranks)
  const fn = packagedBuilders({ components, rateLimiter })

  const limit = (ctx: unknown, name: string, key: string): Promise<unknown> => rateLimiter.limit(ctx as never, name as never, ...[{ key, throws: true }] as never)

  /** Whoever manages the keys and calls, and the workspace with what they may do there, read in this transaction. */
  const manager = async (ctx: AuthorizationCtx) => await authorization.requireWorkspace(ctx, { fresh: true, impersonation: 'refused', permission: MANAGE })

  const names = permissions.list.map(({ name }) => name)
  /** The app's permissions the caller's own role holds, and those it doesn't. */
  const heldBy = (workspace: Workspace) => names.filter(name => workspace.permissions.includes(name))
  const withheldFrom = (workspace: Workspace) => names.filter(name => !workspace.permissions.includes(name))

  /** Refuse to give a key what the person who asks may not do themselves. */
  const assertWithin = (workspace: Workspace, given: readonly string[], what: string): void => {
    const beyond = withheldFrom(workspace).filter(name => given.includes(name))
    if (beyond.length > 0) throw beyondOwnRole(what, beyond.join(', '))
  }

  const checkedPermissions = (given: string[]): string[] => {
    const chosen = names.filter(name => given.includes(name))
    if (chosen.length === 0 || given.some(name => !permissions.has(name))) throw invalid('permissions', 'api_key_permissions', 'A key is given one or more of the app\'s `permissions`.')
    return chosen
  }

  /** The cap as it is kept: whole or not, above zero, and only where calls can cost credits. */
  const checkedCap = (cap: number): number => {
    if (!credits || !Number.isFinite(cap) || cap <= 0) throw invalid('monthlyCredits', 'api_key_credits', credits ? 'A monthly cap is a number of credits above zero.' : 'A monthly cap needs the `billing` key of defineBackend.')
    return cap
  }

  /** When a key made now for `days` ends; `undefined` for never, where the app allows it. */
  const endOf = (days: number | undefined): number | undefined => {
    if (days === undefined && maxDays === false) return undefined
    const most = maxDays === false ? MAX_DAYS_CEILING : maxDays
    if (days === undefined || !Number.isInteger(days) || days < 1 || days > most) throw invalid('days', 'api_key_days', `A key works for a whole number of days from 1 to ${most}.`)
    return Date.now() + days * DAY
  }

  /** Schedule what tells the workspace that a key ends soon: none for an end nearer than the reminder. */
  const scheduleReminders = async (ctx: GenericMutationCtx<GenericDataModel>, id: string, expiresAt: number | undefined): Promise<void> => {
    if (expiresAt === undefined) return
    for (const days of REMINDER_DAYS) {
      const at = expiresAt - days * DAY
      if (at > Date.now() + DAY) await ctx.scheduler.runAt(at, makeFunctionReference<'mutation'>(REMIND_API_KEY_FUNCTION), { id, expiresAt, days })
    }
  }

  /** A new secret, and what of it is kept. */
  const mint = async (): Promise<{ secret: string, kept: StoreArgs['secret'] }> => {
    const secret = newSecret(prefix, isLive(backendEnvironment()))
    return { secret, kept: { hash: await sha256Hex(secret), ...secretHint(secret) } }
  }

  const listApiKeys = fn.query('listApiKeys', {
    policy: { access: 'member', permission: MANAGE },
    args: {},
    returns: v.union(vApiKeyList, v.null()),
    handler: async (ctx): Promise<ApiKeyList> => {
      const { workspace } = await authorization.requireWorkspace(ctx)
      const now = Date.now()
      const rows = await ctx.runQuery(refs.list, { workspaceId: workspace.id, makerPays })
      return {
        keys: rows.map(row => ({
          id: row.id,
          name: row.name,
          // One the app no longer declares opens nothing.
          permissions: row.permissions.filter(permissions.has),
          status: statusOf(row, now),
          start: row.start,
          end: row.end,
          creator: row.creator,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
          lastUsedAt: row.lastUsedAt,
          monthlyCredits: row.monthlyCredits,
          spent: row.spent,
          replaced: row.replaced,
        })),
        max,
        maxDays: maxDays === false ? null : maxDays,
        credits,
        assignable: heldBy(workspace),
      }
    },
  })

  // Read by an action: a mutation's random source is seeded, so that Convex can run it again.
  const withNewSecret = async (ctx: Pick<GenericActionCtx<GenericDataModel>, 'runMutation'>, { days, ...key }: StoreArgs['key'] & { days?: number }): Promise<NewApiKey> => {
    const { secret, kept } = await mint()
    const id = await ctx.runMutation(makeFunctionReference<'mutation'>(STORE_API_KEY_FUNCTION), { secret: kept, key, ...defined({ days }) }) as string
    return { id, secret }
  }

  const createApiKey = fn.action('createApiKey', {
    policy: { access: 'member', permission: MANAGE, recentSignIn: true },
    args: { name: v.string(), permissions: v.array(v.string()), days: v.optional(v.number()), monthlyCredits: v.optional(v.number()) },
    returns: vNewKey,
    handler: (ctx, asked): Promise<NewApiKey> => withNewSecret(ctx, asked),
  })

  const replaceApiKey = fn.action('replaceApiKey', {
    policy: { access: 'member', permission: MANAGE, recentSignIn: true },
    args: { id: v.string(), overlap: vOverlap, days: v.optional(v.number()) },
    returns: vNewKey,
    handler: (ctx, asked): Promise<NewApiKey> => withNewSecret(ctx, asked),
  })

  const storeApiKey = fn.mutation('storeApiKey', {
    policy: { access: 'internal' },
    args: storeArgs,
    returns: v.string(),
    handler: async (ctx, { secret, days, key }): Promise<string> => {
      const { user, workspace } = await manager(ctx)
      const own = { workspaceId: workspace.id, secret, ...defined({ expiresAt: endOf(days) }) }
      await limit(ctx, 'apiKeyCreate', workspace.id)
      if ('id' in key) {
        const replaced = await ctx.runMutation(refs.replace, { ...own, id: key.id, overlap: OVERLAPS[key.overlap], by: user.id, makerPays, withheld: withheldFrom(workspace) })
        if (!replaced) throw backendError('not_found', {}, '[nuxt-backend] replaceApiKey: this workspace has no such working key.')
        if ('refused' in replaced) throw beyondOwnRole('replaceApiKey')
        await scheduleReminders(ctx, key.id, own.expiresAt)
        await audit.recordBackendEvent(ctx, { type: 'api_key.replaced', entityId: workspace.id, targetId: key.id, data: { label: replaced.name } })
        return key.id
      }
      const name = checkedName(key.name)
      const chosen = checkedPermissions(key.permissions)
      assertWithin(workspace, chosen, 'createApiKey')
      const cap = key.monthlyCredits === undefined ? {} : { monthlyCredits: checkedCap(key.monthlyCredits) }
      const id = await ctx.runMutation(refs.create, { ...own, ...cap, name, permissions: chosen, createdBy: user.id, maxLive: max })
      if (!id) throw backendError('forbidden', { reason: 'api_key_limit' }, `[nuxt-backend] createApiKey: this workspace has ${max} working keys, its most.`)
      await scheduleReminders(ctx, id, own.expiresAt)
      await audit.recordBackendEvent(ctx, { type: 'api_key.created', entityId: workspace.id, targetId: id, data: { label: name } })
      return id
    },
  })

  const updateApiKey = fn.mutation('updateApiKey', {
    policy: { access: 'member', permission: MANAGE, recentSignIn: true },
    args: { id: v.string(), name: v.optional(v.string()), permissions: v.optional(v.array(v.string())), monthlyCredits: v.optional(v.union(v.number(), v.null())) },
    returns: v.null(),
    handler: async (ctx, { id, name, permissions: given, monthlyCredits }) => {
      const { workspace } = await manager(ctx)
      const change = defined({
        name: name === undefined ? undefined : checkedName(name),
        permissions: given && checkedPermissions(given),
        monthlyCredits: typeof monthlyCredits === 'number' ? checkedCap(monthlyCredits) : monthlyCredits,
      })
      const before = await ctx.runMutation(refs.update, { workspaceId: workspace.id, id, ...change })
      if (!before) throw backendError('not_found', {}, '[nuxt-backend] updateApiKey: this workspace has no such working key.')
      const now = change.permissions ?? before.permissions
      const added = now.filter(one => !before.permissions.includes(one))
      // Refusing undoes the change: both are one transaction. What the key could do already it may keep, and lose.
      assertWithin(workspace, added, 'updateApiKey')
      await audit.recordBackendEvent(ctx, {
        type: 'api_key.updated',
        entityId: workspace.id,
        targetId: id,
        data: { label: change.name ?? before.name, ...listed('added', added), ...listed('removed', before.permissions.filter(one => !now.includes(one))) },
      })
      return null
    },
  })

  const revokeApiKey = fn.mutation('revokeApiKey', {
    policy: { access: 'member', permission: MANAGE, sensitive: true },
    // Turning a key off is how a leak stops: it spends no `write`, so a drained bucket never keeps a key working.
    limit: false,
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const { user, workspace } = await manager(ctx)
      const revoked = await ctx.runMutation(refs.revoke, { workspaceId: workspace.id, id, by: user.id })
      // One that ended already is as off as asked.
      if (revoked) await audit.recordBackendEvent(ctx, { type: 'api_key.revoked', entityId: workspace.id, targetId: id, data: { label: revoked.name } })
      return null
    },
  })

  const admitApiKey = fn.mutation('admitApiKey', {
    policy: { access: 'internal' },
    args: { hash: v.string() },
    returns: v.union(v.object({ id: v.string() }), vKeyRefusal),
    handler: async (ctx, { hash }) => {
      const admitted = await ctx.runMutation(refs.admit, { hash })
      if ('refused' in admitted) return admitted
      await limit(ctx, 'apiKey', admitted.id)
      await limit(ctx, 'apiWorkspace', admitted.workspaceId)
      return { id: admitted.id }
    },
  })

  const remindOfApiKey = fn.mutation('remindOfApiKey', {
    policy: { access: 'internal' },
    args: { id: v.string(), expiresAt: v.number(), days: v.number() },
    returns: v.null(),
    handler: async (ctx, { id, expiresAt, days }) => {
      // A test's timers run at once what is more than 24 days away: said then, it would not be true.
      if (expiresAt - Date.now() > (days + 1) * DAY) return null
      const key = await ctx.runQuery(refs.ending, { id, expiresAt })
      if (key) await audit.recordBackendEvent(ctx, { type: 'api_key.ending', actor: null, entityId: key.workspaceId, targetId: id, data: { label: key.name, days } })
      return null
    },
  })

  return {
    api: { listApiKeys, createApiKey, replaceApiKey, updateApiKey, revokeApiKey, storeApiKey, admitApiKey, remindOfApiKey } as ApiKeysApi,
    async program(ctx, id) {
      const key = await ctx.runQuery(refs.caller, { id, makerPays })
      return key && { kind: 'key', id: key.id, name: key.name, workspace: key.workspace, permissions: key.permissions, userId: key.createdBy }
    },
    async memberLeft(ctx, { workspaceId, userId }) {
      const keys = await ctx.runQuery(refs.madeBy, { workspaceId, userId })
      if (keys.length === 0) return
      await audit.recordBackendEvent(ctx, { type: 'api_key.maker_left', entityId: workspaceId, subjectId: userId, data: { labels: keys.slice(0, EVENT_LIST_MAX).map(key => key.name) } })
    },
  }
}

/** A list an event names, cut to the most one holds; no field for an empty one. */
function listed(field: string, names: string[]): Record<string, string[]> {
  return names.length > 0 ? { [field]: names.slice(0, EVENT_LIST_MAX) } : {}
}

/** The fields without their `undefined` entries. */
function defined<T extends Record<string, unknown>>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T
}
