import { defineTable } from 'convex/server'
import { v } from 'convex/values'

// Schema for the default plugins: passkey + emailOTP + admin + organization
// (+ convex plugin which pulls in jwt for Convex tokens + rateLimit).
// Core tables (user/session/account/verification) + passkey + rateLimit + jwks
// (required by jwt plugin used for Convex JWTs) + the admin plugin's role/ban
// fields and the organization plugin's workspace tables.
// No 2FA, no social OAuth, no extra user fields (username/phone/anon/etc)
// beyond lastLoginMethod's, the package's own `locale` and passkey-only's, no
// email/password specific beyond core account.
// Verified against `createSchema` from @convex-dev/better-auth with this plugin set,
// and held to the runtime plugins' fields by test/unit/adapter-plugins.test.ts.
export const tables = {
  user: defineTable({
    name: v.string(),
    email: v.string(),
    emailVerified: v.boolean(),
    image: v.optional(v.union(v.null(), v.string())),
    createdAt: v.number(),
    updatedAt: v.number(),
    // Admin plugin: app-wide role ('user' when unset) and ban state.
    role: v.optional(v.union(v.null(), v.string())),
    banned: v.optional(v.union(v.null(), v.boolean())),
    banReason: v.optional(v.union(v.null(), v.string())),
    banExpires: v.optional(v.union(v.null(), v.number())),
    // lastLoginMethod plugin: how the account last signed in (`passkey`,
    // `email-otp`), written on every sign-in.
    lastLoginMethod: v.optional(v.union(v.null(), v.string())),
    // The language the person reads in (a language tag, `de`, `pt-BR`):
    // set at sign-up and on a language switch; every email they get is
    // written in it (ACCOUNT_FIELDS, auth/plugins.ts).
    locale: v.optional(v.union(v.null(), v.string())),
    // Passkey-only accounts (auth/passkey-only.ts): whether the account
    // refuses sign-in codes, and the keyed hash of its recovery code.
    passkeyOnly: v.optional(v.union(v.null(), v.boolean())),
    recoveryCodeHash: v.optional(v.union(v.null(), v.string())),
    // The authenticator app (auth/two-factor.ts): whether a sign-in code
    // is followed by the app's code.
    twoFactorEnabled: v.optional(v.union(v.null(), v.boolean())),
    // The app shell's two marks (onboarding.ts): when the account finished
    // or skipped the first-run steps at /welcome, and when it dismissed the
    // activation checklist. Written only by the component's own functions.
    onboardedAt: v.optional(v.union(v.null(), v.number())),
    activationDismissedAt: v.optional(v.union(v.null(), v.number())),
    // The convex plugin's own field (a legacy link to an app users table).
    // Nothing here writes it, but the plugin declares it, so the schema does:
    // test/unit/adapter-plugins.test.ts holds every table's fields to the
    // runtime plugins'.
    userId: v.optional(v.union(v.null(), v.string())),
  })
    .index('email_name', ['email', 'name'])
    .index('name', ['name'])
    // The admin console's search (directory.ts).
    .searchIndex('search_email', { searchField: 'email' }),
  session: defineTable({
    expiresAt: v.number(),
    token: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    ipAddress: v.optional(v.union(v.null(), v.string())),
    userAgent: v.optional(v.union(v.null(), v.string())),
    userId: v.string(),
    // Admin plugin: who is impersonating this session, if anyone.
    impersonatedBy: v.optional(v.union(v.null(), v.string())),
    // Organization plugin: the session's active workspace.
    activeOrganizationId: v.optional(v.union(v.null(), v.string())),
    // Passkey-only: a recovery session, which may only save a passkey.
    passkeyRecovery: v.optional(v.union(v.null(), v.boolean())),
    // How the person signed in to this session (`passkey`, `email-otp`),
    // set once when it opens (SESSION_FIELDS, auth/plugins.ts).
    signInMethod: v.optional(v.union(v.null(), v.string())),
  })
    .index('expiresAt', ['expiresAt'])
    .index('expiresAt_userId', ['expiresAt', 'userId'])
    .index('token', ['token'])
    .index('userId', ['userId'])
    // The visits an administrator has open, ended with their own sessions (auth/session-end.ts).
    .index('impersonatedBy_expiresAt', ['impersonatedBy', 'expiresAt'])
    // listSessions filters by user then range-checks expiry.
    .index('userId_expiresAt', ['userId', 'expiresAt']),
  account: defineTable({
    accountId: v.string(),
    providerId: v.string(),
    userId: v.string(),
    accessToken: v.optional(v.union(v.null(), v.string())),
    refreshToken: v.optional(v.union(v.null(), v.string())),
    idToken: v.optional(v.union(v.null(), v.string())),
    accessTokenExpiresAt: v.optional(v.union(v.null(), v.number())),
    refreshTokenExpiresAt: v.optional(v.union(v.null(), v.number())),
    scope: v.optional(v.union(v.null(), v.string())),
    password: v.optional(v.union(v.null(), v.string())),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('accountId', ['accountId'])
    .index('accountId_providerId', ['accountId', 'providerId'])
    .index('accountId_providerId_userId', ['accountId', 'providerId', 'userId'])
    .index('providerId_userId', ['providerId', 'userId'])
    .index('userId', ['userId']),
  verification: defineTable({
    identifier: v.string(),
    value: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('expiresAt', ['expiresAt'])
    .index('identifier', ['identifier'])
    // A device the authenticator app trusts holds its account's id here (`trust-device-…`): its erasure finds it by it.
    .index('value', ['value']),
  rateLimit: defineTable({
    key: v.string(),
    count: v.number(),
    lastRequest: v.number(),
  })
    .index('key', ['key'])
    // Maintenance: rows idle past their window (maintenance.ts).
    .index('lastRequest', ['lastRequest']),
  // Passkey table (enabled by default in our wrapper via defaultPasskey plugin)
  passkey: defineTable({
    name: v.optional(v.union(v.null(), v.string())),
    publicKey: v.string(),
    userId: v.string(),
    credentialID: v.string(),
    counter: v.number(),
    deviceType: v.string(),
    backedUp: v.boolean(),
    transports: v.optional(v.union(v.null(), v.string())),
    createdAt: v.optional(v.union(v.null(), v.number())),
    aaguid: v.optional(v.union(v.null(), v.string())),
  })
    .index('credentialID', ['credentialID'])
    .index('userId', ['userId']),
  // The authenticator app's secret and backup codes, both encrypted under
  // the auth secret (two-factor plugin), and the lockout after wrong codes.
  twoFactor: defineTable({
    secret: v.string(),
    backupCodes: v.string(),
    userId: v.string(),
    verified: v.optional(v.union(v.null(), v.boolean())),
    failedVerificationCount: v.optional(v.union(v.null(), v.number())),
    lockedUntil: v.optional(v.union(v.null(), v.number())),
  })
    .index('secret', ['secret'])
    .index('userId', ['userId']),
  // JWKS table is required by the @convex-dev/better-auth convex plugin (always adds jwt plugin for Convex JWT issuance)
  jwks: defineTable({
    publicKey: v.string(),
    privateKey: v.string(),
    createdAt: v.number(),
    expiresAt: v.optional(v.union(v.null(), v.number())),
    alg: v.optional(v.union(v.null(), v.string())),
    crv: v.optional(v.union(v.null(), v.string())),
  }),
  // Organization plugin: workspaces, memberships, and invitations.
  organization: defineTable({
    name: v.string(),
    slug: v.string(),
    logo: v.optional(v.union(v.null(), v.string())),
    createdAt: v.number(),
    metadata: v.optional(v.union(v.null(), v.string())),
  })
    .index('name', ['name'])
    .index('slug', ['slug'])
    // The admin console's search (directory.ts).
    .searchIndex('search_name', { searchField: 'name' }),
  member: defineTable({
    organizationId: v.string(),
    userId: v.string(),
    role: v.string(),
    createdAt: v.number(),
  })
    .index('organizationId', ['organizationId'])
    // Compound index beyond the generated set: serves the frequent
    // "membership of user X in workspace Y" lookup (requireMember).
    .index('organizationId_userId', ['organizationId', 'userId'])
    // The members with one role, whatever the workspace's size: who a permission reaches.
    .index('organizationId_role', ['organizationId', 'role'])
    .index('userId', ['userId'])
    .index('role', ['role']),
  // The roles a workspace made (roles.ts), under the plugin's names: its
  // access control reads `role` and `permission` when one of its routes
  // checks a member.
  organizationRole: defineTable({
    organizationId: v.string(),
    // What a membership or an invitation holds: an id, never the name.
    role: v.string(),
    // What people read.
    name: v.string(),
    // What it lets its holder do: the app's permissions and the package's.
    permissions: v.array(v.string()),
    // The plugin's own statements for it, derived from `permissions` (pluginStatements).
    permission: v.string(),
    createdAt: v.number(),
    updatedAt: v.optional(v.union(v.null(), v.number())),
  })
    .index('organizationId_role', ['organizationId', 'role']),
  invitation: defineTable({
    organizationId: v.string(),
    email: v.string(),
    role: v.optional(v.union(v.null(), v.string())),
    status: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
    inviterId: v.string(),
  })
    .index('organizationId', ['organizationId'])
    .index('email', ['email'])
    // The open invitations of a workspace, and of an address, however many were answered (workspaces.ts).
    .index('organizationId_status', ['organizationId', 'status'])
    .index('email_status', ['email', 'status'])
    .index('role', ['role'])
    .index('status', ['status'])
    .index('inviterId', ['inviterId'])
    // Maintenance: pending invitations long past their expiry.
    .index('status_expiresAt', ['status', 'expiresAt']),
}

/**
 * The devices each account signed in from (see `devices.ts`): a keyed hash
 * of the device's fingerprint (its browser, system and network range),
 * never the fingerprint, so a sign-in from a device the account has not
 * used before is told apart and alerted. Pruned a year after a device was
 * last seen; the account's last leaves a row with nothing of the device.
 */
export const deviceTables = {
  knownDevices: defineTable({
    userId: v.string(),
    /** HMAC of the browser, the system and the network range, under the auth secret and bound to the account. */
    fingerprint: v.string(),
    /** HMAC of the browser and the system alone: the one-email-a-day rule's key, which a new network range keeps. */
    device: v.string(),
    /** The browser and system names, for the Alerts section ("Chrome on macOS"); each absent when unknown. */
    browser: v.optional(v.string()),
    os: v.optional(v.string()),
    firstSeenAt: v.number(),
    lastSeenAt: v.number(),
    /** Set when its first sign-in was alerted: a new device, or a recovery. */
    alertedAt: v.optional(v.number()),
    /** Its alert's sign-in was a recovery code's. */
    recovery: v.optional(v.boolean()),
    /** When its alert went out by email; the one-email-a-day rule reads it. */
    emailedAt: v.optional(v.number()),
    /** The session its alert's sign-in opened, so the Alerts section can sign it out. */
    sessionId: v.optional(v.string()),
    /** Every session the device opened from its alert on, oldest first and bounded, so all of them can be signed out. */
    sessionIds: v.optional(v.array(v.string())),
  })
    .index('userId_fingerprint', ['userId', 'fingerprint'])
    .index('userId_device_emailedAt', ['userId', 'device', 'emailedAt'])
    .index('userId_alertedAt', ['userId', 'alertedAt'])
    .index('lastSeenAt', ['lastSeenAt']),
}

/**
 * Export and erasure (see `account.ts`). `accountErasures` holds an
 * account's or a workspace's erasure while it runs (`account.forget`): the participant it
 * is at, the workspaces it deletes and the address its email-keyed
 * participants erase by, deleted once the last one finished.
 * `accountExports` holds each data export: the file in the component's
 * storage, deleted when its link expires, and the row a day longer, which
 * the export limit counts. `accountExportParts` holds the zip parts that
 * bundle the account's files beside it, each deleted with the export's file.
 * `accountDeletions` holds a deletion that waits out its grace period,
 * until it is cancelled or the erasure removes it.
 */
export const accountTables = {
  /** The slugs kept from other workspaces: those given up (slugs.ts). */
  workspaceSlugs: defineTable({
    /** Lower-cased. */
    slug: v.string(),
    /** The workspace it still leads to; absent once that is deleted, or when two lay claim to it. */
    workspaceId: v.optional(v.id('organization')),
  }).index('slug', ['slug']),
  /**
   * Each workspace's invite link, one at a time (workspaces.ts): whoever
   * opens it joins as a member, until it ends, its uses run out or someone
   * closes it, which deletes the row.
   */
  workspaceInviteLinks: defineTable({
    workspaceId: v.string(),
    /** The keyed hash of the link's token (`inviteHash`); the token itself is never stored. */
    tokenHash: v.string(),
    /** The member who made it: the link works while they hold `members:manage`. */
    createdBy: v.string(),
    /** What the token is derived from, with the workspace: the owner's page reads the link again without the database keeping it. */
    createdAt: v.number(),
    expiresAt: v.number(),
    maxUses: v.number(),
    /** How many people joined through it. */
    uses: v.number(),
  })
    .index('workspaceId', ['workspaceId'])
    .index('tokenHash', ['tokenHash'])
    .index('createdBy', ['createdBy'])
    // Maintenance: links long past their end.
    .index('expiresAt', ['expiresAt']),
  /** The addresses an account moved away from: what was kept by one of them alone is still the account's (addresses.ts). */
  accountAddresses: defineTable({
    userId: v.string(),
    /** The address it left, lower-cased. */
    email: v.string(),
    /** When it left it: what came from the address later is someone else's. */
    until: v.number(),
  })
    .index('userId', ['userId'])
    .index('email', ['email']),
  accountErasures: defineTable({
    /** The account's id; absent for an erasure by address alone (`account.forget` with only `email`), and for a workspace's. */
    userId: v.optional(v.string()),
    /** The address, lower-cased, for the participants that erase by it. */
    email: v.optional(v.string()),
    /** The addresses the account moved away from, still to erase by: each takes a round of its own through the participants. */
    former: v.optional(v.array(v.string())),
    /** The former address of the round under way; absent in the first, which erases by `email`. */
    round: v.optional(v.string()),
    /** The workspace a deleted workspace's erasure is for, alone in `deleted`. */
    workspaceId: v.optional(v.string()),
    /** The app's part deletes the provider customer, and then the records it is found by, which this part leaves to it. */
    appBilling: v.optional(v.boolean()),
    /** The workspaces deleted with the account: its personal one, and any it was the only member of. */
    deleted: v.array(v.string()),
    /** The workspaces the account leaves, others staying. */
    left: v.array(v.string()),
    /** The participant it is at (`ACCOUNT_DATA_SOURCES`'s key, or `done`). */
    step: v.string(),
    /** Failed runs of that participant in a row. */
    attempts: v.number(),
    /** The app's `'event:recorded'` hook, by its handle, for the event a stopped erasure records. */
    forward: v.optional(v.string()),
    /** The pseudonym the account's id becomes in the rows that keep one, the same in all of them. */
    alias: v.string(),
    startedAt: v.number(),
    /** Why the latest run failed. */
    error: v.optional(v.string()),
    /** When it gave up on a participant that kept failing; it resumes when `forget` runs for it again. */
    failedAt: v.optional(v.number()),
  })
    .index('userId', ['userId'])
    .index('email', ['email'])
    .index('workspaceId', ['workspaceId'])
    .index('failedAt', ['failedAt']),
  /**
   * The app's part of an erasure (the billing customer, the email contact,
   * an app's own source) that gave up on a participant: the plan it ran,
   * kept so a retry erases what it was meant to, though the component's
   * part finished and the account's workspaces are gone. Deleted once
   * every participant finished.
   */
  accountErasureFailures: defineTable({
    userId: v.optional(v.string()),
    email: v.optional(v.string()),
    workspaceId: v.optional(v.string()),
    deleted: v.array(v.string()),
    left: v.array(v.string()),
    /** The participants that finished, which a retry skips. */
    done: v.array(v.string()),
    /** The participants that gave up. */
    failed: v.array(v.string()),
    /** The rounds of retries it has run. */
    rounds: v.number(),
    failedAt: v.number(),
  })
    .index('userId', ['userId'])
    .index('email', ['email'])
    .index('workspaceId', ['workspaceId'])
    .index('failedAt', ['failedAt']),
  accountExports: defineTable({
    userId: v.string(),
    /** The file, once written; gone once the link expired. */
    storageId: v.optional(v.id('_storage')),
    createdAt: v.number(),
    /** When the link stops working and the file is deleted. */
    expiresAt: v.number(),
  })
    .index('userId_createdAt', ['userId', 'createdAt'])
    .index('createdAt', ['createdAt'])
    // The orphan sweep keeps an export's file: it is found by its id.
    .index('storageId', ['storageId']),
  accountExportParts: defineTable({
    exportId: v.id('accountExports'),
    userId: v.string(),
    /** One zip of the account's files; deleted with the export's own file. */
    storageId: v.id('_storage'),
    /** The zip's size in bytes, and how many files it holds. */
    bytes: v.number(),
    files: v.number(),
    createdAt: v.number(),
  })
    .index('exportId', ['exportId'])
    .index('userId', ['userId'])
    .index('createdAt', ['createdAt'])
    // The orphan sweep keeps a part: it is found by its id.
    .index('storageId', ['storageId']),
  accountDeletions: defineTable({
    userId: v.string(),
    requestedAt: v.number(),
    /** When the erasure runs, unless it is cancelled before. */
    deletesAt: v.number(),
    /** SHA-256 (hex) of the token in the "keep my account" link, which works without a sign-in. */
    tokenHash: v.string(),
  })
    .index('userId', ['userId'])
    .index('deletesAt', ['deletesAt'])
    .index('tokenHash', ['tokenHash']),
}

/** A consent decision, as the `consents` table stores it. */
export const vConsent = v.object({
  userId: v.optional(v.string()),
  /** SHA-256 of the lower-cased address, for a decision given before the account existed. */
  emailHash: v.optional(v.string()),
  kind: v.string(),
  version: v.string(),
  /** `true` a grant, `false` a withdrawal. */
  granted: v.boolean(),
  at: v.number(),
  /** Where it came from: `sign-up`, `prompt`, `settings`, `waitlist` or `topic`. */
  source: v.string(),
  /** The words the person agreed to, when the form showed its own (the launch-news box). */
  text: v.optional(v.string()),
  /** What the decision came with: `checkout:<id>` for a topic's soft opt-in at checkout. */
  reference: v.optional(v.string()),
})

/**
 * The consent ledger (see `consents.ts`): one row per decision, a grant or a
 * withdrawal, of one kind at one version, never overwritten, so the history
 * stays readable. A row belongs to an account (`userId`) or, before sign-up,
 * to a hash of the address (`emailHash`), and moves to the account when it
 * signs up.
 */
export const consentTables = {
  consents: defineTable(vConsent)
    .index('userId_kind_at', ['userId', 'kind', 'at'])
    .index('userId_at', ['userId', 'at'])
    .index('emailHash_at', ['emailHash', 'at']),
}
