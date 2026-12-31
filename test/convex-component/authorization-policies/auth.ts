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
  // Their workspaces, what they may do in each, and who is in the active one: no arguments, nobody else's.
  'backend:getWorkspaces': { access: 'authed' },
  // The roles a workspace makes: any member reads them, whoever manages the roles writes them.
  'backend:listWorkspaceRoles': { access: 'member' },
  'backend:createWorkspaceRole': { access: 'manage', impersonation: 'refused', recentSignIn: true },
  'backend:updateWorkspaceRole': { access: 'manage', impersonation: 'refused', recentSignIn: true },
  'backend:deleteWorkspaceRole': { access: 'manage', impersonation: 'refused' },
  // A workspace's invite link and its transfer: whoever manages its members, and its owner, of the workspace they are active in.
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
