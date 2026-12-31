// The launch phases and the tickets that admit a new address while the app
// is closed: the shared vocabulary of the access domain (the app's side), the
// `backend` component's access module (the rows) and the sign-in hooks.
// Pure: no Convex or Better Auth code, only types, so every side reads the
// same names.

import type { GenericActionCtx, GenericDataModel } from 'convex/server'
import { addressProblem } from '../core/address.js'

/** A launch phase, in the order an app goes through them. */
export type AccessPhase = 'early-access' | 'invite-only' | 'public'

/** Every launch phase, in order: an app lists the ones it goes through. */
export const ACCESS_PHASES = ['early-access', 'invite-only', 'public'] as const satisfies readonly AccessPhase[]

/**
 * What admitted a new address while the app was closed, as the redemption
 * ledger, the activity trail and `canSignIn` name it:
 *
 * - `invite-code` and `access-link`: an administrator's code or link.
 * - `member-ticket`: a member's ticket, an access link a member shares (`access.memberTickets`).
 * - `invitation`: an administrator invited the address (`access.admit`, the Access tab).
 * - `waitlist`: an administrator admitted the address's waitlist entry.
 * - `workspace-invitation`: a pending, unexpired invitation to a workspace, or a workspace's invite link.
 * - `gift`: a paid, unclaimed gift addressed to it that admitted nobody yet.
 * - `domain`: its domain is one of the `access.domains` key.
 * - `administrator`: an administrator created the account.
 */
export type AccessTicket = 'invite-code' | 'access-link' | 'member-ticket' | 'invitation' | 'waitlist' | 'workspace-invitation' | 'gift' | 'domain' | 'administrator'

/** The tickets a member hands out. An account one of them admitted brings in nobody itself, unless the app sets `memberTickets.chain`. */
const MEMBER_BROUGHT: ReadonlySet<string> = new Set<AccessTicket>(['member-ticket', 'workspace-invitation'])

/** Whether an account admitted by `ticket` (none for one that needed none) may bring in others while the app is closed. */
export const bringsOthers = (ticket: string | undefined, chain: boolean | undefined): boolean =>
  chain === true || ticket === undefined || !MEMBER_BROUGHT.has(ticket)

/** A context the gate reads in. */
type GateReadCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>

/** A context the gate writes in. */
type GateWriteCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery' | 'runMutation'>

/** How an invite code or an access link checks: `valid`, or why it admits nobody. */
export type InviteStatus = 'valid' | 'expired' | 'used-up' | 'revoked' | 'unknown'

/** The two kinds of shareable ticket: a code a person types, a link a person opens. */
export type InviteKind = 'code' | 'link'

/** The step a new address without a ticket meets after its sign-in code, by phase. */
export const TICKET_STEPS = {
  'early-access': 'waitlisted',
  'invite-only': 'invite-code',
} as const satisfies Record<Exclude<AccessPhase, 'public'>, string>

/**
 * Crockford's base 32: digits and capitals without `I`, `L`, `O` and `U`,
 * so a code read aloud or copied by hand has no look-alike pair.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** An invite code's characters (two groups of five, `7KQ2M-XW9PA`): 50 bits. */
const CODE_LENGTH = 10
/** An access link token's characters: 130 bits, never typed. */
const LINK_LENGTH = 26

/** The most characters a code or token is read with: anything longer is no ticket. */
const INVITE_INPUT_MAX = 64
/** The longest label, in characters. */
export const INVITE_LABEL_MAX = 64
/** The most uses one code or link takes. */
export const INVITE_USES_MAX = 100_000
/** The most addresses one admission takes (`access.admit`, the Access tab's paste). */
export const ADMIT_BATCH_MAX = 500
/** How long an invitation by address waits for its sign-up: 30 days. */
export const ADMISSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** `count` random characters of {@link ALPHABET}. */
function randomCharacters(count: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(count))
  // 256 is a multiple of 32: every character is equally likely.
  return Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join('')
}

/** A new invite code, as a person reads it: `7KQ2M-XW9PA`. */
export function newInviteCode(): string {
  const code = randomCharacters(CODE_LENGTH)
  return `${code.slice(0, 5)}-${code.slice(5)}`
}

/** A new access link token, for the fragment of `/invite#<token>`. */
export function newLinkToken(): string {
  return randomCharacters(LINK_LENGTH)
}

/**
 * A code or token as it is hashed: without case, spaces or dashes, the
 * look-alike characters read as one (`O` as `0`, `I` and `L` as `1`). `null` for
 * anything that can be no ticket: empty, too long, or a character outside
 * the alphabet.
 */
export function normalizeInvite(input: string): string | null {
  if (input.length > INVITE_INPUT_MAX) return null
  const folded = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  if (!folded || [...folded].some(character => !ALPHABET.includes(character))) return null
  return folded
}

/** Bytes as lower-case hex. */
function hex(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

const encoder = new TextEncoder()

/**
 * What the database keeps of a code or token: an HMAC-SHA-256 under the
 * auth secret, tagged for invites, of its normalized form. A code has 50
 * bits, which a plain digest would let anyone holding a backup search
 * through; keyed, the stored value yields nothing without the secret.
 * `null` for input that can be no ticket.
 */
export async function inviteHash(secret: string, input: string): Promise<string | null> {
  const normalized = normalizeInvite(input)
  if (!normalized) return null
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(`invite:${normalized}`)))
}

/** A link token derived from what it opens under the auth secret, so whoever holds the link reads it back without the database keeping it. */
async function derivedToken(secret: string, subject: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(subject)))
  // 256 is a multiple of 32: each byte gives one character, all equally likely.
  return Array.from(bytes.slice(0, LINK_LENGTH), byte => ALPHABET[byte % ALPHABET.length]).join('')
}

/** A member ticket's token, for the fragment of `/invite#<token>`: derived from the member and the ticket's expiry. */
export const memberTicketToken = (secret: string, holder: string, expiresAt: number): Promise<string> =>
  derivedToken(secret, `member-ticket:${holder}:${expiresAt}`)

/** A workspace's invite link's token, for the fragment of `/join#<token>`: derived from the workspace and when the link was made. */
export const inviteLinkToken = (secret: string, workspaceId: string, createdAt: number): Promise<string> =>
  derivedToken(secret, `workspace-link:${workspaceId}:${createdAt}`)

/**
 * A derived token found again: derived under each live secret, and checked
 * against the hash its row keeps under any of them. `null` once the secret
 * it came from has retired.
 */
export async function rederived(live: readonly string[], derive: (secret: string) => Promise<string>, tokenHash: string): Promise<string | null> {
  for (const secret of live) {
    const token = await derive(secret)
    for (const key of live) if (await inviteHash(key, token) === tokenHash) return token
  }
  return null
}

/** An address as admissions keep it: trimmed, lower-cased. */
export function admissionEmail(address: string): string {
  return address.trim().toLowerCase()
}

/**
 * A pasted list as admissions take it: each address trimmed and
 * lower-cased, the ones that take none set aside with why. The admin
 * console's Access tab and `nuxt-backend access admit` both clean through it.
 */
export function cleanAddresses(emails: readonly string[]): { clean: string[], skipped: Array<{ email: string, reason: 'malformed' | 'reserved' }> } {
  const clean: string[] = []
  const skipped: Array<{ email: string, reason: 'malformed' | 'reserved' }> = []
  for (const email of emails.map(admissionEmail).filter(Boolean)) {
    const problem = addressProblem(email)
    if (problem) skipped.push({ email, reason: problem })
    else clean.push(email)
  }
  return { clean, skipped }
}

/** Whether an address's domain is one of `domains`, exactly (no subdomains). */
export function inDomains(address: string, domains: readonly string[]): boolean {
  const normalized = admissionEmail(address)
  const domain = normalized.slice(normalized.lastIndexOf('@') + 1)
  return domains.some(entry => entry.trim().toLowerCase() === domain)
}

/** The phase an app is in: the stored one while the app lists it, else the first it lists. */
export function effectivePhase(stored: string | null | undefined, phases: readonly AccessPhase[]): AccessPhase {
  return phases.find(phase => phase === stored) ?? phases[0] ?? 'public'
}

/** Where an address stands on the waitlist once its sign-in code checked in early access. */
export interface WaitlistRecord {
  /** The entry's id. */
  id: string
  /** `true` the first time the address's code checked: the entry was made now. */
  created: boolean
  /** Whether it still waits: only a waiting entry learns its place. */
  waiting: boolean
  /** The place among the people waiting, 1-based; `null` when the entry is not waiting, or the waitlist keeps rank private. */
  position: number | null
  /** How many people wait; 0 when rank is private. */
  total: number
  /** The signed token of the status link, `/waitlist#<token>`. */
  token: string
  /** Where the entry came from, and whether it came through a friend and asked for launch news: what the event records. */
  source: string
  referred: boolean
  news: boolean
  /**
   * The friend whose link the new entry came through, while they wait:
   * where they stand now (the `waitlist.friend_joined` event), and whom to
   * email when the waitlist tells sharers (`notify`, from `boost.notify`).
   */
  sharer?: { email: string, locale: string | null, friends: number, credit: number, token: string, notify: boolean }
}

/**
 * What the auth domain asks while a new address signs up: whether the phase
 * lets it in, and the ticket it takes. Nothing else calls
 * it.
 */
export interface AccessGate {
  /** The phase now, and the ticket the address holds (or the valid code given); never a write. For an `unproven` address, which anyone may have typed, only the code counts. */
  admission: (ctx: GateReadCtx, input: { email: string, code?: string, unproven?: boolean }) => Promise<{ phase: AccessPhase, ticket: AccessTicket | null, invite: InviteStatus | null }>
  /** Take the ticket for the account about to be created, in one transaction; `refused` while none admits it. For an `unproven` address, only the code is taken. */
  redeem: (ctx: GateWriteCtx, input: { email: string, code?: string, ticket: AccessTicket, unproven?: boolean }) => Promise<{ ticket: AccessTicket, label?: string } | { refused: InviteStatus }>
  /** Name the new account on its ledger row. */
  attach: (ctx: GateWriteCtx, input: { email: string, userId: string }) => Promise<{ ticket: AccessTicket, label?: string } | null>
  /**
   * Record the waitlist entry of an address whose code checked in early
   * access (once; a later check finds it), and answer its place. `join` is
   * the key `joinWaitlist` handed the browser: only that join's answers,
   * launch news and share link apply. Only an app whose phases include
   * early access has it.
   */
  waitlist?: (ctx: GateWriteCtx, input: { email: string, locale?: string, join?: string }) => Promise<WaitlistRecord>
}

/** The cohort a member's ticket signs up under, on the activity trail and in the funnels. */
export const MEMBER_COHORT = 'member'
