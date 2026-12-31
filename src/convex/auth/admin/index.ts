import { type FunctionReference, type GenericDataModel, type GenericQueryCtx, paginationOptsValidator, type RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import { DEFAULT_ADMIN_ROLES } from '../../core/constants.js'
import { type Administrators, isAdministrator } from '../../core/policy.js'
import { packagedBuilders } from '../../core/packaged.js'
import { vAdminUserDetail, vAdminUserPage, vAdminWorkspaceDetail, vAdminWorkspacePage, vFunnelReport } from './validators.js'
import type { AdminFunnel } from '../../events/funnel.js'
import type { EventTrail } from '../../events/index.js'
import type { Email } from '../../email/index.js'
import { createReports, type ReportsApi, type ReportsOptions, type ReportsRateLimiter } from '../../ai/reports/index.js'
import { type BackendPaths, resolveBackendPaths } from '../../core/paths.js'
import { workspaceRefs } from '../workspace-functions.js'
import { roleRefs } from '../workspace-roles.js'

export type { WebhookDelivery, WebhookReplay } from './webhooks.js'
export type { AdminFunnel, FunnelStep } from '../../events/funnel.js'

export type { Appeal, ReportReason, ReportsApi, AdminReports, ReportsOptions } from '../../ai/reports/index.js'

// The admin console's reads: every account and every workspace, for an
// administrator. Accounts are written through the auth routes (ban, unban,
// set a role, sign devices out, impersonate), which the request guard holds
// to the sensitive-action table; these reads only look. Workspaces are
// read-only to an administrator: they act inside one only by impersonating
// a member.

/** One account, as the console lists it. Never a session token. */
export interface AdminUser {
  id: string
  email: string
  name: string
  image: string | null
  /** The app-wide role (several comma-separated); `'user'` when unset. */
  role: string
  /** Whether it is an administrator (one of the admin roles, or named by id): such an account is never impersonated. */
  administrator: boolean
  banned: boolean
  /** Why it was banned, as the administrator wrote it; `null` when not banned or none was given. */
  banReason: string | null
  /** When the ban lifts by itself, epoch ms; `null` for a ban until lifted. */
  banExpires: number | null
  emailVerified: boolean
  /** How the account last signed in (`passkey`, `email-otp`), or `null`. */
  lastSignInMethod: string | null
  /** Whether the account signs in with passkeys only, refusing sign-in codes. */
  passkeyOnly: boolean
  /** When the account was created, epoch ms. */
  createdAt: number
}

/** A page of accounts, newest first. */
export interface AdminUserPage {
  page: AdminUser[]
  isDone: boolean
  continueCursor: string
}

/** One workspace an account belongs to. */
export interface AdminMembership {
  workspaceId: string
  name: string
  slug: string
  /** The account's role in the workspace: `owner`, `admin`, `member`, or the id of one the workspace made. */
  role: string
  /** The name of a role the workspace made; `null` for a built-in one. */
  roleName: string | null
  /** When it joined, epoch ms. */
  joinedAt: number
}

/** One device session of an account: its id and when it signs in until, never its token. */
export interface AdminSession {
  id: string
  userAgent: string | null
  /** When it signed in, epoch ms. */
  createdAt: number
  /** When it was last extended, epoch ms. */
  updatedAt: number
  /** When it stops signing anyone in, epoch ms. Expired ones are listed until swept: compare with the clock. */
  expiresAt: number
  /** An administrator opened it by impersonating the account. */
  impersonated: boolean
}

/** An account in full, for the console's drawer. */
export interface AdminUserDetail {
  user: AdminUser
  workspaces: AdminMembership[]
  /** Latest expiry first. */
  sessions: AdminSession[]
  /** Whether the account has more workspaces or sessions than the first 100 of each listed here. */
  truncated: boolean
  /**
   * The ticket that admitted the account while the app was closed
   * (the access domain): its kind (`invite-code`, `access-link`, `invitation`,
   * …) and the cohort's label; `null` for an account that needed none.
   */
  ticket: { kind: string, label?: string } | null
}

/** One workspace, as the console lists it. */
export interface AdminWorkspace {
  id: string
  name: string
  slug: string
  logo: string | null
  /** When it was created, epoch ms. */
  createdAt: number
}

/** A page of workspaces, newest first. */
export interface AdminWorkspacePage {
  page: AdminWorkspace[]
  isDone: boolean
  continueCursor: string
}

/** One member of a workspace, as the console shows it. */
export interface AdminWorkspaceMember {
  userId: string
  name: string
  email: string
  /** The member's role in the workspace: `owner`, `admin`, `member`, or the id of one the workspace made. */
  role: string
  /** The name of a role the workspace made; `null` for a built-in one. */
  roleName: string | null
  /** The member's account is an administrator's (one of the admin roles, or named by id): it cannot be impersonated. */
  administrator: boolean
  banned: boolean
  /** When they joined, epoch ms. */
  joinedAt: number
}

/** An invitation to a workspace that nobody answered yet. */
export interface AdminInvitation {
  id: string
  email: string
  /** The role it gives, as a member's. */
  role: string
  roleName: string | null
  /** When it lapses, epoch ms. */
  expiresAt: number
}

/** A workspace in full, read-only. */
export interface AdminWorkspaceDetail {
  workspace: AdminWorkspace
  members: AdminWorkspaceMember[]
  invitations: AdminInvitation[]
  /** Whether the workspace has more members or invitations than the first 100 of each read here. */
  truncated: boolean
}

/** A page request, as `paginationOptsValidator` takes it. */
type PaginationArgs = typeof paginationOptsValidator.type

/** The public reads `backend/backend.ts` deploys, behind `useAdminDirectory` and the admin console. */
export interface AdminApi {
  /**
   * A page of accounts, newest first; `search` keeps those whose address
   * contains it, in lower case. A word of the address finds an account of any
   * age; a part from the middle of a word is looked for among the newest few
   * hundred accounts, then further back with each page, so a page may be empty
   * while `isDone` is `false`. Refused (`forbidden`) to anyone who is not an
   * administrator.
   */
  listAdminUsers: RegisteredQuery<'public', { search?: string, paginationOpts: PaginationArgs }, Promise<AdminUserPage>>
  /** One account with its workspaces and device sessions, `null` for an account that does not exist. Refused (`forbidden`) to anyone who is not an administrator. */
  getAdminUser: RegisteredQuery<'public', { userId: string }, Promise<AdminUserDetail | null>>
  /**
   * A page of workspaces, newest first; `search` keeps those whose name
   * contains it, as typed, and reaches as far as `listAdminUsers` does.
   * Refused (`forbidden`) to anyone who is not an administrator.
   */
  listAdminWorkspaces: RegisteredQuery<'public', { search?: string, paginationOpts: PaginationArgs }, Promise<AdminWorkspacePage>>
  /** One workspace with its members and open invitations, `null` for a workspace that does not exist. Refused (`forbidden`) to anyone who is not an administrator. */
  getAdminWorkspace: RegisteredQuery<'public', { workspaceId: string }, Promise<AdminWorkspaceDetail | null>>
  /**
   * The growth funnel over the last `weeks` (1 to 26) up to the week
   * `until` falls in (default: the newest week anything was counted in):
   * each step's people, each person step broken down by invite, campaign,
   * referral, promotion and answer, and each sign-up week's cohort with the
   * people of it active in each week after. Counted inside the deployment
   * from the event path. Refused as `forbidden` (`admin_only`) for anyone
   * who is not an administrator, and (`impersonating`) during a visit.
   */
  getAdminFunnel: RegisteredQuery<'public', { weeks: number, until?: number }, Promise<AdminFunnel>>
}

/** The admin console's server half: `backend.admin`, from the `admin` key of `defineBackend`. */
export interface Admin {
  /** The public reads `backend/backend.ts` deploys. */
  api: AdminApi
  /** The app-wide roles the reads let in. */
  adminRoles: readonly string[]
  /** The accounts the reads let in by id, whatever their role. */
  adminUserIds: readonly string[]
}

export interface SetupAdminOptions<DM extends GenericDataModel = GenericDataModel> {
  /**
   * The app-wide roles that read the console, read fresh on every call.
   * Default `['admin']`. Under `defineBackend` it is the one list every
   * domain reads, Better Auth's admin plugin (who may use its routes) included.
   */
  adminRoles?: string[]
  /**
   * The accounts that read the console by id, whatever their role. Under
   * `defineBackend` the admin plugin takes the same ids, so the console marks
   * them as administrators, whom no one impersonates.
   */
  adminUserIds?: string[]
  /**
   * Content duties: how the Reports tab shows a reported thing and hides
   * it. Turns on `reportContent`, the public notice form (the `report`
   * page), statements of reasons with an appeal, and the Art. 18 flag.
   * `describe`, `hide` and `restore` read your tables typed, by the
   * `DataModel` the generated `config.generated.ts` registers.
   */
  reports?: ReportsOptions<DM>
  /** The app's email domain, which the report emails go through: required with `reports`. */
  email?: Pick<Email, 'sendTemplate'>
  /**
   * The app's paths, `config.paths` of the `config.generated.ts` the Nuxt module writes
   * from nuxt.config: a statement of reasons links its appeal to
   * `{SITE_URL}{paths.report}` (`pages.report`, `/report` by default).
   */
  paths?: Partial<BackendPaths>
  /** The app's events, where `reports` records its decisions; without it, the component's own trail. */
  audit?: EventTrail
  /** The app's one rate limiter (`defineBackend` passes it), which the report forms spend `report`, `reportGlobal` and `reportAnonymousGlobal` of; without it, the package's own limits on the mounted rate limiter. */
  rateLimiter?: ReportsRateLimiter
}

/** {@link SetupAdminOptions} with content duties on. */
export interface SetupAdminReportsOptions<DM extends GenericDataModel = GenericDataModel> extends SetupAdminOptions<DM> {
  reports: ReportsOptions<DM>
  email: Pick<Email, 'sendTemplate'>
}

/** The admin console with content duties on: its `api` holds the report functions too. */
export interface AdminWithReports extends Admin {
  api: AdminApi & ReportsApi
}

/** The `backend` component as the console reads it: the auth adapter. */
export interface AdminComponents {
  backend: unknown
}

type Where = Array<{ field: string, value: string | number | boolean | null, operator?: 'eq' | 'contains' }>
type FindMany = FunctionReference<'query', 'internal', {
  model: string
  where?: Where
  sortBy?: { field: string, direction: 'asc' | 'desc' }
  paginationOpts: PaginationArgs
}, { page: unknown[], isDone: boolean, continueCursor: string }>
type FindOne = FunctionReference<'query', 'internal', { model: string, where?: Where }, unknown>

/**
 * The most rows a detail reads of one list (an account's workspaces and
 * sessions, a workspace's members and invitations): a bound, not
 * pagination. A detail with more says so (`truncated`).
 */
const DETAIL_ROWS = 100

/** The most rows a page of the console holds. */
const MAX_PAGE = 100

/** The rows the adapter returns, as far as the console reads them. */
interface UserRow {
  _id: string
  email: string
  name?: string | null
  image?: string | null
  role?: string | null
  banned?: boolean | null
  banReason?: string | null
  banExpires?: number | null
  emailVerified?: boolean | null
  lastLoginMethod?: string | null
  passkeyOnly?: boolean | null
  createdAt: number
}
interface OrganizationRow { _id: string, name: string, slug: string, logo?: string | null, createdAt: number }
interface MemberRow { organizationId: string, userId: string, role?: string | null, createdAt: number }
interface SessionRow { _id: string, userAgent?: string | null, createdAt: number, updatedAt: number, expiresAt: number, impersonatedBy?: string | null }
interface InvitationRow { _id: string, email: string, role?: string | null, status: string, expiresAt: number }

/**
 * What only a row of each model carries. A document id names its table only
 * to the database, and the adapter reads any id it is given: an id of
 * another table (an invitation's, which has an `email` too, a member's, a
 * session's) must read as no row.
 */
const OF_MODEL: Record<'user' | 'organization', (row: Record<string, unknown>) => boolean> = {
  user: row => typeof row.email === 'string' && typeof row.emailVerified === 'boolean',
  organization: row => typeof row.slug === 'string' && typeof row.name === 'string',
}

/** The models the console searches. */
type SearchedModel = keyof typeof OF_MODEL

/** A search term as the adapter takes it: trimmed, and nothing at all for an empty one. */
function searchTerm(value: string | undefined, lowerCase: boolean): string | null {
  const term = value?.trim() ?? ''
  if (!term) return null
  return lowerCase ? term.toLowerCase() : term
}

/** A page request held to the console's page size. */
function boundedPage(options: PaginationArgs): PaginationArgs {
  return { ...options, numItems: Math.max(1, Math.min(Math.floor(options.numItems), MAX_PAGE)) }
}

/**
 * The admin console's reads: every account and every workspace, for an
 * administrator, read fresh from the auth tables. Each refuses anyone else
 * (`unauthenticated` signed out, else `forbidden`): an account whose role (read fresh, never from
 * the token) is no administrator role, a banned or deleted one, a session
 * an administrator opened by impersonating someone.
 * The console's writes are the auth routes', held to the sensitive-action
 * table: banning, unbanning, setting a role and starting an impersonation
 * take a recent sign-in, and every one spends the per-caller `admin` limit.
 * Reads spend nothing: a query cannot write a bucket.
 *
 * Workspaces are read-only here: an administrator acts inside one only by
 * impersonating a member, and an administrator's own account is never
 * impersonated.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   admin: { adminRoles: ['admin', 'support'] },
 * })
 * ```
 *
 * @example With content duties: reports, the notice form and appeals
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   admin: {
 *     reports: {
 *       // The registered DataModel types the reported row: `table` narrows `id` to its table's.
 *       describe: async (ctx, { table, id }) => {
 *         if (table !== 'strips') return null
 *         const strip = await ctx.db.get('strips', id)
 *         return strip && { title: strip.idea, url: `/strips/${id}`, authorId: strip.authorId, files: strip.panels.map(panel => panel.imageId).concat(strip.photoId ?? []) }
 *       },
 *       hide: async (ctx, { id }) => ctx.db.patch('strips', id, { hidden: true }),
 *     },
 *   },
 * })
 * ```
 */
export function setupAdmin<DM extends GenericDataModel = GenericDataModel>(components: AdminComponents, options: SetupAdminReportsOptions<DM>): AdminWithReports
/** The admin console without content duties: the reads alone. */
export function setupAdmin<DM extends GenericDataModel = GenericDataModel>(components: AdminComponents, options?: SetupAdminOptions<DM>): Admin
/** The implementation of both. */
export function setupAdmin(components: AdminComponents, typedOptions: object = {}): Admin {
  const options = typedOptions as SetupAdminOptions
  const [roles, joined] = [roleRefs(components as never), workspaceRefs(components as never)]
  const { adapter, directory } = components.backend as { adapter: { findOne: FindOne, findMany: FindMany }, directory: { search: FunctionReference<'query', 'internal', { model: SearchedModel, term: string, numItems: number }, unknown[]> } }
  // The launch access's ledger, in a component that has it.
  const ticketOf = (components.backend as { access?: { ticketOf?: FunctionReference<'query', 'internal', { userId: string }, { kind: string, label?: string } | null> } }).access?.ticketOf
  const adminRoles: readonly string[] = options.adminRoles ?? DEFAULT_ADMIN_ROLES
  const administrators: Administrators = { roles: adminRoles, userIds: options.adminUserIds ?? [] }

  // Every read here is an administrator's, now and in person: anyone else is refused (`forbidden`).
  const fn = packagedBuilders({ components: components as never, administrators })

  const userOf = (row: UserRow): AdminUser => {
    const role = row.role || 'user'
    return {
      id: row._id,
      email: row.email,
      name: row.name ?? '',
      image: row.image ?? null,
      role,
      administrator: isAdministrator({ id: row._id, role }, administrators),
      banned: row.banned === true,
      banReason: row.banned ? row.banReason ?? null : null,
      banExpires: row.banned && typeof row.banExpires === 'number' ? row.banExpires : null,
      emailVerified: row.emailVerified === true,
      lastSignInMethod: row.lastLoginMethod ?? null,
      passkeyOnly: row.passkeyOnly === true,
      createdAt: row.createdAt,
    }
  }

  const workspaceOf = (row: OrganizationRow): AdminWorkspace => ({ id: row._id, name: row.name, slug: row.slug, logo: row.logo ?? null, createdAt: row.createdAt })

  /** One row by its id, or `null`: no id at all reads as none, and so does an id of another table ({@link OF_MODEL}). */
  async function byId<T>(ctx: GenericQueryCtx<GenericDataModel>, model: 'user' | 'organization', id: string): Promise<T | null> {
    let row: unknown
    try {
      row = await ctx.runQuery(adapter.findOne, { model, where: [{ field: '_id', value: id }] })
    }
    catch {
      return null
    }
    return row && typeof row === 'object' && OF_MODEL[model](row as Record<string, unknown>) ? row as T : null
  }

  /** The first {@link DETAIL_ROWS} rows of a model where a field holds a value, and whether there are more. */
  async function rowsWhere<T>(ctx: GenericQueryCtx<GenericDataModel>, model: string, field: string, value: string): Promise<{ rows: T[], more: boolean }> {
    const result = await ctx.runQuery(adapter.findMany, { model, where: [{ field, value }], paginationOpts: { numItems: DETAIL_ROWS, cursor: null } })
    return { rows: result.page as T[], more: !result.isDone }
  }

  /**
   * A page of a model's rows, newest first; with a `term`, those whose
   * `field` contains it. The adapter reads the newest few hundred rows a
   * page and may find none of them, so a first page with room left also
   * takes the older rows an index finds. A later page that reaches such a row
   * lists it again.
   */
  async function searchPage<T extends { _id: string, createdAt: number }>(ctx: GenericQueryCtx<GenericDataModel>, model: SearchedModel, field: string, term: string | null, options: PaginationArgs): Promise<{ page: T[], isDone: boolean, continueCursor: string }> {
    const paginationOpts = boundedPage(options)
    const { page, isDone, continueCursor } = await ctx.runQuery(adapter.findMany, {
      model,
      ...(term ? { where: [{ field, operator: 'contains', value: term }] } : {}),
      sortBy: { field: 'createdAt', direction: 'desc' },
      paginationOpts,
    })
    const rows = page as T[]
    if (!term || isDone || options.cursor !== null || rows.length >= paginationOpts.numItems) return { page: rows, isDone, continueCursor }
    const read = new Set(rows.map(row => row._id))
    const older = (await ctx.runQuery(directory.search, { model, term, numItems: paginationOpts.numItems }) as T[]).filter(row => !read.has(row._id))
    return { page: [...rows, ...older].slice(0, paginationOpts.numItems), isDone, continueCursor }
  }

  const listAdminUsers = fn.query('listAdminUsers', {
    policy: { access: 'admin' },
    args: { search: v.optional(v.string()), paginationOpts: paginationOptsValidator },
    returns: vAdminUserPage,
    handler: async (ctx, { search, paginationOpts }): Promise<AdminUserPage> => {
      const result = await searchPage<UserRow>(ctx, 'user', 'email', searchTerm(search, true), paginationOpts)
      return { ...result, page: result.page.map(userOf) }
    },
  })

  const getAdminUser = fn.query('getAdminUser', {
    policy: { access: 'admin' },
    args: { userId: v.string() },
    returns: v.union(vAdminUserDetail, v.null()),
    handler: async (ctx, { userId }): Promise<AdminUserDetail | null> => {
      const row = await byId<UserRow>(ctx, 'user', userId)
      if (!row) return null
      const workspaces: AdminMembership[] = []
      const memberships = await rowsWhere<MemberRow>(ctx, 'member', 'userId', row._id)
      const made = new Map((await ctx.runQuery(joined.list, { userId: row._id })).map(({ id, made }) => [id, made?.name ?? null]))
      for (const membership of memberships.rows) {
        const workspace = await byId<OrganizationRow>(ctx, 'organization', membership.organizationId)
        if (!workspace) continue
        workspaces.push({ workspaceId: workspace._id, name: workspace.name, slug: workspace.slug, role: membership.role || 'member', roleName: made.get(workspace._id) ?? null, joinedAt: membership.createdAt })
      }
      const devices = await rowsWhere<SessionRow>(ctx, 'session', 'userId', row._id)
      const sessions = devices.rows
        .sort((a, b) => b.expiresAt - a.expiresAt || b.createdAt - a.createdAt)
        .map(session => ({
          id: session._id,
          userAgent: session.userAgent ?? null,
          createdAt: session.createdAt,
          updatedAt: session.updatedAt,
          expiresAt: session.expiresAt,
          impersonated: Boolean(session.impersonatedBy),
        }))
      const ticket = ticketOf ? await ctx.runQuery(ticketOf, { userId: row._id }) : null
      return { user: userOf(row), workspaces, sessions, truncated: memberships.more || devices.more, ticket }
    },
  })

  const listAdminWorkspaces = fn.query('listAdminWorkspaces', {
    policy: { access: 'admin' },
    args: { search: v.optional(v.string()), paginationOpts: paginationOptsValidator },
    returns: vAdminWorkspacePage,
    handler: async (ctx, { search, paginationOpts }): Promise<AdminWorkspacePage> => {
      const result = await searchPage<OrganizationRow>(ctx, 'organization', 'name', searchTerm(search, false), paginationOpts)
      return { ...result, page: result.page.map(workspaceOf) }
    },
  })

  const getAdminWorkspace = fn.query('getAdminWorkspace', {
    policy: { access: 'admin' },
    args: { workspaceId: v.string() },
    returns: v.union(vAdminWorkspaceDetail, v.null()),
    handler: async (ctx, { workspaceId }): Promise<AdminWorkspaceDetail | null> => {
      const workspace = await byId<OrganizationRow>(ctx, 'organization', workspaceId)
      if (!workspace) return null
      const members: AdminWorkspaceMember[] = []
      const memberships = await rowsWhere<MemberRow>(ctx, 'member', 'organizationId', workspace._id)
      const made = new Map((await ctx.runQuery(roles.list, { workspaceId: workspace._id })).map(({ id, name }) => [id, name]))
      const roleOf = (role: string | null | undefined) => ({ role: role || 'member', roleName: made.get(role ?? '') ?? null })
      for (const membership of memberships.rows) {
        const user = await byId<UserRow>(ctx, 'user', membership.userId)
        const role = user?.role || 'user'
        members.push({
          userId: membership.userId,
          name: user?.name ?? '',
          email: user?.email ?? '',
          ...roleOf(membership.role),
          administrator: isAdministrator({ id: membership.userId, role }, administrators),
          banned: user?.banned === true,
          joinedAt: membership.createdAt,
        })
      }
      const sent = await rowsWhere<InvitationRow>(ctx, 'invitation', 'organizationId', workspace._id)
      const invitations = sent.rows
        .filter(invitation => invitation.status === 'pending')
        .map(invitation => ({ id: invitation._id, email: invitation.email, ...roleOf(invitation.role), expiresAt: invitation.expiresAt }))
      return { workspace: workspaceOf(workspace), members, invitations, truncated: memberships.more || sent.more }
    },
  })

  const funnelReport = (components.backend as { funnel: { report: FunctionReference<'query', 'internal', { weeks: number, until?: number }, AdminFunnel> } }).funnel.report

  // Counted inside the deployment; the window comes from the caller, so the read stays a pure function of the data.
  const getAdminFunnel = fn.query('getAdminFunnel', {
    policy: { access: 'admin' },
    args: { weeks: v.number(), until: v.optional(v.number()) },
    returns: vFunnelReport,
    handler: async (ctx, { weeks, until }): Promise<AdminFunnel> => {
      return ctx.runQuery(funnelReport, { weeks, ...(until === undefined ? {} : { until }) })
    },
  })

  const reports = options.reports
    ? createReports(components as never, options.reports, { email: options.email as Pick<Email, 'sendTemplate'>, audit: options.audit, administrators, rateLimiter: options.rateLimiter, reportPath: resolveBackendPaths(options.paths).report })
    : undefined

  return {
    api: { listAdminUsers, getAdminUser, listAdminWorkspaces, getAdminWorkspace, getAdminFunnel, ...reports } as AdminApi,
    adminRoles,
    adminUserIds: administrators.userIds,
  }
}
