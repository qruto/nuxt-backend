import { getDocumentSize, v } from 'convex/values'
import type { Doc, Id } from './_generated/dataModel.js'
import { mutation, type MutationCtx, query, type QueryCtx } from './_generated/server.js'
import { APPEAL_WINDOW_MS } from '../../core/constants.js'
import { readWithin } from '../../core/read-within.js'
import { vReportView, vSubjectState } from '../../ai/reports/validators.js'
import { ERASED_PREFIX } from './parties.js'
import { vDecisionAction, vDecisionGround, vReportReason } from './schema.js'

/**
 * Content duties: the component's half of `defineBackend({ admin: { reports } })`. One
 * row per reported thing of the app's (`reportSubjects`), counting its open
 * reports, with each one-click report and each notice of the public form
 * beside it (`reports`), every decision (`reportDecisions`) and the
 * appeals against them (`reportAppeals`). Every function trusts its caller,
 * the app's admin domain, which decides who may call it, checks the
 * subject with the app's `describe` and sends the emails. An account's
 * erasure and export read them through `eraseReports` and `reportRows`.
 */

/** The most rows the Reports tab reads of each list. */
export const REPORTS_CONSOLE_ROWS = 100

/** The most reports of one subject the tab tallies. */
const SUBJECT_REPORTS_READ = 200

const MIB = 1024 * 1024

/**
 * The most bytes of reports one read of the tab takes for its subjects, and
 * of each list of the notices on their own. A notice may hold 16 KiB, so a
 * flood of them would otherwise fail the whole read, and hide every request
 * with a deadline.
 */
const SUBJECTS_BYTES = 6 * MIB
const UNPLACED_BYTES = 2 * MIB

/** The most open reports one transaction of a decision closes, and their bytes: the rest close in the next ones, each with its emails. */
export const CLOSE_BATCH = 50
const CLOSE_BYTES = 2 * MIB

/** The most decisions that hid one subject whose blocks one reversal looks through. */
const DECISIONS_LIFTED = 20

const vSubject = v.object({ table: v.string(), id: v.string() })
const vNotifier = v.object({ name: v.optional(v.string()), email: v.optional(v.string()), locale: v.optional(v.string()) })

/** A decision's author, or `null` for none or one since erased: nobody to write to. */
function authorOf(decision: Doc<'reportDecisions'>): string | null {
  return decision.authorId && !decision.authorId.startsWith(ERASED_PREFIX) ? decision.authorId : null
}

/** A subject's row, by the app's table and row id. */
function subjectOf(ctx: QueryCtx, subject: { table: string, id: string }): Promise<Doc<'reportSubjects'> | null> {
  return ctx.db.query('reportSubjects').withIndex('table_subjectId', q => q.eq('table', subject.table).eq('subjectId', subject.id)).unique()
}

/** The subject's row, made or reopened for a new report. */
async function openSubject(ctx: MutationCtx, subject: { table: string, id: string }): Promise<Doc<'reportSubjects'>> {
  const now = Date.now()
  const row = await subjectOf(ctx, subject)
  if (!row) {
    const id = await ctx.db.insert('reportSubjects', { table: subject.table, subjectId: subject.id, status: 'open', open: 0, updatedAt: now })
    return (await ctx.db.get('reportSubjects', id))!
  }
  // Its decision covers every report from before: the count and the 48-hour clock start again.
  if (row.status !== 'open') await ctx.db.patch('reportSubjects', row._id, { status: 'open', open: 0, intimateAt: undefined, updatedAt: now })
  return (await ctx.db.get('reportSubjects', row._id))!
}

/**
 * When a subject was last decided, by its latest decision's creation time;
 * 0 before any. Every report from before it is closed, or about to be: a
 * decision over many closes them in batches.
 */
async function decidedAt(ctx: QueryCtx, subject: Doc<'reportSubjects'>): Promise<number> {
  const decision = subject.decisionId ? await ctx.db.get('reportDecisions', subject.decisionId) : null
  return decision?._creationTime ?? 0
}

/** Count one more open report on a subject, starting the 48-hour clock for an intimate-image request. */
async function countReport(ctx: MutationCtx, row: Doc<'reportSubjects'>, reason: string, at: number): Promise<void> {
  await ctx.db.patch('reportSubjects', row._id, {
    open: row.open + 1,
    updatedAt: at,
    ...(reason === 'intimate' && row.intimateAt === undefined ? { intimateAt: at } : {}),
  })
}

/**
 * A signed-in person's report: one open report per person and subject, so
 * a second report of the same thing updates the first.
 */
export const fileReport = mutation({
  args: { subject: vSubject, reporterId: v.string(), reason: vReportReason, details: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { subject, reporterId, reason, details }) => {
    const row = await openSubject(ctx, subject)
    const now = Date.now()
    const since = await decidedAt(ctx, row)
    const mine = await ctx.db.query('reports').withIndex('reporterId_subject_status', q => q.eq('reporterId', reporterId).eq('subject', row._id).eq('status', 'open').gt('_creationTime', since)).first()
    if (mine) {
      await ctx.db.patch('reports', mine._id, { reason, details })
      if (reason === 'intimate' && row.intimateAt === undefined) await ctx.db.patch('reportSubjects', row._id, { intimateAt: now })
      return null
    }
    await ctx.db.insert('reports', { subject: row._id, kind: 'report', reason, ...(details ? { details } : {}), reporterId, status: 'open', createdAt: now })
    await countReport(ctx, row, reason, now)
    return null
  },
})

/**
 * A notice from the public form. The subject it names comes from anyone, so
 * it makes a subject only when the app's `describe` knows it (`placed`).
 * Without that, the notice joins one someone reported before (checked then),
 * and otherwise waits on its own with the subject as its hint. Returns its id.
 */
export const fileNotice = mutation({
  args: {
    subject: v.optional(vSubject),
    url: v.string(),
    reason: vReportReason,
    details: v.string(),
    notifier: vNotifier,
    signature: v.optional(v.string()),
    /** The app's `describe` knows the subject. */
    placed: v.optional(v.boolean()),
  },
  returns: v.string(),
  handler: async (ctx, { subject, url, reason, details, notifier, signature, placed }) => {
    const now = Date.now()
    const row = subject && (placed || await subjectOf(ctx, subject)) ? await openSubject(ctx, subject) : null
    const id = await ctx.db.insert('reports', {
      ...(row ? { subject: row._id } : subject ? { hint: subject } : {}),
      kind: 'notice',
      reason,
      details,
      url,
      notifier,
      ...(signature ? { signature } : {}),
      status: 'open',
      createdAt: now,
    })
    if (row) await countReport(ctx, row, reason, now)
    return id
  },
})

/**
 * Mark a reported subject hidden until someone decides on it, or no longer.
 * Answers whether it is held now: one a person decided on before is not, so
 * nobody hides it again by reporting it again.
 */
export const hold = mutation({
  args: { subject: vSubject, held: v.boolean() },
  returns: v.boolean(),
  handler: async (ctx, { subject, held }) => {
    const row = await subjectOf(ctx, subject)
    if (!row || (held && row.decisionId)) return false
    if (!held || row.heldAt === undefined) await ctx.db.patch('reportSubjects', row._id, { heldAt: held ? Date.now() : undefined })
    return held
  },
})

/** One report or notice as the Reports tab shows it: never who sent a one-click report. */
function reportView(row: Doc<'reports'>) {
  return {
    id: row._id as string,
    kind: row.kind,
    reason: row.reason,
    details: row.details ?? null,
    url: row.url ?? null,
    notifier: row.kind === 'notice' ? { name: row.notifier?.name ?? null, email: row.notifier?.email ?? null } : null,
    signature: row.signature ?? null,
    crime: row.crime ?? null,
    createdAt: row.createdAt,
  }
}

/** A notice on its own as the Reports tab shows it, with the subject it names for the app to check. */
const vUnplacedView = vReportView.extend({ hint: v.union(vSubject, v.null()) })

/** Two reads of the same rows as one list, the first one's first. */
function merged(first: Doc<'reports'>[], second: Doc<'reports'>[]): Doc<'reports'>[] {
  const seen = new Set(first.map(row => row._id))
  return [...first, ...second.filter(row => !seen.has(row._id))]
}

/** The open intimate-image removal requests on a subject, or on none, oldest first, filed after `since`. */
function removalRequests(ctx: QueryCtx, subject: Id<'reportSubjects'> | undefined, since = 0) {
  return ctx.db.query('reports').withIndex('kind_status_subject_reason', q => q.eq('kind', 'notice').eq('status', 'open').eq('subject', subject).eq('reason', 'intimate').gt('_creationTime', since))
}

/**
 * The open notices nobody placed on a subject yet: intimate-image removal
 * requests oldest first, read on their own so no other notices crowd their
 * 48-hour clocks out, then the newest of the rest.
 */
async function unplacedRows(ctx: QueryCtx): Promise<Doc<'reports'>[]> {
  const requests = await readWithin(removalRequests(ctx, undefined), REPORTS_CONSOLE_ROWS, UNPLACED_BYTES)
  const newest = await readWithin(ctx.db.query('reports').withIndex('kind_status_subject', q => q.eq('kind', 'notice').eq('status', 'open').eq('subject', undefined)).order('desc'), REPORTS_CONSOLE_ROWS, UNPLACED_BYTES)
  return merged(requests, newest)
}

/** The open notices on their own, with the link and the subject each names, for the app to place on the subject it decides. */
export const unplacedNotices = query({
  args: {},
  returns: v.array(v.object({ id: v.string(), url: v.union(v.string(), v.null()), hint: v.union(vSubject, v.null()) })),
  handler: async ctx => (await unplacedRows(ctx)).map(row => ({ id: row._id as string, url: row.url ?? null, hint: row.hint ?? null })),
})

/**
 * A subject's open reports within `bytes`: the removal requests first, so
 * nothing crowds them out, then the newest, with the reasons they give,
 * tallied. `more` says that others are open which neither shows.
 */
async function subjectReports(ctx: QueryCtx, subject: Doc<'reportSubjects'>, bytes: number) {
  const since = await decidedAt(ctx, subject)
  const requests = await readWithin(removalRequests(ctx, subject._id, since), REPORTS_CONSOLE_ROWS, bytes / 2)
  const newest = await readWithin(ctx.db.query('reports').withIndex('subject_status', q => q.eq('subject', subject._id).eq('status', 'open').gt('_creationTime', since)).order('desc'), SUBJECT_REPORTS_READ, bytes / 2)
  const rows = merged(requests, newest)
  const reasons: Record<string, number> = {}
  for (const row of rows) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1
  return {
    view: { reasons, notices: rows.filter(row => row.kind === 'notice').map(reportView), more: rows.length < subject.open },
    // A request among the newest was read twice.
    read: bytesOf(requests) + bytesOf(newest),
  }
}

/** How many bytes some reports hold. */
const bytesOf = (rows: Doc<'reports'>[]): number => rows.reduce((sum, row) => sum + getDocumentSize(row), 0)

/**
 * The Reports tab: the open subjects (intimate-image requests first, by
 * their clock, then the most reported), the open notices the app could not
 * place on a subject, and the open appeals.
 */
export const reportsConsole = query({
  args: {},
  returns: v.object({
    subjects: v.array(vSubjectState.extend({
      table: v.string(),
      id: v.string(),
      notices: v.array(vReportView),
      more: v.boolean(),
      intimateAt: v.union(v.number(), v.null()),
    })),
    notices: v.array(vUnplacedView),
    appeals: v.array(v.object({
      id: v.string(),
      text: v.string(),
      createdAt: v.number(),
      decision: v.object({ action: vDecisionAction, reason: v.string(), at: v.number(), authorId: v.union(v.string(), v.null()) }),
      subject: v.union(vSubject, v.null()),
    })),
  }),
  handler: async (ctx) => {
    const clocked = await ctx.db.query('reportSubjects').withIndex('status_intimateAt', q => q.eq('status', 'open').gt('intimateAt', 0)).take(REPORTS_CONSOLE_ROWS)
    const reported = await ctx.db.query('reportSubjects').withIndex('status_open', q => q.eq('status', 'open')).order('desc').take(REPORTS_CONSOLE_ROWS)
    const rows = [...new Map([...clocked, ...reported].filter(row => row.open > 0).map(row => [row._id, row])).values()].slice(0, REPORTS_CONSOLE_ROWS)
    const subjects = []
    let bytes = SUBJECTS_BYTES
    for (const [index, row] of rows.entries()) {
      // An even share of what is left, so one flooded subject leaves room for the others, and a small one leaves them its rest.
      const { view, read } = await subjectReports(ctx, row, Math.max(bytes / (rows.length - index), 1))
      bytes -= read
      subjects.push({ table: row.table, id: row.subjectId, open: row.open, ...view, intimateAt: row.intimateAt ?? null, crime: row.crime ?? null, heldAt: row.heldAt ?? null, updatedAt: row.updatedAt })
    }
    const unplaced = await unplacedRows(ctx)
    const appeals = []
    for (const appeal of await ctx.db.query('reportAppeals').withIndex('status', q => q.eq('status', 'open')).take(REPORTS_CONSOLE_ROWS)) {
      const decision = await ctx.db.get('reportDecisions', appeal.decision)
      if (!decision) continue
      const subject = decision.subject ? await ctx.db.get('reportSubjects', decision.subject) : null
      appeals.push({
        id: appeal._id as string,
        text: appeal.text ?? '',
        createdAt: appeal.createdAt,
        decision: { action: decision.action, reason: decision.reason, at: decision.at, authorId: authorOf(decision) },
        subject: subject ? { table: subject.table, id: subject.subjectId } : null,
      })
    }
    return { subjects, notices: unplaced.map(row => ({ ...reportView(row), hint: row.hint ?? null })), appeals }
  },
})

/** Who to tell the outcome of what one transaction closed: each notifier with an address. */
const vNotifiers = v.array(v.object({ email: v.string(), name: v.optional(v.string()), locale: v.optional(v.string()), url: v.optional(v.string()) }))

/** What the app acts on after a decision: whether an intimate-image removal request was among what it covers, whether any notice was, how many reports it closed or will, who to tell so far, whether more wait for `closeDecided`, and whether the content is shown again. */
const vDecided = v.object({
  decisionId: v.string(),
  reports: v.number(),
  notifiers: vNotifiers,
  removal: v.boolean(),
  notice: v.boolean(),
  more: v.boolean(),
  restore: v.boolean(),
})

/** Whether it is an intimate-image removal request: the public form's notice, which it takes only signed. A one-click report asks for no removal. */
function isRemovalRequest(row: Doc<'reports'>): boolean {
  return row.kind === 'notice' && row.reason === 'intimate'
}

/** Close open reports with their decision's outcome, on its subject when it has one. */
async function closeReports(ctx: MutationCtx, rows: Doc<'reports'>[], { subject, action, at }: Pick<Doc<'reportDecisions'>, 'subject' | 'action' | 'at'>): Promise<void> {
  for (const row of rows) await ctx.db.patch('reports', row._id, { ...(subject ? { subject } : {}), status: 'closed', outcome: action, closedAt: at })
}

/** Who to tell a notice's outcome: its notifier, when they gave an address. */
function notifierOf(row: Doc<'reports'>): Array<{ email: string, name?: string, locale?: string, url?: string }> {
  const { email, name, locale } = row.notifier ?? {}
  if (!email) return []
  return [{ email, ...(name ? { name } : {}), ...(locale ? { locale } : {}), ...(row.url ? { url: row.url } : {}) }]
}

/** An open notice nobody placed on a thing yet, by its id; `null` for anything else. */
async function unplacedNotice(ctx: QueryCtx, notice: string): Promise<Doc<'reports'> | null> {
  const id = ctx.db.normalizeId('reports', notice)
  const row = id ? await ctx.db.get('reports', id) : null
  return row?.kind === 'notice' && row.status === 'open' && !row.subject ? row : null
}

/** A decision as it is kept. */
type DecisionFields = Pick<Doc<'reportDecisions'>, 'action' | 'reason' | 'ground' | 'by' | 'at' | 'authorId' | 'appealTokenHash'>

/** What a decision covers beside the subject's own reports: the notices on their own that name it (`hinted`), and the ones the app placed on it. */
interface Placed {
  hinted: boolean
  notices: string[]
}

/** The open notices on their own that name a subject, filed up to `until`, oldest first. */
function hintedNotices(ctx: QueryCtx, subject: Doc<'reportSubjects'> | { table: string, subjectId: string }, until = Infinity) {
  return ctx.db.query('reports').withIndex('hint_status', q => q.eq('hint.table', subject.table).eq('hint.id', subject.subjectId).eq('status', 'open').lte('_creationTime', until))
}

/**
 * One batch of the open reports a decision covers, none filed after it: the
 * notices the app placed first, intimate-image requests at their head, then
 * the subject's own, then the ones that name it.
 */
async function coveredReports(ctx: QueryCtx, subject: Doc<'reportSubjects'>, { hinted, notices }: Placed, until: number): Promise<{ rows: Doc<'reports'>[], more: boolean }> {
  async function* covered(): AsyncGenerator<Doc<'reports'>> {
    const seen = new Set<string>()
    for (const id of notices) {
      const row = await unplacedNotice(ctx, id)
      if (!row || row._creationTime > until) continue
      seen.add(row._id)
      yield row
    }
    yield* ctx.db.query('reports').withIndex('subject_status', q => q.eq('subject', subject._id).eq('status', 'open').lte('_creationTime', until))
    if (!hinted) return
    for await (const row of hintedNotices(ctx, subject, until)) if (!seen.has(row._id)) yield row
  }
  // One past the batch, unread by it, tells whether more wait.
  const rows = await readWithin(covered(), CLOSE_BATCH + 1, CLOSE_BYTES)
  const more = rows.length > CLOSE_BATCH || bytesOf(rows) >= CLOSE_BYTES
  return { rows: rows.slice(0, CLOSE_BATCH), more }
}

/**
 * Decide a subject: keep the decision, mark the subject decided, and close
 * a first batch of the reports it covers. The decision stands at once,
 * however many there are; `closeDecided` closes the rest.
 */
async function decideSubject(ctx: MutationCtx, subject: { table: string, id: string }, placed: Placed, decision: DecisionFields) {
  const hint = placed.hinted ? await hintedNotices(ctx, { table: subject.table, subjectId: subject.id }).first() : null
  const row = await subjectOf(ctx, subject) ?? (hint || placed.notices.length ? await openSubject(ctx, subject) : null)
  if (!row) return null
  const since = await decidedAt(ctx, row)
  const { rows, more } = await coveredReports(ctx, row, placed, Infinity)
  const decisionId = await ctx.db.insert('reportDecisions', { subject: row._id, ...decision })
  await closeReports(ctx, rows, { subject: row._id, ...decision })
  await ctx.db.patch('reportSubjects', row._id, { status: decision.action, open: 0, intimateAt: undefined, heldAt: undefined, decisionId, updatedAt: decision.at })
  return {
    decisionId: decisionId as string,
    reports: Math.max(rows.length, row.open),
    notifiers: rows.flatMap(notifierOf),
    // Asked of what waits for a later batch too: a flood must not hide a signed request.
    removal: rows.some(isRemovalRequest) || (more && await waitsForRemoval(ctx, row, placed, since)),
    notice: rows.some(row => row.kind === 'notice'),
    more,
    // Its report alone hid it (`hold`), or these reports kept it hidden after an appeal.
    restore: decision.action === 'dismissed' && (await releaseWithheld(ctx, row) || row.heldAt !== undefined),
  }
}

/**
 * Whether dismissing a subject's reports shows its content again: the last
 * decision that hid it was reversed on appeal, and only those reports kept
 * it hidden. Once: the blocks on its files' bytes are lifted with it.
 */
async function releaseWithheld(ctx: MutationCtx, subject: Doc<'reportSubjects'>): Promise<boolean> {
  const hidden = await ctx.db.query('reportDecisions').withIndex('subject_action', q => q.eq('subject', subject._id).eq('action', 'hidden')).order('desc').first()
  const appeal = hidden ? await appealAgainst(ctx, hidden) : null
  if (!hidden || !appeal?.withheld) return false
  await ctx.db.patch('reportAppeals', appeal._id, { withheld: undefined })
  await liftBlocks(ctx, hidden)
  return true
}

/** The appeal against a decision: `fileAppeal` lets one through. */
function appealAgainst(ctx: QueryCtx, decision: Doc<'reportDecisions'>): Promise<Doc<'reportAppeals'> | null> {
  return ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', decision._id)).first()
}

/**
 * Let the bytes a reversed decision removed be uploaded again. The same
 * bytes are blocked once, by the first decision that removed them, so the
 * blocks of the subject's earlier reversed decisions go too.
 */
async function liftBlocks(ctx: MutationCtx, reversed: Doc<'reportDecisions'>): Promise<void> {
  const hidden = reversed.subject ? await ctx.db.query('reportDecisions').withIndex('subject_action', q => q.eq('subject', reversed.subject).eq('action', 'hidden')).order('desc').take(DECISIONS_LIFTED) : [reversed]
  for (const decision of hidden) {
    if (decision._id !== reversed._id && (await appealAgainst(ctx, decision))?.status !== 'reversed') continue
    for (const blocked of await ctx.db.query('blockedFiles').withIndex('decision', q => q.eq('decision', decision._id)).take(100)) await ctx.db.delete('blockedFiles', blocked._id)
  }
}

/** Whether an intimate-image removal request is still open among what a decision covers. */
async function waitsForRemoval(ctx: QueryCtx, subject: Doc<'reportSubjects'>, { hinted }: Placed, since: number): Promise<boolean> {
  if (await removalRequests(ctx, subject._id, since).first()) return true
  return hinted && await ctx.db.query('reports').withIndex('hint_status_reason', q => q.eq('hint.table', subject.table).eq('hint.id', subject.subjectId).eq('status', 'open').eq('reason', 'intimate')).first() !== null
}

/**
 * Decide a subject, or a notice the app could not place: close its open
 * reports, keep the decision (with its appeal link's token hash, when it
 * restricted something), and answer who to tell.
 */
export const decide = mutation({
  args: {
    subject: v.optional(vSubject),
    notice: v.optional(v.string()),
    /** Whether the notices on their own that name the subject close with it: the app knows the subject, so the Reports tab files them there. */
    hinted: v.optional(v.boolean()),
    /** Open notices on their own that the app placed on this subject: closed with it. */
    notices: v.optional(v.array(v.string())),
    action: vDecisionAction,
    reason: v.string(),
    ground: vDecisionGround,
    by: v.string(),
    authorId: v.optional(v.string()),
    appealTokenHash: v.optional(v.string()),
  },
  returns: v.union(vDecided, v.null()),
  handler: async (ctx, { subject, notice, hinted, notices, action, reason, ground, by, authorId, appealTokenHash }) => {
    const at = Date.now()
    if (subject) return decideSubject(ctx, subject, { hinted: hinted ?? false, notices: notices ?? [] }, { action, reason, ground, by, at, ...(authorId ? { authorId } : {}), ...(appealTokenHash ? { appealTokenHash } : {}) })
    const row = notice ? await unplacedNotice(ctx, notice) : null
    if (!row) return null
    await closeReports(ctx, [row], { action, at })
    const decisionId = await ctx.db.insert('reportDecisions', { notice: row._id, action, reason, ground, by, at })
    return { decisionId, reports: 1, notifiers: notifierOf(row), removal: isRemovalRequest(row), notice: true, more: false, restore: false }
  },
})

/**
 * Close the next batch of the reports a decision covers: only those filed
 * before it, so what comes after it stays open for the next decision.
 * Answers who to tell, with the outcome and its reason, and whether more
 * wait; `null` once the decision is gone.
 */
export const closeDecided = mutation({
  args: { decision: v.string(), hinted: v.optional(v.boolean()), notices: v.optional(v.array(v.string())) },
  returns: v.union(v.object({ action: vDecisionAction, reason: v.string(), notifiers: vNotifiers, closed: v.number(), more: v.boolean() }), v.null()),
  handler: async (ctx, { decision: decisionId, hinted, notices }) => {
    const id = ctx.db.normalizeId('reportDecisions', decisionId)
    const decision = id ? await ctx.db.get('reportDecisions', id) : null
    const subject = decision?.subject ? await ctx.db.get('reportSubjects', decision.subject) : null
    if (!decision || !subject) return null
    const { rows, more } = await coveredReports(ctx, subject, { hinted: hinted ?? false, notices: notices ?? [] }, decision._creationTime)
    await closeReports(ctx, rows, decision)
    return { action: decision.action, reason: decision.reason, notifiers: rows.flatMap(notifierOf), closed: rows.length, more }
  },
})

/**
 * Whether a report of a subject waits for a decision: one someone sent, or a
 * notice of the public form that names it. An app asks before it lets
 * someone delete the thing, since the decision, and an appeal against it,
 * rest on it.
 */
export const isReported = query({
  args: { subject: vSubject },
  returns: v.boolean(),
  handler: async (ctx, { subject }) =>
    (await subjectOf(ctx, subject))?.status === 'open' || await hintedNotices(ctx, { table: subject.table, subjectId: subject.id }).first() !== null,
})

/** Flag a subject or a notice as a suspected crime that threatens someone's life or safety (DSA Art. 18). Answers whether one was found. */
export const flagCrime = mutation({
  args: { subject: v.optional(vSubject), notice: v.optional(v.string()), by: v.string(), note: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { subject, notice, by, note }) => {
    const crime = { at: Date.now(), by, ...(note ? { note } : {}) }
    if (subject) {
      const row = await subjectOf(ctx, subject)
      if (row) {
        await ctx.db.patch('reportSubjects', row._id, { crime, updatedAt: crime.at })
        return true
      }
      // A subject only notices on their own name: the flag goes on them, the newest where there are more than the tab lists.
      const hinted = await readWithin(hintedNotices(ctx, { table: subject.table, subjectId: subject.id }).order('desc'), REPORTS_CONSOLE_ROWS, UNPLACED_BYTES)
      for (const notice of hinted) await ctx.db.patch('reports', notice._id, { crime })
      return hinted.length > 0
    }
    const id = notice ? ctx.db.normalizeId('reports', notice) : null
    const row = id ? await ctx.db.get('reports', id) : null
    if (!row) return false
    await ctx.db.patch('reports', row._id, { crime })
    return true
  },
})

const vAppealable = v.object({
  decisionId: v.string(),
  action: vDecisionAction,
  reason: v.string(),
  ground: vDecisionGround,
  at: v.number(),
  until: v.number(),
  subject: v.union(vSubject, v.null()),
  authorId: v.union(v.string(), v.null()),
  appeal: v.union(v.object({ status: v.union(v.literal('open'), v.literal('upheld'), v.literal('reversed')), createdAt: v.number(), reason: v.union(v.string(), v.null()) }), v.null()),
})

/** A decision by its appeal token's hash, with its appeal; `null` for a hash no decision has. */
export const appealOf = query({
  args: { tokenHash: v.string() },
  returns: v.union(vAppealable, v.null()),
  handler: async (ctx, { tokenHash }) => {
    const decision = await ctx.db.query('reportDecisions').withIndex('appealTokenHash', q => q.eq('appealTokenHash', tokenHash)).unique()
    if (!decision) return null
    const subject = decision.subject ? await ctx.db.get('reportSubjects', decision.subject) : null
    const appeal = await ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', decision._id)).order('desc').first()
    return {
      decisionId: decision._id as string,
      action: decision.action,
      reason: decision.reason,
      ground: decision.ground,
      at: decision.at,
      until: decision.at + APPEAL_WINDOW_MS,
      subject: subject ? { table: subject.table, id: subject.subjectId } : null,
      authorId: authorOf(decision),
      appeal: appeal ? { status: appeal.status, createdAt: appeal.createdAt, reason: appeal.reason ?? null } : null,
    }
  },
})

/**
 * Appeal a decision by its token's hash: one appeal per decision, within
 * six months of it. Answers `appealed`, or why not.
 */
export const fileAppeal = mutation({
  args: { tokenHash: v.string(), text: v.string() },
  returns: v.union(v.literal('appealed'), v.literal('unknown'), v.literal('expired'), v.literal('appealed_already')),
  handler: async (ctx, { tokenHash, text }) => {
    const decision = await ctx.db.query('reportDecisions').withIndex('appealTokenHash', q => q.eq('appealTokenHash', tokenHash)).unique()
    if (!decision) return 'unknown'
    const now = Date.now()
    if (now > decision.at + APPEAL_WINDOW_MS) return 'expired'
    if (await ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', decision._id)).first()) return 'appealed_already'
    await ctx.db.insert('reportAppeals', { decision: decision._id, text, status: 'open', createdAt: now })
    return 'appealed'
  },
})

/**
 * Whether the subject was reported or hidden again since a decision: a
 * reversal of it then leaves the content as it is, for those to decide.
 */
async function actedOnSince(ctx: QueryCtx, subject: Doc<'reportSubjects'> | null, decision: Doc<'reportDecisions'>): Promise<boolean> {
  if (!subject) return false
  if (subject.status === 'open') return true
  if (!subject.decisionId || subject.decisionId === decision._id) return false
  return (await ctx.db.get('reportDecisions', subject.decisionId))?.action === 'hidden'
}

/**
 * Decide an open appeal: `upheld` keeps the decision, `reversed` reopens
 * nothing but marks the subject decided the other way, while the decision
 * is its latest and nothing reopened it. Reversing a removal lifts the
 * block it put on its files' bytes, unless the subject was reported or
 * hidden again since: then dismissing those reports does. Answers what the
 * app needs to restore the content and tell the author; `null` for an
 * appeal that is not open.
 */
export const decideAppeal = mutation({
  args: { appeal: v.string(), outcome: v.union(v.literal('upheld'), v.literal('reversed')), reason: v.string(), by: v.string() },
  returns: v.union(v.object({
    action: vDecisionAction,
    subject: v.union(vSubject, v.null()),
    authorId: v.union(v.string(), v.null()),
    /** Whether the app shows the content again: a removal reversed, and nothing reported or hidden since. */
    restore: v.boolean(),
  }), v.null()),
  handler: async (ctx, { appeal: appealId, outcome, reason, by }) => {
    const id = ctx.db.normalizeId('reportAppeals', appealId)
    const appeal = id ? await ctx.db.get('reportAppeals', id) : null
    if (!appeal || appeal.status !== 'open') return null
    const decision = await ctx.db.get('reportDecisions', appeal.decision)
    if (!decision) return null
    const now = Date.now()
    const subject = decision.subject ? await ctx.db.get('reportSubjects', decision.subject) : null
    const reversed = outcome === 'reversed'
    if (subject && reversed && subject.decisionId === decision._id && subject.status !== 'open') {
      await ctx.db.patch('reportSubjects', subject._id, { status: decision.action === 'hidden' ? 'dismissed' : 'hidden', updatedAt: now })
    }
    const restore = reversed && decision.action === 'hidden' && !await actedOnSince(ctx, subject, decision)
    await ctx.db.patch('reportAppeals', appeal._id, { status: outcome, reason, by, closedAt: now, ...(reversed && decision.action === 'hidden' && !restore ? { withheld: true } : {}) })
    if (restore) await liftBlocks(ctx, decision)
    return { action: decision.action, subject: subject ? { table: subject.table, id: subject.subjectId } : null, authorId: authorOf(decision), restore }
  },
})

// ── Erasure and export ─────────────────────────────────────────

/** The most appeals of one decision an erasure reads: `fileAppeal` lets one through. */
const DECISION_APPEALS_MAX = 10

/**
 * An account's part of an erasure, or an address's, one batch of at most
 * `budget` writes. A report, a notice, a decision with its statement of
 * reasons and an appeal's outcome stay, as the record a host answers for,
 * and lose the person:
 * - a notice sent from the address loses its notifier (name, address,
 *   language) and its signature; its reason, link and text stay, for the
 *   decision that rests on them;
 * - a report the account made in a click names the pseudonym, and loses
 *   its text;
 * - a decision on content it wrote names the pseudonym as the author, and
 *   the appeal against it loses its text;
 * - what it decided, flagged or answered as an administrator names the
 *   pseudonym.
 *
 * A removed image's hash names nobody, and stays. A rewritten row leaves
 * the index the next read starts from, so each batch reads from the start.
 * `true` while rows may be left.
 *
 * @internal
 */
export async function eraseReports(ctx: MutationCtx, { userId, email, alias }: { userId?: string, email?: string, alias: string }, budget: number): Promise<boolean> {
  let left = budget
  /** Rewrite each row a read yields while the batch lasts. */
  const rewrite = async <Row>(read: (take: number) => Promise<Row[]>, patch: (row: Row) => Promise<void>): Promise<void> => {
    if (left <= 0) return
    for (const row of await read(left)) {
      await patch(row)
      left--
    }
  }
  if (email) {
    await rewrite(take => ctx.db.query('reports').withIndex('notifierEmail', q => q.eq('notifier.email', email)).take(take), row => ctx.db.patch('reports', row._id, { notifier: undefined, signature: undefined }))
  }
  if (!userId) return left <= 0
  await rewrite(take => ctx.db.query('reports').withIndex('reporterId_subject_status', q => q.eq('reporterId', userId)).take(take), row => ctx.db.patch('reports', row._id, { reporterId: alias, details: undefined }))
  // The decisions on content it wrote: the appeal's text goes first, while the decision still names the author.
  await rewrite(take => ctx.db.query('reportDecisions').withIndex('authorId', q => q.eq('authorId', userId)).take(take), async (decision) => {
    for (const appeal of await ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', decision._id)).take(DECISION_APPEALS_MAX)) {
      if (appeal.text === undefined) continue
      await ctx.db.patch('reportAppeals', appeal._id, { text: undefined })
      left--
    }
    await ctx.db.patch('reportDecisions', decision._id, { authorId: alias })
  })
  // What it did as an administrator.
  await rewrite(take => ctx.db.query('reportDecisions').withIndex('by', q => q.eq('by', userId)).take(take), row => ctx.db.patch('reportDecisions', row._id, { by: alias }))
  await rewrite(take => ctx.db.query('reportAppeals').withIndex('by', q => q.eq('by', userId)).take(take), row => ctx.db.patch('reportAppeals', row._id, { by: alias }))
  await rewrite(take => ctx.db.query('reportSubjects').withIndex('crimeBy', q => q.eq('crime.by', userId)).take(take), row => ctx.db.patch('reportSubjects', row._id, { crime: { ...row.crime!, by: alias } }))
  await rewrite(take => ctx.db.query('reports').withIndex('crimeBy', q => q.eq('crime.by', userId)).take(take), row => ctx.db.patch('reports', row._id, { crime: { ...row.crime!, by: alias } }))
  return left <= 0
}

/** A subject's table and row id, for an export; `null` for none. */
async function subjectKey(ctx: QueryCtx, subject: Id<'reportSubjects'> | undefined): Promise<{ table: string, id: string } | null> {
  const row = subject ? await ctx.db.get('reportSubjects', subject) : null
  return row ? { table: row.table, id: row.subjectId } : null
}

/**
 * A report, or a notice sent from the account's address, as its export
 * carries it. Never who decided, never a crime flag, and never the name and
 * signature a notice was sent under: anyone can type an address into the
 * public form, so those may be someone else's.
 */
export async function exportedReport(row: Doc<'reports'>, ctx: QueryCtx) {
  return {
    subject: await subjectKey(ctx, row.subject),
    reason: row.reason,
    details: row.details ?? null,
    status: row.status,
    outcome: row.outcome ?? null,
    createdAt: row.createdAt,
    closedAt: row.closedAt ?? null,
  }
}

/** A decision on content the account wrote, with its statement of reasons and the appeal against it. */
export async function exportedDecision(row: Doc<'reportDecisions'>, ctx: QueryCtx) {
  const appeal = await ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', row._id)).first()
  return {
    subject: await subjectKey(ctx, row.subject),
    action: row.action,
    reason: row.reason,
    ground: row.ground,
    at: row.at,
    appeal: appeal ? { text: appeal.text ?? null, status: appeal.status, createdAt: appeal.createdAt, reason: appeal.reason ?? null, closedAt: appeal.closedAt ?? null } : null,
  }
}

// ── Retention ──────────────────────────────────────────────────

/**
 * One batch of the content duties' retention (the maintenance pass's
 * `reportDecisions` task): every decision made before `before`, with its
 * appeal, at most `budget` read. A decision whose appeal is still open
 * waits for its answer. A decision that goes leaves the hashes of the
 * images it removed, which name nobody, and its subject's record: cleared
 * when something is open on the subject again, deleted otherwise, since
 * the reports and notices it closed go by the same window. Answers what
 * it deleted and whether it read every decision due.
 *
 * @internal
 */
export async function pruneDecisions(ctx: MutationCtx, before: number, budget: number): Promise<{ pruned: number, done: boolean }> {
  let seen = 0
  let pruned = 0
  for await (const decision of ctx.db.query('reportDecisions').withIndex('at', q => q.lt('at', before))) {
    if (++seen > budget) return { pruned, done: pruned === 0 }
    if (await removeDecision(ctx, decision)) pruned++
  }
  return { pruned, done: true }
}

/** Delete one decision with its appeal, unless that appeal is still open; answers whether it went. */
async function removeDecision(ctx: MutationCtx, decision: Doc<'reportDecisions'>): Promise<boolean> {
  const appeals = await ctx.db.query('reportAppeals').withIndex('decision', q => q.eq('decision', decision._id)).take(DECISION_APPEALS_MAX)
  if (appeals.some(appeal => appeal.status === 'open')) return false
  for (const appeal of appeals) await ctx.db.delete('reportAppeals', appeal._id)
  for (const blocked of await ctx.db.query('blockedFiles').withIndex('decision', q => q.eq('decision', decision._id)).take(100)) {
    await ctx.db.patch('blockedFiles', blocked._id, { decision: undefined })
  }
  await releaseSubject(ctx, decision)
  await ctx.db.delete('reportDecisions', decision._id)
  return true
}

/** A subject whose latest decision goes: cleared while something is open on it again, deleted otherwise. */
async function releaseSubject(ctx: MutationCtx, decision: Doc<'reportDecisions'>): Promise<void> {
  const subject = decision.subject ? await ctx.db.get('reportSubjects', decision.subject) : null
  if (subject?.decisionId !== decision._id) return
  if (subject.status === 'open') await ctx.db.patch('reportSubjects', subject._id, { decisionId: undefined })
  else await ctx.db.delete('reportSubjects', subject._id)
}
