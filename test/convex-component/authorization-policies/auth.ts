import type { Policy } from './types'

/** What the scaffold's `auth.ts` exports (index.ts, `POLICIES`). */
export const authPolicies: Record<string, Policy> = {
  // auth.ts
  'auth:getAuthUser': { access: 'authed' },
  'auth:authConfig': {
    access: 'public',
    byDesign: 'Page paths for `nuxt-backend doctor`, the same ones the site serves.',
  },
  'auth:updateProfile': { access: 'authed' },
  'auth:listSessions': { access: 'authed' },
  'auth:revokeSession': { access: 'authed', owned: true, impersonation: 'refused' },
  'auth:listSignInAlerts': { access: 'authed' },
}
