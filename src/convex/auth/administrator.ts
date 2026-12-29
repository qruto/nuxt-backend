import { type Administrators, isAdministrator, passkeyOnlyAdminRefusal } from '../core/policy.js'

// The session's own word on whether its person is an administrator, so the
// client asks the server's rule (`adminRoles`, `adminUserIds`) instead of
// comparing role names. It decides what the client shows, and nothing more:
// no function authorizes from it. The `admin` policy reads the account fresh
// on every call, so a role taken away refuses at once, whatever a session or
// a token says until it is read again.

/** Whether a session is an administrator's own: the rule every admin function checks, and never true of a visit. */
export function isAdministratorSession(user: { id: string, role?: unknown }, session: { impersonatedBy?: unknown }, administrators: Administrators): boolean {
  return !session.impersonatedBy && isAdministrator(user, administrators)
}

/**
 * Say it on `/get-session`'s answer, as `user.administrator`: over an app's
 * own user field of that name. Where administrators use a passkey and this
 * session has none, `user.administratorNeedsPasskey` says so too: every
 * admin function refuses it, and the admin page shows the way in instead.
 */
export function markAdministrator(ctx: { path?: string, context: { returned?: unknown } }, administrators: Administrators): void {
  if (ctx.path !== '/get-session') return
  const returned = ctx.context.returned as { user?: { id: string, role?: unknown, passkeyOnly?: boolean | null }, session?: { impersonatedBy?: unknown, signInMethod?: unknown } } | null | undefined
  if (!returned?.user || !returned.session) return
  const administrator = isAdministratorSession(returned.user, returned.session, administrators)
  const administratorNeedsPasskey = administrator && passkeyOnlyAdminRefusal(returned.user, returned.session.signInMethod, ctx.path) !== null
  returned.user = Object.assign({}, returned.user, { administrator, administratorNeedsPasskey })
}
