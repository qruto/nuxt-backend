import type { Policy } from './types'

/** What an app gets from `referrals:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const referralsOptInPolicies: Record<string, Policy> = {
  // referrals.ts: a person's own code, claims and sharing, in person; the
  // preview of a code is anyone's; the Referrals tab is an administrator's.
  'referrals:getReferralCode': { access: 'authed', impersonation: 'refused' },
  'referrals:getReferrals': { access: 'authed' },
  'referrals:claimReferral': { access: 'authed', impersonation: 'refused' },
  'referrals:previewReferral': {
    access: 'public',
    byDesign: 'A referral link\'s landing page names who invited the visitor, by first name only, and the program\'s terms before sign-up; a code is 40 random bits.',
  },
  'referrals:setReferralSharing': { access: 'authed', impersonation: 'refused' },
  // The Referrals tab reads with the Billing tab's rule (`getBillingConsole`): an administrator's visit may read it.
  'referrals:getReferralConsole': { access: 'admin' },
  'referrals:resolveReferral': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
