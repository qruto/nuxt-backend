import type { Policy } from './types'

/** What an app gets from `waitlist:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const waitlistOptInPolicies: Record<string, Policy> = {
  // waitlist.ts: the form and the status link are anyone's; the Queue tab is
  // an administrator's, and its writes in person.
  'waitlist:getWaitlistQuestions': {
    access: 'public',
    byDesign: 'The questions the waitlist form asks, the same for everyone.',
  },
  'waitlist:joinWaitlist': {
    access: 'public',
    byDesign: 'Joining is for people without an account: the bot check and the per-address and deployment-wide limits gate it, and an entry counts only once its emailed code is checked.',
  },
  'waitlist:waitlistStatus': {
    access: 'public',
    byDesign: 'The status link is the authorization: a token signed under the auth secret, naming one entry. The answer is its place in line, never an address.',
  },
  'waitlist:leaveWaitlist': {
    access: 'public',
    byDesign: 'The same signed status link takes its entry out of line, without a sign-in.',
  },
  'waitlist:getWaitlistConsole': { access: 'admin', impersonation: 'refused' },
  'waitlist:getWaitlistCaps': { access: 'admin', impersonation: 'refused' },
  'waitlist:admitWaitlist': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'waitlist:declineWaitlist': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'waitlist:noteWaitlist': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  'waitlist:planWaitlistWave': { access: 'admin', impersonation: 'refused', recentSignIn: true },
}
