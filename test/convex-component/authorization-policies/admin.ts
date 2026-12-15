import type { Policy } from './types'

/** What the scaffold's `admin.ts` exports (index.ts, `POLICIES`). */
export const adminPolicies: Record<string, Policy> = {
  // admin.ts: the admin console's reads, for an administrator whose role is
  // read fresh. A read refuses anyone else (`forbidden`), an administrator acting
  // as someone included (an administrator's account is never visited, so
  // that session can only be one opened before a promotion).
  'backend:listAdminUsers': { access: 'admin', impersonation: 'refused' },
  'backend:getAdminUser': { access: 'admin', impersonation: 'refused' },
  'backend:listAdminWorkspaces': { access: 'admin', impersonation: 'refused' },
  'backend:getAdminWorkspace': { access: 'admin', impersonation: 'refused' },
  // The growth funnel: counts of the whole app, for an administrator in person.
  'backend:getAdminFunnel': { access: 'admin', impersonation: 'refused' },
}

/** What an app gets from `admin:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const adminOptInPolicies: Record<string, Policy> = {
  // admin.ts with `reports`: the one-click report is a signed-in person's
  // own; the notice form and an appeal are anyone's; the Reports tab and its
  // decisions are an administrator's, in person.
  'backend:reportContent': { access: 'authed', impersonation: 'refused' },
  'backend:sendNotice': {
    access: 'public',
    byDesign: 'The notice form (DSA Art. 16) takes notices from anyone, signed in or not: it passes the bot check and the per-mailbox and deployment-wide limits, and files a notice an administrator decides.',
  },
  'backend:getAppeal': {
    access: 'public',
    byDesign: 'The appeal link is the authorization: a 256-bit token, stored as a hash, emailed to the author of what was hidden. The answer is the decision\'s title, reason and dates.',
  },
  'backend:appealDecision': {
    access: 'public',
    byDesign: 'The same link\'s token appeals its decision once, within six months, without a sign-in: the author may have lost the account.',
  },
  'backend:getAdminReports': { access: 'admin', impersonation: 'refused' },
  'backend:decideReport': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:flagCrime': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'backend:decideAppeal': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
