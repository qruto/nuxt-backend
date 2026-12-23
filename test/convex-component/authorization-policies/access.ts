import type { Policy } from './types'

/** What an app gets from `access:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const accessOptInPolicies: Record<string, Policy> = {
  // access.ts: the phase every sign-in page reads, an invitation code's
  // check, and the Access tab, an administrator's in person.
  'backend:getAccessPhase': {
    access: 'public',
    byDesign: 'Which phase the app is in, which every sign-in page shows before anyone signs in.',
  },
  'backend:checkInvite': {
    access: 'public',
    byDesign: 'Whether a code is a live invitation, asked before sign-up: the per-caller and deployment-wide limits keep guessing slow, and the answer names no address.',
  },
  'backend:getAdminAccess': { access: 'admin', impersonation: 'refused' },
  'backend:setAccessPhase': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:createInvite': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:revokeInvite': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  // A member's own ticket (`access.memberTickets`), read and minted in person.
  'backend:getMemberTicket': { access: 'authed', impersonation: 'refused' },
  'backend:issueMemberTicket': { access: 'authed', impersonation: 'refused' },
  'backend:admitEmails': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
