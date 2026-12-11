import type { Policy } from './types'

/** What the scaffold's `flags.ts` exports (index.ts, `POLICIES`). */
export const flagsPolicies: Record<string, Policy> = {
  // flags.ts: every flag's value for the caller, which a signed-out page
  // renders too; the admin console's list, refused (`forbidden`) to anyone
  // who is not an administrator now, in person; and a change, an
  // administrator's in person with a recent sign-in.
  'backend:getFlags': {
    access: 'public',
    byDesign: 'Each flag\'s value for the caller and the maintenance notice: what the page renders for them, never whom a flag targets.',
  },
  'backend:listFlags': { access: 'admin', impersonation: 'refused' },
  'backend:setFlag': { access: 'admin', impersonation: 'refused', recentSignIn: true },
  // An experiment's variant for whoever reads it: the control for a visitor,
  // signed out, with nothing recorded; a visit reads the variant and records no exposure.
  'backend:exposeExperiment': { access: 'public', byDesign: 'It answers the caller\'s own variant and records only the caller\'s own exposure: a visitor and a visit record nothing.' },
  'backend:getExperiments': { access: 'admin', impersonation: 'refused' },
}
