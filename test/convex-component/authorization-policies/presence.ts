import type { Policy } from './types'

/** What an app gets from `presence:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const presenceOptInPolicies: Record<string, Policy> = {
  // presence.ts: a heartbeat counts the signed-in account alone, and a room
  // lists its people to whoever is in it. Being there is the person's own,
  // so an administrator's visit does neither.
  'backend:sendHeartbeat': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:listRoomMembers': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:leaveRoom': {
    access: 'public',
    byDesign: 'The session token is the authorization: a heartbeat handed it to one tab, and it takes that tab alone out of the room, also once its sign-in ended.',
  },
}
