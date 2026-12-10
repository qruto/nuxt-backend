import type { Policy } from './types'

/** What the scaffold's `auth.ts` exports (index.ts, `POLICIES`). */
export const authPolicies: Record<string, Policy> = {
  // auth.ts
  'backend:getAuthUser': { access: 'authed' },
  'backend:authConfig': {
    access: 'public',
    byDesign: 'Page paths for `nuxt-backend doctor`, the same ones the site serves.',
  },
  'backend:updateProfile': { access: 'authed' },
  'backend:listSessions': { access: 'authed' },
  'backend:revokeSession': { access: 'authed', owned: true, impersonation: 'refused' },
  'backend:listSignInAlerts': { access: 'authed' },
}
