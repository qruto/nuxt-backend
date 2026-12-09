import type { Policy } from './types'

/** What the scaffold's `account.ts` exports (index.ts, `POLICIES`). */
export const accountPolicies: Record<string, Policy> = {
  // account.ts: the account's export, its own and in person: an
  // administrator acting as it is refused. The read of the newest export
  // answers anyone else `null`.
  'account:exportAccountData': { access: 'authed', impersonation: 'refused' },
  'account:getAccountExport': { access: 'authed', impersonation: 'refused' },
  // The deletion waiting out its grace period, the same way; and the keep:
  // with the token of the emailed link anyone keeps the account (256 random
  // bits, stored as a hash), without one only the signed-in account itself.
  'account:getAccountDeletion': { access: 'authed', impersonation: 'refused' },
  'account:cancelAccountDeletion': {
    access: 'public',
    byDesign: 'The "keep my account" link works without a sign-in: its token is 256 random bits stored as a hash, and the call without one is the signed-in account\'s own, refused to an administrator acting as it.',
  },

  // The consent ledger: a person's own agreements and choices, in person (an
  // administrator acting as the account can't agree for it). The read answers
  // anyone else `null`; the terms are the app's declaration, nothing of a person.
  'account:getConsents': { access: 'authed', impersonation: 'refused' },
  'account:grantConsent': { access: 'authed', impersonation: 'refused' },
  'account:withdrawConsent': { access: 'authed', impersonation: 'refused' },
  'account:chooseStorage': { access: 'authed', impersonation: 'refused' },
  // The first run at /welcome: the state is the account's own and a visit reads it; finishing it is in person.
  'account:getOnboarding': { access: 'authed' },
  'account:completeOnboarding': { access: 'authed', impersonation: 'refused' },
  'account:getConsentTerms': {
    access: 'public',
    byDesign: 'The required consents the app declares and its minimum age: what a signed-out sign-in form names in its agreement line, nothing about a person.',
  },
}
