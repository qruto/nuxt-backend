import type { GenericDataModel } from 'convex/server'
import { type AuthLibrarySecretConfig, contextSecrets, keyedHash } from '../core/secrets.js'
import { DEFAULT_SECURITY_PATH } from '../core/constants.js'
import { ipv6Groups } from '../core/ip.js'
import { logBackend } from '../core/log.js'
import { requestOrigin } from './request-origin.js'
import type { RequestOrigin } from '../email/templates.js'
import { type AuthRuntime, asMutationCtx, hookAdapter, readEnv, type SeenDevice } from './runtime.js'

// New-device alerts. Each new session's device is compared with the
// account's known devices (the backend component's `knownDevices`): a
// keyed hash of its browser, its system and its network range, bound to the
// account, so the fingerprint itself is never kept. A device the account has
// not used before records `auth.new_device` on the activity trail, which the
// notifications capability turns into the in-app notice, and sends the
// `newDevice` email with the device, the place and the time, linking to the
// security page, unless the person turned that email off among their
// notification channels (the same gates the notifications follow). A
// recovery-code sign-in always counts as new; its email is the
// `passkeyRecovered` one the recovery sends, whatever the person chose.
// The account's first device, and an administrator's visit, record nothing.
// The hashes are made under every live auth secret, so a device known
// before an `AUTH_SECRET` rotation is still known after it (the component
// re-keys its row to the current secret).
// Checking never fails the sign-in: a failure is logged.

/** The route a recovery code signs in through. */
const RECOVERY_PATH = '/sign-in/recovery-code'

/**
 * The network range of an address: an IPv4 address's first two octets (a
 * /16), an IPv6 address's first three groups (a /48), read off its full
 * form so every spelling of one range is the same. A home connection's
 * address moves within its range; a new range reads as a new device.
 * Empty for no address, or one that is neither.
 *
 * @internal
 */
export function networkRange(address: string | null | undefined): string {
  const ip = (address ?? '').trim().replace(/^::ffff:(?=\d+\.)/i, '')
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(ip)
  if (v4) return `${v4[1]}.${v4[2]}`
  if (!ip.includes(':')) return ''
  return ipv6Groups(ip)?.slice(0, 3).join(':') ?? ''
}

/** A session row as the database hook hands it. */
interface NewSession {
  id?: string
  userId: string
  impersonatedBy?: string | null
  ipAddress?: string | null
  passkeyRecovery?: boolean | null
}

/** What the hook's context carries: the route, the auth secret. */
interface HookCarrier {
  path?: string
  context?: { secret?: string, secretConfig?: AuthLibrarySecretConfig }
}

type MutationRunner = Parameters<NonNullable<AuthRuntime['devices']>>[0]

/** The device a session opened from, as the known devices record it: keyed hashes, and the names the Alerts section shows. */
async function seenDevice(secrets: readonly string[], session: NewSession, origin: RequestOrigin, recovery: boolean): Promise<SeenDevice> {
  const { browser, os } = origin.device ?? {}
  const kind = `${browser ?? ''}|${os ?? ''}`
  const hashes = async (secret: string) => ({
    fingerprint: await keyedHash(secret, `device:${session.userId}:${kind}|${networkRange(session.ipAddress)}`),
    device: await keyedHash(secret, `device-kind:${session.userId}:${kind}`),
  })
  const [current, ...older] = await Promise.all(secrets.map(hashes))
  return {
    userId: session.userId,
    ...current!,
    ...(older.length > 0 ? { previous: older } : {}),
    ...(browser ? { browser } : {}),
    ...(os ? { os } : {}),
    ...(recovery ? { recovery } : {}),
    ...(session.id ? { sessionId: session.id } : {}),
  }
}

/** Record `auth.new_device` on the trail, which the notifications capability turns into the in-app notice. Never fails the sign-in. */
async function recordAlert<DM extends GenericDataModel>(runtime: AuthRuntime<DM>, ctx: MutationRunner, device: SeenDevice): Promise<void> {
  if (!runtime.audit) return
  try {
    await runtime.audit.recordBackendEvent(ctx as never, {
      type: 'auth.new_device',
      actor: { userId: device.userId },
      ...(device.sessionId ? { targetId: device.sessionId } : {}),
      data: { ...(device.browser ? { browser: device.browser } : {}), ...(device.os ? { os: device.os } : {}), ...(device.recovery ? { recovery: true } : {}) },
    })
  }
  catch (error) {
    logBackend('warn', 'audit.record_failed', 'An auth.new_device event was not recorded; the sign-in went through.', error)
  }
}

/**
 * Compare a new session's device with the account's known devices, and
 * alert the person when it is news. An administrator's visit records
 * nothing.
 *
 * @internal
 */
export async function checkNewDevice<DM extends GenericDataModel>(runtime: AuthRuntime<DM> | undefined, session: NewSession, hookCtx: unknown): Promise<void> {
  const ctx = asMutationCtx(runtime?.ctx)
  const carrier = (hookCtx ?? {}) as HookCarrier
  const secret = carrier.context?.secret
  if (!runtime?.devices || !ctx || !secret || session.impersonatedBy) return
  const recovery = carrier.path === RECOVERY_PATH || session.passkeyRecovery === true
  const origin = requestOrigin(hookCtx)
  const device = await seenDevice(contextSecrets({ ...carrier.context, secret }), session, origin, recovery)
  let seen: { alert: boolean, email: boolean }
  try {
    seen = await runtime.devices(ctx, device)
  }
  catch (error) {
    logBackend('warn', 'auth.new_device_unrecorded', 'A sign-in\'s device could not be checked against the account\'s known devices; the sign-in went through.', error)
    return
  }
  if (!seen.alert) return
  await recordAlert(runtime, ctx, device)
  if (seen.email && await emailChosen(runtime, ctx, session.userId)) await sendAlert(runtime, ctx, session, hookCtx, origin)
}

/**
 * Whether the person lets `auth.new_device` reach them by email: the same
 * channel choice their notifications follow. A failed read sends, since
 * an alert lost is worse than one unwanted. A recovery's email, the
 * `passkeyRecovered` one, asks nothing: it always goes.
 */
async function emailChosen<DM extends GenericDataModel>(runtime: AuthRuntime<DM>, ctx: MutationRunner, userId: string): Promise<boolean> {
  if (!runtime.channelOpen) return true
  try {
    return await runtime.channelOpen(ctx, userId, 'auth.new_device', 'email')
  }
  catch (error) {
    logBackend('warn', 'auth.new_device_choice_unread', 'Whether the person turned the new-device email off could not be read; the email goes out.', error)
    return true
  }
}

/** The `newDevice` email, in the account's language, linking to the security page. Best effort. */
async function sendAlert<DM extends GenericDataModel>(runtime: AuthRuntime<DM>, ctx: MutationRunner, session: NewSession, hookCtx: unknown, origin: RequestOrigin): Promise<void> {
  if (!runtime.email) return
  try {
    const user = await hookAdapter(hookCtx)?.findOne({ model: 'user', where: [{ field: 'id', value: session.userId }] }) as { email?: string, locale?: string | null } | null | undefined
    if (!user?.email) return
    const site = readEnv('SITE_URL') ?? ''
    await runtime.email.sendTemplate(ctx, 'newDevice', { email: user.email, requestedFrom: origin, url: `${site}${runtime.paths?.security ?? DEFAULT_SECURITY_PATH}` }, {
      locale: user.locale,
      // Better Auth runs an after-hook again when one after it throws: one email per session.
      ...(session.id ? { idempotencyKey: `nuxt-backend:new-device:${session.id}` } : {}),
    })
  }
  catch (error) {
    logBackend('warn', 'auth.new_device_unsent', 'A new-device alert email was not sent; the alert is in the app and on the activity trail.', error)
  }
}
