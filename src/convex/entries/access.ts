/**
 * Launch phases, the waitlist, invitations, feature flags and maintenance: the names of `nuxt-backend/access`. They are wired by `defineBackend({ access, flags })` (`nuxt-backend/server`).
 *
 * @module
 */
export type { AdminAccess, AccessPhase, AccessPhaseState, AccessTicket, InviteStatus, MemberTicket, MemberTicketsOptions, WaitlistCaps, AdminWaitlist, WaitlistEntry, WaitlistOptions, WaitlistPlace, WaitlistStatus } from '../access/index.js'
export type { AdminFlag, BackendFlag, FlagDefinition, FlagOverride, FlagSubject, FlagValues, PausableService } from '../flags/index.js'
export type { AccessOptions } from '../core/options.js'
