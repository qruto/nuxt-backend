import { RateLimiter } from '@convex-dev/rate-limiter'
import { type Auth, type FunctionReference, type GenericActionCtx, type GenericDataModel, makeFunctionReference, type MutationMeta, type RegisteredAction, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import {
  ACCESS_PHASES,
  type AccessGate,
  type AccessPhase,
  type AccessTicket,
  ADMISSION_TTL_MS,
  admissionEmail,
  ADMIT_BATCH_MAX,
  cleanAddresses,
  effectivePhase,
  inDomains,
  INVITE_LABEL_MAX,
  bringsOthers,
  INVITE_USES_MAX,
  inviteHash,
  type InviteKind,
  MEMBER_COHORT,
  memberTicketToken,
  type InviteStatus,
  newInviteCode,
  newLinkToken,
  rederived,
} from './tickets.js'
import { DEFAULT_ADMIN_ROLES } from '../core/constants.js'
import { ACCESS_INVITATION_FUNCTION } from '../core/function-names.js'
import { checkedWaitlistRule, statusToken, type WaitlistBoostRule, type WaitlistOptions, type WaitlistRule } from './waitlist/rules.js'
import { declineKeys, type DeclineRefs, liftDeclinesOf } from './waitlist/declines.js'
import { readEnv } from '../core/delivery.js'
import { authSecrets, liveSecrets } from '../core/secrets.js'
import { backendError } from '../core/errors.js'
import type { Audit } from '../events/index.js'
import type { ReferralsDomain } from '../billing/referrals/index.js'
import type { EmailMessage, EmailRenderContext } from '../email/templates.js'
import { logBackend } from '../core/log.js'
import { type BackendPaths, resolveBackendPaths } from '../core/paths.js'
import type { EmailPreferences } from '../email/preferences/index.js'
import { type AdapterFindOne, type Administrators, createAccessReads } from '../core/policy.js'
import { callerId, type PackagedBuilders, packagedBuilders, type PackagedRateLimiter } from '../core/packaged.js'
import { vAccessConsole, vAccessPhase, vAccessPhaseState, vAdmitResult, vInviteStatus, vMemberTicket } from './validators.js'
import { DEFAULT_LIMITS } from '../core/rate-limit.js'
import { clientAddressKey } from '../core/tokens.js'

// Launch phases, invite codes, access links and invitations by address:
// what `backend.access` holds, and what the auth domain
// asks while a new address signs up (`access`). The rows live in the
// `backend` component (`components/backend/access.ts`); the keyed hashes
// are computed here, where the auth secret is.

/** A context the phase is read in: any query, mutation or action. */
export interface AccessCtx {
  runQuery: GenericActionCtx<GenericDataModel>['runQuery']
  auth: Auth
}

/** A context that writes: a mutation or an action. */
export interface AccessWriteCtx extends AccessCtx {
  runMutation: GenericActionCtx<GenericDataModel>['runMutation']
}

/** The launch phase as `getAccessPhase` answers it. */
export interface AccessPhaseState {
  /** The phase the app is in now. */
  phase: AccessPhase
  /** The phases the app goes through, in order (`access.phases`). */
  phases: AccessPhase[]
}

/** One invite code or access link as the Access tab lists it: never the code itself. */
export interface AccessInvite {
  id: string
  kind: InviteKind
  label: string
  maxUses: number
  uses: number
  status: InviteStatus
  /** When it stops admitting, epoch ms; `null` for a code with no expiry. */
  expiresAt: number | null
  createdAt: number
}

/** One member's ticket as the Access tab lists it: never its token. */
export interface AccessMemberTicket {
  id: string
  /** The member's account id. */
  holder: string
  /** The member's address; `null` once the account is gone. */
  email: string | null
  maxUses: number
  uses: number
  status: InviteStatus
  /** When it stops admitting, epoch ms. */
  expiresAt: number
  createdAt: number
}

/** One invitation by address as the Access tab lists it. */
export interface AccessAdmission {
  id: string
  email: string
  /** `invitation` for an administrator's, `waitlist` for an admitted waitlist entry. */
  source: 'invitation' | 'waitlist'
  label: string | null
  expiresAt: number
  /** When the address signed up with it; `null` while it waits. */
  usedAt: number | null
  createdAt: number
}

/** Everything the Access tab shows. */
export interface AdminAccess extends AccessPhaseState {
  /** The newest codes and links, at most 200: the administrators' and server code's, never a member's ticket. */
  invites: AccessInvite[]
  /** The member tickets that end last, at most 200 (`access.memberTickets`); none without the program. */
  memberTickets: AccessMemberTicket[]
  /** The newest invitations by address, at most 200. */
  admissions: AccessAdmission[]
}

/** What an admission did with each address it was given. */
export interface AdmitResult {
  /** The addresses that hold an invitation now. */
  admitted: string[]
  /** The addresses it skipped, and why: `malformed`, `reserved` (a documentation or test domain), `account` (an account exists), and with `email`, `unsubscribed` (left all email). */
  skipped: Array<{ email: string, reason: 'malformed' | 'reserved' | 'account' | 'unsubscribed' }>
}

/** The public functions `backend/backend.ts` deploys. */
export interface AccessApi {
  /** The launch phase now, for `useAccessPhase`. Anyone may read it, signed in or not. */
  getAccessPhase: RegisteredQuery<'public', Record<string, never>, Promise<AccessPhaseState>>
  /**
   * How an invite code or an access link's token checks now, for
   * `useInvite`: `valid`, `expired`, `used-up`, `revoked` or `unknown`.
   * Uses nothing up. Anyone may call it, rate-limited (`inviteCheck` per
   * signed-in caller, `inviteCheckGlobal` across the deployment).
   */
  checkInvite: RegisteredMutation<'public', { code: string }, Promise<{ status: InviteStatus }>>
  /** The Access tab: the phase, the codes and links, the member tickets, the invitations by address. Refused (`forbidden`) to anyone who is not an administrator now. */
  getAdminAccess: RegisteredQuery<'public', Record<string, never>, Promise<AdminAccess>>
  /** Move the app to a phase it lists. An administrator's, in person, with a recent sign-in; recorded as `access.phase_changed`. */
  setAccessPhase: RegisteredMutation<'public', { phase: AccessPhase }, Promise<null>>
  /**
   * Make an invite code (`kind: 'code'`) or an access link (`'link'`, which
   * needs `expiresAt`), answering it once: the database keeps only a hash.
   * An administrator's, in person, with a recent sign-in.
   */
  createInvite: RegisteredMutation<'public', { kind: InviteKind, label: string, maxUses: number, expiresAt?: number }, Promise<{ id: string, code: string }>>
  /** Close a code, a link or a member's ticket at once, or delete an unused invitation by address; an id nothing has does nothing. An administrator's, in person, with a recent sign-in. */
  revokeInvite: RegisteredMutation<'public', { id: string }, Promise<null>>
  /**
   * Invite addresses (at most 500 at a time). No email unless `email` asks
   * for one: then each person gets a plain "You're invited" email with a
   * one-click unsubscribe, about a hundred an hour (needs
   * `EMAIL_API_KEY`). An administrator's, in person, with a recent sign-in.
   */
  admitEmails: RegisteredMutation<'public', { emails: string[], label?: string, email?: boolean }, Promise<AdmitResult>>
  /** Internal: sends the invitation emails "Email them" asked for, by the invitations' ids; scheduled by `admitEmails` under this name. */
  emailInvitations: RegisteredAction<'internal', { ids: string[] }, Promise<null>>
}

/**
 * A member's ticket as `getMemberTicket` answers it:
 *
 * - `open`: the app is public, and nobody needs a ticket;
 * - `off`: the program is off now (`memberTickets.enabled` said so), or
 *   for this member: one a member ticket admitted holds none, unless `chain`,
 *   and an administrator revoked theirs (until it would have ended);
 * - `none`: the member holds no ticket that works, and may ask for one of
 *   `uses` (after a retired `AUTH_SECRET`, the uses their ticket has left:
 *   asking gives it a new link);
 * - `issued`: the member's access link token, for `/invite#<token>`, how many
 *   new addresses it admits in all, how many it still admits, and when it
 *   stops. Asking again answers the same ticket until it expires, used up or not.
 */
export type MemberTicket
  = | { state: 'open' }
    | { state: 'off' }
    | { state: 'none', uses: number }
    | { state: 'issued', token: string, uses: number, left: number, expiresAt: number }

/** The member-ticket program: `memberTickets`, under the `access` key of `defineBackend`. */
export interface MemberTicketsOptions {
  /** How many new addresses one member's ticket admits. Default `3`. */
  uses?: number
  /** How long a ticket works from when the member asks for it, in milliseconds. Default 60 days, at most a year. */
  lifetime?: number
  /**
   * Whether the program runs now, for a switch of the app's own, such as a
   * flag. `false` answers `off` and issues nothing, and the links already
   * shared admit nobody (`revoked`) until it is on again. Default: while
   * the app is closed.
   *
   * @guarantee
   * - Runs: in the transaction of the query or mutation that reads or mints a member's ticket. Also in that of each code check and sign-up that brings a code or link, where nobody is signed in
   * - Delivery: once per read, per mint and per code checked; a live read runs it again whenever what it read changes
   * - Order: a read or a mint asks it after the phase and before the member's ticket. A public app answers `open` without asking. A code check or a sign-up asks it before the code's row is read
   * - When it throws: the read, the mint, the check or the sign-up fails with its error, and nothing is minted or taken
   * - Idempotency: a read: it may run many times for one member or code, and writes nothing
   */
  enabled?: (ctx: AccessCtx) => boolean | Promise<boolean>
  /**
   * Let an account a member brought in, by a ticket or a workspace
   * invitation, bring in others the same two ways (default `false`). Without
   * it, such an account reads `off`, and neither a ticket it held from before
   * nor its workspace invitations admit anyone: one member brings their
   * friends, not a chain of strangers past the waitlist.
   */
  chain?: boolean
}

/** The functions `backend/backend.ts` deploys for member tickets. */
export interface MemberTicketsApi {
  /** The signed-in member's ticket, for `useMemberTicket`: `null` for a visitor, a banned account, and an administrator acting as the member. Never mints one. */
  getMemberTicket: RegisteredQuery<'public', Record<string, never>, Promise<MemberTicket | null>>
  /** Mint the member's ticket, or answer the one they hold: the member's own, in person. */
  issueMemberTicket: RegisteredMutation<'public', Record<string, never>, Promise<MemberTicket>>
}

/** The app's launch access: `backend.access`, from the `access` key of `defineBackend`. */
export interface Access {
  /** The phases the app goes through, in order. */
  phases: readonly AccessPhase[]
  /** The phase the app is in now, read from the `backend` component. */
  phase: (ctx: Pick<AccessCtx, 'runQuery'>) => Promise<AccessPhase>
  invites: {
    /**
     * Make an invite code from server code and answer it, once: the
     * database keeps only a hash. `kind: 'link'` makes an access link's
     * token instead, for `/invite#<token>`. Recorded as `access.invite_created`.
     */
    create: (ctx: AccessWriteCtx, input: { label: string, maxUses: number, expiresAt?: number, kind?: InviteKind }) => Promise<string>
  }
  /**
   * Invite addresses from server code, with no email: each signs up while
   * the app is closed, for 30 days. Existing accounts, malformed addresses
   * and reserved domains are skipped. Recorded as `access.admitted`.
   */
  admit: (ctx: AccessWriteCtx, input: { emails: string[], label?: string }) => Promise<AdmitResult>
  /** The public functions `backend/backend.ts` deploys. */
  api: AccessApi & Partial<MemberTicketsApi>
  /**
   * What the auth domain asks while a new address signs up.
   *
   * @internal
   */
  gate: AccessGate
  /**
   * What the waitlist shares with the access it is
   * built on: its component functions, the secret statuses are signed with,
   * the audit trail, and the administrators' checks (who runs them is
   * `adminRoles` and `adminUserIds`).
   *
   * @internal
   */
  internals: {
    refs: unknown
    secret: () => string
    /** Every live auth secret, current first: what a signed status link is checked against. */
    secrets: () => string[]
    audit: Pick<Audit, 'recordBackendEvent'>
    /** The package's function builders over this access's components and administrators. */
    builders: PackagedBuilders
    /** The waitlist's rule, checked (`defineBackend({ access: { waitlist } })`): the sign-in gate and the waitlist domain read it. */
    waitlistRule: WaitlistRule
  }
}

/** How many new addresses one member ticket admits, by default. */
const MEMBER_TICKET_USES = 3
/** How long a member ticket works, by default: 60 days. */
const MEMBER_TICKET_LIFETIME_MS = 60 * 24 * 60 * 60 * 1000
/** The longest a member ticket works: a year. */
const MEMBER_TICKET_LIFETIME_MAX_MS = 365 * 24 * 60 * 60 * 1000

/** How many new addresses one account's workspace invitations admit while the app is closed, by default. */
const WORKSPACE_INVITATIONS = 10

export interface SetupAccessOptions {
  /**
   * The phases the app goes through, in order: any of `early-access`,
   * `invite-only` and `public`. A new deployment starts on the first.
   * Default: all three.
   */
  phases?: readonly AccessPhase[]
  /** Domains whose every address signs up in any phase (the part after `@`, matched exactly): your own team's. */
  domains?: readonly string[]
  /**
   * How many new addresses one account's workspace invitations, by email and
   * by link, admit while the app is closed. An account that a member brought in admits nobody by
   * its own (unless `memberTickets.chain`), so one admitted account can't
   * open the phase to a chain of others. `false`: a workspace invitation is no ticket.
   * Default `10`.
   */
  workspaceInvitations?: number | false
  /**
   * Member tickets, off by default: while the app is closed, every member can
   * hold one access link that admits `uses` new addresses for `lifetime`,
   * minted the first time they ask and read back after, to share with
   * friends (`useMemberTicket`). A sign-up through one is the
   * `member-ticket` ticket, labelled `member:<userId>`, and is checked
   * against its member then: a banned member's link, or one while the program
   * is off, admits nobody. Recorded as `access.invite_created` (label
   * `member`) on each mint. With the `referrals` key, each friend a ticket
   * admits is claimed as its member's referral when their account is made.
   *
   * @example
   * ```ts
   * import { DAY } from 'nuxt-backend/server'
   *
   * memberTickets: { uses: 3, lifetime: 60 * DAY }
   * ```
   */
  memberTickets?: MemberTicketsOptions
  /** The app's audit trail: phase changes, codes, links, invitations and used tickets are recorded on it. */
  audit: Pick<Audit, 'recordBackendEvent'>
  /**
   * The app's rate limiter, for the invite check's limits
   * (`inviteCheck`, `inviteCheckGlobal`). Default: the rate limiter
   * component mounted as `rateLimiter`, with the package's limits.
   */
  rateLimiter?: { limit: (ctx: Pick<AccessWriteCtx, 'runQuery' | 'runMutation'>, name: 'inviteCheck' | 'inviteCheckGlobal', options?: { key?: string, throws?: boolean }) => Promise<{ ok: boolean, retryAfter?: number }> }
  /** The app-wide roles that run the Access tab, read fresh. Default `['admin']`. */
  adminRoles?: readonly string[]
  /** Accounts that run the Access tab whatever their role, by id. */
  adminUserIds?: readonly string[]
  /**
   * The email instance (the email domain), for "Email them": the invitation is
   * rendered in its layout, with the brand and a one-click unsubscribe,
   * under the weekly cap and quiet hours. Without it, invitations by
   * address send no email. Re-export `emailInvitations` with it.
   */
  email?: AccessEmail
  /** The app's referral program, read as a sign-up is admitted: each friend a member's ticket admits is claimed as the member's referral. `undefined` with none. */
  referrals?: () => Pick<ReferralsDomain, 'claimFor'> | undefined
  /** `false` where `auth.workspaces.inviteLink` is: a link made before is no ticket either. */
  workspaceLinks?: boolean
  /** The paths the Nuxt module writes to `config.generated.ts`: an invitation email links to the sign-in page and the privacy policy there. */
  paths?: Partial<BackendPaths>
  /**
   * The rule the waitlist's line runs on, in early access. It lives here,
   * not on the waitlist domain, because the sign-in page records entries
   * through this access, in code that never loads `backend/backend.ts`.
   *
   * - `boost`: how sharing moves people. Each friend who joins through a
   *   person's link moves them `perFriend` up the line (ms, a day by
   *   default), for up to `cap` friends (10 by default, `null` for no
   *   limit); the friend starts `welcome` up (0 by default); `notify` emails
   *   the person when a friend joins, at most once a day. `false` turns
   *   sharing off.
   * - `place`: `{ rank: false }` keeps a person's position and the size of
   *   the list to the administrators: the status page, the sign-in page and
   *   the confirmation email show the day they joined, the credit their
   *   friends earned and the next wave instead.
   *
   * @example
   * ```ts
   * import { DAY } from 'nuxt-backend/server'
   *
   * waitlist: { boost: { perFriend: 7 * DAY, cap: null, welcome: 7 * DAY, notify: true }, place: { rank: false } }
   * ```
   */
  waitlist?: WaitlistOptions
}

/** What "Email them" needs of the email domain: the layout and words, and the sending rules. */
export interface AccessEmail {
  compose: <Message extends EmailMessage | null>(build: (context: EmailRenderContext) => Message | Promise<Message>, options?: { locale?: string | null }) => Promise<Message>
  /**
   * The sending rules the email instance holds.
   *
   * @internal
   */
  preferences: Pick<EmailPreferences, 'prepare'>
}

/** The `backend` component (and the rate limiter) as access reads them. */
export interface AccessComponents {
  backend: unknown
  rateLimiter?: unknown
}

interface AccessRefs {
  access: {
    getPhase: FunctionReference<'query', 'internal', Record<string, never>, string | null>
    setPhase: FunctionReference<'mutation', 'internal', { phase: string }, string | null>
    admission: FunctionReference<'query', 'internal', { email?: string, tokenHash?: string, workspaceInvitations?: number, members?: boolean, chain?: boolean, links?: boolean }, { phase: string | null, ticket: { kind: string, label?: string } | null, invite: { status: InviteStatus, kind?: InviteKind, member?: boolean, workspace?: boolean } | null }>
    redeem: FunctionReference<'mutation', 'internal', { email: string, unproven?: boolean, tokenHash?: string, workspaceInvitations?: number, members?: boolean, chain?: boolean, links?: boolean }, { ticket: string, label?: string } | { refused: InviteStatus }>
    recordTicket: FunctionReference<'mutation', 'internal', { email: string, ticket: string }, null>
    attachUser: FunctionReference<'mutation', 'internal', { email: string, userId: string }, { ticket: string, label?: string } | null>
    createInvite: FunctionReference<'mutation', 'internal', { kind: InviteKind, tokenHash: string, label: string, maxUses: number, expiresAt?: number, createdBy?: string, keyVersion?: number, holder?: string }, string>
    ticketOf: FunctionReference<'query', 'internal', { userId: string }, { kind: string, label?: string } | null>
    memberTicket: FunctionReference<'query', 'internal', { holder: string }, { id: string, tokenHash: string, maxUses: number, uses: number, expiresAt: number, status: InviteStatus } | null>
    revoke: FunctionReference<'mutation', 'internal', { id: string }, 'invite' | 'admission' | 'used' | null>
    rekeyInvite: FunctionReference<'mutation', 'internal', { from: string, to: string, keyVersion?: number }, boolean>
    admit: FunctionReference<'mutation', 'internal', { emails: string[], source: 'invitation' | 'waitlist', label?: string, expiresAt: number, createdBy?: string, emailed?: boolean }, { admitted: string[], ids: string[], skipped: Array<{ email: string, reason: 'account' | 'unsubscribed' }> }>
    admissionEmails: FunctionReference<'query', 'internal', { ids: string[] }, Array<{ id: string, email: string }>>
    bookInvitationEmails: FunctionReference<'mutation', 'internal', { count: number }, { start: number, gapMs: number }>
    consoleRows: FunctionReference<'query', 'internal', Record<string, never>, { invites: AccessInvite[], memberTickets: AccessMemberTicket[], admissions: AccessAdmission[] }>
  }
  waitlist: DeclineRefs['waitlist'] & {
    verify: FunctionReference<'mutation', 'internal', { email: string, join?: string, locale?: string, boost: WaitlistBoostRule, declineKeys?: string[] }, { id: string, created: boolean, status: string, source: string, referred: boolean, news: boolean, sharer?: { id: string, email: string, locale: string | null, friends: number, credit: number } }>
    place: FunctionReference<'query', 'internal', { id: string, rank?: boolean }, { position: number | null, total: number, shareCode: string } | null>
  }
  adapter: { findOne: AdapterFindOne }
  email: { send: FunctionReference<'mutation', 'internal', Record<string, unknown>, string | null> }
}

/** The auth secrets the hashes are keyed with, current first: the deployment's `AUTH_SECRET`, with a rotation's previous one while it verifies. */
function secrets(): string[] {
  const values = liveSecrets(authSecrets(readEnv('AUTH_SECRET')))
  if (values.length === 0) throw new Error('[nuxt-backend] AUTH_SECRET is not set, so an invite code cannot be hashed. Set it on the deployment.')
  return values
}

/** The version of the current `AUTH_SECRET` entry, `0` for a plain secret: what a row's hash is keyed with. */
function keyVersion(): number {
  return authSecrets(readEnv('AUTH_SECRET'))?.entries?.[0]?.version ?? 0
}

/** The auth secret new hashes and links are keyed with: the current one. */
function secret(): string {
  return secrets()[0]!
}

/**
 * What a signed-out caller's bucket is keyed by: its network address as the
 * platform saw it, hashed under the auth secret. `null` where there is none
 * (a call no client made, or a backend too old to say): the ceiling alone
 * limits such a call.
 */
async function clientKey(ctx: { meta: Pick<MutationMeta, 'getRequestMetadata'> }): Promise<string | null> {
  const request = await ctx.meta.getRequestMetadata().catch(() => null)
  return request?.ip ? clientAddressKey(secret(), request.ip) : null
}

/** A label, trimmed; refused when empty or too long. */
function checkLabel(label: string, what: string): string {
  const trimmed = label.trim()
  if (!trimmed || trimmed.length > INVITE_LABEL_MAX) throw backendError('invalid_input', { field: 'label' }, `[nuxt-backend] ${what}: a label is 1-${INVITE_LABEL_MAX} characters.`)
  return trimmed
}

/** The uses and expiry of a new code or link, checked. */
function checkLimits(input: { maxUses: number, expiresAt?: number, kind: InviteKind }, what: string): void {
  if (!Number.isInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > INVITE_USES_MAX) {
    throw backendError('invalid_input', { field: 'maxUses' }, `[nuxt-backend] ${what}: maxUses is a whole number from 1 to ${INVITE_USES_MAX}.`)
  }
  if (input.expiresAt === undefined && input.kind === 'link') throw backendError('invalid_input', { field: 'expiresAt' }, `[nuxt-backend] ${what}: an access link needs an expiry.`)
  if (input.expiresAt !== undefined && !(input.expiresAt > Date.now())) throw backendError('invalid_input', { field: 'expiresAt' }, `[nuxt-backend] ${what}: expiresAt is in the past.`)
}

/** The tickets a sign-up records as they come: an address's own, and a code's or link's. */
const TICKETS: readonly AccessTicket[] = ['invite-code', 'access-link', 'member-ticket', 'invitation', 'waitlist', 'workspace-invitation', 'gift', 'domain', 'administrator']
const asTicket = (kind: string): AccessTicket => (TICKETS.includes(kind as AccessTicket) ? kind as AccessTicket : 'invitation')

/** What a valid code or link admits a new address as. */
function codeTicket(invite: { kind?: InviteKind, member?: boolean, workspace?: boolean } | null): AccessTicket {
  if (invite?.workspace) return 'workspace-invitation'
  if (invite?.member) return 'member-ticket'
  return invite?.kind === 'link' ? 'access-link' : 'invite-code'
}

/** The label a member's ticket keeps, and the ledger with it: `member:<userId>`, its member, until they are erased. */
const memberLabel = (holder: string) => `${MEMBER_COHORT}:${holder}`

/** The member whose ticket a ledger row took, from its label; `null` for any other ticket. */
const holderOf = (row: { ticket: string, label?: string }): string | null =>
  (row.ticket === 'member-ticket' && row.label?.startsWith(memberLabel('')) ? row.label.slice(memberLabel('').length) || null : null)

/**
 * A ticket taken, as the sign-up's hooks record it (the activity trail and
 * the growth funnel): a member's ticket by its kind's cohort, `member`,
 * never the member's id. The ledger keeps `member:<userId>` for the Users
 * tab, until the member is erased.
 */
const usedTicket = (row: { ticket: string, label?: string }): { ticket: AccessTicket, label?: string } => {
  const ticket = asTicket(row.ticket)
  const label = ticket === 'member-ticket' ? MEMBER_COHORT : row.label
  return { ticket, ...(label ? { label } : {}) }
}

/** How many sign-ups each inviter's workspace invitations admit; 0 turns them off as tickets. */
function invitationShare(option: SetupAccessOptions['workspaceInvitations']): number {
  const share = option === false ? 0 : (option ?? WORKSPACE_INVITATIONS)
  if (!Number.isInteger(share) || share < 0) throw new TypeError('[nuxt-backend] defineBackend({ access }): `workspaceInvitations` is a whole number of zero or more, or false.')
  return share
}

/** The member-ticket program with its defaults, its numbers checked. */
interface MemberProgram {
  uses: number
  lifetime: number
  enabled: MemberTicketsOptions['enabled']
  chain: boolean
}

/** What `memberTickets` declares, checked where it is set. */
function memberProgram({ uses = MEMBER_TICKET_USES, lifetime = MEMBER_TICKET_LIFETIME_MS, enabled, chain = false }: MemberTicketsOptions): MemberProgram {
  if (!Number.isInteger(uses) || uses < 1 || uses > INVITE_USES_MAX) throw new TypeError(`[nuxt-backend] defineBackend({ access }): \`memberTickets.uses\` is a whole number from 1 to ${INVITE_USES_MAX}.`)
  if (!Number.isInteger(lifetime) || lifetime < 60_000 || lifetime > MEMBER_TICKET_LIFETIME_MAX_MS) throw new TypeError('[nuxt-backend] defineBackend({ access }): `memberTickets.lifetime` is a whole number of milliseconds, from a minute to a year.')
  return { uses, lifetime, enabled, chain }
}

/**
 * Launch your app in phases: early access with a waitlist, then invite
 * only, then public. Existing accounts always sign in. While the app is
 * closed, a new address needs a ticket: an invite code or an access link,
 * an invitation by address, an admitted waitlist entry, a pending
 * workspace invitation, a paid gift addressed to it, or a domain of
 * `domains`. The auth domain's sign-in hooks ask the phase and take the ticket. An administrator changes the
 * phase and hands out tickets from the admin console's Access tab.
 *
 * @example
 * ```ts [backend/backend.ts]
 * import { defineBackend } from 'nuxt-backend/server'
 * import { config } from './config.generated'
 *
 * export const backend = defineBackend({
 *   ...config,
 *   access: { phases: ['early-access', 'invite-only', 'public'], domains: ['panels.example'] },
 * })
 * ```
 */
export function setupAccess(components: AccessComponents, options: SetupAccessOptions): Access {
  const refs = components.backend as AccessRefs
  const phases = [...(options.phases ?? ACCESS_PHASES)]
  // Checked once, here: the sign-in gate and the waitlist domain both read it.
  const waitlistRule = checkedWaitlistRule(options.waitlist)
  const domains = options.domains ?? []
  const perInviter = invitationShare(options.workspaceInvitations)
  if (!phases.length || phases.some(phase => !ACCESS_PHASES.includes(phase)) || new Set(phases).size !== phases.length) {
    throw new TypeError(`[nuxt-backend] defineBackend({ access }): \`phases\` lists each of ${ACCESS_PHASES.join(', ')} at most once, at least one.`)
  }
  const audit = options.audit
  const reads = createAccessReads(refs.adapter.findOne)
  const administrators: Administrators = { roles: options.adminRoles ?? DEFAULT_ADMIN_ROLES, userIds: options.adminUserIds ?? [] }
  const limiter = options.rateLimiter ?? (components.rateLimiter
    ? new RateLimiter(components.rateLimiter as never, { inviteCheck: DEFAULT_LIMITS.inviteCheck, inviteCheckGlobal: DEFAULT_LIMITS.inviteCheckGlobal })
    : undefined)

  const phase: Access['phase'] = async ctx => effectivePhase(await ctx.runQuery(refs.access.getPhase, {}), phases)
  const fn = packagedBuilders({ components: components as never, administrators, rateLimiter: options.rateLimiter as PackagedRateLimiter | undefined })

  /** The member-ticket program: what a sign-up through a member's link is checked against. */
  const program = options.memberTickets && memberProgram(options.memberTickets)
  /**
   * The program as a code's check and a sign-up meet it now, for the
   * component to check a member's ticket and a workspace invitation
   * against: no `members` while it is off or the app runs none, so a
   * member's link admits nobody. `links: false` where the app turned the
   * invite links of its workspaces off. Asks `enabled` only when a code was given.
   */
  const membersNow = async (ctx: Pick<AccessCtx, 'runQuery'>, tokenHash: string | null): Promise<{ tokenHash?: string, members?: boolean, chain?: boolean, links?: boolean }> => {
    const chain = program?.chain ? { chain: true } : {}
    if (!tokenHash) return chain
    const members = program !== undefined && (!program.enabled || await program.enabled(ctx as AccessCtx))
    return { tokenHash, members, ...chain, ...(options.workspaceLinks === false ? { links: false } : {}) }
  }

  /**
   * A friend a member's ticket admitted, claimed as the member's referral
   * where the app runs a referral program: the ledger row names the member, so
   * no address can name another, whichever page or browser the friend signed up from. Logged, never thrown: the account exists.
   * A throw can come after the claim is made (recording it on the member's
   * activity), so the log says the friend may not count, never that they do not.
   */
  const claimForMember = async (ctx: Pick<AccessWriteCtx, 'runQuery' | 'runMutation'>, row: { ticket: string, label?: string }, userId: string): Promise<void> => {
    const holder = holderOf(row)
    const referrals = options.referrals?.()
    if (!holder || !program || !referrals) return
    try {
      await referrals.claimFor(ctx, { referrerId: holder, userId })
    }
    catch (error) {
      logBackend('warn', 'access.referral_unclaimed', 'A friend a member\'s ticket admitted may not count as the member\'s referral: the referral program threw; the account was created.', error)
    }
  }

  /** The hash a new code is stored by, or `null` for input that can be no ticket. */
  const hashOf = async (code: string | undefined) => (code ? await inviteHash(secret(), code) : null)

  /**
   * The hash a code is found by: under the current secret, or, while a
   * rotation keeps a previous one, under the one its row was stored with.
   * A row found under a previous secret is re-keyed with the current one
   * when `ctx` can write, so the code outlives that secret's retirement.
   */
  const lookupHash = async (ctx: { runQuery: AccessCtx['runQuery'], runMutation?: AccessWriteCtx['runMutation'] }, code: string | undefined): Promise<string | null> => {
    if (!code) return null
    const [current, ...previous] = secrets()
    const first = await inviteHash(current!, code)
    if (!first || previous.length === 0) return first
    // A hash no row holds still answers an invite, `unknown`: only a row found counts.
    const stored = async (hash: string) => (await ctx.runQuery(refs.access.admission, { tokenHash: hash })).invite?.status !== 'unknown'
    if (await stored(first)) return first
    for (const candidate of await Promise.all(previous.map(value => inviteHash(value, code)))) {
      if (!candidate || !await stored(candidate)) continue
      if (typeof ctx.runMutation !== 'function') return candidate
      return await ctx.runMutation(refs.access.rekeyInvite, { from: candidate, to: first, keyVersion: keyVersion() }) ? first : candidate
    }
    return first
  }

  async function createInviteRow(ctx: AccessWriteCtx, input: { label: string, maxUses: number, expiresAt?: number, kind: InviteKind }, createdBy: string | undefined, what: string) {
    const label = checkLabel(input.label, what)
    checkLimits(input, what)
    const code = input.kind === 'code' ? newInviteCode() : newLinkToken()
    const id = await ctx.runMutation(refs.access.createInvite, {
      kind: input.kind,
      tokenHash: (await hashOf(code))!,
      keyVersion: keyVersion(),
      label,
      maxUses: input.maxUses,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      ...(createdBy ? { createdBy } : {}),
    })
    await audit.recordBackendEvent(ctx, { type: 'access.invite_created', targetId: id, data: { kind: input.kind, label, maxUses: input.maxUses } })
    return { id, code }
  }

  async function admitRows(ctx: AccessWriteCtx & { scheduler?: { runAfter: (delay: number, fn: FunctionReference<'action', 'internal'>, args: { ids: string[] }) => Promise<unknown> } }, input: { emails: string[], label?: string, email?: boolean }, createdBy: string | undefined): Promise<AdmitResult> {
    if (input.email && !options.email) throw backendError('invalid_input', { field: 'email' }, '[nuxt-backend] admit: emailing invitations needs the backend\'s email, which defineBackend (backend/backend.ts) hands to access, and emailInvitations, which the star of backend.ts exports.')
    if (input.emails.length > ADMIT_BATCH_MAX) throw backendError('invalid_input', { field: 'emails', reason: 'too_many' }, `[nuxt-backend] admit: at most ${ADMIT_BATCH_MAX} addresses at a time.`)
    const label = input.label?.trim() ? checkLabel(input.label, 'admit') : undefined
    const { clean, skipped } = cleanAddresses(input.emails)
    const stored = clean.length
      ? await ctx.runMutation(refs.access.admit, { emails: clean, source: 'invitation', ...(label ? { label } : {}), expiresAt: Date.now() + ADMISSION_TTL_MS, ...(createdBy ? { createdBy } : {}), emailed: input.email === true })
      : { admitted: [], ids: [], skipped: [] }
    // An invitation is a new decision: a decline kept about the address ends with it.
    await liftDeclinesOf(ctx, refs, secrets, stored.admitted)
    const result = { admitted: stored.admitted, skipped: [...skipped, ...stored.skipped] }
    if (result.admitted.length) await audit.recordBackendEvent(ctx, { type: 'access.admitted', data: { count: result.admitted.length, ...(label ? { label } : {}) } })
    // The emails go by the invitations' ids alone, from an action of their own: no address waits in a scheduled call.
    if (input.email && stored.ids.length && ctx.scheduler) await ctx.scheduler.runAfter(0, emailInvitationsRef, { ids: stored.ids })
    return result
  }

  const emailInvitationsRef = makeFunctionReference<'action', { ids: string[] }>(ACCESS_INVITATION_FUNCTION) as unknown as FunctionReference<'action', 'internal', { ids: string[] }>
  const { login: signInPath, privacy: privacyPath } = resolveBackendPaths(options.paths)

  /** One invitation email, in the layout: who invites, the sign-in link (no token, no address), why it came and the privacy page. */
  const invitationMessage = (to: string) => options.email!.compose(({ t, brand, link }) => {
    const site = brand.url.replace(/\/$/, '')
    return {
      to,
      subject: t('email.accessInvitation.subject', { brand: brand.name }),
      blocks: [
        { paragraph: t('email.accessInvitation.intro', { brand: brand.name }) },
        { button: { label: t('email.accessInvitation.action'), url: link(`${site}${signInPath}`) } },
        { note: t('email.accessInvitation.why', { brand: brand.name }) },
        { note: t('email.accessInvitation.privacy', { brand: brand.name, url: link(`${site}${privacyPath}`) }) },
      ],
    }
  })

  const emailInvitations = fn.action('emailInvitations', {
    policy: { access: 'internal' },
    args: { ids: v.array(v.string()) },
    returns: v.null(),
    handler: async (ctx, { ids }): Promise<null> => {
      if (!options.email) return null
      const people = await ctx.runQuery(refs.access.admissionEmails, { ids })
      if (!people.length) return null
      const { start, gapMs } = await ctx.runMutation(refs.access.bookInvitationEmails, { count: people.length })
      // The footer's link text, in the invitation's language, as the other lifecycle emails word it.
      const unsubscribe = (await options.email.compose(({ t }) => ({ to: '', subject: t('email.layout.unsubscribe') }))).subject
      for (const [index, person] of people.entries()) {
        try {
          // One-click unsubscribe from everything, the weekly cap and the quiet hours, as for any mail nobody asked for.
          const prepared = await options.email.preferences.prepare(ctx, await invitationMessage(person.email), undefined, async () => ({ unsubscribe }), { unsubscribeAll: true })
          if (!prepared) continue
          const slot = start + index * gapMs
          await ctx.runMutation(refs.email.send, { ...prepared, deliverAt: Math.max(slot, prepared.deliverAt ?? 0), idempotencyKey: `nuxt-backend:access-invitation:${person.id}` })
        }
        catch (error) {
          logBackend('warn', 'access.invitation_unsent', 'An invitation by address was made, but its email was not sent; the invitation stands.', error)
        }
      }
      return null
    },
  })

  const waitlist: AccessGate['waitlist'] = phases.includes('early-access')
    ? async (ctx, { email, locale, join }) => {
      const rule = waitlistRule
      const address = admissionEmail(email)
      const entry = await ctx.runMutation(refs.waitlist.verify, { email: address, ...(join ? { join } : {}), ...(locale ? { locale } : {}), boost: rule.boost, declineKeys: await declineKeys(secrets(), address) })
      const waiting = entry.status === 'waiting'
      // A private rank is never read, so nothing about the list's size leaves here.
      const place = waiting && rule.rank ? await ctx.runQuery(refs.waitlist.place, { id: entry.id }) : null
      // The event records every credited friend; `notify` decides only the email.
      const sharer = entry.sharer
        ? { email: entry.sharer.email, locale: entry.sharer.locale, friends: entry.sharer.friends, credit: entry.sharer.credit, token: await statusToken(secret(), entry.sharer.id), notify: rule.notify }
        : undefined
      return {
        id: entry.id,
        created: entry.created,
        waiting,
        position: place?.position ?? null,
        total: place?.total ?? 0,
        token: await statusToken(secret(), entry.id),
        source: entry.source,
        referred: entry.referred,
        news: entry.news,
        ...(sharer ? { sharer } : {}),
      }
    }
    : undefined

  const gate: AccessGate = {
    ...(waitlist ? { waitlist } : {}),
    admission: async (ctx, { email, code, unproven }) => {
      const tokenHash = await lookupHash(ctx, code)
      const address = admissionEmail(email)
      // An allowed domain needs no ticket row, and a public phase none at all.
      const read = await ctx.runQuery(refs.access.admission, { ...(unproven ? {} : { email: address }), ...await membersNow(ctx, tokenHash), workspaceInvitations: perInviter })
      const current = effectivePhase(read.phase, phases)
      const invite = code ? (read.invite?.status ?? 'unknown') : null
      if (!unproven && inDomains(address, domains)) return { phase: current, ticket: 'domain', invite }
      const held = read.ticket ? asTicket(read.ticket.kind) : null
      const ticket = held ?? (invite === 'valid' ? codeTicket(read.invite) : null)
      return { phase: current, ticket, invite }
    },
    redeem: async (ctx, { email, code, ticket, unproven }) => {
      const address = admissionEmail(email)
      if (ticket === 'domain' || ticket === 'administrator') {
        await ctx.runMutation(refs.access.recordTicket, { email: address, ticket })
        return { ticket }
      }
      const tokenHash = await lookupHash(ctx, code)
      const taken = await ctx.runMutation(refs.access.redeem, { email: address, ...(unproven ? { unproven } : {}), ...await membersNow(ctx, tokenHash), workspaceInvitations: perInviter })
      return 'refused' in taken ? taken : usedTicket(taken)
    },
    attach: async (ctx, { email, userId }) => {
      const address = admissionEmail(email)
      const row = await ctx.runMutation(refs.access.attachUser, { email: address, userId })
      // The address has an account now, which ends a kept decline as it ends a declined entry.
      await liftDeclinesOf(ctx, refs, secrets, [address])
      if (!row) return null
      await claimForMember(ctx, row, userId)
      return usedTicket(row)
    },
  }

  const getAccessPhase = fn.query('getAccessPhase', {
    policy: { access: 'public' },
    args: {},
    returns: vAccessPhaseState,
    handler: async (ctx): Promise<AccessPhaseState> => ({ phase: await phase(ctx), phases }),
  })

  const checkInvite = fn.mutation('checkInvite', {
    policy: { access: 'public' },
    args: { code: v.string() },
    returns: v.object({ status: vInviteStatus }),
    handler: async (ctx, { code }): Promise<{ status: InviteStatus }> => {
      if (limiter) {
        // Per account, else per client address, then the ceiling: without a bucket of its own, one
        // signed-out script could spend the ceiling and refuse everyone else's code.
        const key = (await ctx.auth.getUserIdentity())?.subject ?? await clientKey(ctx)
        if (key) await limiter.limit(ctx, 'inviteCheck', { key, throws: true })
        await limiter.limit(ctx, 'inviteCheckGlobal', { throws: true })
      }
      const tokenHash = await lookupHash(ctx, code)
      if (!tokenHash) return { status: 'unknown' }
      const read = await ctx.runQuery(refs.access.admission, { ...await membersNow(ctx, tokenHash), workspaceInvitations: perInviter })
      return { status: read.invite?.status ?? 'unknown' }
    },
  })

  const getAdminAccess = fn.query('getAdminAccess', {
    policy: { access: 'admin' },
    args: {},
    // Refused (`forbidden`) to anyone but an administrator now, in person.
    returns: vAccessConsole,
    handler: async (ctx): Promise<AdminAccess> => {
      const rows = await ctx.runQuery(refs.access.consoleRows, {})
      return { phase: await phase(ctx), phases, ...rows }
    },
  })

  const setAccessPhase = fn.mutation('setAccessPhase', {
    policy: { access: 'admin', recentSignIn: true },
    args: { phase: vAccessPhase },
    returns: v.null(),
    handler: async (ctx, { phase: next }) => {
      if (!phases.includes(next)) throw backendError('invalid_input', { field: 'phase' }, `[nuxt-backend] setAccessPhase: this app goes through ${phases.join(', ')}.`)
      const from = await phase(ctx)
      if (from === next) return null
      await ctx.runMutation(refs.access.setPhase, { phase: next })
      await audit.recordBackendEvent(ctx, { type: 'access.phase_changed', data: { phase: next, from } })
      return null
    },
  })

  const createInvite = fn.mutation('createInvite', {
    policy: { access: 'admin', recentSignIn: true },
    args: { kind: v.union(v.literal('code'), v.literal('link')), label: v.string(), maxUses: v.number(), expiresAt: v.optional(v.number()) },
    returns: v.object({ id: v.string(), code: v.string() }),
    handler: async (ctx, input): Promise<{ id: string, code: string }> => {
      const adminId = await callerId(ctx)
      return createInviteRow(ctx, input, adminId, 'createInvite')
    },
  })

  const revokeInvite = fn.mutation('revokeInvite', {
    policy: { access: 'admin', recentSignIn: true },
    args: { id: v.string() },
    returns: v.null(),
    handler: async (ctx, { id }) => {
      const revoked = await ctx.runMutation(refs.access.revoke, { id })
      // Nothing has the id (revoked and deleted already, say): nothing to do.
      if (!revoked) return null
      if (revoked === 'used') throw backendError('invalid_input', { field: 'id', reason: 'used' }, '[nuxt-backend] revokeInvite: an account signed up with this invitation already; ban the account instead.')
      await audit.recordBackendEvent(ctx, { type: 'access.invite_revoked', targetId: id, data: { kind: revoked } })
      return null
    },
  })

  const admitEmails = fn.mutation('admitEmails', {
    policy: { access: 'admin', recentSignIn: true },
    args: { emails: v.array(v.string()), label: v.optional(v.string()), email: v.optional(v.boolean()) },
    returns: vAdmitResult,
    handler: async (ctx, input): Promise<AdmitResult> => {
      const adminId = await callerId(ctx)
      return admitRows(ctx, input, adminId)
    },
  })

  /**
   * The functions of member tickets: each one an access link held by its
   * member, whose token is derived from the member and its expiry under the
   * auth secret, so the member reads it back and the database keeps only its
   * hash.
   */
  const memberTicketsApi = ({ uses, lifetime, enabled, chain }: MemberProgram): MemberTicketsApi => {
    /** The ticket's token, found again. */
    const tokenOf = (holder: string, row: { tokenHash: string, expiresAt: number }): Promise<string | null> =>
      rederived(secrets(), value => memberTicketToken(value, holder, row.expiresAt), row.tokenHash)

    type TicketRow = { tokenHash: string, maxUses: number, uses: number, expiresAt: number }
    /**
     * Where a member stands: the phase, the program's switch, then their
     * ticket. `stale` is a ticket whose token came from a secret that has
     * retired since: asking again gives it a new token.
     */
    const standing = async (ctx: AccessCtx, holder: string): Promise<{ ticket: MemberTicket, stale?: TicketRow }> => {
      if (await phase(ctx) === 'public') return { ticket: { state: 'open' } }
      if (enabled && !await enabled(ctx)) return { ticket: { state: 'off' } }
      // One a member brought in brings nobody of its own, unless the app asks for chains.
      if (!bringsOthers((await ctx.runQuery(refs.access.ticketOf, { userId: holder }))?.kind, chain)) return { ticket: { state: 'off' } }
      const row = await ctx.runQuery(refs.access.memberTicket, { holder })
      // A revoked ticket keeps its member off until it would have ended: an administrator's revoke is no fresh start.
      if (row?.status === 'revoked' && row.expiresAt > Date.now()) return { ticket: { state: 'off' } }
      // An expired ticket is gone; a used-up one stays the member's until it expires.
      if (!row || (row.status !== 'valid' && row.status !== 'used-up')) return { ticket: { state: 'none', uses } }
      const left = Math.max(0, row.maxUses - row.uses)
      const token = await tokenOf(holder, row)
      if (token) return { ticket: { state: 'issued', token, uses: row.maxUses, left, expiresAt: row.expiresAt } }
      // The same ticket, with what it has left: a new token, never a second ticket beside the first.
      return { ticket: { state: 'none', uses: left }, stale: row }
    }

    const getMemberTicket = fn.query('getMemberTicket', {
      // A visitor holds none, and an administrator acting as the member reads none of theirs: `null`.
      policy: { access: 'user', sensitive: true },
      args: {},
      returns: v.union(vMemberTicket, v.null()),
      handler: async (ctx): Promise<MemberTicket | null> => {
        const identity = (await ctx.auth.getUserIdentity())!
        // A banned account holds none: its link admits nobody, and asking is refused.
        const account = await reads.account(ctx, identity.subject)
        if (!account || account.banned) return null
        return (await standing(ctx, identity.subject)).ticket
      },
    })

    const issueMemberTicket = fn.mutation('issueMemberTicket', {
      policy: { access: 'user', sensitive: true },
      args: {},
      returns: vMemberTicket,
      handler: async (ctx): Promise<MemberTicket> => {
        const holder = await callerId(ctx)
        const account = await reads.account(ctx, holder)
        if (!account) throw backendError('unauthenticated', {}, '[nuxt-backend] issueMemberTicket: this account no longer exists.')
        if (account.banned) throw backendError('forbidden', { reason: 'banned' }, '[nuxt-backend] issueMemberTicket: this account is banned.')
        const { ticket, stale } = await standing(ctx, holder)
        if (ticket.state !== 'none') return ticket
        if (stale) {
          // A retired secret: the same ticket under the current one. The old link stops; its uses left and its end stay.
          const token = await memberTicketToken(secret(), holder, stale.expiresAt)
          if (await ctx.runMutation(refs.access.rekeyInvite, { from: stale.tokenHash, to: (await hashOf(token))!, keyVersion: keyVersion() })) {
            return { state: 'issued', token, uses: stale.maxUses, left: Math.max(0, stale.maxUses - stale.uses), expiresAt: stale.expiresAt }
          }
        }
        const expiresAt = Date.now() + lifetime
        const token = await memberTicketToken(secret(), holder, expiresAt)
        const id = await ctx.runMutation(refs.access.createInvite, { kind: 'link', tokenHash: (await hashOf(token))!, keyVersion: keyVersion(), label: memberLabel(holder), maxUses: uses, expiresAt, holder })
        // The member is the actor; the label names none, so their erasure leaves the row nobody's.
        await audit.recordBackendEvent(ctx, { type: 'access.invite_created', targetId: id, data: { kind: 'link', label: MEMBER_COHORT, maxUses: uses } })
        return { state: 'issued', token, uses, left: uses, expiresAt }
      },
    })

    return { getMemberTicket, issueMemberTicket } as unknown as MemberTicketsApi
  }

  return {
    phases,
    phase,
    invites: {
      create: async (ctx, input) => (await createInviteRow(ctx, { ...input, kind: input.kind ?? 'code' }, (await ctx.auth.getUserIdentity())?.subject, 'access.invites.create')).code,
    },
    admit: async (ctx, input) => admitRows(ctx, input, (await ctx.auth.getUserIdentity())?.subject),
    api: { getAccessPhase, checkInvite, getAdminAccess, setAccessPhase, createInvite, revokeInvite, admitEmails, emailInvitations, ...(program ? memberTicketsApi(program) : {}) } as unknown as Access['api'],
    gate,
    internals: {
      refs,
      secret,
      secrets,
      audit,
      builders: fn,
      waitlistRule,
    },
  }
}

export { setupWaitlist } from './waitlist/index.js'
export type { WaitlistCaps, AdminWaitlist, WaitlistEntry, WaitlistPlace } from './waitlist/index.js'
export type { WaitlistOptions, WaitlistRule, WaitlistStatus } from './waitlist/rules.js'
export { ACCESS_PHASES } from './tickets.js'
export type { AccessPhase, AccessTicket, InviteKind, InviteStatus } from './tickets.js'
