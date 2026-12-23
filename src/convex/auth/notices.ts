import type { GenericDataModel } from 'convex/server'
import type { AuthHookCtx } from './request-session.js'
import { type AuthRuntime, asMutationCtx, readEnv } from './runtime.js'
import { logBackend } from '../core/log.js'
import { DEFAULT_PRIVACY_PATH } from '../core/constants.js'

// What the package tells a person after a route went through: the old
// address hears of an email change, and a banned person of the ban.

/** The route that moves an account to its new address. */
const CHANGE_EMAIL_PATH = '/email-otp/change-email'

/**
 * Tell the old address that an email change went through, so whoever holds
 * it hears of a change someone else made. It runs once the route has
 * answered, as a best effort: a notice that fails is logged and the change
 * stands. Keyed by account and new address, so a retried request sends one.
 */
export async function notifyEmailChanged<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== CHANGE_EMAIL_PATH) return
  const context = ctx.context as { returned?: unknown, session?: { user?: { id?: string, email?: string, locale?: string | null } } | null }
  // The route refused: nothing moved.
  if (context.returned === undefined || context.returned instanceof Error) return
  // The session the route ran with still holds the old address.
  const user = context.session?.user
  const body = ctx.body as { newEmail?: unknown } | undefined
  const newEmail = typeof body?.newEmail === 'string' ? body.newEmail.trim().toLowerCase() : ''
  const mutationCtx = asMutationCtx(runtime?.ctx)
  if (!runtime?.email || !mutationCtx || !user?.id || !user.email || !newEmail || user.email.toLowerCase() === newEmail) return
  try {
    // In the account's language: the old address no longer finds the account.
    await runtime.email.sendTemplate(mutationCtx, 'emailChanged', { email: user.email, newEmail }, {
      locale: user.locale,
      idempotencyKey: `nuxt-backend:email-changed:${user.id}:${newEmail}`,
    })
  }
  catch (error) {
    logBackend('warn', 'auth.email_change_notice_unsent', 'The old address was not told of an email change; the change went through.', error)
  }
}

/** The route an administrator bans an account through. */
const BAN_PATH = '/admin/ban-user'

/**
 * Tell a person that their account was banned, until when and why, and how
 * to contest it (DSA Art. 17), once the route answered. The reason is the
 * administrator's `banReason`, unless the request says `withholdReason`:
 * the email then says that it is withheld. Best effort: a notice that fails
 * is logged and the ban stands.
 */
export async function notifyBanned<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, ctx: AuthHookCtx): Promise<void> {
  if (ctx.path !== BAN_PATH) return
  const { returned } = ctx.context as { returned?: unknown }
  const user = returned instanceof Error ? undefined : (returned as { user?: { id: string, email?: string, locale?: string | null, banExpires?: Date | string | number | null, updatedAt?: Date | string | number } } | undefined)?.user
  const mutationCtx = asMutationCtx(runtime?.ctx)
  if (!runtime?.email || !mutationCtx || !user?.email) return
  const body = ctx.body as { banReason?: unknown, withholdReason?: unknown } | undefined
  const reason = typeof body?.banReason === 'string' && body.withholdReason !== true ? body.banReason.trim() : ''
  try {
    await runtime.email.sendTemplate(mutationCtx, 'accountBanned', {
      email: user.email,
      ...(reason ? { reason } : {}),
      ...(user.banExpires ? { until: new Date(user.banExpires).getTime() } : {}),
      contactUrl: `${readEnv('SITE_URL') ?? ''}${runtime.paths?.privacy ?? DEFAULT_PRIVACY_PATH}`,
    }, {
      locale: user.locale,
      // Better Auth runs an after-hook again when one after it throws: one email per ban.
      ...(user.updatedAt ? { idempotencyKey: `nuxt-backend:account-banned:${user.id}:${new Date(user.updatedAt).getTime()}` } : {}),
    })
  }
  catch (error) {
    logBackend('warn', 'auth.ban_unsent', 'A banned person was not told of the ban by email; the ban went through.', error)
  }
}
