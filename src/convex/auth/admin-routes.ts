import type { BetterAuthOptions } from 'better-auth'
import { authRefusal } from './refusals.js'
import type { AuthHookCtx } from './request-session.js'

// What Better Auth's administrator routes answer and take, held to what an
// administrator may have: never another person's session token, and never a
// field only a plugin's own routes write.

const LIST_PATH = '/admin/list-user-sessions'
const REVOKE_PATH = '/admin/revoke-user-session'

/** What stands for a session's token in the list's answer. It signs nobody in, and names the session to the revoke route. */
const HANDLE = 'session:'

/**
 * Answer an account's sessions without their tokens. Better Auth answers
 * each `token`, and a token signs its bearer in as that person: another
 * administrator included, with no visit's limits and nothing on the
 * activity trail. The answer carries a handle in its place, which
 * `/admin/revoke-user-session` takes.
 */
export function hideSessionTokens(ctx: { path?: string, context: { returned?: unknown } }): void {
  if (ctx.path !== LIST_PATH) return
  const returned = ctx.context.returned as { sessions?: Array<{ id: string, token?: string }> } | null | undefined
  if (!Array.isArray(returned?.sessions)) return
  returned.sessions = returned.sessions.map(session => ({ ...session, token: `${HANDLE}${session.id}` }))
}

/** Read a handle of {@link hideSessionTokens} back to its session's token, for the route that ends the session. A token is left as it is. */
export async function readSessionHandle(ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== REVOKE_PATH) return
  const body = ctx.body as { sessionToken?: unknown } | undefined
  if (typeof body?.sessionToken !== 'string' || !body.sessionToken.startsWith(HANDLE)) return
  const session = await ctx.context.adapter.findOne<{ token: string }>({ model: 'session', where: [{ field: 'id', value: body.sessionToken.slice(HANDLE.length) }] })
  if (session) body.sessionToken = session.token
}

/** The plugins' fields the update route asks a permission of its own for. */
const PERMITTED_FIELDS: ReadonlySet<string> = new Set(['role', 'banned', 'banReason', 'banExpires', 'phoneNumber', 'phoneNumberVerified'])

/**
 * Refuse a write to a field a plugin keeps to its own routes
 * (`input: false`), such as `passkeyOnly`, `recoveryCodeHash` and
 * `twoFactorEnabled`. Better Auth's administrator routes write whatever
 * `data` names, and a recovery code's hash chosen by the caller opens the
 * account. An app's own `input: false` fields stay an administrator's to set.
 */
export function assertNoPluginFields(options: Pick<BetterAuthOptions, 'plugins'>, body: Record<string, unknown>): void {
  const data = body.data
  if (!data || typeof data !== 'object') return
  for (const plugin of options.plugins ?? []) {
    const fields = (plugin.schema as Record<string, { fields?: Record<string, { input?: boolean }> }> | undefined)?.user?.fields ?? {}
    const field = Object.keys(fields).find(name => fields[name]!.input === false && !PERMITTED_FIELDS.has(name) && Object.hasOwn(data, name))
    if (field) throw authRefusal('invalid_input', { field })
  }
}
