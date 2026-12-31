import type { Policy } from './types'

/** What an app gets from `apiKeys:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const apiKeysOptInPolicies: Record<string, Policy> = {
  // keys/index.ts: a key opens the whole workspace to a program, so its
  // owners and admins manage them, and one of another workspace is nobody's.
  // Making one, or changing what one may do, is in person with a recent
  // sign-in; turning one off never waits for it, since that is how a leak
  // is stopped.
  'backend:listApiKeys': { access: 'manage' },
  'backend:createApiKey': { access: 'manage', impersonation: 'refused', recentSignIn: true },
  'backend:replaceApiKey': { access: 'manage', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:updateApiKey': { access: 'manage', owned: true, impersonation: 'refused', recentSignIn: true },
  'backend:revokeApiKey': {
    access: 'manage',
    impersonation: 'refused',
    byDesign: 'Turning off a key of another workspace answers as turning off one that ended already does, and turns nothing off (api.test.ts).',
  },
}
