import type { Policy } from './types'

/** What the scaffold's `audit.ts` exports (index.ts, `POLICIES`). */
export const auditPolicies: Record<string, Policy> = {
  // audit.ts: the activity trail, each read for its own reader: the
  // account's own, the active workspace's for its owners and admins, every
  // event for an administrator in person. A person's read answers anyone
  // else `null`; the administrator's refuses them as `forbidden`.
  'backend:listActivity': { access: 'authed' },
  'backend:listWorkspaceActivity': { access: 'manage' },
  'backend:listAdminActivity': { access: 'admin', impersonation: 'refused' },
  // The activation checklist: the caller's own progress, which an
  // administrator's visit reads too (read-only); dismissing it is in person.
  'backend:getActivation': { access: 'authed' },
  'backend:dismissActivation': { access: 'authed', impersonation: 'refused' },
  // How the person found the app: their own question and answer; a visit reads it and answers nothing.
  'backend:getSource': { access: 'authed' },
  'backend:recordSource': { access: 'authed', impersonation: 'refused' },
}
