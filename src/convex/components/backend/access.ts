import { type Infer, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel.js'
import { internalQuery, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { type AccessTicket, bringsOthers, type InviteKind, type InviteStatus } from '../../access/tickets.js'
import { vAccessConsoleRows, vInviteStatus } from '../../access/validators.js'
import { accountOf, isBanned } from './people.js'
import { leftAllEmailAt } from './preferences.js'
import { accountExists, forgetWaitlist, markJoined } from './waitlist.js'
import { linkByHash, linkStatus } from './workspaces.js'

/**
 * Launch access: the component's half. The phase an administrator set (one
 * row, absent until the first change), the invite codes and access links
 * (each a keyed hash computed in the app, which holds the auth secret), the
 * invitations by address, and the redemption ledger. `admission` is the one
 * read that decides a sign-up: the phase and every ticket an address holds,
 * the workspace invitations and gifts included, in one transaction. `redeem`
 * takes the ticket in one transaction too, so two sign-ups racing for a
 * code's last use cannot both have it.
 *
 * Reachable only through the app (the access domain and the auth domain in
 * `src/convex/access/index.ts` and `src/convex/auth/`).
 */

/** The most rows a console list returns: the newest first. */
const CONSOLE_ROWS = 200

const vTicket = v.object({ kind: v.string(), label: v.optional(v.string()) })
/** A code's or link's state now. */
function statusOf(invite: Doc<'accessInvites'> | null, now: number): InviteStatus {
  if (!invite) return 'unknown'
  if (invite.revokedAt !== undefined) return 'revoked'
  if (invite.expiresAt !== undefined && invite.expiresAt <= now) return 'expired'
  return invite.uses >= invite.maxUses ? 'used-up' : 'valid'
}

const inviteByHash = (ctx: QueryCtx, tokenHash: string) =>
  ctx.db.query('accessInvites').withIndex('tokenHash', q => q.eq('tokenHash', tokenHash)).first()

/** How long a member ticket stays after it ended, so a friend opening an old link reads `expired`: then the maintenance sweep removes it. */
export const MEMBER_TICKET_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

/** The member rules as a sign-up meets them, from the app: `members` while the member-ticket program runs, `chain` where a person a member brought in may bring in others, `links: false` where workspaces have no invite links. */
const vMemberRules = { members: v.optional(v.boolean()), chain: v.optional(v.boolean()), links: v.optional(v.boolean()) }
/** Those rules, and how many new addresses one account's workspace invitations admit. */
interface MemberRules { members?: boolean, chain?: boolean, links?: boolean, workspaceInvitations?: number }

/** Whether an account may bring in others: not one a member brought in, by a link or a workspace invitation, unless the app allows chains. */
async function mayBring(ctx: QueryCtx, userId: string, chain: boolean | undefined): Promise<boolean> {
  const own = await ctx.db.query('accessRedemptions').withIndex('userId', q => q.eq('userId', userId)).order('desc').first()
  return bringsOthers(own?.ticket, chain)
}

/** The ledger label of the sign-ups a member's tickets admitted, and what it becomes once the member is erased. */
const memberLabel = (holder: string) => `member:${holder}`
const ERASED_MEMBER_LABEL = 'member'

/**
 * A code's or link's state as a sign-up meets it: a member's ticket is
 * `revoked` while the program is off (no `members`), and once its member
 * is banned (a ban that has not lifted), gone, or, without chains, brought
 * in by a member themselves ({@link mayBring}). Checked here, in the
 * transaction that takes the use, so a ban lands on the next sign-up.
 */
async function signUpStatus(ctx: QueryCtx, invite: Doc<'accessInvites'> | null, { members, chain }: MemberRules, now: number): Promise<InviteStatus> {
  const status = statusOf(invite, now)
  const holder = invite?.holder
  if (status !== 'valid' || holder === undefined) return status
  if (!members) return 'revoked'
  const member = await accountOf(ctx, holder)
  return member && !isBanned(member, now) && await mayBring(ctx, holder, chain) ? status : 'revoked'
}

/** The address's unused, unexpired invitation by address, the newest. */
async function liveAdmission(ctx: QueryCtx, email: string, now: number): Promise<Doc<'accessAdmissions'> | null> {
  const rows = await ctx.db.query('accessAdmissions').withIndex('email', q => q.eq('email', email)).order('desc').take(20)
  return rows.find(row => row.usedAt === undefined && row.expiresAt > now) ?? null
}

/** How many new addresses one account's workspace invitations admit in a closed phase, unless the access domain says otherwise. */
const WORKSPACE_INVITATIONS_DEFAULT = 10

/**
 * Whether an account's workspace invitations, by address or by link, admit
 * one more new address: at most `workspaceInvitations` in all, and none
 * while banned or, without chains, brought in by a member themselves
 * ({@link mayBring}). One admitted account can't open the closed phase to a
 * chain of others.
 */
async function admitsAnother(ctx: QueryCtx, inviterId: string, now: number, { workspaceInvitations: perInviter = WORKSPACE_INVITATIONS_DEFAULT, chain }: MemberRules): Promise<boolean> {
  if (perInviter < 1) return false
  const inviter = await accountOf(ctx, inviterId)
  if ((inviter && isBanned(inviter, now)) || !await mayBring(ctx, inviterId, chain)) return false
  const admitted = await ctx.db.query('accessRedemptions').withIndex('inviterId', q => q.eq('inviterId', inviterId)).take(perInviter)
  return admitted.length < perInviter
}

/** The inviter of a pending, unexpired workspace invitation to the address that still admits someone ({@link admitsAnother}), or `null`. */
async function workspaceInviter(ctx: QueryCtx, email: string, now: number, rules: MemberRules): Promise<string | null> {
  const rows = await ctx.db.query('invitation').withIndex('email', q => q.eq('email', email)).take(50)
  for (const row of rows) {
    if (row.status === 'pending' && row.expiresAt > now && await admitsAnother(ctx, row.inviterId, now, rules)) return row.inviterId
  }
  return null
}

/**
 * What a token of a workspace's invite link is worth to a sign-up: a
 * workspace invitation of the link's maker, while the link works and they
 * may bring in another ({@link admitsAnother}). `null` for a hash no such
 * link has. Signing up spends none of the link's uses: joining does.
 */
async function workspaceLink(ctx: QueryCtx, tokenHash: string, now: number, rules: MemberRules): Promise<{ status: InviteStatus, inviterId: string } | null> {
  const link = rules.links === false ? null : await linkByHash(ctx, tokenHash)
  if (!link) return null
  const status = await linkStatus(ctx, link, now)
  return { status: status === 'valid' && !await admitsAnother(ctx, link.createdBy, now, rules) ? 'used-up' : status, inviterId: link.createdBy }
}

/** A paid gift that waits for the address, unclaimed, and has admitted nobody yet: a gift is one ticket, however often its address changes. */
async function giftWaiting(ctx: QueryCtx, email: string): Promise<Id<'billingGifts'> | null> {
  // Only a gift that has been delivered: one the purchaser dated for later admits nobody yet.
  for await (const gift of ctx.db.query('billingGifts').withIndex('recipientEmail_status', q => q.eq('recipientEmail', email).eq('status', 'paid'))) {
    if (gift.admittedAt === undefined && (gift.deliveredAt !== undefined || gift.deliverAt === undefined)) return gift._id
  }
  return null
}

/** A ticket an address holds, with the row it is taken from. */
interface HeldTicket { kind: AccessTicket, label?: string, admission?: Doc<'accessAdmissions'>, inviterId?: string, giftId?: Id<'billingGifts'> }

/** A ticket the address holds without typing anything: the order a sign-up takes them in. */
async function addressTicket(ctx: QueryCtx, email: string, now: number, rules: MemberRules): Promise<HeldTicket | null> {
  const admission = await liveAdmission(ctx, email, now)
  if (admission) return { kind: admission.source, ...(admission.label ? { label: admission.label } : {}), admission }
  const inviterId = await workspaceInviter(ctx, email, now, rules)
  if (inviterId) return { kind: 'workspace-invitation', inviterId }
  const giftId = await giftWaiting(ctx, email)
  return giftId ? { kind: 'gift', giftId } : null
}

/** What a code or a link given at a sign-up is, and whether it admits anyone now. */
async function inviteState(ctx: QueryCtx, tokenHash: string, rules: MemberRules, now: number): Promise<{ status: InviteStatus, kind?: InviteKind, label?: string, member?: boolean, workspace?: boolean }> {
  const invite = await inviteByHash(ctx, tokenHash)
  if (invite) return { status: await signUpStatus(ctx, invite, rules, now), kind: invite.kind, label: invite.label, member: invite.holder !== undefined }
  const link = await workspaceLink(ctx, tokenHash, now, rules)
  return link ? { status: link.status, kind: 'link', workspace: true } : { status: 'unknown' }
}

/** The phase an administrator stored, or `null` while the app's first phase holds. */
export const getPhase = query({
  args: {},
  returns: v.union(v.null(), v.string()),
  handler: async ctx => (await ctx.db.query('accessSettings').first())?.phase ?? null,
})

/** Store the phase; answers the one stored before (`null` for none). */
export const setPhase = mutation({
  args: { phase: v.string() },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { phase }) => {
    const row = await ctx.db.query('accessSettings').first()
    if (row) {
      await ctx.db.patch('accessSettings', row._id, { phase, updatedAt: Date.now() })
      return row.phase
    }
    await ctx.db.insert('accessSettings', { phase, updatedAt: Date.now() })
    return null
  },
})

/**
 * The one read behind a sign-up and an invite check: the stored phase,
 * the ticket the address holds (an invitation by address, an admitted
 * waitlist entry, a workspace invitation, a gift), and the state of the
 * code or link given (`member` for a member's ticket, checked as a sign-up
 * meets it, with `members`; `workspace` for a workspace's invite link).
 * Writes nothing.
 */
export const admission = query({
  args: { email: v.optional(v.string()), tokenHash: v.optional(v.string()), workspaceInvitations: v.optional(v.number()), ...vMemberRules },
  returns: v.object({
    phase: v.union(v.null(), v.string()),
    ticket: v.union(v.null(), vTicket),
    invite: v.union(v.null(), v.object({ status: vInviteStatus, kind: v.optional(v.union(v.literal('code'), v.literal('link'))), label: v.optional(v.string()), member: v.optional(v.boolean()), workspace: v.optional(v.boolean()) })),
  }),
  handler: async (ctx, { email, tokenHash, ...rules }) => {
    const now = Date.now()
    const phase = (await ctx.db.query('accessSettings').first())?.phase ?? null
    const held = email ? await addressTicket(ctx, email, now, rules) : null
    return {
      phase,
      ticket: held ? { kind: held.kind, ...(held.label ? { label: held.label } : {}) } : null,
      invite: tokenHash ? await inviteState(ctx, tokenHash, rules, now) : null,
    }
  },
})

/** Use up the ticket an address holds: its invitation, or its gift; a waiting person has joined. */
async function useHeld(ctx: MutationCtx, email: string, held: HeldTicket, now: number): Promise<void> {
  if (held.admission) await ctx.db.patch('accessAdmissions', held.admission._id, { usedAt: now })
  if (held.giftId) await ctx.db.patch('billingGifts', held.giftId, { admittedAt: now })
  if (held.kind === 'waitlist') await markJoined(ctx, email)
}

/**
 * Take a ticket for a new account, in one transaction: the address's own
 * first (so a typed code is not spent when the address needed none), then
 * the code or link given, counting its use. Records the ledger row, keyed
 * by the address until `attachUser` names the account. Answers the ticket,
 * or why the code admits nobody (`unknown` when none was given). A
 * member's ticket is checked against its member and the rules here. An
 * `unproven` address's own tickets stay where they are, for whoever proves it.
 */
export const redeem = mutation({
  args: { email: v.string(), unproven: v.optional(v.boolean()), tokenHash: v.optional(v.string()), workspaceInvitations: v.optional(v.number()), ...vMemberRules },
  returns: v.union(
    v.object({ ticket: v.string(), label: v.optional(v.string()) }),
    v.object({ refused: vInviteStatus }),
  ),
  handler: async (ctx, { email, unproven, tokenHash, ...rules }) => {
    const now = Date.now()
    const record = async (ticket: AccessTicket, label?: string, ids: { inviteId?: Id<'accessInvites'>, inviterId?: string } = {}) => {
      await ctx.db.insert('accessRedemptions', { email, ticket, ...(label ? { label } : {}), ...ids, at: now })
      return { ticket, ...(label ? { label } : {}) }
    }
    const held = unproven ? null : await addressTicket(ctx, email, now, rules)
    if (held) {
      await useHeld(ctx, email, held, now)
      return await record(held.kind, held.label, held.inviterId ? { inviterId: held.inviterId } : {})
    }
    const invite = tokenHash ? await inviteByHash(ctx, tokenHash) : null
    const link = tokenHash && !invite ? await workspaceLink(ctx, tokenHash, now, rules) : null
    if (link) return link.status === 'valid' ? await record('workspace-invitation', undefined, { inviterId: link.inviterId }) : { refused: link.status }
    const status = await signUpStatus(ctx, invite, rules, now)
    if (!invite || status !== 'valid') return { refused: status }
    await ctx.db.patch('accessInvites', invite._id, { uses: invite.uses + 1 })
    return await record(invite.holder !== undefined ? 'member-ticket' : invite.kind === 'code' ? 'invite-code' : 'access-link', invite.label, { inviteId: invite._id })
  },
})

/** Record a ticket that needs no row of its own (a domain, an administrator's creation) in the ledger. */
export const recordTicket = mutation({
  args: { email: v.string(), ticket: v.string() },
  returns: v.null(),
  handler: async (ctx, { email, ticket }) => {
    await ctx.db.insert('accessRedemptions', { email, ticket, at: Date.now() })
    return null
  },
})

/** Name the account a sign-up made on the ledger rows its address left: the address leaves them. */
export const attachUser = mutation({
  args: { email: v.string(), userId: v.string() },
  returns: v.union(v.null(), v.object({ ticket: v.string(), label: v.optional(v.string()) })),
  handler: async (ctx, { email, userId }) => {
    const rows = await ctx.db.query('accessRedemptions').withIndex('email', q => q.eq('email', email)).take(20)
    for (const row of rows) await ctx.db.patch('accessRedemptions', row._id, { userId, email: undefined })
    // A waiting person who signs up in a public phase, or with a code, has joined.
    await markJoined(ctx, email, userId)
    const last = rows.at(-1)
    return last ? { ticket: last.ticket, ...(last.label ? { label: last.label } : {}) } : null
  },
})

/** The ticket that admitted an account, for the Users tab: `null` for an account that needed none. */
export const ticketOf = query({
  args: { userId: v.string() },
  returns: v.union(v.null(), vTicket),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db.query('accessRedemptions').withIndex('userId', q => q.eq('userId', userId)).order('desc').first()
    return row ? { kind: row.ticket, ...(row.label ? { label: row.label } : {}) } : null
  },
})

/** Store a new code or link by its hash; a member's ticket keeps its end again, for the sweep that removes it after. */
export const createInvite = mutation({
  args: {
    kind: v.union(v.literal('code'), v.literal('link')),
    tokenHash: v.string(),
    label: v.string(),
    maxUses: v.number(),
    expiresAt: v.optional(v.number()),
    createdBy: v.optional(v.string()),
    keyVersion: v.optional(v.number()),
    holder: v.optional(v.string()),
  },
  returns: v.string(),
  handler: async (ctx, args) => {
    const held = args.holder !== undefined && args.expiresAt !== undefined ? { heldUntil: args.expiresAt } : {}
    const id = await ctx.db.insert('accessInvites', { ...args, ...held, uses: 0, createdAt: Date.now() })
    return id as string
  },
})

/**
 * Store a code or link under a new hash: the one the current auth secret
 * makes, once a lookup found it under a rotation's previous secret. The
 * code keeps working after that secret retires. Answers whether a row moved;
 * none does when no row holds `from` or one holds `to` already.
 */
export const rekeyInvite = mutation({
  args: { from: v.string(), to: v.string(), keyVersion: v.optional(v.number()) },
  returns: v.boolean(),
  handler: async (ctx, { from, to, keyVersion }) => {
    const invite = await inviteByHash(ctx, from)
    if (!invite || from === to || await inviteByHash(ctx, to)) return false
    await ctx.db.patch('accessInvites', invite._id, { tokenHash: to, ...(keyVersion === undefined ? {} : { keyVersion }) })
    return true
  },
})

/**
 * A member's newest member ticket, revoked or not, with what its token is
 * checked by: the hash, its expiry and its uses. `null` for a member who
 * never asked for one.
 */
export const memberTicket = query({
  args: { holder: v.string() },
  returns: v.union(v.null(), v.object({ id: v.string(), tokenHash: v.string(), maxUses: v.number(), uses: v.number(), expiresAt: v.number(), status: vInviteStatus })),
  handler: async (ctx, { holder }) => {
    const row = await ctx.db.query('accessInvites').withIndex('holder', q => q.eq('holder', holder)).order('desc').first()
    if (!row || row.expiresAt === undefined) return null
    return { id: row._id as string, tokenHash: row.tokenHash, maxUses: row.maxUses, uses: row.uses, expiresAt: row.expiresAt, status: statusOf(row, Date.now()) }
  },
})

/** The most unrevoked rows {@link staleInvites} reads. */
const STALE_SCAN_MAX = 1000

/**
 * How many open codes and links (unrevoked, unexpired, uses left) are still
 * hashed under an `AUTH_SECRET` older than `keyVersion`, the current entry's:
 * the ones that stop working when the older secret retires. What
 * `nuxt-backend env rotate AUTH_SECRET` warns of before retiring, through
 * `convex run --component backend`; no app code calls it. Reads the
 * unrevoked rows under older versions alone, at most {@link STALE_SCAN_MAX}:
 * `more` says the count stopped there.
 */
export const staleInvites = internalQuery({
  args: { keyVersion: v.number(), now: v.number() },
  returns: v.object({ count: v.number(), more: v.boolean() }),
  handler: async (ctx, { keyVersion, now }) => {
    const rows = await ctx.db
      .query('accessInvites')
      .withIndex('revokedAt_keyVersion', q => q.eq('revokedAt', undefined).lt('keyVersion', keyVersion))
      .take(STALE_SCAN_MAX + 1)
    const count = rows.slice(0, STALE_SCAN_MAX).filter(row => statusOf(row, now) === 'valid').length
    return { count, more: rows.length > STALE_SCAN_MAX }
  },
})

/**
 * Close a code or a link at once, or delete an unused invitation by
 * address. Answers what it found: `invite`, `admission`, `used` for an
 * invitation an account already signed up with (it stays), or `null`.
 */
export const revoke = mutation({
  args: { id: v.string() },
  returns: v.union(v.null(), v.literal('invite'), v.literal('admission'), v.literal('used')),
  handler: async (ctx, { id }) => {
    const inviteId = ctx.db.normalizeId('accessInvites', id)
    const invite = inviteId ? await ctx.db.get('accessInvites', inviteId) : null
    if (invite) {
      if (invite.revokedAt === undefined) await ctx.db.patch('accessInvites', invite._id, { revokedAt: Date.now() })
      return 'invite'
    }
    const admissionId = ctx.db.normalizeId('accessAdmissions', id)
    const admission = admissionId ? await ctx.db.get('accessAdmissions', admissionId) : null
    if (!admission) return null
    if (admission.usedAt !== undefined) return 'used'
    await ctx.db.delete('accessAdmissions', admission._id)
    return 'admission'
  },
})

/** Why an address is not admitted. */
const vSkipped = v.union(v.literal('account'), v.literal('unsubscribed'))

async function skipReason(ctx: MutationCtx, email: string, emailed: boolean): Promise<Infer<typeof vSkipped> | null> {
  if (await accountExists(ctx, email)) return 'account'
  return emailed && await leftAllEmailAt(ctx, email) ? 'unsubscribed' : null
}

/**
 * Admit addresses (already cleaned and lower-cased by the app): one
 * invitation by address each, valid until `expiresAt`. An address with an
 * account is skipped (`account`), and so, when the invitations are emailed
 * (`emailed`), is one that left all email (`unsubscribed`); one already
 * admitted and unused gets the later expiry and counts as admitted.
 */
export const admit = mutation({
  args: {
    emails: v.array(v.string()),
    source: v.union(v.literal('invitation'), v.literal('waitlist')),
    label: v.optional(v.string()),
    expiresAt: v.number(),
    createdBy: v.optional(v.string()),
    emailed: v.optional(v.boolean()),
  },
  returns: v.object({ admitted: v.array(v.string()), ids: v.array(v.string()), skipped: v.array(v.object({ email: v.string(), reason: vSkipped })) }),
  handler: async (ctx, { emails, source, label, expiresAt, createdBy, emailed }) => {
    const now = Date.now()
    const admitted: string[] = []
    const ids: string[] = []
    const skipped: Array<{ email: string, reason: Infer<typeof vSkipped> }> = []
    for (const email of new Set(emails)) {
      const reason = await skipReason(ctx, email, emailed === true)
      if (reason) {
        skipped.push({ email, reason })
        continue
      }
      const waiting = await liveAdmission(ctx, email, now)
      if (waiting) await ctx.db.patch('accessAdmissions', waiting._id, { expiresAt: Math.max(waiting.expiresAt, expiresAt), ...(label ? { label } : {}) })
      const id = waiting?._id ?? await ctx.db.insert('accessAdmissions', { email, source, ...(label ? { label } : {}), expiresAt, ...(createdBy ? { createdBy } : {}), createdAt: now })
      admitted.push(email)
      ids.push(id as string)
    }
    return { admitted, ids, skipped }
  },
})

/** How far apart invitation emails go: about a hundred an hour, so a wave never crowds out sign-in codes. */
export const INVITATION_EMAIL_GAP_MS = 36 * 1000

/** The addresses of invitations by address still waiting to be used, by id: what "Email them" writes to. A used, expired or revoked one is left out. */
export const admissionEmails = query({
  args: { ids: v.array(v.string()) },
  returns: v.array(v.object({ id: v.string(), email: v.string() })),
  handler: async (ctx, { ids }) => {
    const now = Date.now()
    const rows = await Promise.all(ids.slice(0, 500).map(async (raw) => {
      const id = ctx.db.normalizeId('accessAdmissions', raw)
      const row = id ? await ctx.db.get('accessAdmissions', id) : null
      return row && row.usedAt === undefined && row.expiresAt > now ? [{ id: raw, email: row.email }] : []
    }))
    return rows.flat()
  },
})

/**
 * Book the times `count` invitation emails go at: one every
 * {@link INVITATION_EMAIL_GAP_MS}, after the ones booked before, whoever
 * booked them. Answers the first time; the rest follow at the gap.
 */
export const bookInvitationEmails = mutation({
  args: { count: v.number() },
  returns: v.object({ start: v.number(), gapMs: v.number() }),
  handler: async (ctx, { count }) => {
    const now = Date.now()
    const pace = await ctx.db.query('accessEmailPace').first()
    const start = Math.max(now, pace?.nextAt ?? 0)
    const nextAt = start + Math.max(0, Math.floor(count)) * INVITATION_EMAIL_GAP_MS
    if (pace) await ctx.db.patch('accessEmailPace', pace._id, { nextAt })
    else await ctx.db.insert('accessEmailPace', { nextAt })
    return { start, gapMs: INVITATION_EMAIL_GAP_MS }
  },
})

/**
 * The Access tab's rows: the newest codes and links (never a code), the
 * member tickets that end last (never a token), each with its member's
 * address, and the newest invitations by address.
 */
export const consoleRows = query({
  args: {},
  returns: vAccessConsoleRows,
  handler: async (ctx) => {
    const now = Date.now()
    // The administrators' codes and links, apart from the members' tickets: those have a list of their own.
    const invites = await ctx.db.query('accessInvites').withIndex('holder', q => q.eq('holder', undefined)).order('desc').take(CONSOLE_ROWS)
    const held = await ctx.db.query('accessInvites').withIndex('heldUntil', q => q.gt('heldUntil', 0)).order('desc').take(CONSOLE_ROWS)
    const admissions = await ctx.db.query('accessAdmissions').withIndex('createdAt').order('desc').take(CONSOLE_ROWS)
    const memberTickets = await Promise.all(held.map(async (row) => {
      const id = ctx.db.normalizeId('user', row.holder!)
      const member = id ? await ctx.db.get('user', id) : null
      return {
        id: row._id as string,
        holder: row.holder!,
        email: member?.email ?? null,
        maxUses: row.maxUses,
        uses: row.uses,
        status: statusOf(row, now),
        expiresAt: row.heldUntil!,
        createdAt: row.createdAt,
      }
    }))
    return {
      memberTickets,
      invites: invites.map(row => ({
        id: row._id as string,
        kind: row.kind,
        label: row.label,
        maxUses: row.maxUses,
        uses: row.uses,
        status: statusOf(row, now),
        expiresAt: row.expiresAt ?? null,
        createdAt: row.createdAt,
      })),
      admissions: admissions.map(row => ({
        id: row._id as string,
        email: row.email,
        source: row.source,
        label: row.label ?? null,
        expiresAt: row.expiresAt,
        usedAt: row.usedAt ?? null,
        createdAt: row.createdAt,
      })),
    }
  },
})

/** At most this many rows an erasure batch touches. */
const FORGET_BATCH = 200

/**
 * Launch access's part of an account's erasure: the invitations by address
 * waiting for it, the ledger rows that name it, its member tickets, its
 * name on the ledger rows of the people those and its workspace invitations
 * admitted, and its name on the codes and links it made as an administrator. `true` while rows are left.
 */
export async function forgetAccess(ctx: MutationCtx, { userId, email }: { userId?: string, email?: string }): Promise<boolean> {
  let left = FORGET_BATCH
  const drop = async <T extends 'accessAdmissions' | 'accessRedemptions'>(table: T, rows: Array<Doc<T>>) => {
    for (const row of rows) await ctx.db.delete(table, row._id)
    left -= rows.length
  }
  if (email) {
    await forgetWaitlist(ctx, email)
    await drop('accessAdmissions', await ctx.db.query('accessAdmissions').withIndex('email', q => q.eq('email', email)).take(left))
    await drop('accessRedemptions', await ctx.db.query('accessRedemptions').withIndex('email', q => q.eq('email', email)).take(left))
  }
  if (userId) {
    await drop('accessRedemptions', await ctx.db.query('accessRedemptions').withIndex('userId', q => q.eq('userId', userId)).take(left))
    // The member's own tickets go: their label names the member, and nobody may use them after.
    for (const row of await ctx.db.query('accessInvites').withIndex('holder', q => q.eq('holder', userId)).take(left)) {
      await ctx.db.delete('accessInvites', row._id)
      left--
    }
    // The friends they admitted keep their ticket, without the member's name.
    for (const row of await ctx.db.query('accessRedemptions').withIndex('label_at', q => q.eq('label', memberLabel(userId))).take(left)) {
      await ctx.db.patch('accessRedemptions', row._id, { label: ERASED_MEMBER_LABEL })
      left--
    }
    // So do the people its workspace invitations admitted.
    for (const row of await ctx.db.query('accessRedemptions').withIndex('inviterId', q => q.eq('inviterId', userId)).take(left)) {
      await ctx.db.patch('accessRedemptions', row._id, { inviterId: undefined })
      left--
    }
    for (const row of await ctx.db.query('accessInvites').withIndex('createdBy', q => q.eq('createdBy', userId)).take(left)) {
      await ctx.db.patch('accessInvites', row._id, { createdBy: undefined })
      left--
    }
    for (const row of await ctx.db.query('accessAdmissions').withIndex('createdBy', q => q.eq('createdBy', userId)).take(left)) {
      await ctx.db.patch('accessAdmissions', row._id, { createdBy: undefined })
      left--
    }
  }
  return left <= 0
}
