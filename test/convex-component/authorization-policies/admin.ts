import type { Policy } from './types'

/** What the scaffold's `admin.ts` exports (index.ts, `POLICIES`). */
export const adminPolicies: Record<string, Policy> = {
  // admin.ts: the admin console's reads, for an administrator whose role is
  // read fresh. A read answers anyone else `null`, an administrator acting
  // as someone included (an administrator's account is never visited, so
  // that session can only be one opened before a promotion).
  'admin:listUsers': { access: 'admin', impersonation: 'refused' },
  'admin:getUser': { access: 'admin', impersonation: 'refused' },
  'admin:listWorkspaces': { access: 'admin', impersonation: 'refused' },
  'admin:getWorkspace': { access: 'admin', impersonation: 'refused' },
  // The growth funnel: counts of the whole app, for an administrator in person.
  'admin:getFunnel': { access: 'admin', impersonation: 'refused' },
}

/** What an app gets from `admin:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const adminOptInPolicies: Record<string, Policy> = {
  // admin.ts with `reports`: the one-click report is a signed-in person's
  // own; the notice form and an appeal are anyone's; the Reports tab and its
  // decisions are an administrator's, in person.
  'admin:reportContent': { access: 'authed', impersonation: 'refused' },
  'admin:sendNotice': {
    access: 'public',
    byDesign: 'The notice form (DSA Art. 16) takes notices from anyone, signed in or not: it passes the bot check and the per-mailbox and deployment-wide limits, and files a notice an administrator decides.',
  },
  'admin:getAppeal': {
    access: 'public',
    byDesign: 'The appeal link is the authorization: a 256-bit token, stored as a hash, emailed to the author of what was hidden. The answer is the decision\'s title, reason and dates.',
  },
  'admin:appealDecision': {
    access: 'public',
    byDesign: 'The same link\'s token appeals its decision once, within six months, without a sign-in: the author may have lost the account.',
  },
  'admin:getReports': { access: 'admin', impersonation: 'refused' },
  'admin:decideReport': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'admin:flagCrime': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'admin:decideAppeal': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
