import { defineTable } from 'convex/server'
import { v } from 'convex/values'

/**
 * Launch access (see `access.ts`): the phase an administrator set, the
 * invite codes and access links (a keyed hash of each, never the code), the
 * invitations by address an administrator made, and the redemption ledger
 * that says which ticket admitted each account. `accessSettings` holds one
 * row, the phase, absent until an administrator first changes it.
 */
export const accessTables = {
  accessSettings: defineTable({
    phase: v.string(),
    updatedAt: v.number(),
  }),
  /** When the next invitation email may go: "Email them" books its emails one after another, about a hundred an hour. One row at most. */
  accessEmailPace: defineTable({
    nextAt: v.number(),
  }),
  accessInvites: defineTable({
    kind: v.union(v.literal('code'), v.literal('link')),
    /** The keyed hash of the normalized code or token (`inviteHash`). */
    tokenHash: v.string(),
    /**
     * The version of the `AUTH_SECRET` entry the hash is keyed with (`0` for a plain secret):
     * set when the row is written or re-keyed, so a retirement can count the rows still under an
     * older one. Absent on a row from before it was kept, which reads as older.
     */
    keyVersion: v.optional(v.number()),
    label: v.string(),
    maxUses: v.number(),
    uses: v.number(),
    expiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    /** The administrator who made it; absent for one made by server code. */
    createdBy: v.optional(v.string()),
    /**
     * The member a member ticket belongs to (`access.memberTickets`): an access link the member
     * reads back and shares while the app is closed. Its token is derived from the member and its
     * expiry under the auth secret, so only the hash is kept, as for any link.
     */
    holder: v.optional(v.string()),
    /**
     * A member ticket's `expiresAt` again, so the Access tab lists the member tickets apart and
     * the maintenance sweep removes each 30 days after it ended. Absent on an administrator's code or link.
     */
    heldUntil: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('tokenHash', ['tokenHash'])
    .index('createdAt', ['createdAt'])
    .index('createdBy', ['createdBy'])
    .index('holder', ['holder', 'createdAt'])
    .index('heldUntil', ['heldUntil'])
    .index('revokedAt_keyVersion', ['revokedAt', 'keyVersion']),
  accessAdmissions: defineTable({
    /** The address, trimmed and lower-cased. */
    email: v.string(),
    source: v.union(v.literal('invitation'), v.literal('waitlist')),
    label: v.optional(v.string()),
    expiresAt: v.number(),
    createdBy: v.optional(v.string()),
    createdAt: v.number(),
    /** Set once the address signed up with it. */
    usedAt: v.optional(v.number()),
  })
    .index('email', ['email'])
    .index('createdAt', ['createdAt'])
    .index('createdBy', ['createdBy']),
  accessRedemptions: defineTable({
    /** The address that signed up, until the account it made is attached. */
    email: v.optional(v.string()),
    userId: v.optional(v.string()),
    ticket: v.string(),
    label: v.optional(v.string()),
    inviteId: v.optional(v.id('accessInvites')),
    /** For a workspace invitation: the account that sent it, whose share of sign-ups it counts against. */
    inviterId: v.optional(v.string()),
    at: v.number(),
  })
    .index('email', ['email'])
    .index('userId', ['userId'])
    .index('inviteId', ['inviteId'])
    .index('inviterId', ['inviterId'])
    .index('label_at', ['label', 'at']),
}

/**
 * The waitlist (see `waitlist.ts`): one entry per verified address, the
 * join a person has begun but not yet proven with a code (`waitlistJoins`,
 * gone within a day), a count per status for the Waitlist tab, the
 * decisions kept about declined people whose entry is gone
 * (`waitlistDeclines`), and the email provider's segment and topic the
 * launch-news mirror writes to. The order people wait in lives in the
 * nested `waitlistRank` aggregate.
 */
export const waitlistTables = {
  waitlistEntries: defineTable({
    /** The address, trimmed and lower-cased. */
    email: v.string(),
    /** Its domain, for the tab's filter. */
    domain: v.string(),
    status: v.union(v.literal('waiting'), v.literal('admitted'), v.literal('declined'), v.literal('joined')),
    /** Where it came from: `sign-in`, or the form's `source`. */
    source: v.string(),
    /** The answers to the app's questions, by question. */
    answers: v.optional(v.record(v.string(), v.string())),
    locale: v.optional(v.string()),
    note: v.optional(v.string()),
    /** When the code proved the address. */
    verifiedAt: v.number(),
    /**
     * The state of its contact at the email provider; absent without launch
     * news. Whether the person ticked the launch-news box, when, and the
     * words they agreed to live on the consent ledger alone.
     */
    mirror: v.optional(v.union(v.literal('pending'), v.literal('synced'), v.literal('drift'), v.literal('skipped'))),
    mirrorError: v.optional(v.string()),
    mirrorAt: v.optional(v.number()),
    /** The entry whose link this one joined through. */
    referredBy: v.optional(v.id('waitlistEntries')),
    /**
     * The mailbox behind the address (`mailboxOf`: no `+label`, no dots), so
     * a second address of one mailbox earns its sharer nothing. Absent on
     * entries made before it was kept.
     */
    mailbox: v.optional(v.string()),
    /** Friends that count for it, up to the cap. */
    boost: v.number(),
    /** How far it moved the entry it came through up the line, in the queue key's milliseconds; taken back with it. */
    creditedMs: v.optional(v.number()),
    /** How far up the line it started, for coming through a friend's link, in the queue key's milliseconds. */
    welcomeMs: v.optional(v.number()),
    /** The key it holds in the rank aggregate while it waits. */
    rankKey: v.optional(v.number()),
    admittedAt: v.optional(v.number()),
    declinedAt: v.optional(v.number()),
    declinedFor: v.optional(v.literal('abuse')),
    joinedAt: v.optional(v.number()),
  })
    .index('email', ['email'])
    .index('mailbox', ['mailbox'])
    .index('status_verifiedAt', ['status', 'verifiedAt'])
    .index('mirror_mirrorAt', ['mirror', 'mirrorAt']),
  waitlistJoins: defineTable({
    email: v.string(),
    /** The key `joinWaitlist` handed the browser that began the join: only a code check that carries it applies the join. */
    key: v.optional(v.string()),
    answers: v.optional(v.record(v.string(), v.string())),
    launchNews: v.optional(v.object({ text: v.string() })),
    source: v.string(),
    /** The share code of the friend whose link it came through. */
    ref: v.optional(v.string()),
    locale: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('email', ['email'])
    .index('createdAt', ['createdAt']),
  /**
   * A declined person who left the list or had their data erased: the
   * decision alone, so joining again is still declined. Never the address,
   * the answers or the note. Gone a year after it was kept
   * (`WAITLIST_DECLINE_RETENTION_MS`), or once an administrator invites the
   * address.
   */
  waitlistDeclines: defineTable({
    /** The keyed hash of the normalized address (`declineKeys`), under the current `AUTH_SECRET` when it was kept or last matched. */
    key: v.string(),
    declinedFor: v.optional(v.literal('abuse')),
    /** When an administrator declined the entry; absent for an entry that did not say. */
    declinedAt: v.optional(v.number()),
  }).index('key', ['key']),
  /** A person who left the list whose launch-news contact the provider still has: kept until it is removed there. */
  waitlistRemovals: defineTable({
    email: v.string(),
    /** When its removal was last asked for. */
    at: v.number(),
  })
    .index('email', ['email'])
    .index('at', ['at']),
  waitlistStats: defineTable({
    status: v.string(),
    count: v.number(),
  }).index('status', ['status']),
  waitlistSettings: defineTable({
    /** The provider's segment and topic for launch news, found or made on the first mirror. */
    segmentId: v.optional(v.string()),
    topicId: v.optional(v.string()),
    /** The entry whose job is making them, and since when: any other waits for it. */
    audienceClaim: v.optional(v.object({ entryId: v.string(), at: v.number() })),
    /**
     * The next wave an administrator planned: how many people it takes from
     * the front of the line, and when it opens if a date is set. Each
     * waiting person reads only whether they are in it, never its size.
     */
    wave: v.optional(v.object({ size: v.number(), opensAt: v.optional(v.number()) })),
    updatedAt: v.number(),
  }),
}
