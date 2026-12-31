// The roles of a workspace, and what the package itself lets each of them do.
// Three are built in and rank: a member, an admin, the owner. A workspace
// makes its own beside them, each a list of permissions
// (components/backend/roles.ts). Nothing here imports anything: the component,
// the app's functions and the browser read the same table.

/** The roles every workspace has, the one that may do least first. Each may do what the one before it may. */
export const BUILT_IN_ROLES = ['member', 'admin', 'owner'] as const

/** A role every workspace has. */
export type BuiltInRole = typeof BUILT_IN_ROLES[number]

/**
 * What running a workspace takes, each with the lowest built-in role that
 * may: the names the package's own functions ask for, and an app's may too.
 * Handing the workspace over is its owner's alone, in no role a workspace
 * makes.
 */
export const OWN_PERMISSIONS = {
  /** Buy, change or cancel the plan, open the portal, read orders and invoices. */
  'billing:manage': 'admin',
  /** Invite people, make and close the invite link, change roles, take members out. */
  'members:manage': 'admin',
  /** Make, change and delete the workspace's own roles. */
  'roles:manage': 'admin',
  /** Make, change, replace and turn off the workspace's API keys. */
  'api-keys:manage': 'admin',
  /** Say which other systems hear what happens in the workspace, and read what was sent to them. */
  'webhooks:manage': 'admin',
  /** Change the workspace's name, address and logo. */
  'workspace:manage': 'admin',
  /** Read what happened in the workspace, and who did it. */
  'workspace:activity': 'admin',
  /** Hand the workspace over. */
  'workspace:transfer': 'owner',
} as const satisfies Record<string, BuiltInRole>

/** A permission of the package's own. */
export type OwnPermission = keyof typeof OWN_PERMISSIONS

/** Each permission a function may ask for, with the lowest built-in role that holds it. */
export type PermissionRanks = ReadonlyMap<string, BuiltInRole>

/** The package's own permissions, for its functions, which ask for no name of the app's. */
export const OWN_RANKS: PermissionRanks = new Map(Object.entries(OWN_PERMISSIONS))

/** What a person reads beside each of the package's own that a role may hold: label keys. */
const OWN_LABELS: Record<Exclude<OwnPermission, 'workspace:transfer'>, string> = {
  'billing:manage': 'settings.roles.can.billing',
  'members:manage': 'settings.roles.can.members',
  'roles:manage': 'settings.roles.can.roles',
  'api-keys:manage': 'settings.roles.can.apiKeys',
  'webhooks:manage': 'settings.roles.can.webhooks',
  'workspace:manage': 'settings.roles.can.workspace',
  'workspace:activity': 'settings.roles.can.activity',
}

/** One permission a role may hold: its name, what a person reads beside its checkbox (plain text or a label key), and the lowest built-in role that has it. */
export interface RolePermission {
  name: string
  label: string
  role: BuiltInRole
}

/** The package's own that a role may hold. Handing the workspace over is no role's but its owner's. */
export const OWN_GRANTABLE: readonly RolePermission[] = Object.entries(OWN_LABELS).map(([name, label]) => ({ name, label, role: OWN_PERMISSIONS[name as OwnPermission] }))

/** Whether a role is one every workspace has. */
export function isBuiltInRole(role: string): role is BuiltInRole {
  return (BUILT_IN_ROLES as readonly string[]).includes(role)
}

/** The roles a membership holds: Better Auth keeps several in one field, comma-separated. */
export function rolesOf(role: string): string[] {
  return role.split(',').map(name => name.trim()).filter(Boolean)
}

/** Whether a built-in role is `least` or ranks above it; `false` for a role a workspace made. */
export function ranksAtLeast(role: string, least: BuiltInRole): boolean {
  return isBuiltInRole(role) && BUILT_IN_ROLES.indexOf(role) >= BUILT_IN_ROLES.indexOf(least)
}

/** Everything a role lets its holder do, of what `ranks` names and in its order: by the built-in role it is, or by `made`, what a role the workspace made holds. A name the app no longer declares is held by nobody. */
export function permissionsHeld(role: string, made: ReadonlySet<string>, ranks: PermissionRanks): string[] {
  const built = rolesOf(role)
  return [...ranks].flatMap(([name, least]) => made.has(name) || built.some(entry => ranksAtLeast(entry, least)) ? [name] : [])
}

/**
 * What the organization plugin's own routes ask a role for, by the
 * permission that stands for it here: the statements its access control
 * reads from a role a workspace made.
 */
const PLUGIN_STATEMENTS: Partial<Record<OwnPermission, Record<string, readonly string[]>>> = {
  'members:manage': { invitation: ['create', 'cancel'], member: ['update', 'delete'] },
  'workspace:manage': { organization: ['update'] },
}

/** The plugin's statements for a role that holds `permissions`, as its table stores them. */
export function pluginStatements(permissions: readonly string[]): string {
  return JSON.stringify(Object.assign({}, ...permissions.map(name => PLUGIN_STATEMENTS[name as OwnPermission])))
}
