// The authorization policy of every public function the scaffold ships
// (test/fixtures/registration/backend, one defineBackend call), keyed
// `module:export` as the client calls it: `backend:<name>` for each packaged
// function, which backend.ts deploys under its one name. `authorization-probes.test.ts`
// fails when a public function has no policy here, when a policy names a
// function the scaffold no longer exports, when a probe gets through where
// the policy says it must not — unless the gap is in the ratchet
// (`authorization-gaps.ts`), which only ever shrinks — and when a probe the
// policy lets through is refused, so a tightened function updates its policy.
//
// A policy names who the function is for (its principal) and who must be
// refused. The probes call it as:
// - `anonymous`: no token at all;
// - `otherUser`: another account, a plain member of the principal's
//   workspace without the app-wide admin role, passing the principal's ids;
// - `otherWorkspace`: an account that no longer belongs here, removed from the
//   principal's workspace (and demoted, for admin functions), with a token
//   from before that still names the workspace and role;
// - `otherManager`: the owner of a workspace of their own, a manager there,
//   passing the principal's ids: what `owned` refuses on the manager rows;
// - `impersonated`: the principal's own session, opened by an admin
//   impersonating them;
// - `stale`: the principal's own session, signed in more than ten minutes
//   ago, which a function that takes a recent sign-in refuses;
// - `input:<rule>`: the principal, choosing what `inputs` says only the server
//   may choose.
//
// The runtime rows live beside the functions (their policies, billing's
// `BILLING_ACCESS`, each auth function's own); this registry mirrors them, and
// the probes hold the two together.
//
// One file per domain of the package (and per setup an app opts into), so a
// change to one domain's functions edits its own policies; this index
// composes them, in the order the probes run them. `ai:transform` is the
// app's own metered action (`backend/ai.ts` in the probe suite): the
// sensitive-action table, which holds the package's writes, has no row for it.

import { aiPolicies, aiOptInPolicies } from './ai'
import { auditPolicies } from './audit'
import { notificationsPolicies } from './notifications'
import { accountPolicies } from './account'
import { adminPolicies, adminOptInPolicies } from './admin'
import { flagsPolicies } from './flags'
import { limitsPolicies } from './limits'
import { permissionsPolicies } from './permissions'
import { authPolicies } from './auth'
import { billingPolicies } from './billing'
import { emailPolicies, emailOptInPolicies } from './email'
import { webhooksPolicies } from './webhooks'
import { accessOptInPolicies } from './access'
import { presenceOptInPolicies } from './presence'
import { apiKeysOptInPolicies } from './api-keys'
import { outgoingOptInPolicies } from './outgoing'
import { waitlistOptInPolicies } from './waitlist'
import { filesOptInPolicies } from './files'
import { referralsOptInPolicies } from './referrals'
import { agentsOptInPolicies } from './agents'
import type { Access, InputRule, Policy } from './types'

export type { InputRule, Policy }

/** Every public function of the scaffold, and its policy. */
export const POLICIES: Record<string, Policy> = {
  ...aiPolicies,
  ...auditPolicies,
  ...notificationsPolicies,
  ...accountPolicies,
  ...adminPolicies,
  ...flagsPolicies,
  ...limitsPolicies,
  ...permissionsPolicies,
  ...authPolicies,
  ...billingPolicies,
  ...emailPolicies,
  ...webhooksPolicies,
}

/**
 * Every public function beyond what the scaffold exported before
 * defineBackend: content reports (`admin.reports`), launch phases,
 * invitations and member tickets (`access`), the waitlist, files and share links, who is in a
 * room (`presence`), API keys (`apiKeys`), outgoing webhooks (`webhooks`), referrals (`referrals`), people's AI assistants (`agents`), and the contact form (`email.contact`) and support inbox.
 * The probes call them the same way, on the same app with each option on
 * (`authorization-probes.test.ts`), its principal's world seeded with what
 * they act on.
 */
export const OPT_IN_POLICIES: Record<string, Policy> = {
  ...aiOptInPolicies,
  ...adminOptInPolicies,
  ...accessOptInPolicies,
  ...waitlistOptInPolicies,
  ...filesOptInPolicies,
  ...presenceOptInPolicies,
  ...apiKeysOptInPolicies,
  ...outgoingOptInPolicies,
  ...referralsOptInPolicies,
  ...agentsOptInPolicies,
  ...emailOptInPolicies,
}

/** How each probe is named: a caller kind, or the principal sending an input only the server may choose. */
export type Probe = 'anonymous' | 'otherUser' | 'otherWorkspace' | 'otherManager' | 'impersonated' | 'stale' | `input:${InputRule}`

/** The caller kinds, in the order the probes run. */
export const CALLERS = ['anonymous', 'otherUser', 'otherWorkspace', 'otherManager', 'impersonated', 'stale'] as const

const RANK: Record<Access, number> = { public: 0, authed: 1, member: 2, manage: 3, admin: 4 }

/**
 * The rule of `policy` that refuses `probe`, or `null` when the probe may
 * get through. What a gap in the ratchet names as its policy.
 */
export function refusingRule(policy: Policy, probe: Probe): string | null {
  if (probe.startsWith('input:')) return policy.inputs?.includes(probe.slice(6) as InputRule) ? probe.slice(6) : null
  switch (probe) {
    case 'anonymous':
      return policy.access === 'public' ? null : policy.access
    case 'otherUser':
      // A plain member: in for `member`, out for `manage` and `admin`.
      if (RANK[policy.access] >= RANK.manage) return policy.access
      return policy.owned ? 'owned' : null
    case 'otherWorkspace':
      // Not a member any more: out for `member` and up.
      if (RANK[policy.access] >= RANK.member) return policy.access
      return policy.owned ? 'owned' : null
    case 'otherManager':
      // A manager, of their own workspace: only an admin function or the
      // principal's ids are out of reach.
      if (policy.access === 'admin') return 'admin'
      return policy.owned === true ? 'owned' : null
    case 'impersonated':
      return policy.impersonation === 'refused' ? 'impersonation' : null
    case 'stale':
      return policy.recentSignIn ? 'recent' : null
  }
  return null
}
