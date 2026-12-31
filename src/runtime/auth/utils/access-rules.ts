// The page guard's vocabulary, with nothing to import: the module's entry
// (`nuxt-backend`) exports these types, and its declarations must resolve
// outside an app, where `#app` does not.

/**
 * Who may open a page, as `definePageMeta({ auth: { … } })` declares it.
 * A page with rules requires a sign-in, as `auth: true` does, and then every
 * rule it names: a signed-in person who fails one gets a 403, shown with
 * `<AccessDenied>`, or a 404 when the page is `hidden`. A parent page's
 * rules apply to its children too.
 *
 * The page guard is for the screen only. Every backend function the page
 * calls checks the caller again: the `user`, `member` and `admin` builders,
 * with their `permission` and `feature`.
 */
export interface PageAccessRules {
  /**
   * The app's administrators alone, by the server's own rule: the backend's
   * `adminRoles` and `adminUserIds` (`useAuth().isAdmin`). For everything
   * an administrator opens, your tabs of the admin console included: a
   * `role: 'admin'` there leaves out the administrators the app names by
   * another role or by id. An administrator visiting an account is not one.
   */
  admin?: true
  /** An app-wide role of your own, or several: any one passes (`useAuth().hasRole`). For administrators, use `admin: true`. */
  role?: string | readonly string[]
  /** `true` lets in any member of the active workspace; without one the page is refused. Read fresh on each guarded navigation. */
  workspace?: true
  /**
   * What the person's role in the active workspace must let them do
   * (`usePermissions().can`): a permission the app declares, such as
   * `'strips:write'`, or one of the package's, such as `'billing:manage'`.
   * It holds for whoever has it, by a built-in role or by one the workspace
   * made. A name nobody declared refuses everyone.
   */
  permission?: string
  /** A feature the active workspace's plan includes, by its catalog key (`useFeatures().has`). */
  feature?: string
  /**
   * Changes no check: a person the rules refuse gets a 404 instead of the
   * 403, and a signed-out visitor one too instead of the sign-in page, so
   * the page's existence stays private.
   */
  hidden?: boolean
}

/** What `definePageMeta({ auth })` takes: `true` for a sign-in alone, or the rules. */
export type PageAuth = true | PageAccessRules

/** The rules a page can name: any other key refuses the page (a misspelled `roles` must not open it). */
export const PAGE_ACCESS_RULE_KEYS = ['admin', 'role', 'workspace', 'permission', 'feature', 'hidden'] as const satisfies ReadonlyArray<keyof PageAccessRules>

/** Why the page guard refused a signed-in person: the rule they failed (`role` for `admin` too, `workspace` for a `permission` with no active workspace). */
export type AccessDeniedReason = 'role' | 'workspace' | 'permission' | 'feature' | 'banned'

/** Every reason the page guard gives, in the order it checks them. */
export const ACCESS_DENIED_REASONS: readonly AccessDeniedReason[] = ['banned', 'role', 'workspace', 'permission', 'feature']

/** What the guard's 403 carries in `error.data`. */
export interface AccessDeniedData {
  /** The rule the person failed. */
  reason: AccessDeniedReason
  /** The page they asked for, as a path of this site: where signing in as someone else returns to. */
  path: string
}
