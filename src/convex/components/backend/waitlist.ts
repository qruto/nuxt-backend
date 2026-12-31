import { DirectAggregate } from '@convex-dev/aggregate'
import { vOnCompleteArgs } from '@convex-dev/workpool'
import { v } from 'convex/values'
import type { Resend } from 'resend'
import { ADMISSION_TTL_MS } from '../../access/tickets.js'
import { undeliverableReason } from '../../core/delivery.js'
import { emailProvider } from '../../email/provider.js'
import { listAll, listTopics } from '../../email/sync.js'
import { backendError } from '../../core/errors.js'
import { LAUNCH_NEWS_KIND, LAUNCH_NEWS_VERSION } from '../../auth/account/consent.js'
import { logBackend } from '../../core/log.js'
import {
  domainOf,
  friendsShortOf,
  mailboxOf,
  queueKey,
  type WaitlistBoostRule,
  SOURCE_SIGN_IN,
  WAITLIST_CONSOLE_ROWS,
  WAITLIST_FILTER_SCAN,
  WAITLIST_NOTE_MAX,
  WAITLIST_STATUSES,
  WAITLIST_WAVE_PLAN_MAX,
  type WaitlistStatus,
  waitlistEmail,
} from '../../access/waitlist/rules.js'
import type { vWaitlistEntryRow } from '../../access/waitlist/validators.js'
import { vWaitlistConsoleRows, vWaitlistStatus, vWaveStanding } from '../../access/waitlist/validators.js'
import { components, internal } from './_generated/api.js'
import type { Doc, Id } from './_generated/dataModel.js'
import { recordFor, recordForAddress } from './consents.js'
import { ownAddresses } from './addresses.js'
import { dropEntryCode, ensureCode, handCodeToAccount, ownerOfCode, peekOwnerCode } from './referrals.js'
import { providerPool } from './providerPool.js'
import { type ActionCtx, env, internalAction, internalMutation, internalQuery, mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'

/**
 * The waitlist: the component's half. One entry per address whose sign-in
 * code checked (`verify`), after a join that carried the person's answers
 * and their wish for launch news (`stage`, kept for a day at most). Waiting
 * entries stand in the nested `waitlistRank` aggregate, keyed by when they
 * were verified moved up by their boost; every write to it is queued and
 * every read is stale, so a burst of joins never contends on its root.
 * Admitting an entry gives its address a `waitlist` ticket (an invitation
 * by address, `access.ts`), and signing up turns it into `joined`.
 *
 * The people who ticked the launch-news box are mirrored to the email
 * provider as contacts of one segment, subscribed to one topic, by a job
 * on the nested `waitlistMirror` workpool: it retries with backoff, and an
 * entry whose contact could not be written is flagged `drift` until a
 * later pass writes it. The contact of a person who left is removed the
 * same way, from a row of its own.
 *
 * Reachable only through the app (the waitlist domain, and the sign-in hooks
 * through the access domain).
 */

const DAY_MS = 24 * 60 * 60 * 1000

/** A staged join is kept this long, waiting for its code. */
export const WAITLIST_JOIN_TTL_MS = DAY_MS

/** A declined person's decision is kept this long after their entry is gone, as long as a welcome grant's hash is. */
export const WAITLIST_DECLINE_RETENTION_MS = 365 * 24 * 60 * 60 * 1000

/** A contact left pending or drifting this long is written again by the maintenance pass. */
export const WAITLIST_MIRROR_RETRY_MS = 60 * 60 * 1000

/** How many contacts one maintenance pass writes again. */
const MIRROR_RETRY_BATCH = 50

/** How long a job making the segment and the topic keeps the others waiting. */
const AUDIENCE_LEASE_MS = 30_000

/** The name of the segment and the topic the mirror finds or makes at the provider. */
const SEGMENT_NAME = 'Waitlist'
const TOPIC_NAME = 'Launch news'

// Unnamed, as it was made: a name given now would start an empty ranking.
const rank = new DirectAggregate<{ Key: number, Id: string }>(components.waitlistRank, { name: undefined })

const vAnswers = v.record(v.string(), v.string())

type Entry = Doc<'waitlistEntries'>

// ── Counts and the queue ────────────────────────────────────────────────

/** Move a status's count. One row per status: a join contends only with other joins. */
async function adjust(ctx: MutationCtx, status: WaitlistStatus, delta: number): Promise<void> {
  const row = await ctx.db.query('waitlistStats').withIndex('status', q => q.eq('status', status)).first()
  if (row) await ctx.db.patch('waitlistStats', row._id, { count: Math.max(0, row.count + delta) })
  else if (delta > 0) await ctx.db.insert('waitlistStats', { status, count: delta })
}

/** Put a waiting entry in the queue, at its key. */
async function enterQueue(ctx: MutationCtx, entry: Entry, key: number): Promise<void> {
  await rank.replaceOrInsert(ctx, { key: entry.rankKey ?? key, id: entry._id }, { key }, { async: true })
  await ctx.db.patch('waitlistEntries', entry._id, { rankKey: key })
}

/** Take an entry out of the queue: it was admitted, declined, joined or removed. */
async function leaveQueue(ctx: MutationCtx, entry: Entry): Promise<void> {
  if (entry.rankKey === undefined) return
  await rank.deleteIfExists(ctx, { key: entry.rankKey, id: entry._id }, { async: true })
  await ctx.db.patch('waitlistEntries', entry._id, { rankKey: undefined })
}

/** Change an entry's status, keeping the counts. */
async function setStatus(ctx: MutationCtx, entry: Entry, status: WaitlistStatus, fields: Partial<Entry> = {}): Promise<void> {
  if (entry.status !== status) {
    await adjust(ctx, entry.status, -1)
    await adjust(ctx, status, 1)
  }
  await ctx.db.patch('waitlistEntries', entry._id, { status, ...fields })
}

/**
 * Take back what a friend's entry gave the entry that shared its link: one
 * friend off its boost, and its place in line moved back by what the
 * friend moved it up.
 */
async function reverseBoost(ctx: MutationCtx, friend: Entry): Promise<void> {
  if (!friend.referredBy) return
  const sharer = await ctx.db.get('waitlistEntries', friend.referredBy)
  if (!sharer) return
  const credited = friend.creditedMs ?? 0
  await ctx.db.patch('waitlistEntries', sharer._id, { boost: Math.max(0, sharer.boost - 1) })
  if (sharer.status === 'waiting' && sharer.rankKey !== undefined) await enterQueue(ctx, sharer, sharer.rankKey + credited)
  else if (sharer.rankKey !== undefined) await ctx.db.patch('waitlistEntries', sharer._id, { rankKey: sharer.rankKey + credited })
  await ctx.db.patch('waitlistEntries', friend._id, { referredBy: undefined, creditedMs: undefined })
}

/** Delete an entry for good: it left, or its address was erased. Its friends' credits stay; its own is taken back. */
async function removeEntry(ctx: MutationCtx, entry: Entry): Promise<void> {
  await leaveQueue(ctx, entry)
  await reverseBoost(ctx, entry)
  await adjust(ctx, entry.status, -1)
  await dropEntryCode(ctx, entry._id)
  await ctx.db.delete('waitlistEntries', entry._id)
}

// ── Joining ─────────────────────────────────────────────────────────────

/** How many staged joins one address keeps at once: more than `waitlistJoin` lets in while one is kept, so a stranger's never pushes out the person's own. */
const STAGED_PER_ADDRESS = 200

/**
 * Keep what a join carries until its code checks, under the key the
 * browser that began it holds. Nothing is public until `verify`, and
 * `verify` applies only the join whose key the code check carries, so a
 * stranger who types someone else's address changes nothing about them,
 * even once the real owner signs in.
 */
export const stage = mutation({
  args: {
    email: v.string(),
    key: v.string(),
    answers: v.optional(vAnswers),
    launchNews: v.optional(v.object({ text: v.string() })),
    source: v.string(),
    ref: v.optional(v.string()),
    locale: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { email, ...join }) => {
    const address = waitlistEmail(email)
    const now = Date.now()
    const rows = await ctx.db.query('waitlistJoins').withIndex('email', q => q.eq('email', address)).order('desc').take(STAGED_PER_ADDRESS)
    for (const [index, row] of rows.entries()) {
      if (index >= STAGED_PER_ADDRESS - 1 || row.key === join.key || now - row.createdAt >= WAITLIST_JOIN_TTL_MS) await ctx.db.delete('waitlistJoins', row._id)
    }
    await ctx.db.insert('waitlistJoins', { email: address, ...join, createdAt: now })
    return null
  },
})

/**
 * The sharer a staged `ref` names, when sharing is allowed: the program's
 * code of an entry (referral codes are program-wide, and the same mailbox
 * rule refuses a person's own), waiting or admitted, under its cap if it
 * has one. A code that is an account's moves nobody up the line, and
 * neither does a second address of a mailbox already on the list.
 */
async function sharerFor(ctx: MutationCtx, ref: string | undefined, email: string, boost: WaitlistBoostRule): Promise<Entry | null> {
  const sharing = boost.cap === null || boost.cap >= 1
  const owner = ref && sharing ? await ownerOfCode(ctx, ref) : null
  const entryId = owner?.ownerKind === 'entry' ? ctx.db.normalizeId('waitlistEntries', owner.ownerId) : null
  const sharer = entryId ? await ctx.db.get('waitlistEntries', entryId) : null
  if (!sharer || (sharer.status !== 'waiting' && sharer.status !== 'admitted')) return null
  if (mailboxOf(sharer.email) === mailboxOf(email)) return null
  if (boost.cap !== null && sharer.boost >= boost.cap) return null
  // One mailbox counts once: `me+2@` after `me@` brings its sharer nothing.
  if (await ctx.db.query('waitlistEntries').withIndex('mailbox', q => q.eq('mailbox', mailboxOf(email))).first()) return null
  return sharer
}

/** Ask the mirror to write an entry's contact (or write it again). */
async function enqueueMirror(ctx: MutationCtx, entry: Entry): Promise<void> {
  await ctx.db.patch('waitlistEntries', entry._id, { mirror: 'pending', mirrorError: undefined, mirrorAt: Date.now() })
  await providerPool.enqueueAction(ctx, internal.waitlist.mirrorOne, { entryId: entry._id }, { onComplete: internal.waitlist.mirrored, context: { entryId: entry._id } })
}

/** The sharer a new entry credited, while they wait: whom to tell, and where they stand now. */
const vCredited = v.object({ id: v.string(), email: v.string(), locale: v.union(v.null(), v.string()), friends: v.number(), credit: v.number() })

const vEntryRef = v.object({ id: v.string(), created: v.boolean(), status: vWaitlistStatus, source: v.string(), referred: v.boolean(), news: v.boolean(), sharer: v.optional(vCredited) })

/** The rule as the access layer hands it over. */
const vBoost = v.object({ perFriend: v.number(), cap: v.union(v.null(), v.number()), welcome: v.number() })

type Join = Doc<'waitlistJoins'>

/**
 * The launch-news box ticked: a consent, kept on the ledger alone (by a
 * hash of the address, carried over to the account when it signs up), and
 * the contact the mirror writes. The entry keeps only the mirror's state.
 */
async function wantNews(ctx: MutationCtx, entry: Entry, text: string): Promise<void> {
  await recordForAddress(ctx, entry.email, [{ kind: LAUNCH_NEWS_KIND, version: LAUNCH_NEWS_VERSION, granted: true, source: 'waitlist', text }])
  await enqueueMirror(ctx, entry)
}

/** Whether an entry asked for launch news: its contact is mirrored, or on its way. */
const wantsNews = (entry: Entry): boolean => entry.mirror !== undefined

/** A person already on the list: what they add now is kept, their place is not touched. */
async function addToEntry(ctx: MutationCtx, existing: Entry, join: Join | undefined): Promise<void> {
  if (join?.answers) await ctx.db.patch('waitlistEntries', existing._id, { answers: { ...existing.answers, ...join.answers } })
  if (join?.launchNews && !wantsNews(existing)) await wantNews(ctx, (await ctx.db.get('waitlistEntries', existing._id))!, join.launchNews.text)
}

/**
 * A friend joined through the sharer's link: the sharer moves up, and the
 * friend remembers by how much. Answers the sharer as they stand now, for
 * the app to tell them, while they still wait.
 */
async function creditSharer(ctx: MutationCtx, friendId: Entry['_id'], sharer: Entry, boost: WaitlistBoostRule): Promise<typeof vCredited.type | undefined> {
  const credited = boost.perFriend
  await ctx.db.patch('waitlistEntries', friendId, { referredBy: sharer._id, creditedMs: credited })
  await ctx.db.patch('waitlistEntries', sharer._id, { boost: sharer.boost + 1 })
  if (sharer.rankKey === undefined) return undefined
  if (sharer.status !== 'waiting') {
    await ctx.db.patch('waitlistEntries', sharer._id, { rankKey: sharer.rankKey - credited })
    return undefined
  }
  await enterQueue(ctx, sharer, sharer.rankKey - credited)
  return { id: sharer._id as string, email: sharer.email, locale: sharer.locale ?? null, friends: sharer.boost + 1, credit: sharer.verifiedAt - (sharer.rankKey - credited) }
}

/** A new entry: its row, its place in line, the friend credit and the contact for launch news. */
async function createEntry(ctx: MutationCtx, input: { address: string, join: Join | undefined, source: string | undefined, locale: string | undefined, now: number, boost: WaitlistBoostRule }): Promise<{ id: Entry['_id'], sharer?: typeof vCredited.type }> {
  const { address, join, source, locale, now, boost } = input
  // Read before the insert: the new entry's own mailbox must not count against it.
  const sharer = await sharerFor(ctx, join?.ref, address, boost)
  const welcome = sharer ? boost.welcome : 0
  const entryLocale = join?.locale ?? locale
  const id = await ctx.db.insert('waitlistEntries', {
    email: address,
    domain: domainOf(address),
    mailbox: mailboxOf(address),
    status: 'waiting',
    source: join?.source ?? source ?? SOURCE_SIGN_IN,
    ...(join?.answers ? { answers: join.answers } : {}),
    ...(entryLocale ? { locale: entryLocale } : {}),
    verifiedAt: now,
    boost: 0,
    ...(welcome ? { welcomeMs: welcome } : {}),
  })
  await ensureCode(ctx, 'entry', id)
  await adjust(ctx, 'waiting', 1)
  await enterQueue(ctx, (await ctx.db.get('waitlistEntries', id))!, queueKey(now, welcome))
  const told = sharer ? await creditSharer(ctx, id, sharer, boost) : undefined
  if (join?.launchNews) await wantNews(ctx, (await ctx.db.get('waitlistEntries', id))!, join.launchNews.text)
  return { id, ...(told ? { sharer: told } : {}) }
}

/**
 * The address's code checked: record the entry (once), with what its staged
 * join carried, its place in line, the friend credit when it came through a
 * share link, and a contact for launch news when it asked for it. Only the
 * join whose `key` the code check carries counts: a check without one, or
 * with another browser's, records the bare entry. Answers the entry;
 * `created` is false for a person already on the list, whose place is kept
 * (a later join may add launch news or answers). An address with no entry
 * whose decline is kept (`declineKeys`, current first) is answered as a
 * declined entry is, and nothing about it is recorded.
 */
export const verify = mutation({
  args: { email: v.string(), join: v.optional(v.string()), source: v.optional(v.string()), locale: v.optional(v.string()), boost: vBoost, declineKeys: v.optional(v.array(v.string())) },
  returns: vEntryRef,
  handler: async (ctx, { email, join, source, locale, boost, declineKeys = [] }) => {
    const address = waitlistEmail(email)
    const now = Date.now()
    const staged = join
      ? (await ctx.db.query('waitlistJoins').withIndex('email', q => q.eq('email', address)).order('desc').take(STAGED_PER_ADDRESS))
          .filter(row => row.key === join && now - row.createdAt < WAITLIST_JOIN_TTL_MS)
      : []
    const existing = await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', address)).first()
    const kept = existing ? null : await keptDecline(ctx, declineKeys)
    if (kept) {
      for (const row of staged) await ctx.db.delete('waitlistJoins', row._id)
      return { id: kept._id as string, created: false, status: 'declined' as const, source: staged[0]?.source ?? source ?? SOURCE_SIGN_IN, referred: false, news: false }
    }
    if (existing) await addToEntry(ctx, existing, staged[0])
    const made = existing ? undefined : await createEntry(ctx, { address, join: staged[0], source, locale, now, boost })
    for (const row of staged) await ctx.db.delete('waitlistJoins', row._id)
    const row = (await ctx.db.get('waitlistEntries', existing?._id ?? made!.id))!
    return { id: row._id as string, created: !existing, status: row.status, source: row.source, referred: row.referredBy !== undefined, news: wantsNews(row), ...(made?.sharer ? { sharer: made.sharer } : {}) }
  },
})

// ── Reading ─────────────────────────────────────────────────────────────

/** Where a waiting person stands against the planned wave: in it or not, never its size. */
const vPlace = v.object({
  status: vWaitlistStatus,
  /** 1-based place among the people waiting; `null` once the person is not waiting, or when rank is not read. */
  position: v.union(v.null(), v.number()),
  /** How many wait; 0 when rank is not read. */
  total: v.number(),
  boost: v.number(),
  /** How far up the line friends (and a welcome) moved the entry, in ms; 0 once it stops waiting. */
  credit: v.number(),
  shareCode: v.string(),
  launchNews: v.boolean(),
  verifiedAt: v.number(),
  wave: v.union(v.null(), vWaveStanding),
})

/** The planned wave, if an administrator set one. */
async function plannedWave(ctx: QueryCtx): Promise<{ size: number, opensAt?: number } | null> {
  return (await ctx.db.query('waitlistSettings').first())?.wave ?? null
}

/**
 * A waiting entry against the planned wave: inside it when fewer than its
 * size stand ahead, else how many friends would carry it past the last
 * person inside. Read from the stale queue, like the place.
 */
async function waveStanding(ctx: QueryCtx, entry: Entry, perFriend: number | null): Promise<typeof vWaveStanding.type | null> {
  if (entry.status !== 'waiting' || entry.rankKey === undefined) return null
  const wave = await plannedWave(ctx)
  if (!wave) return null
  const opensAt = wave.opensAt ?? null
  const ahead = await rank.indexOf(ctx, entry.rankKey, { id: entry._id, stale: true })
  if (ahead < wave.size) return { opensAt, included: true, friendsShort: 0 }
  if (!perFriend) return { opensAt, included: false, friendsShort: null }
  const last = await rank.at(ctx, wave.size - 1, { stale: true })
  return { opensAt, included: false, friendsShort: Math.max(1, friendsShortOf(entry.rankKey, last.key, perFriend)) }
}

/**
 * An entry's standing, from the (stale) queue. `rank: false` reads no
 * place and no count, so nothing about the size of the list comes back.
 */
async function placeOf(ctx: QueryCtx, entry: Entry, options: { rank: boolean, perFriend: number | null }): Promise<typeof vPlace.type> {
  const code = await peekOwnerCode(ctx, 'entry', entry._id)
  const waiting = entry.status === 'waiting' && entry.rankKey !== undefined
  let position: number | null = null
  let total = 0
  if (options.rank) {
    total = await rank.count(ctx, { stale: true })
    // The count of people ahead needs no row for this entry: a join still
    // in the queue's backlog is placed where it will land.
    if (waiting) position = (await rank.indexOf(ctx, entry.rankKey!, { id: entry._id, stale: true })) + 1
    total = Math.max(total, position ?? 0)
  }
  return {
    status: entry.status,
    position,
    total,
    boost: entry.boost,
    credit: waiting ? Math.max(0, entry.verifiedAt - entry.rankKey!) : 0,
    shareCode: code?.code ?? '',
    launchNews: wantsNews(entry),
    verifiedAt: entry.verifiedAt,
    wave: await waveStanding(ctx, entry, options.perFriend),
  }
}

/**
 * An entry's place in line, by its id (the app checked the signed link that
 * names it). `rank: false` leaves the place and the count out; `perFriend`
 * is the app's rule, for how many friends short of the wave it stands.
 */
export const place = query({
  args: { id: v.string(), rank: v.optional(v.boolean()), perFriend: v.optional(v.union(v.null(), v.number())) },
  returns: v.union(v.null(), vPlace),
  handler: async (ctx, { id, rank: withRank, perFriend }) => {
    const entryId = ctx.db.normalizeId('waitlistEntries', id)
    const entry = entryId ? await ctx.db.get('waitlistEntries', entryId) : null
    return entry ? await placeOf(ctx, entry, { rank: withRank !== false, perFriend: perFriend ?? null }) : null
  },
})

/**
 * Plan the next wave: how many people it takes from the front of the line,
 * and when it opens, if a date is set. `null` clears the plan. Waiting
 * people read only whether they are in it.
 */
export const planWave = mutation({
  args: { wave: v.union(v.null(), v.object({ size: v.number(), opensAt: v.optional(v.number()) })) },
  returns: v.null(),
  handler: async (ctx, { wave }) => {
    if (wave && (!Number.isInteger(wave.size) || wave.size < 1 || wave.size > WAITLIST_WAVE_PLAN_MAX)) {
      throw backendError('invalid_input', { field: 'size' }, `[nuxt-backend] planWaitlistWave: the size is a whole number from 1 to ${WAITLIST_WAVE_PLAN_MAX}.`)
    }
    if (wave?.opensAt !== undefined && !Number.isFinite(wave.opensAt)) throw backendError('invalid_input', { field: 'opensAt' }, '[nuxt-backend] planWaitlistWave: the opening date is a time in epoch ms.')
    const row = await ctx.db.query('waitlistSettings').first()
    const fields = { wave: wave ? { size: wave.size, ...(wave.opensAt !== undefined ? { opensAt: wave.opensAt } : {}) } : undefined, updatedAt: Date.now() }
    if (row) await ctx.db.patch('waitlistSettings', row._id, fields)
    else await ctx.db.insert('waitlistSettings', fields)
    return null
  },
})

/** The entry of an address, if any: its id and status. */
export const lookup = query({
  args: { email: v.string() },
  returns: v.union(v.null(), v.object({ id: v.string(), status: vWaitlistStatus })),
  handler: async (ctx, { email }) => {
    const entry = await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', waitlistEmail(email))).first()
    return entry ? { id: entry._id as string, status: entry.status } : null
  },
})

/** The ids of the segment and the topic launch news is mirrored to; `null` before the first contact is written. */
export const audience = query({
  args: {},
  returns: v.union(v.null(), v.object({ segmentId: v.string(), topicId: v.string() })),
  handler: async (ctx) => {
    const row = await ctx.db.query('waitlistSettings').first()
    return row?.segmentId && row.topicId ? { segmentId: row.segmentId, topicId: row.topicId } : null
  },
})

/** The ids of the people at the front of the queue, in order (for "the next N"). */
export const queue = query({
  args: { limit: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { limit }) => {
    const page = await rank.paginate(ctx, { pageSize: Math.max(1, Math.min(limit, 500)), stale: true })
    return page.page.map(item => item.id)
  },
})

/** The count per status. */
async function statusCounts(ctx: QueryCtx): Promise<Record<WaitlistStatus, number>> {
  const counts = { waiting: 0, admitted: 0, declined: 0, joined: 0 }
  for (const row of await ctx.db.query('waitlistStats').take(10)) {
    if ((WAITLIST_STATUSES as readonly string[]).includes(row.status)) counts[row.status as WaitlistStatus] = row.count
  }
  return counts
}

interface ConsoleFilter {
  status?: WaitlistStatus
  domain?: string
  source?: string
  question?: string
  answer?: string
}

/** The entries a console read lists: the oldest of the status, narrowed by what the filter names. */
async function filteredEntries(ctx: QueryCtx, { status, domain, source, question, answer }: ConsoleFilter): Promise<Entry[]> {
  const wanted = domain?.trim().toLowerCase().replace(/^@/, '')
  const byAnswer = question && answer ? { question, answer } : null
  const filtered = Boolean(wanted || source || byAnswer)
  // The waiting, unfiltered, in the order of the line: who the next wave takes.
  if (!filtered && (status ?? 'waiting') === 'waiting') {
    const page = await rank.paginate(ctx, { pageSize: WAITLIST_CONSOLE_ROWS, stale: true })
    const rows = await Promise.all(page.page.map(item => ctx.db.get('waitlistEntries', item.id as Entry['_id'])))
    return rows.filter((entry): entry is Entry => entry?.status === 'waiting')
  }
  const scanned = await ctx.db.query('waitlistEntries').withIndex('status_verifiedAt', q => q.eq('status', status ?? 'waiting')).take(filtered ? WAITLIST_FILTER_SCAN : WAITLIST_CONSOLE_ROWS)
  return scanned
    .filter(entry => (!wanted || entry.domain === wanted) && (!source || entry.source === source) && (!byAnswer || entry.answers?.[byAnswer.question] === byAnswer.answer))
    .slice(0, WAITLIST_CONSOLE_ROWS)
}

/** An entry as the console lists it. */
const consoleEntry = (entry: Entry): typeof vWaitlistEntryRow.type => ({
  id: entry._id as string,
  email: entry.email,
  status: entry.status,
  source: entry.source,
  answers: entry.answers ?? {},
  locale: entry.locale ?? null,
  note: entry.note ?? null,
  verifiedAt: entry.verifiedAt,
  boost: entry.boost,
  launchNews: wantsNews(entry),
  mirror: entry.mirror ?? null,
  declinedFor: entry.declinedFor ?? null,
})

/** How many contacts wait to be written or have drifted (up to a thousand each). */
async function mirrorBacklog(ctx: QueryCtx): Promise<{ pending: number, drift: number }> {
  const count = async (state: 'pending' | 'drift') => (await ctx.db.query('waitlistEntries').withIndex('mirror_mirrorAt', q => q.eq('mirror', state)).take(1000)).length
  return { pending: await count('pending'), drift: await count('drift') }
}

/**
 * The Waitlist tab's rows: the people waiting in the order of the line, or
 * the oldest entries of another status first, narrowed by domain, source or
 * an answer (a filter looks through the oldest {@link WAITLIST_FILTER_SCAN}
 * of the status), a count per status and the planned wave.
 */
export const consoleRows = query({
  args: { status: v.optional(vWaitlistStatus), domain: v.optional(v.string()), source: v.optional(v.string()), question: v.optional(v.string()), answer: v.optional(v.string()) },
  returns: vWaitlistConsoleRows,
  handler: async (ctx, filter) => {
    const wave = await plannedWave(ctx)
    return {
      counts: await statusCounts(ctx),
      mirror: await mirrorBacklog(ctx),
      entries: (await filteredEntries(ctx, filter)).map(consoleEntry),
      wave: wave ? { size: wave.size, opensAt: wave.opensAt ?? null } : null,
    }
  },
})

// ── Leaving, admitting, declining ───────────────────────────────────────

/** An entry by its id, or `null` for an id that is no entry. */
async function entryById(ctx: MutationCtx, id: string): Promise<Entry | null> {
  const entryId = ctx.db.normalizeId('waitlistEntries', id)
  return entryId ? await ctx.db.get('waitlistEntries', entryId) : null
}

/** Withdraw the unused `waitlist` tickets an address holds: it left, or was declined. */
async function withdrawTickets(ctx: MutationCtx, email: string): Promise<void> {
  for (const row of await ctx.db.query('accessAdmissions').withIndex('email', q => q.eq('email', email)).take(20)) {
    if (row.source === 'waitlist' && row.usedAt === undefined) await ctx.db.delete('accessAdmissions', row._id)
  }
}

/** Take an address off the list: the person left. Their contact is removed from the segment, and what they gave a friend is taken back. Answers whether there was an entry to take. */
export const leave = mutation({
  args: { id: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { id }) => {
    const entry = await entryById(ctx, id)
    if (!entry) return false
    const { email } = entry
    const news = wantsNews(entry)
    await withdrawTickets(ctx, email)
    await removeEntry(ctx, entry)
    if (news) {
      await enqueueRemoval(ctx, email)
      const withdrawn = [{ kind: LAUNCH_NEWS_KIND, version: LAUNCH_NEWS_VERSION, granted: false, source: 'waitlist' }]
      const account = await accountOf(ctx, email)
      await (account ? recordFor(ctx, { userId: account._id }, withdrawn) : recordForAddress(ctx, email, withdrawn))
    }
    return true
  },
})

/** The account of the address, or `null`. */
const accountOf = (ctx: QueryCtx, email: string) => ctx.db.query('user').withIndex('email_name', q => q.eq('email', email)).first()

/** Whether an account exists for the address. */
export async function accountExists(ctx: QueryCtx, email: string): Promise<boolean> {
  return await accountOf(ctx, email) !== null
}

/** The address's ticket that still admits it, an invitation by address among them. */
const openTicket = async (ctx: MutationCtx, email: string, now: number) =>
  (await ctx.db.query('accessAdmissions').withIndex('email', q => q.eq('email', email)).order('desc').take(20)).find(row => row.usedAt === undefined && row.expiresAt > now)

/** Give an address a `waitlist` ticket: a live one is extended, else one is made. */
async function giveTicket(ctx: MutationCtx, email: string, input: { label: string | undefined, createdBy: string | undefined, now: number }): Promise<void> {
  const { label, createdBy, now } = input
  const open = await openTicket(ctx, email, now)
  if (open) await ctx.db.patch('accessAdmissions', open._id, { expiresAt: now + ADMISSION_TTL_MS })
  else await ctx.db.insert('accessAdmissions', { email, source: 'waitlist', ...(label ? { label } : {}), expiresAt: now + ADMISSION_TTL_MS, ...(createdBy ? { createdBy } : {}), createdAt: now })
}

/**
 * Admit waiting entries: each gets a `waitlist` ticket (30 days), so the
 * address signs up while the app is closed. An entry admitted before whose
 * ticket ran out unused gets a new one. An address that has an account
 * already is joined instead. Answers the addresses admitted, in the order
 * given, for the emails the app sends; any other entry is skipped.
 */
export const admit = mutation({
  args: { ids: v.array(v.string()), max: v.optional(v.number()), label: v.optional(v.string()), createdBy: v.optional(v.string()) },
  returns: v.array(v.object({ id: v.string(), email: v.string(), locale: v.union(v.null(), v.string()) })),
  handler: async (ctx, { ids, max, label, createdBy }) => {
    const now = Date.now()
    const admitted: Array<{ id: string, email: string, locale: string | null }> = []
    for (const id of new Set(ids)) {
      if (max !== undefined && admitted.length >= max) break
      const entry = await entryById(ctx, id)
      if (!entry || (entry.status !== 'waiting' && (entry.status !== 'admitted' || await openTicket(ctx, entry.email, now)))) continue
      await leaveQueue(ctx, entry)
      if (await accountExists(ctx, entry.email)) {
        await setStatus(ctx, entry, 'joined', { joinedAt: now })
        continue
      }
      await giveTicket(ctx, entry.email, { label, createdBy, now })
      await setStatus(ctx, entry, 'admitted', { admittedAt: now })
      admitted.push({ id: entry._id as string, email: entry.email, locale: entry.locale ?? null })
    }
    return admitted
  },
})

/**
 * Decline entries: they stay on record, out of the queue, and an unused
 * ticket is withdrawn. `abuse` also takes back what each gave the friend
 * whose link it came through, and keeps the reason.
 */
export const decline = mutation({
  args: { ids: v.array(v.string()), abuse: v.optional(v.boolean()) },
  returns: v.number(),
  handler: async (ctx, { ids, abuse }) => {
    let declined = 0
    for (const id of new Set(ids)) {
      const entry = await entryById(ctx, id)
      if (!entry || entry.status === 'joined' || entry.status === 'declined') continue
      await leaveQueue(ctx, entry)
      if (entry.status === 'admitted') await withdrawTickets(ctx, entry.email)
      if (abuse) await reverseBoost(ctx, entry)
      await setStatus(ctx, entry, 'declined', { declinedAt: Date.now(), ...(abuse ? { declinedFor: 'abuse' as const } : {}) })
      declined++
    }
    return declined
  },
})

// ── Declines kept without an entry ──────────────────────────────────────

/** The decline kept under one of an address's keys. Found under an older secret's, it moves to the current one, so it outlives the older one's retirement. */
async function keptDecline(ctx: MutationCtx, keys: string[]): Promise<Doc<'waitlistDeclines'> | null> {
  for (const key of keys) {
    const row = await ctx.db.query('waitlistDeclines').withIndex('key', q => q.eq('key', key)).first()
    if (!row) continue
    if (key !== keys[0]) await ctx.db.patch('waitlistDeclines', row._id, { key: keys[0] })
    return row
  }
  return null
}

/**
 * The declined entries a person's request is about to remove, for the app
 * to hash their addresses (the component holds no secret): the one named by
 * `id` when they leave, else those of the address and of every address the
 * account had, when their data is erased.
 */
export const declinedOf = query({
  args: { id: v.optional(v.string()), email: v.optional(v.string()), userId: v.optional(v.string()) },
  returns: v.array(v.object({ id: v.string(), email: v.string() })),
  handler: async (ctx, { id, email, userId }) => {
    const entryId = id ? ctx.db.normalizeId('waitlistEntries', id) : null
    const accountId = userId ? ctx.db.normalizeId('user', userId) : null
    const account = accountId ? await ctx.db.get('user', accountId) : null
    const former = userId ? await ownAddresses(ctx, userId) : []
    const addresses = new Set([email, account?.email, ...former.map(address => address.email)].filter(address => address !== undefined).map(waitlistEmail))
    const entries = await Promise.all([
      ...(entryId ? [ctx.db.get('waitlistEntries', entryId)] : []),
      ...[...addresses].map(address => ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', address)).first()),
    ])
    return entries.filter(entry => entry?.status === 'declined').map(entry => ({ id: entry!._id as string, email: entry!.email }))
  },
})

/** Keep the decision about each declined entry under its address's keyed hash, before the entry goes: its reason and its time, and nothing else of it. Safe to run again. */
export const keepDeclines = mutation({
  args: { declines: v.array(v.object({ id: v.string(), keys: v.array(v.string()) })) },
  returns: v.null(),
  handler: async (ctx, { declines }) => {
    for (const { id, keys } of declines) {
      const entry = await entryById(ctx, id)
      if (entry?.status !== 'declined' || !keys[0] || await keptDecline(ctx, keys)) continue
      await ctx.db.insert('waitlistDeclines', {
        key: keys[0],
        ...(entry.declinedFor ? { declinedFor: entry.declinedFor } : {}),
        ...(entry.declinedAt !== undefined ? { declinedAt: entry.declinedAt } : {}),
      })
    }
    return null
  },
})

/** Forget the declines kept under these keys: an administrator invited the address, or it has an account now. */
export const liftDeclines = mutation({
  args: { keys: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, { keys }) => {
    for (const key of keys) {
      for (const row of await ctx.db.query('waitlistDeclines').withIndex('key', q => q.eq('key', key)).take(10)) await ctx.db.delete('waitlistDeclines', row._id)
    }
    return null
  },
})

/** Keep an administrator's note on an entry; an empty note clears it. */
export const note = mutation({
  args: { id: v.string(), note: v.string() },
  returns: v.null(),
  handler: async (ctx, { id, note: text }) => {
    const entry = await entryById(ctx, id)
    if (!entry) throw backendError('invalid_input', { field: 'id' }, '[nuxt-backend] waitlist.note: no such entry.')
    const trimmed = text.trim()
    if (trimmed.length > WAITLIST_NOTE_MAX) throw backendError('invalid_input', { field: 'note' }, `[nuxt-backend] waitlist.note: at most ${WAITLIST_NOTE_MAX} characters.`)
    await ctx.db.patch('waitlistEntries', entry._id, { note: trimmed || undefined })
    return null
  },
})

/**
 * An account was made for the address (it signed up, with a ticket or in a
 * public phase): its entry is joined. Safe to run again; no entry is fine.
 *
 * @internal
 */
export async function markJoined(ctx: MutationCtx, email: string, userId?: string): Promise<void> {
  const entry = await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', waitlistEmail(email))).first()
  if (!entry) return
  // The link it shared before launch keeps working: its code is the account's now.
  if (userId) await handCodeToAccount(ctx, entry._id, userId)
  if (entry.status === 'joined') return
  await leaveQueue(ctx, entry)
  await setStatus(ctx, entry, 'joined', { joinedAt: Date.now() })
}

/**
 * The waitlist's part of an erasure by address: the entry, its staged
 * joins, and what it gave a friend. The app has kept a declined entry's
 * decision by then (`keepDeclines`). The contact at the provider goes with
 * the email part of the erasure. `true` while rows are left.
 *
 * @internal
 */
export async function forgetWaitlist(ctx: MutationCtx, email: string): Promise<boolean> {
  const address = waitlistEmail(email)
  for (const row of await ctx.db.query('waitlistJoins').withIndex('email', q => q.eq('email', address)).take(STAGED_PER_ADDRESS)) await ctx.db.delete('waitlistJoins', row._id)
  for (const entry of await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', address)).take(50)) await removeEntry(ctx, entry)
  for (const row of await ctx.db.query('waitlistRemovals').withIndex('email', q => q.eq('email', address)).take(5)) await ctx.db.delete('waitlistRemovals', row._id)
  return false
}

/** Stale staged joins go (maintenance). */
export async function pruneJoins(ctx: MutationCtx, before: number): Promise<{ pruned: number, done: boolean }> {
  const rows = await ctx.db.query('waitlistJoins').withIndex('createdAt', q => q.lt('createdAt', before)).take(200)
  for (const row of rows) await ctx.db.delete('waitlistJoins', row._id)
  return { pruned: rows.length, done: rows.length < 200 }
}

/** Contacts left pending or drifting for a while are written again, and ones still to remove are removed (maintenance), the longest-waiting first: ones retried lately never hide them. */
export async function retryMirrors(ctx: MutationCtx, before: number): Promise<void> {
  for (const state of ['pending', 'drift'] as const) {
    const rows = await ctx.db.query('waitlistEntries').withIndex('mirror_mirrorAt', q => q.eq('mirror', state).lt('mirrorAt', before)).take(MIRROR_RETRY_BATCH)
    for (const entry of rows) await enqueueMirror(ctx, entry)
  }
  const removals = await ctx.db.query('waitlistRemovals').withIndex('at', q => q.lt('at', before)).take(MIRROR_RETRY_BATCH)
  for (const { email } of removals) await enqueueRemoval(ctx, email)
}

// ── The launch-news mirror ──────────────────────────────────────────────

/** What a mirror job needs to write a contact: the address and the ids of the segment and topic (made on first use). */
export const mirrorTarget = internalQuery({
  args: { entryId: v.id('waitlistEntries') },
  returns: v.union(v.null(), v.object({ email: v.string(), segmentId: v.union(v.null(), v.string()), topicId: v.union(v.null(), v.string()) })),
  handler: async (ctx, { entryId }) => {
    const entry = await ctx.db.get('waitlistEntries', entryId)
    if (!entry || !wantsNews(entry)) return null
    const settings = await ctx.db.query('waitlistSettings').first()
    return { email: entry.email, segmentId: settings?.segmentId ?? null, topicId: settings?.topicId ?? null }
  },
})

const vAudience = v.object({ segmentId: v.string(), topicId: v.string() })

/** The segment and the topic kept, or `null` for the one job that is to make them: any other fails, and its retry finds them. */
export const claimAudience = internalMutation({
  args: { entryId: v.id('waitlistEntries') },
  returns: v.union(vAudience, v.null()),
  handler: async (ctx, { entryId }) => {
    const row = await ctx.db.query('waitlistSettings').first()
    if (row?.segmentId && row.topicId) return { segmentId: row.segmentId, topicId: row.topicId }
    const now = Date.now()
    const held = row?.audienceClaim
    if (held && held.entryId !== entryId && held.at > now - AUDIENCE_LEASE_MS) throw new Error('[nuxt-backend] The launch-news segment and topic are being made by another job.')
    const audienceClaim = { entryId, at: now }
    if (row) await ctx.db.patch('waitlistSettings', row._id, { audienceClaim })
    else await ctx.db.insert('waitlistSettings', { audienceClaim, updatedAt: now })
    return null
  },
})

/** Keep the ids of the segment and the topic the mirror writes to, once. Answers the ones kept. */
export const saveAudience = internalMutation({
  args: { segmentId: v.string(), topicId: v.string() },
  returns: vAudience,
  handler: async (ctx, made) => {
    const row = await ctx.db.query('waitlistSettings').first()
    if (row?.segmentId && row.topicId) return { segmentId: row.segmentId, topicId: row.topicId }
    if (row) await ctx.db.patch('waitlistSettings', row._id, { ...made, audienceClaim: undefined, updatedAt: Date.now() })
    else await ctx.db.insert('waitlistSettings', { ...made, updatedAt: Date.now() })
    return made
  },
})

/** The provider's answer to a failed call, as an error a retry can tell apart. */
function providerError(action: string, error: { name?: string, message?: string, statusCode?: number | null }): Error {
  return new Error(`[nuxt-backend] Resend: ${action}: ${error.name ?? 'error'}${error.statusCode ? ` (${error.statusCode})` : ''}: ${error.message ?? ''}`.slice(0, 300))
}

/** Whether the provider's refusal is the contact being there already. */
const alreadyThere = (error: { name?: string, statusCode?: number | null }) => error.statusCode === 409 || error.name === 'already_exists'

/** The id of a provider object found by name in a listing, or made when there is none. */
async function foundOrMade(action: string, listed: { error: { name?: string, message?: string, statusCode?: number | null } | null, data: Array<{ id: string, name: string }> | null }, name: string, make: () => Promise<{ error: { name?: string, message?: string, statusCode?: number | null } | null, data: { id: string } | null }>): Promise<string> {
  if (listed.error || !listed.data) throw providerError(`list ${action}`, listed.error ?? {})
  const found = listed.data.find(item => item.name === name)
  if (found) return found.id
  const made = await make()
  if (made.error || !made.data) throw providerError(`create the ${action}`, made.error ?? {})
  return made.data.id
}

/** The segment and the topic launch news is written to: the ids kept, else found or made at the provider and kept. */
async function audienceOf(ctx: ActionCtx, resend: Resend, entryId: Id<'waitlistEntries'>): Promise<{ segmentId: string, topicId: string }> {
  const kept = await ctx.runMutation(internal.waitlist.claimAudience, { entryId })
  if (kept) return kept
  const segmentId = await foundOrMade('segment', await listAll(options => resend.segments.list(options)), SEGMENT_NAME, () => resend.segments.create({ name: SEGMENT_NAME }))
  const topicId = await foundOrMade('topic', await listTopics(resend), TOPIC_NAME, () => resend.topics.create({ name: TOPIC_NAME, description: 'News about the launch, for people who asked for it.', defaultSubscription: 'opt_out' }))
  return await ctx.runMutation(internal.waitlist.saveAudience, { segmentId, topicId })
}

/** Write one contact: created in the segment and subscribed to the topic, else (when it exists) added and subscribed. */
async function writeContact(resend: Resend, email: string, audience: { segmentId: string, topicId: string }): Promise<void> {
  const topics = [{ id: audience.topicId, subscription: 'opt_in' as const }]
  const created = await resend.contacts.create({ email, segments: [{ id: audience.segmentId }], topics })
  if (!created.error) return
  if (!alreadyThere(created.error)) throw providerError('write the contact', created.error)
  const added = await resend.contacts.segments.add({ email, segmentId: audience.segmentId })
  if (added.error && !alreadyThere(added.error)) throw providerError('add the contact to the segment', added.error)
  const subscribed = await resend.contacts.topics.update({ email, topics })
  if (subscribed.error) throw providerError('subscribe the contact to the topic', subscribed.error)
}

/**
 * Write one launch-news contact: the address in the segment, subscribed to
 * the topic. Finds or makes the segment and the topic on the first run. A
 * deployment that cannot deliver to the address (no key, or test mode with
 * an address that is not a provider test one) writes nothing and answers
 * why. A provider failure throws, and the workpool retries it.
 */
export const mirrorOne = internalAction({
  args: { entryId: v.id('waitlistEntries') },
  returns: v.union(v.object({ skipped: v.string() }), v.object({ written: v.string() }), v.null()),
  handler: async (ctx, { entryId }): Promise<{ skipped: string } | { written: string } | null> => {
    const target = await ctx.runQuery(internal.waitlist.mirrorTarget, { entryId })
    if (!target) return null
    const key = env.EMAIL_API_KEY
    const reason = undeliverableReason(target.email)
    if (!key || reason) return { skipped: reason ?? 'no-key' }
    const resend = await emailProvider(key)
    const audience = target.segmentId && target.topicId ? { segmentId: target.segmentId, topicId: target.topicId } : await audienceOf(ctx, resend, entryId)
    await writeContact(resend, target.email, audience)
    // The address it wrote: should the person have left meanwhile, the job's end removes the contact again.
    return { written: target.email }
  },
})

/** Whether the provider's refusal is the contact not being there. */
const notThere = (error: { name?: string, statusCode?: number | null }) => error.statusCode === 404 || error.name === 'not_found'

/** Ask for the contact of a person who left to be removed: the row stays until it is, for a later pass to ask again. */
async function enqueueRemoval(ctx: MutationCtx, email: string): Promise<void> {
  const at = Date.now()
  const held = await ctx.db.query('waitlistRemovals').withIndex('email', q => q.eq('email', email)).first()
  if (held) await ctx.db.patch('waitlistRemovals', held._id, { at })
  const removalId = held?._id ?? await ctx.db.insert('waitlistRemovals', { email, at })
  await providerPool.enqueueAction(ctx, internal.waitlist.removeContact, { email }, { onComplete: internal.waitlist.contactRemoved, context: { removalId } })
}

/**
 * What a removal takes: `null` for a person who joined again for the news.
 * `shared` when the contact is an account's too, or holds email choices: it
 * leaves the segment and the topic, and stays.
 */
export const removalTarget = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.null(), v.object({ shared: v.boolean(), segmentId: v.optional(v.string()), topicId: v.optional(v.string()) })),
  handler: async (ctx, { email }) => {
    const entries = await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', email)).take(50)
    if (entries.some(wantsNews)) return null
    const settings = await ctx.db.query('waitlistSettings').first()
    const shared = await accountExists(ctx, email)
      || await ctx.db.query('emailContacts').withIndex('email', q => q.eq('email', email)).first() !== null
    return { shared, segmentId: settings?.segmentId, topicId: settings?.topicId }
  },
})

/** Remove the contact of a person who left; a contact that is not there is fine. */
export const removeContact = internalAction({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }): Promise<null> => {
    const key = env.EMAIL_API_KEY
    if (!key || undeliverableReason(email)) return null
    const target = await ctx.runQuery(internal.waitlist.removalTarget, { email })
    if (!target) return null
    const { contacts } = await emailProvider(key)
    const { shared, segmentId, topicId } = target
    const calls = shared
      ? [
          ...(segmentId ? [() => contacts.segments.remove({ email, segmentId })] : []),
          ...(topicId ? [() => contacts.topics.update({ email, topics: [{ id: topicId, subscription: 'opt_out' as const }] })] : []),
        ]
      : [() => contacts.remove({ email })]
    for (const call of calls) {
      const { error } = await call()
      if (error && !notThere(error)) throw providerError('remove the contact', error)
    }
    return null
  },
})

/** A removal job ended: its row goes once the contact is removed, else it waits for the maintenance pass. */
export const contactRemoved = internalMutation({
  args: vOnCompleteArgs(v.object({ removalId: v.id('waitlistRemovals') })),
  handler: async (ctx, { context, result }) => {
    if (result.kind === 'failed') logBackend('warn', 'waitlist.mirror_drift', 'The launch-news contact of a person who left could not be removed from the email provider; the next maintenance pass tries again.', result.error)
    else if (result.kind === 'success' && await ctx.db.get('waitlistRemovals', context.removalId)) await ctx.db.delete('waitlistRemovals', context.removalId)
  },
})

/**
 * A contact written after its entry left (the person left, or was erased,
 * while the write was on its way, so their removal ran first): removed
 * again, unless the address is back on the list asking for the news.
 */
async function removeLateContact(ctx: MutationCtx, email: string | undefined): Promise<void> {
  if (!email) return
  const entries = await ctx.db.query('waitlistEntries').withIndex('email', q => q.eq('email', email)).take(50)
  if (!entries.some(wantsNews)) await enqueueRemoval(ctx, email)
}

/** A mirror job ended: the entry says whether its contact is written, skipped, or has drifted. */
export const mirrored = internalMutation({
  args: vOnCompleteArgs(v.object({ entryId: v.id('waitlistEntries') })),
  handler: async (ctx, { context, result }) => {
    if (result.kind === 'canceled') return
    const entry = await ctx.db.get('waitlistEntries', context.entryId)
    if (!entry || !wantsNews(entry)) {
      if (result.kind === 'success') await removeLateContact(ctx, (result.returnValue as { written?: string } | null)?.written)
      return
    }
    if (result.kind === 'success') {
      const skipped = (result.returnValue as { skipped?: string } | null)?.skipped
      await ctx.db.patch('waitlistEntries', entry._id, { mirror: skipped ? 'skipped' : 'synced', mirrorError: skipped, mirrorAt: Date.now() })
      return
    }
    logBackend('warn', 'waitlist.mirror_drift', 'A launch-news contact could not be written to the email provider; its entry is flagged and the next maintenance pass tries again.', result.error)
    await ctx.db.patch('waitlistEntries', entry._id, { mirror: 'drift', mirrorError: String(result.error).slice(0, 300), mirrorAt: Date.now() })
  },
})
