import type { NamedTableInfo, OrderedQuery, paginationOptsValidator, QueryInitializer } from 'convex/server'
import { type Infer, v } from 'convex/values'
import type { DataModel, Doc, TableNames } from './_generated/dataModel.js'
import { query, type QueryCtx } from './_generated/server.js'
import type { AccountDataSourceKey } from '../../auth/account/data.js'
import { addressDigest } from '../../access/waitlist/rules.js'
import { exportedConsent } from './consents.js'
import { isDelivered } from './gifts.js'
import { exportedNotification } from './notifications.js'
import { administratorActs } from './parties.js'
import { exportedReferral } from './referrals.js'
import { exportedDecision, exportedReport } from './reports.js'
import { madeRole } from './roles.js'
import { exportedFile } from './storage.js'

/**
 * An account's export, list by list: what the component keeps of a person
 * where there can be many of it. `account.exportData` answers the account
 * itself and names the lists; {@link exportPage} answers one page of one, so
 * no list is cut by what a transaction may read. The app reads each to its
 * end and writes the file (src/convex/auth/account/export.ts).
 */

/** What one page reads at most: a file, a message or a job may be large. */
const PAGE_BYTES = 4 * 1024 * 1024

/** An address the account had, and when it left it (addresses.ts). */
export const vFormer = v.object({ email: v.string(), until: v.number() })

/** Whose data an export reads: the account, its address and the ones it had before, and the workspaces it is the only member of. */
const vPerson = v.object({ userId: v.string(), email: v.string(), former: v.optional(v.array(vFormer)), ownedAlone: v.array(v.string()) })

/** Whose data an export reads. */
type Person = Infer<typeof vPerson>

/** One read of a list: a page of an index, its rows as the export carries them; with `until`, those from before then alone. */
type Read = (ctx: QueryCtx, options: Infer<typeof paginationOptsValidator>, until?: number) => Promise<{ page: unknown[], isDone: boolean, continueCursor: string }>

/** One list of the export: the participant it belongs to, and the reads that yield it for a person. */
interface ExportList {
  source: AccountDataSourceKey
  reads: (person: Person) => Read[]
  /** The reads by an address alone: for the account's, and for each it had before. */
  byAddress?: (email: string) => Read[]
}

/** A row as an export carries it: its own fields, without the store's. */
function exported<T extends { _id: unknown, _creationTime: unknown }>(row: T): Omit<T, '_id' | '_creationTime'> {
  const { _id, _creationTime, ...fields } = row
  return fields
}

/** One read: the pages of `table` that `rowsOf` picks through an index, each row through `carry`; a row it answers `null` for stays out. */
function read<Table extends TableNames>(
  table: Table,
  rowsOf: (rows: QueryInitializer<NamedTableInfo<DataModel, Table>>) => OrderedQuery<NamedTableInfo<DataModel, Table>> | Promise<OrderedQuery<NamedTableInfo<DataModel, Table>>>,
  carry: (row: Doc<Table>, ctx: QueryCtx) => unknown = row => exported(row as { _id: unknown, _creationTime: unknown }),
): Read {
  return async (ctx, options, until = Infinity) => {
    const { page, isDone, continueCursor } = await (await rowsOf(ctx.db.query(table))).paginate(options)
    const rows = await Promise.all((page as Array<Doc<Table>>).filter(row => row._creationTime <= until).map(row => carry(row, ctx)))
    return { page: rows.filter(row => row !== null), isDone, continueCursor }
  }
}

/** The account's billing entities: itself, and the workspaces it is the only member of. */
const entitiesOf = ({ userId, ownedAlone }: Person): string[] => [userId, ...ownedAlone]

/** A gift as its recipient sees it (`gifts.listByEmail`): without the purchaser's account, address and billing. */
function giftReceived(row: Doc<'billingGifts'>) {
  if (!isDelivered(row)) return null
  const { discountId: _discount, purchaserEmail: _email, purchaserUserId: _user, purchaserEntityId: _entity, billingCustomerId: _customer, billingOrderId: _order, giftProductId: _product, amount: _amount, currency: _currency, ...gift } = row
  return exported(gift)
}

/** A message to the app, without who on the team answered it. */
const contactMessage = ({ ref: _ref, repliedBy: _by, ...row }: Doc<'contactMessages'>) => exported(row)
const inboundMessage = ({ repliedBy: _by, ...row }: Doc<'inboundMessages'>) => exported(row)

/** A session of the person's, without its token. An administrator's visit is not one: its address and browser are the administrator's. */
const ownSession = ({ token: _token, ...row }: Doc<'session'>) => (row.impersonatedBy ? null : exported(row))

/** An event about the account, as its activity list tells it: that an administrator acted, never which one. */
function ownActivity({ actorId, impersonatorId, ...row }: Doc<'auditEvents'>) {
  const actor = administratorActs({ ...row, actorId }) ? { administrator: true } : { actorId }
  return { ...exported(row), ...actor, impersonated: impersonatorId !== undefined }
}

/** A role as a person reads it: the name of one the workspace made, with what it lets them do. */
async function roleWords(ctx: QueryCtx, organizationId: string, role: string) {
  const made = await madeRole(ctx, organizationId, role)
  return made ? { role: made.name, permissions: made.permissions } : { role }
}

/** A workspace the account belongs to, with its role. */
async function membership(member: Doc<'member'>, ctx: QueryCtx) {
  const id = ctx.db.normalizeId('organization', member.organizationId)
  const workspace = id ? await ctx.db.get('organization', id) : null
  return { id: member.organizationId, name: workspace?.name ?? null, slug: workspace?.slug ?? null, ...await roleWords(ctx, member.organizationId, member.role), joinedAt: member.createdAt }
}

/** An invitation to a workspace, with the role it gives. */
const invitation = async (row: Doc<'invitation'>, ctx: QueryCtx) =>
  ({ ...exported(row), ...(row.role ? await roleWords(ctx, row.organizationId, row.role) : {}) })

/**
 * Every list of an account's export, by the name the file gives it, in the
 * order the app reads them: the newest rows first, and the lists that can
 * grow large last. Never a code, a token, a key or a secret, and never who
 * someone else is: a carrier leaves those out, and the participant's
 * `leftOut` (`ACCOUNT_DATA_SOURCES`) says so.
 *
 * @internal
 */
export const EXPORT_LISTS = {
  sessions: { source: 'auth', reads: ({ userId }) => [read('session', rows => rows.withIndex('userId', q => q.eq('userId', userId)).order('desc'), ownSession)] },
  signInMethods: { source: 'auth', reads: ({ userId }) => [read('account', rows => rows.withIndex('userId', q => q.eq('userId', userId)), ({ accessToken: _a, refreshToken: _r, idToken: _i, password: _p, ...row }) => exported(row))] },
  passkeys: { source: 'auth', reads: ({ userId }) => [read('passkey', rows => rows.withIndex('userId', q => q.eq('userId', userId)), ({ publicKey: _key, credentialID: _credential, counter: _counter, ...row }) => exported(row))] },
  authenticatorApps: { source: 'auth', reads: ({ userId }) => [read('twoFactor', rows => rows.withIndex('userId', q => q.eq('userId', userId)), ({ secret: _secret, backupCodes: _codes, ...row }) => exported(row))] },
  // Without the bare row that says only that the account signed in before (devices.ts).
  knownDevices: { source: 'knownDevices', reads: ({ userId }) => [read('knownDevices', rows => rows.withIndex('userId_fingerprint', q => q.eq('userId', userId).gt('fingerprint', '')), ({ browser, os, firstSeenAt, lastSeenAt, alertedAt }) => ({ browser: browser ?? null, os: os ?? null, firstSeenAt, lastSeenAt, alertedAt: alertedAt ?? null }))] },
  connectedApps: { source: 'agents', reads: ({ userId }) => [read('agentConnections', rows => rows.withIndex('by_userId', q => q.eq('userId', userId)).order('desc'), ({ app, workspaceId, permissions, createdAt, lastUsedAt, expiresAt }) => ({ app: app.name, host: app.host ?? null, workspaceId, permissions, createdAt, lastUsedAt, expiresAt }))] },
  workspaces: { source: 'workspaces', reads: ({ userId }) => [read('member', rows => rows.withIndex('userId', q => q.eq('userId', userId)), membership)] },
  invitationsSent: { source: 'workspaces', reads: ({ userId }) => [read('invitation', rows => rows.withIndex('inviterId', q => q.eq('inviterId', userId)).order('desc'), invitation)] },
  inviteLinks: { source: 'workspaces', reads: ({ userId }) => [read('workspaceInviteLinks', rows => rows.withIndex('createdBy', q => q.eq('createdBy', userId)), ({ workspaceId, createdAt, expiresAt, maxUses, uses }) => ({ workspaceId, createdAt, expiresAt, maxUses, uses }))] },
  invitationsReceived: { source: 'workspaces', reads: () => [], byAddress: email => [read('invitation', rows => rows.withIndex('email', q => q.eq('email', email)).order('desc'), invitation)] },
  // The invitations to the closed app an administrator made for the address, the tickets that admitted the account, and its own to give away.
  accessInvitations: { source: 'access', reads: () => [], byAddress: email => [read('accessAdmissions', rows => rows.withIndex('email', q => q.eq('email', email)).order('desc'), ({ createdBy: _by, ...row }) => exported(row))] },
  accessTickets: { source: 'access', reads: ({ userId }) => [read('accessRedemptions', rows => rows.withIndex('userId', q => q.eq('userId', userId)).order('desc'), ({ inviteId: _invite, inviterId: _inviter, ...row }) => exported(row))] },
  memberTickets: { source: 'access', reads: ({ userId }) => [read('accessInvites', rows => rows.withIndex('holder', q => q.eq('holder', userId)).order('desc'), ({ uses, maxUses, createdAt, expiresAt, revokedAt }) => ({ uses, maxUses, createdAt, expiresAt: expiresAt ?? null, revokedAt: revokedAt ?? null }))] },
  waitlist: { source: 'access', reads: () => [], byAddress: email => [read('waitlistEntries', rows => rows.withIndex('email', q => q.eq('email', email)), ({ email: address, status, source, answers, locale, verifiedAt, admittedAt, declinedAt, joinedAt }) => ({ email: address, status, source, answers: answers ?? null, locale: locale ?? null, verifiedAt, admittedAt: admittedAt ?? null, declinedAt: declinedAt ?? null, joinedAt: joinedAt ?? null }))] },
  consents: {
    source: 'consents',
    reads: ({ userId }) => [read('consents', rows => rows.withIndex('userId_at', q => q.eq('userId', userId)).order('desc'), exportedConsent)],
    // What its address agreed to before it had an account.
    byAddress: email => [
      read('consents', async (rows) => {
        const emailHash = await addressDigest(email)
        return rows.withIndex('emailHash_at', q => q.eq('emailHash', emailHash)).order('desc')
      }, exportedConsent),
    ],
  },
  referrals: { source: 'referrals', reads: ({ userId }) => [read('referrals', rows => rows.withIndex('referrerId_claimedAt', q => q.eq('referrerId', userId)).order('desc'), exportedReferral)] },
  // The billing records of its entities.
  billing: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingEntitlements', rows => rows.withIndex('userId', q => q.eq('userId', entityId)))) },
  billingCustomers: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingCustomers', rows => rows.withIndex('entityId_provider', q => q.eq('entityId', entityId)))) },
  billingSubscriptions: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingSubscriptions', rows => rows.withIndex('entityId_endedAt', q => q.eq('entityId', entityId)).order('desc'))) },
  billingScheduledChanges: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingSubscriptionChanges', rows => rows.withIndex('userId', q => q.eq('userId', entityId)).order('desc'))) },
  billingPlannedChanges: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingPlannedChanges', rows => rows.withIndex('entityId', q => q.eq('entityId', entityId)))) },
  billingTrials: { source: 'billing', reads: ({ userId }) => [read('billingTrials', rows => rows.withIndex('ownerUserId', q => q.eq('ownerUserId', userId)).order('desc'))] },
  billingFreeMonths: { source: 'billing', reads: ({ userId }) => [read('billingFreeMonths', rows => rows.withIndex('userId', q => q.eq('userId', userId)))] },
  billingSaveOffers: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingSaveOffers', rows => rows.withIndex('entityId_madeAt', q => q.eq('entityId', entityId)).order('desc'))) },
  billingCheckouts: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingCheckouts', rows => rows.withIndex('entityId_productId_status', q => q.eq('entityId', entityId)).order('desc'), ({ provider, productId, status, createdAt, completedAt, orderId }) => ({ provider, entityId, productId, status, createdAt, completedAt: completedAt ?? null, orderId: orderId ?? null }))) },
  billingOrders: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingOrders', rows => rows.withIndex('entityId_paidAt', q => q.eq('entityId', entityId)).order('desc'))) },
  billingReversals: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingReversals', rows => rows.withIndex('entityId_createdAt', q => q.eq('entityId', entityId)).order('desc'), ({ requestedBy: _by, ...row }) => exported(row))) },
  billingCreditGrants: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingCreditGrants', rows => rows.withIndex('userId_meterId', q => q.eq('userId', entityId)).order('desc'))) },
  billingOwnedPacks: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingOwnedPacks', rows => rows.withIndex('entityId_endedAt', q => q.eq('entityId', entityId)).order('desc'))) },
  // The proofs of the account, and those of its entities that name no account.
  billingRenewalConsents: {
    source: 'billingProofs',
    reads: person => [
      read('billingRenewalConsents', rows => rows.withIndex('userId', q => q.eq('userId', person.userId)).order('desc')),
      ...entitiesOf(person).map(entityId => read('billingRenewalConsents', rows => rows.withIndex('entityId', q => q.eq('entityId', entityId)).order('desc'), row => (row.userId === undefined ? exported(row) : null))),
    ],
  },
  billingWithdrawals: { source: 'billingProofs', reads: ({ userId }) => [read('billingWithdrawals', rows => rows.withIndex('userId', q => q.eq('userId', userId)).order('desc'))] },
  // The recipient's own account and workspace ids are theirs, not the purchaser's, as the sent-gift listing keeps them.
  billingCancellations: { source: 'billingProofs', reads: () => [], byAddress: email => [read('billingCancellations', rows => rows.withIndex('email', q => q.eq('email', email)).order('desc'))] },
  giftsBought: { source: 'gifts', reads: ({ userId }) => [read('billingGifts', rows => rows.withIndex('purchaserUserId_createdAt', q => q.eq('purchaserUserId', userId)).order('desc'), ({ discountId: _discount, claimedByUserId: _claimer, claimedEntityId: _claimed, claimingUserId: _claiming, claimingEntityId: _claimingEntity, ...row }) => exported(row))] },
  giftsReceived: { source: 'gifts', reads: () => [], byAddress: email => (['paid', 'claimed'] as const).map(status => read('billingGifts', rows => rows.withIndex('recipientEmail_status', q => q.eq('recipientEmail', email).eq('status', status)).order('desc'), giftReceived)) },
  // The content it reported in a click, the notices sent from its address, and the decisions on content it wrote.
  contentReports: { source: 'reports', reads: ({ userId }) => [read('reports', rows => rows.withIndex('reporterId_subject_status', q => q.eq('reporterId', userId)).order('desc'), exportedReport)] },
  contentNotices: { source: 'reports', reads: () => [], byAddress: email => [read('reports', rows => rows.withIndex('notifierEmail', q => q.eq('notifier.email', email)).order('desc'), async (row, ctx) => ({ ...await exportedReport(row, ctx), url: row.url ?? null }))] },
  contentDecisions: { source: 'reports', reads: ({ userId }) => [read('reportDecisions', rows => rows.withIndex('authorId', q => q.eq('authorId', userId)).order('desc'), exportedDecision)] },
  notificationChoices: { source: 'notifications', reads: ({ userId }) => [read('notificationChoices', rows => rows.withIndex('userId_type_channel', q => q.eq('userId', userId)), ({ type, channel, enabled, at }) => ({ type, channel, enabled, at }))] },
  // The push service each device is reached through, and since when; never the address or the keys.
  pushDevices: { source: 'pushSubscriptions', reads: ({ userId }) => [read('pushSubscriptions', rows => rows.withIndex('userId', q => q.eq('userId', userId)), row => ({ service: new URL(row.endpoint).host, at: row.at }))] },
  // The keys it made for its workspaces: never the secret, nor what tells it apart.
  apiKeys: { source: 'apiKeys', reads: ({ userId }) => [read('apiKeys', rows => rows.withIndex('createdBy', q => q.eq('createdBy', userId)).order('desc'), ({ workspaceId, name, permissions, createdAt, expiresAt, revokedAt }) => ({ workspaceId, name, permissions, createdAt, expiresAt: expiresAt ?? null, revokedAt: revokedAt ?? null }))] },
  lifecycleEmails: { source: 'lifecycle', reads: ({ userId }) => [read('lifecycleRuns', rows => rows.withIndex('userId_flow', q => q.eq('userId', userId)), ({ email, flow, step, dueAt, state, reason, data }) => ({ email, flow, step, dueAt, state, reason: reason ?? null, data: data ?? null }))] },
  emailSuppressions: { source: 'suppressions', reads: () => [], byAddress: email => [read('suppressions', rows => rows.withIndex('email', q => q.eq('email', email)), ({ email: address, origin, suppressedAt, liftedAt }) => ({ email: address, origin, suppressedAt, liftedAt: liftedAt ?? null }))] },
  shareLinks: { source: 'files', reads: ({ userId }) => [read('shareLinks', rows => rows.withIndex('sharedBy', q => q.eq('sharedBy', userId)).order('desc'), ({ table, rowId, sharedAt }) => ({ table, rowId, sharedAt }))] },
  // The files it uploaded for itself, and every file of the workspaces it is the only member of.
  files: {
    source: 'files',
    reads: ({ userId, ownedAlone }) => [
      read('files', rows => rows.withIndex('userId_workspaceId', q => q.eq('userId', userId).eq('workspaceId', undefined)).order('desc'), exportedFile),
      ...ownedAlone.map(workspaceId => read('files', rows => rows.withIndex('workspaceId', q => q.eq('workspaceId', workspaceId)).order('desc'), exportedFile)),
    ],
  },
  // Where the workspaces it is the only member of have their events sent; never the signing secret.
  webhookAddresses: { source: 'webhooks', reads: ({ ownedAlone }) => ownedAlone.map(workspaceId => read('outgoingEndpoints', rows => rows.withIndex('workspaceId', q => q.eq('workspaceId', workspaceId)), ({ url, events, description, _creationTime }) => ({ url, events, description, createdAt: _creationTime }))) },
  activity: { source: 'audit', reads: ({ userId }) => [read('auditEvents', rows => rows.withIndex('subjectId_at', q => q.eq('subjectId', userId)).order('desc'), ownActivity)] },
  notifications: { source: 'notifications', reads: ({ userId }) => [read('notifications', rows => rows.withIndex('userId_at', q => q.eq('userId', userId)).order('desc'), exportedNotification)] },
  billingUsage: { source: 'billing', reads: person => entitiesOf(person).map(entityId => read('billingUsage', rows => rows.withIndex('userId_at', q => q.eq('userId', entityId)).order('desc'))) },
  // The messages of the account, and those from its address that name no account.
  contactMessages: {
    source: 'inbound',
    reads: ({ userId }) => [read('contactMessages', rows => rows.withIndex('userId_sentAt', q => q.eq('userId', userId)).order('desc'), contactMessage)],
    byAddress: email => [read('contactMessages', rows => rows.withIndex('email_sentAt', q => q.eq('email', email)).order('desc'), row => (row.userId === undefined ? contactMessage(row) : null))],
  },
  inboundMessages: {
    source: 'inbound',
    reads: ({ userId }) => [read('inboundMessages', rows => rows.withIndex('userId_receivedAt', q => q.eq('userId', userId)).order('desc'), inboundMessage)],
    byAddress: email => [read('inboundMessages', rows => rows.withIndex('from_receivedAt', q => q.eq('from', email)).order('desc'), row => (row.userId === undefined ? inboundMessage(row) : null))],
  },
  // The jobs it started: what it asked for and what came back.
  jobs: { source: 'jobs', reads: ({ userId }) => [read('jobs', rows => rows.withIndex('by_userId', q => q.eq('userId', userId)).order('desc'), row => ({ kind: row.kind, owner: row.owner, status: row.status, input: row.args, output: row.result ?? null, cost: row.cost, queuedAt: row._creationTime, startedAt: row.startedAt ?? null, endedAt: row.endedAt ?? null }))] },
  // Its chat threads and the knowledge documents it added: the app reads their messages and passages through each row's `read`.
  chats: { source: 'aiThreads', reads: ({ userId }) => [read('aiThreads', rows => rows.withIndex('userId', q => q.eq('userId', userId)).order('desc'), ({ remove: _remove, ...row }) => exported(row))] },
  knowledge: { source: 'aiDocuments', reads: ({ userId }) => [read('aiDocuments', rows => rows.withIndex('addedBy', q => q.eq('addedBy', userId)).order('desc'), ({ remove: _remove, namespaces: _namespaces, removeNamespace: _removeNamespace, ...row }) => ({ id: row._id, ...exported(row) }))] },
} as const satisfies Record<string, ExportList>

/** What the export carries of a person once, rather than as a list, and the participant each belongs to. */
const EXPORT_ONCE = {
  account: 'auth',
  formerEmails: 'auth',
  referralCode: 'referrals',
  referredBy: 'referrals',
  funnel: 'funnel',
  deletion: 'deletions',
  emailTopics: 'emailPreferences',
  emailActivity: 'emailPreferences',
  timeZone: 'emailPreferences',
} as const satisfies Record<string, AccountDataSourceKey>

/**
 * The participant each part of the file belongs to, by the part's name:
 * what a test holds the inventory's `exported` to.
 *
 * @internal
 */
export const EXPORT_SOURCES: Readonly<Record<string, AccountDataSourceKey>> = {
  ...EXPORT_ONCE,
  ...Object.fromEntries(Object.entries<ExportList>(EXPORT_LISTS).map(([name, list]) => [name, list.source])),
}

/** Where a list's next page starts: the read it is in, and that read's own cursor. */
const position = (cursor: string | null): [number, string | null] => cursor === null ? [0, null] : JSON.parse(cursor) as [number, string | null]

/** Every read of a list for a person: what came from an address it left counts until then, as the address may be someone else's since. */
function readsOf({ reads, byAddress }: ExportList, person: Person): Read[] {
  if (!byAddress) return reads(person)
  const former = (person.former ?? []).flatMap(({ email, until }) => byAddress(email).map((one): Read => (ctx, options) => one(ctx, options, until)))
  return [...reads(person), ...byAddress(person.email), ...former]
}

/** One page of a list of an account's export. A list of several reads (one for each billing entity) is one list to its caller: the cursor carries which read it is in. */
export const exportPage = query({
  args: { person: vPerson, list: v.string(), cursor: v.union(v.string(), v.null()), numItems: v.number() },
  returns: v.object({ page: v.array(v.any()), isDone: v.boolean(), continueCursor: v.string() }),
  handler: async (ctx, { person, list, cursor, numItems }) => {
    const reads = Object.hasOwn(EXPORT_LISTS, list) ? readsOf((EXPORT_LISTS as Record<string, ExportList>)[list]!, person) : []
    const [index, from] = position(cursor)
    const one = reads[index]
    if (!one) return { page: [], isDone: true, continueCursor: JSON.stringify([index, null]) }
    const { page, isDone, continueCursor } = await one(ctx, { cursor: from, numItems, maximumBytesRead: PAGE_BYTES })
    return { page, isDone: isDone && index === reads.length - 1, continueCursor: JSON.stringify(isDone ? [index + 1, null] : [index, continueCursor]) }
  },
})
