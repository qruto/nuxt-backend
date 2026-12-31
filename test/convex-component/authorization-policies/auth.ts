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
  'backend:getWorkspaces': { access: 'authed' },
  // A workspace's invite link and its transfer: its owners' and admins', of the workspace they are active in.
  'backend:getInviteLink': { access: 'manage', impersonation: 'refused' },
  'backend:createInviteLink': { access: 'manage', impersonation: 'refused', recentSignIn: true },
  'backend:revokeInviteLink': { access: 'manage' },
  'backend:previewInviteLink': {
    access: 'public',
    byDesign: 'Whoever holds a link sees where it leads before signing in: the workspace\'s name and logo, never who made the link.',
  },
  'backend:joinWorkspace': { access: 'authed', impersonation: 'refused' },
  'backend:transferWorkspace': { access: 'manage', impersonation: 'refused', recentSignIn: true },
}
