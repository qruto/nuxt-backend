import { type Administrators, isAdministrator } from '../core/policy.js'
import { RECOVERY_SESSION_SECONDS } from './passkey-only.js'
import type { AuthHookAdapter } from './runtime.js'
import { forgetTrustedDevices } from './trusted-devices.js'

// Two kinds of session end at a fixed time, counted from when they opened:
// an administrator's visit to an account, and a recovery's, which saves a
// passkey. Better Auth writes that end when it opens one, but renews any
// session it reads: only a cookie the client sends back keeps it from
// moving the end to a week from now. So the end is held here, where every
// route reads and renews its session, and no request can move it.
//
// A visit also ends with its administrator: Better Auth ends the sessions of
// an account it bans, deletes or signs out everywhere, and a visit is a
// session of the visited account, so those would leave it open.

/** A session as Better Auth's own reads answer it. */
interface SessionRow {
  token: string
  createdAt: Date | string | number
  expiresAt: Date | string | number
  impersonatedBy?: string | null
  passkeyRecovery?: boolean | null
}

/** The reads and writes of a session every route goes through. */
interface SessionStore {
  findSession: (token: string) => Promise<{ session: SessionRow, user: unknown } | null>
  updateSession: (token: string, data: Record<string, unknown>) => Promise<unknown>
  deleteSession: (token: string) => Promise<unknown>
  deleteUserSessions: (userId: string) => Promise<unknown>
  updateUser: (userId: string, data: Record<string, unknown>) => Promise<unknown>
}

/** What the hold takes of a request's auth context. */
interface SessionContext {
  internalAdapter?: unknown
  adapter?: unknown
}

/** The visits an administrator has open. */
interface VisitReads {
  findMany: (args: { model: string, where: Array<{ field: string, value: unknown, operator?: 'gt' }> }) => Promise<SessionRow[]>
}

/** When a session ends at the latest, in epoch milliseconds; `undefined` for a person's own, which using the app renews. */
function lastMoment(session: SessionRow, visitSeconds: number): number | undefined {
  const seconds = session.impersonatedBy ? visitSeconds : session.passkeyRecovery ? RECOVERY_SESSION_SECONDS : undefined
  return seconds === undefined ? undefined : new Date(session.createdAt).getTime() + seconds * 1000
}

const held = new WeakSet<object>()

/**
 * Hold every visit and every recovery session to its end, on the store one
 * auth instance reads and renews its sessions through: a session read past
 * its end has expired, whatever its row says, and a renewal moves none.
 * Saving the passkey makes a recovery session an ordinary one, and lets it
 * go ({@link releaseRecoverySession}).
 *
 * An administrator's visits end when their own sessions are all ended (a
 * ban, a deletion, a sign-out everywhere) and when they stop being one. The
 * browsers any account trusted end with all its sessions too.
 */
export function holdSessionEnds(context: SessionContext | undefined, visitSeconds: number, administrators: Administrators): void {
  const store = context?.internalAdapter as SessionStore | undefined
  if (!store?.findSession || held.has(store)) return
  held.add(store)
  const ends = new Map<string, number>()
  const { findSession, updateSession, deleteUserSessions, updateUser } = store
  store.findSession = async (token) => {
    const found = await findSession(token)
    const end = found ? lastMoment(found.session, visitSeconds) : undefined
    if (!found || end === undefined) return found
    ends.set(token, end)
    return { ...found, session: { ...found.session, expiresAt: new Date(Math.min(new Date(found.session.expiresAt).getTime(), end)) } }
  }
  store.updateSession = async (token, data) => {
    const end = data.passkeyRecovery === false ? undefined : ends.get(token)
    return updateSession(token, end === undefined || !data.expiresAt ? data : { ...data, expiresAt: new Date(Math.min(new Date(data.expiresAt as Date).getTime(), end)) })
  }
  const endVisitsOf = async (administratorId: string) => {
    const visits = await (context?.adapter as VisitReads).findMany({ model: 'session', where: [{ field: 'impersonatedBy', value: administratorId }, { field: 'expiresAt', value: new Date(), operator: 'gt' }] })
    for (const visit of visits) await store.deleteSession(visit.token)
  }
  store.deleteUserSessions = async (userId) => {
    const ended = await deleteUserSessions(userId)
    await endVisitsOf(userId)
    await forgetTrustedDevices(context?.adapter as AuthHookAdapter | undefined, userId)
    return ended
  }
  store.updateUser = async (userId, data) => {
    const user = await updateUser(userId, data)
    if (data.role !== undefined && !isAdministrator({ id: userId, role: data.role }, administrators)) await endVisitsOf(userId)
    return user
  }
}
