/**
 * Launch phases, the waitlist, invitations and maintenance: the names of `nuxt-backend/access`. The domain is wired by `defineBackend({ access })` (`nuxt-backend/server`).
 *
 * @module
 */
export { ACCESS_PHASES } from '../access/index.js'
export type { AdminAccess, AccessPhase, AccessPhaseState, AccessTicket, InviteStatus, MemberTicket, MemberTicketsOptions, WaitlistCaps, AdminWaitlist, WaitlistEntry, WaitlistOptions, WaitlistPlace, WaitlistStatus, WaitlistStatusView } from '../access/index.js'
export { MAX_MAINTENANCE_MESSAGE } from '../flags/index.js'
export type { PausableService } from '../flags/index.js'
export type { AccessOptions } from '../core/options.js'
