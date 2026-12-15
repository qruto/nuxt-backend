import type { Policy } from './types'

/** What the scaffold's `ai.ts` exports (index.ts, `POLICIES`). */
export const aiPolicies: Record<string, Policy> = {
  // ai.ts: a metered action spends the workspace's credits. What AI cost per
  // person is for an administrator whose role is read fresh; anyone else,
  // an administrator acting as someone included, is refused (`forbidden`).
  'ai:transform': { access: 'member', impersonation: 'refused' },
  'backend:getAdminCosts': { access: 'admin', impersonation: 'refused' },
  'backend:listAdminModerationFlags': { access: 'admin', impersonation: 'refused' },
}

/** What an app gets from `ai:` beyond the scaffold (index.ts, `OPT_IN_POLICIES`). */
export const aiOptInPolicies: Record<string, Policy> = {
  // ai.ts with providers: a decision's statement of reasons (DSA Art. 17),
  // for the person it was about or an administrator; `null` to anyone else.
  'backend:getModerationStatement': { access: 'authed', owned: true },
}
