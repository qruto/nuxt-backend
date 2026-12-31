import type { Policy } from './types'

/** What an app gets from `agents:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const agentsOptInPolicies: Record<string, Policy> = {
  // agents/index.ts: a person connects an AI assistant to their own account,
  // in person, and allowing it takes a recent sign-in. A request is answered
  // by whoever opened it: anyone else's reads as one that ran out, and
  // declining or disconnecting someone else's does nothing (agents.test.ts).
  'backend:reviewConnection': { access: 'authed', impersonation: 'refused' },
  'backend:approveConnection': { access: 'authed', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:declineConnection': { access: 'authed', impersonation: 'refused' },
  'backend:listConnectedApps': { access: 'authed' },
  'backend:disconnectApp': { access: 'authed', impersonation: 'refused' },
}
