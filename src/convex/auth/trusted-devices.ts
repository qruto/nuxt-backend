import { type AuthHookAdapter, hookAdapter } from './runtime.js'

// A browser the person trusted skips the authenticator app's code for thirty
// days, on a record of its own that no session holds: signing the browser
// out leaves it. So whatever signs a device out from elsewhere, and whatever
// changes how the account is protected, ends the trust of every browser: the
// record names the account, never the browser, and the next sign-in with a
// code asks for the app's code again.

/** The routes a person ends their other devices' access through, or changes the second step with. */
const OWN_ROUTES: ReadonlySet<string> = new Set([
  '/two-factor/enable',
  '/two-factor/disable',
  '/passkey-only/set',
  '/revoke-session',
  '/revoke-other-sessions',
])

/** The route an administrator ends one of an account's sessions through. */
const ADMIN_ROUTE = '/admin/revoke-user-session'

/** What the two-factor plugin starts a trusted browser's record with; its value is the account's id. */
const TRUST_PREFIX = 'trust-device-'

/** End the trust of every browser of an account. */
export async function forgetTrustedDevices(adapter: Pick<AuthHookAdapter, 'deleteMany'> | undefined, userId: string): Promise<void> {
  await adapter?.deleteMany({ model: 'verification', where: [{ field: 'value', value: userId }, { field: 'identifier', operator: 'starts_with', value: TRUST_PREFIX }] })
}

/** What the after-hook reads of the route it ran for. */
interface AfterRoute {
  path?: string
  context: { adapter?: unknown, returned?: unknown, session?: { user?: { id?: string } } | null }
}

/** End the trust of the caller's browsers once one of {@link OWN_ROUTES} went through. */
export async function endTrustAfterRoute({ path = '', context }: AfterRoute): Promise<void> {
  const userId = context.session?.user?.id
  if (!OWN_ROUTES.has(path) || !userId || context.returned === undefined || context.returned instanceof Error) return
  await forgetTrustedDevices(context.adapter as AuthHookAdapter, userId)
}

/** End the trust of an account's browsers when an administrator ends one of its sessions. Ending all of them does by itself (`holdSessionEnds`). */
export async function endTrustWithSession(session: { userId: string, impersonatedBy?: string | null }, hookCtx: unknown): Promise<void> {
  if ((hookCtx as { path?: string } | null)?.path !== ADMIN_ROUTE || session.impersonatedBy) return
  await forgetTrustedDevices(hookAdapter(hookCtx), session.userId)
}
