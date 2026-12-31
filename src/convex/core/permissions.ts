import type { RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import type { AuthorizationComponents } from './authorization.js'
import { packagedBuilders } from './packaged.js'
import { BUILT_IN_ROLES, type BuiltInRole, isBuiltInRole, OWN_GRANTABLE, OWN_RANKS, type PermissionRanks, type RolePermission } from './roles.js'

// The app's permissions, one list for everything that is given some of them:
// a workspace's roles, its API keys and people's agents. The app says what
// each lets its holder do and which built-in role has it; the package only
// asks whether a caller holds one.

/**
 * What a permission says: what a person reads beside its checkbox, and who
 * holds it with no role of the workspace's own.
 */
export interface PermissionDefinition {
  /**
   * Plain text, or a label key (`group.key`) that reads in the person's
   * language, over `appConfig.backend.labels` and the
   * `backend.<group>.<key>` messages of `@nuxtjs/i18n`.
   */
  label: string
  /**
   * The lowest built-in role that has it: `'member'` for everyone in the
   * workspace, `'admin'` (the default) for its admins and owners,
   * `'owner'` for its owners alone.
   */
  role?: BuiltInRole
}

/**
 * What a holder may be allowed to do in the app, by name. The value is a
 * {@link PermissionDefinition}, or its label alone for one that admins and
 * owners have: `{ 'strips:write': 'Create and change comic strips' }`.
 */
export type PermissionDefinitions = Readonly<Record<string, string | PermissionDefinition>>

/** One permission, as a page lists it. */
export interface Permission {
  /** The name code checks: `strips:write`. */
  name: string
  /** What a person reads: plain text, or a label key. */
  label: string
}

/** The app's permissions, checked. */
export interface Permissions {
  /** Every one, in the order the app declared them. */
  list: readonly Permission[]
  /** Whether the app declares this name. */
  has: (name: string) => boolean
  /** Everything a role a workspace makes may hold: the app's, then the package's. Handing the workspace over is no role's but its owner's. */
  grantable: readonly RolePermission[]
  /** Every name a function may ask for, the app's and then the package's own, with the lowest built-in role that holds it. */
  ranks: PermissionRanks
}

/** A name: a resource, then what is done to it, each lower case. Every one is a valid OAuth scope too. */
const NAME = /^[a-z][a-z0-9_-]*(?::[a-z][a-z0-9_-]*)+$/
const NAME_MAX = 64
const LABEL_MAX = 200
/** The most permissions an app declares: a person reads the list beside checkboxes. */
const PERMISSIONS_MAX = 100

/**
 * The resources only the package names permissions for: what a workspace's
 * people decide (its money, its members, its keys) is never one of the
 * app's permissions, so no key and no agent can be given it by a name that
 * reads alike.
 */
export const RESERVED_RESOURCES: readonly string[] = ['agents', 'api-keys', 'backend', 'billing', 'members', 'roles', 'webhooks', 'workspace']

/** What is wrong with one permission, or nothing. */
function permissionProblem(name: string, definition: PermissionDefinition): string | undefined {
  const { label, role, ...unknown } = definition
  if (!NAME.test(name) || name.length > NAME_MAX) return `is a resource and an action in lower case, such as 'strips:write', of at most ${NAME_MAX} characters`
  const resource = name.slice(0, name.indexOf(':'))
  if (RESERVED_RESOURCES.includes(resource)) return `starts with \`${resource}\`, which is the package's own: name the app's resource, such as 'strips:write'`
  if (typeof label !== 'string' || !label.trim() || label.length > LABEL_MAX) return `needs what a person reads beside its checkbox: a text of at most ${LABEL_MAX} characters, or a label key`
  if (role !== undefined && !isBuiltInRole(role)) return `has a \`role\` that is none of ${BUILT_IN_ROLES.map(name => `'${name}'`).join(', ')}: name the lowest one that holds it`
  const [key] = Object.keys(unknown)
  if (key) return `takes \`label\` and \`role\`, not \`${key}\``
  return undefined
}

/**
 * The app's permissions, checked when `backend.ts` is evaluated: one that
 * cannot work fails the push, naming it.
 */
export function checkPermissions(definitions: PermissionDefinitions = {}): Permissions {
  const entries = Object.entries(definitions).map(([name, value]): [string, PermissionDefinition] => [name, typeof value === 'object' && value !== null ? value : { label: value }])
  if (entries.length > PERMISSIONS_MAX) throw new TypeError(`[nuxt-backend] defineBackend: \`permissions\` takes at most ${PERMISSIONS_MAX}, not ${entries.length}.`)
  for (const [name, definition] of entries) {
    const problem = permissionProblem(name, definition)
    if (problem) throw new TypeError(`[nuxt-backend] defineBackend: the permission ${JSON.stringify(name)} ${problem}.`)
  }
  const names = new Set(entries.map(([name]) => name))
  const declared = entries.map(([name, { label, role = 'admin' }]): RolePermission => ({ name, label, role }))
  return {
    list: declared.map(({ name, label }) => ({ name, label })),
    has: name => names.has(name),
    grantable: [...declared, ...OWN_GRANTABLE],
    ranks: new Map([...declared.map(({ name, role }) => [name, role] as const), ...OWN_RANKS]),
  }
}

/**
 * Refuse a permission the app does not declare, for code that names one: a
 * misspelt name fails the push, where a check that never holds would only
 * refuse everyone.
 */
export function requireDeclared(permissions: Permissions, name: unknown, what: string): string {
  if (typeof name === 'string' && permissions.has(name)) return name
  const declared = permissions.list.map(permission => permission.name).join(', ')
  throw new TypeError(`[nuxt-backend] ${what}: ${JSON.stringify(name)} is none of the app's permissions. ${declared ? `Name one of \`permissions\` in defineBackend: ${declared}.` : 'Declare it under `permissions` in defineBackend.'}`)
}

/** The public function `backend/backend.ts` deploys. */
export interface PermissionsApi {
  /** The app's permissions, for the page that hands them out. `null` for anyone who is no member of an active workspace. */
  listPermissions: RegisteredQuery<'public', Record<string, never>, Promise<Permission[] | null>>
}

/**
 * The read behind the page that hands permissions out.
 *
 * @internal
 */
export function setupPermissions(components: AuthorizationComponents, permissions: Permissions): { api: PermissionsApi } {
  const fn = packagedBuilders({ components })
  const listPermissions = fn.query('listPermissions', {
    policy: { access: 'member' },
    args: {},
    returns: v.union(v.array(v.object({ name: v.string(), label: v.string() })), v.null()),
    handler: async () => [...permissions.list],
  })
  return { api: { listPermissions } }
}
