import { v } from 'convex/values'
import { ACCESS_PHASES } from './tickets.js'

// The shapes the access functions answer, shared by the component that
// reads the rows and the functions that hand them on.

/** A code's or link's state now. */
export const vInviteStatus = v.union(v.literal('valid'), v.literal('expired'), v.literal('used-up'), v.literal('revoked'), v.literal('unknown'))

/** A launch phase. */
export const vAccessPhase = v.union(...ACCESS_PHASES.map(name => v.literal(name)))

/** The phase now, and the phases the app goes through. */
export const vAccessPhaseState = v.object({ phase: vAccessPhase, phases: v.array(vAccessPhase) })

/** One invite code or access link as the Access tab lists it: never the code itself. */
export const vConsoleInvite = v.object({
  id: v.string(),
  kind: v.union(v.literal('code'), v.literal('link')),
  label: v.string(),
  maxUses: v.number(),
  uses: v.number(),
  status: vInviteStatus,
  expiresAt: v.union(v.null(), v.number()),
  createdAt: v.number(),
})

/** One member's ticket as the Access tab lists it: never its token. */
export const vConsoleMemberTicket = v.object({
  id: v.string(),
  holder: v.string(),
  /** The member's address, for the administrator to know whose it is; `null` once the account is gone. */
  email: v.union(v.null(), v.string()),
  maxUses: v.number(),
  uses: v.number(),
  status: vInviteStatus,
  expiresAt: v.number(),
  createdAt: v.number(),
})

/** One invitation by address as the Access tab lists it. */
export const vConsoleAdmission = v.object({
  id: v.string(),
  email: v.string(),
  source: v.union(v.literal('invitation'), v.literal('waitlist')),
  label: v.union(v.null(), v.string()),
  expiresAt: v.number(),
  usedAt: v.union(v.null(), v.number()),
  createdAt: v.number(),
})

/** The Access tab's rows. */
export const vAccessConsoleRows = v.object({ invites: v.array(vConsoleInvite), memberTickets: v.array(vConsoleMemberTicket), admissions: v.array(vConsoleAdmission) })

/** Everything the Access tab shows: the phase and the rows. */
export const vAccessConsole = v.object({ ...vAccessPhaseState.fields, ...vAccessConsoleRows.fields })

/** What an admission did with each address it was given. */
export const vAdmitResult = v.object({
  admitted: v.array(v.string()),
  skipped: v.array(v.object({ email: v.string(), reason: v.union(v.literal('malformed'), v.literal('reserved'), v.literal('account'), v.literal('unsubscribed')) })),
})

/** A member's ticket, as the member reads it. */
export const vMemberTicket = v.union(
  v.object({ state: v.literal('open') }),
  v.object({ state: v.literal('off') }),
  v.object({ state: v.literal('none'), uses: v.number() }),
  v.object({ state: v.literal('issued'), token: v.string(), uses: v.number(), left: v.number(), expiresAt: v.number() }),
)
