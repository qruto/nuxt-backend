import { RECOVERY_SESSION_SECONDS } from './passkey-only.js'

// Two kinds of session end at a fixed time, counted from when they opened:
// an administrator's visit to an account, and a recovery's, which saves a
// passkey. Better Auth writes that end when it opens one, but renews any
// session it reads: only a cookie the client sends back keeps it from
// moving the end to a week from now. So the end is held here, where every
// route reads and renews its session, and no request can move it.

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
 */
export function holdSessionEnds(context: { internalAdapter?: unknown } | undefined, visitSeconds: number): void {
  const store = context?.internalAdapter as SessionStore | undefined
  if (!store?.findSession || held.has(store)) return
  held.add(store)
  const ends = new Map<string, number>()
  const { findSession, updateSession } = store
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
}
