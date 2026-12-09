import type { Policy } from './types'

/** What the scaffold's `audit.ts` exports (index.ts, `POLICIES`). */
export const auditPolicies: Record<string, Policy> = {
  // audit.ts: the activity trail, each read for its own reader: the
  // account's own, the active workspace's for its owners and admins, every
  // event for an administrator. A read answers anyone else `null`.
  'audit:listActivity': { access: 'authed' },
  'audit:listWorkspaceActivity': { access: 'manage' },
  'audit:listAllActivity': { access: 'admin' },
  // The activation checklist: the caller's own progress, which an
  // administrator's visit reads too (read-only); dismissing it is in person.
  'audit:getActivation': { access: 'authed' },
  'audit:dismissActivation': { access: 'authed', impersonation: 'refused' },
  // How the person found the app: their own question and answer; a visit reads it and answers nothing.
  'audit:getSource': { access: 'authed' },
  'audit:recordSource': { access: 'authed', impersonation: 'refused' },
}
