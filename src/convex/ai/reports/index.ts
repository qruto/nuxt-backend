import { RateLimiter } from '@convex-dev/rate-limiter'
import {
  type FunctionReference,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  makeFunctionReference,
  type RegisteredAction,
  type RegisteredMutation,
  type RegisteredQuery,
  type TableNamesInDataModel,
} from 'convex/server'
import { type GenericId, v } from 'convex/values'
import { clip } from '../../core/text.js'
import { APPEAL_WINDOW_MS } from '../../core/constants.js'
import { addressProblem } from '../../core/address.js'
import { canReceive, readEnv } from '../../core/delivery.js'
import { backendError } from '../../core/errors.js'
import { CLOSE_REPORTS_FUNCTION, RECEIVE_NOTICE_FUNCTION } from '../../core/function-names.js'
import { EVENT_VALUE_MAX } from '../../events/catalog.js'
import { logBackend } from '../../core/log.js'
import { randomToken, sha256Hex } from '../../core/tokens.js'
import { APPEAL_FRAGMENT, REMOVAL_DEADLINE_MS, REPORT_DETAILS_MAX, REPORT_REASONS, type ReportReason, URGENT_REASONS } from './rules.js'
import { addressDigest, mailboxOf } from '../../access/waitlist/rules.js'
import { type AdapterFindOne, type Administrators, createAccessReads } from '../../core/policy.js'
import { callerId, packagedBuilders } from '../../core/packaged.js'
import { vAppealView, vReason, vReportsConsole, vSubject } from './validators.js'
import { type EventTrail, setupAudit } from '../../events/index.js'
import type { EmailData } from '../../email/templates.js'
import type { Email } from '../../email/index.js'
import { verifyHuman } from '../../core/functions.js'
import { provenVisitor } from '../../core/visitor.js'
import { DEFAULT_LIMITS } from '../../core/rate-limit.js'

// Content duties, the app's half (`defineBackend({ admin: { reports } })`): the
// one-click report a signed-in person makes (`reportContent`), the public
// notice form behind the `report` page (`sendNotice`, DSA Art. 16, with the
// TAKE IT DOWN Act's removal request among its reasons), the Reports tab
// (`getAdminReports`, `decideReport`, `flagCrime`, `decideAppeal`), and the
// author's appeal (`getAppeal`, `appealDecision`). The rows live in the
// backend component (`components/backend/reports.ts`); the app's own
// `describe`, `hide` and `restore` say what a reported thing is and how it
// goes. Every decision is emailed to whoever the law says must hear of it,
// and recorded on the activity trail without the reporter.

export type { ReportReason } from './rules.js'

/**
 * A reported thing of the app's: the table it is in and its row id, an id of
 * that table. With the app's `DataModel` registered (the generated `config.generated.ts` does it), checking
 * `table` narrows `id` to that table's.
 */
export type ReportSubject<DM extends GenericDataModel = GenericDataModel> = {
  [T in TableNamesInDataModel<DM>]: { table: T, id: GenericId<T> }
}[TableNamesInDataModel<DM>]

/** What `reports.describe` says of a reported thing. */
export interface DescribedSubject {
  /** Its name in the Reports tab and in the author's emails. */
  title: string
  /** Where it is shown in the app, for the tab's link. */
  url?: string
  /** Whose it is: the account that gets the statement of reasons when it is hidden. */
  authorId?: string
  /**
   * The ids of the files it shows, and of those they were made from (the
   * storage domain keeps both, uploads and generated images). An
   * administrator who hides it on a signed intimate-image removal request
   * may also choose to delete them with every identical copy, in every
   * account; the same bytes are then never kept again.
   */
  files?: string[]
}

/** `defineBackend({ admin: { reports } })`: how the Reports tab shows and acts on the app's content. */
export interface ReportsOptions<DM extends GenericDataModel = GenericDataModel> {
  /**
   * What a reported thing is, read in a query or a mutation: its title,
   * where it is, whose it is and its files; `null` for one that is not
   * there or may not be reported. The id comes from the person who
   * reports, checked only as an id of `table`: answer `null` for a table
   * you do not let people report.
   */
  describe: (ctx: GenericQueryCtx<DM>, subject: ReportSubject<DM>) => Promise<DescribedSubject | null> | DescribedSubject | null
  /** Hide it from everyone, in the decision's mutation. */
  hide: (ctx: GenericMutationCtx<DM>, subject: ReportSubject<DM>) => Promise<unknown> | unknown
  /**
   * Show it again, when an appeal reverses the decision that hid it. If it
   * was reported again since, it runs once you dismiss those reports; if it
   * was hidden again, that decision stands, and one deleted since stays so. Without it, reversing records
   * the outcome and tells the author, and showing the content again is yours.
   */
  restore?: (ctx: GenericMutationCtx<DM>, subject: ReportSubject<DM>) => Promise<unknown> | unknown
  /**
   * The thing a notice's link points at, for a notice sent without one
   * (the form opened from your footer, a link pasted in): the Reports tab
   * files it under that thing once `describe` knows it. `null` for a link
   * that names none.
   */
  locate?: (ctx: GenericQueryCtx<DM>, url: URL) => Promise<{ table: string, id: string } | null> | { table: string, id: string } | null
  /**
   * The addresses told of every report as it comes, one or several. A report
   * of child sexual abuse or of an intimate image is marked urgent. The
   * email names the thing and never says who reported it or what they wrote.
   * One a day for each thing and reason. Default: nobody, and the Reports
   * tab and the log alone say so.
   */
  notify?: string | readonly string[]
  /**
   * The reasons that hide a thing as soon as it is reported, before a person
   * decides: `['child_abuse']`. Dismissing its reports shows it again, so
   * this needs `restore`. Once an administrator decided on a thing, a later
   * report of it hides nothing by itself. Default: none.
   */
  holdFor?: readonly ReportReason[]
}

/** One notice as the Reports tab shows it: the notifier's details, never a one-click reporter's. */
export interface ReportNotice {
  id: string
  /** `report` for a signed-in person's one-click report, `notice` for the notice form's. */
  kind: 'report' | 'notice'
  reason: ReportReason
  details: string | null
  url: string | null
  /** Who sent it: a notice's name and address, for the outcome email. */
  notifier: { name: string | null, email: string | null } | null
  /** The typed name that signs an intimate-image removal request. */
  signature: string | null
  /** The Art. 18 flag, on a notice the app could not place. */
  crime: { at: number, by: string, note?: string } | null
  createdAt: number
  /**
   * When an intimate-image removal request the app could not place must be
   * decided by (48 hours after it came), epoch ms; `null` for any other
   * notice, and for one filed under its thing, which carries the deadline.
   */
  deadline: number | null
}

/** A notice as the component keeps it, before the Reports tab gives it a deadline. */
type NoticeRow = Omit<ReportNotice, 'deadline'>

/** One reported thing, as the Reports tab lists it. */
export interface ReportedSubject {
  subject: { table: string, id: string }
  /** What `describe` says of it; `null` once it is gone. */
  described: DescribedSubject | null
  /** Its author, as `describe` names them, with their address for the Users tab's search; `null` without one. */
  author: { id: string, email: string | null } | null
  /** Open reports and notices. */
  open: number
  /** How many give each reason, among those read. */
  reasons: Partial<Record<ReportReason, number>>
  /** The notices read: intimate-image removal requests first, then the newest. */
  notices: ReportNotice[]
  /** Whether more reports are open than `reasons` and `notices` were read from: a decision closes those too. */
  more: boolean
  /** When an open intimate-image removal request must be decided by (48 hours after it came), epoch ms; `null` without one. */
  deadline: number | null
  /** Flagged as a suspected crime that threatens life or safety (DSA Art. 18). */
  crime: { at: number, by: string, note?: string } | null
  /** When a report hid it until someone decides (`holdFor`), epoch ms; `null` for one still shown. */
  heldAt: number | null
  updatedAt: number
}

/** An open appeal, as the Reports tab lists it. */
export interface ReportAppeal {
  id: string
  text: string
  createdAt: number
  decision: { action: 'hidden' | 'dismissed', reason: string, at: number }
  subject: { table: string, id: string } | null
  described: DescribedSubject | null
}

/** Everything the Reports tab shows. */
export interface AdminReports {
  /** Intimate-image removal requests first, by their deadline, then the most reported. */
  subjects: ReportedSubject[]
  /** Open notices the app could not place on a thing of its own: intimate-image removal requests first, by their deadline, then the newest. */
  notices: ReportNotice[]
  appeals: ReportAppeal[]
}

/** A decision as its appeal page reads it. */
export interface Appeal {
  /** What was decided on, as `describe` names it; `null` once it is gone. */
  title: string | null
  action: 'hidden' | 'dismissed'
  reason: string
  ground: 'illegal' | 'terms'
  /** When it was decided, epoch ms. */
  at: number
  /** Until when it may be appealed, epoch ms. */
  until: number
  /** The appeal sent, with its outcome once decided; `null` before one. */
  appeal: { status: 'open' | 'upheld' | 'reversed', createdAt: number, reason: string | null } | null
}

/** What a notice sends: the fields DSA Art. 16(2) and the TAKE IT DOWN Act ask for. */
// A type, not an interface: a function's args are an index-signature record.
export type NoticeInput = {
  /** The exact link to the content. */
  url: string
  reason: ReportReason
  /** Why the content is illegal or breaks the terms. */
  details: string
  /** The notifier's name; may be left out for child sexual abuse material. */
  name?: string
  /** The notifier's address, for the receipt and the outcome; may be left out for child sexual abuse material. */
  email?: string
  /** The notifier's statement that the notice is accurate and made in good faith. */
  goodFaith: boolean
  /** The typed full name that signs an intimate-image removal request. */
  signature?: string
  /** The thing it is about, when the form was opened from it (`?table=&id=`). */
  subject?: { table: string, id: string }
  locale?: string
  /** The bot check's token (`useHumanCheck().token('report', email)`). */
  human?: string | null
  /** The honeypot, a field people never see: filled, the notice is a bot's, and nothing is filed or sent. */
  website?: string
}

/** A notice `sendNotice` checked, as it is filed. */
// A type, not an interface: a function's args are an index-signature record.
export type CheckedNotice = {
  subject?: { table: string, id: string }
  url: string
  reason: ReportReason
  details: string
  notifier: { name?: string, email?: string, locale?: string }
  signature?: string
}

/** The report functions `backend/backend.ts` deploys beside the console's reads. */
export interface ReportsApi {
  /** Report a thing, signed in: one open report per person and thing, at most 10 an hour (the `report` limit). A filled `website`, the honeypot, files nothing. */
  reportContent: RegisteredMutation<'public', { subject: { table: string, id: string }, reason: ReportReason, details?: string, website?: string }, Promise<null>>
  /** The public notice form's send, for anyone: the bot check, the `report` limit per address and `reportGlobal` (per browser and `reportAnonymousGlobal` without an address), and a receipt by email. */
  sendNotice: RegisteredAction<'public', NoticeInput, Promise<null>>
  /** Files the notice `sendNotice` checked, hides its thing when `holdFor` says so, and tells `notify`. Answers the notice's id. */
  receiveNotice: RegisteredMutation<'internal', CheckedNotice, Promise<string>>
  /** A decision by its appeal link's token; `null` for a token no decision has. */
  getAppeal: RegisteredQuery<'public', { token: string }, Promise<Appeal | null>>
  /** Appeal a decision by its token: once, within six months. */
  appealDecision: RegisteredMutation<'public', { token: string, text: string }, Promise<null>>
  /** The Reports tab. Refused (`forbidden`) to anyone who is not an administrator now. */
  getAdminReports: RegisteredQuery<'public', Record<string, never>, Promise<AdminReports>>
  /**
   * Hide a thing or dismiss its reports, with the reason: an administrator's,
   * in person, with a recent sign-in. `removeCopies`, with `hide` alone,
   * also deletes the thing's files and every identical copy of them, in
   * every account, for good: refused (`invalid_input`) unless a signed
   * intimate-image removal request is open on the thing.
   */
  decideReport: RegisteredMutation<'public', { subject?: { table: string, id: string }, notice?: string, action: 'hide' | 'dismiss', reason: string, ground?: 'illegal' | 'terms', removeCopies?: boolean }, Promise<null>>
  /** Close the next batch of the reports a decision covers, each notifier told: a decision over many schedules it. */
  closeReports: RegisteredMutation<'internal', CloseArgs, Promise<null>>
  /** Flag a suspected crime that threatens life or safety (DSA Art. 18): an administrator's, in person, with a recent sign-in. */
  flagCrime: RegisteredMutation<'public', { subject?: { table: string, id: string }, notice?: string, note?: string }, Promise<null>>
  /** Keep or reverse a decision an author appealed, with the reason: an administrator's, in person, with a recent sign-in. Answers whether the content was `restored`: not while it is reported or hidden again, nor without `restore`. */
  decideAppeal: RegisteredMutation<'public', { appealId: string, outcome: 'uphold' | 'reverse', reason: string }, Promise<{ restored: boolean }>>
}

/** The longest text each field keeps. */
const MAX = { url: 2048, details: REPORT_DETAILS_MAX, name: 200, email: 320, signature: 200, reason: 2000, note: 500, appeal: 4000, table: 64, id: 128 } as const

interface ReportRefs {
  fileReport: FunctionReference<'mutation', 'internal', { subject: { table: string, id: string }, reporterId: string, reason: ReportReason, details?: string }, null>
  fileNotice: FunctionReference<'mutation', 'internal', CheckedNotice & { placed?: boolean }, string>
  hold: FunctionReference<'mutation', 'internal', { subject: { table: string, id: string }, held: boolean }, boolean>
  reportsConsole: FunctionReference<'query', 'internal', Record<string, never>, {
    subjects: Array<{ table: string, id: string, open: number, reasons: Record<string, number>, notices: NoticeRow[], more: boolean, intimateAt: number | null, crime: ReportNotice['crime'], heldAt: number | null, updatedAt: number }>
    notices: Array<NoticeRow & { hint: { table: string, id: string } | null }>
    appeals: Array<{ id: string, text: string, createdAt: number, decision: { action: 'hidden' | 'dismissed', reason: string, at: number, authorId: string | null }, subject: { table: string, id: string } | null }>
  }>
  unplacedNotices: FunctionReference<'query', 'internal', Record<string, never>, Array<{ id: string, url: string | null, hint: { table: string, id: string } | null }>>
  decide: FunctionReference<'mutation', 'internal', { subject?: { table: string, id: string }, notice?: string, hinted?: boolean, notices?: string[], action: 'hidden' | 'dismissed', reason: string, ground: 'illegal' | 'terms', by: string, authorId?: string, appealTokenHash?: string }, {
    decisionId: string
    reports: number
    notifiers: Array<{ email: string, name?: string, locale?: string, url?: string }>
    removal: boolean
    notice: boolean
    more: boolean
    restore: boolean
  } | null>
  closeDecided: FunctionReference<'mutation', 'internal', Covered & { decision: string }, { action: 'hidden' | 'dismissed', reason: string, notifiers: Decided['notifiers'], closed: number, more: boolean } | null>
  flagCrime: FunctionReference<'mutation', 'internal', { subject?: { table: string, id: string }, notice?: string, by: string, note?: string }, boolean>
  appealOf: FunctionReference<'query', 'internal', { tokenHash: string }, {
    decisionId: string
    action: 'hidden' | 'dismissed'
    reason: string
    ground: 'illegal' | 'terms'
    at: number
    until: number
    subject: { table: string, id: string } | null
    authorId: string | null
    appeal: Appeal['appeal']
  } | null>
  fileAppeal: FunctionReference<'mutation', 'internal', { tokenHash: string, text: string }, 'appealed' | 'unknown' | 'expired' | 'appealed_already'>
  decideAppeal: FunctionReference<'mutation', 'internal', { appeal: string, outcome: 'upheld' | 'reversed', reason: string, by: string }, { action: 'hidden' | 'dismissed', subject: { table: string, id: string } | null, authorId: string | null, restore: boolean } | null>
}

type ConsoleRows = ReportRefs['reportsConsole']['_returnType']
type Decided = NonNullable<ReportRefs['decide']['_returnType']>

/** The notices on their own that a decision on a thing closes: whether those that name it do, and the ones the app placed on it. */
// A type, not an interface: a function's args are an index-signature record.
type Covered = { hinted?: boolean, notices?: string[] }

/** What the next batch of a decision's reports needs: the decision, what it covers, and where the thing is shown, for the emails. */
type CloseArgs = Covered & { decision: string, url?: string }

interface StorageRemoval {
  removeCopies: FunctionReference<'mutation', 'internal', { storageIds: string[], decision?: string }, number>
}

/** Text a person typed, trimmed and held to its length; refused when it is required and empty, or too long. */
function text(value: string | undefined, field: keyof typeof MAX, required: boolean): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) {
    if (required) throw backendError('invalid_input', { field }, `[nuxt-backend] The ${field} is required.`)
    return undefined
  }
  if (trimmed.length > MAX[field]) throw backendError('invalid_input', { field, reason: 'too_long' }, `[nuxt-backend] The ${field} is at most ${MAX[field]} characters.`)
  return trimmed
}

/** A subject as a caller names it: a short table name and id. */
function checkedSubject(subject: { table: string, id: string }): { table: string, id: string } {
  const table = text(subject?.table, 'table', true)!
  const id = text(subject?.id, 'id', true)!
  if (!/^[a-z_]\w*$/i.test(table)) throw backendError('invalid_input', { field: 'subject' }, '[nuxt-backend] A subject names a table of the app.')
  return { table, id }
}

/** The link a notice gives: an `http:` or `https:` URL, held to its length as it is kept, since encoding may make it many times longer. */
function checkedUrl(value: string): string {
  const url = text(value, 'url', true)!
  const parsed = URL.canParse(url) ? new URL(url) : undefined
  if (parsed?.protocol === 'https:' || parsed?.protocol === 'http:') return text(parsed.href, 'url', true)!
  throw backendError('invalid_input', { field: 'url' }, '[nuxt-backend] The link to the content is a web address, starting with https://.')
}

/** A notice as the form sent it, checked against what Art. 16(2) and the TAKE IT DOWN Act ask for, and shaped as the component keeps it. */
function checkedNotice(input: NoticeInput): CheckedNotice {
  const url = checkedUrl(input.url)
  const details = text(input.details, 'details', true)!
  // Art. 16(2)(c): a name and an address, except for a notice of child sexual abuse material.
  const anonymous = input.reason === 'child_abuse'
  const name = text(input.name, 'name', !anonymous)
  const email = text(input.email, 'email', !anonymous)?.toLowerCase()
  if (email && !canReceive(email)) throw backendError('invalid_input', { field: 'email' }, '[nuxt-backend] That is not an email address.')
  if (input.goodFaith !== true) throw backendError('invalid_input', { field: 'goodFaith' }, '[nuxt-backend] A notice states that it is accurate and made in good faith.')
  // The TAKE IT DOWN Act's request: signed with the person's name.
  const signature = text(input.signature, 'signature', input.reason === 'intimate')
  const locale = clip(input.locale?.trim() ?? '', 35) || undefined
  return {
    ...(input.subject ? { subject: checkedSubject(input.subject) } : {}),
    url,
    reason: input.reason,
    details,
    notifier: { ...(name ? { name } : {}), ...(email ? { email } : {}), ...(locale ? { locale } : {}) },
    ...(signature ? { signature } : {}),
  }
}

/** A subject row of the component as the Reports tab lists it, before `describe` fills it in. */
function subjectView(row: ConsoleRows['subjects'][number]): ReportedSubject {
  return {
    subject: { table: row.table, id: row.id },
    described: null,
    author: null,
    open: row.open,
    reasons: row.reasons as ReportedSubject['reasons'],
    notices: row.notices.map(notice => ({ ...notice, deadline: null })),
    more: row.more,
    deadline: row.intimateAt === null ? null : row.intimateAt + REMOVAL_DEADLINE_MS,
    crime: row.crime,
    heldAt: row.heldAt,
    updatedAt: row.updatedAt,
  }
}

/** File a notice under the thing `locate` placed its link on, listing that thing when nobody reported it yet. */
function placeNotice(subjects: ReportedSubject[], at: { table: string, id: string }, notice: NoticeRow): void {
  let entry = subjects.find(known => known.subject.table === at.table && known.subject.id === at.id)
  if (!entry) {
    entry = { subject: at, described: null, author: null, open: 0, reasons: {}, notices: [], more: false, deadline: null, crime: null, heldAt: null, updatedAt: notice.createdAt }
    subjects.push(entry)
  }
  entry.notices.push({ ...notice, deadline: null })
  entry.open += 1
  entry.reasons[notice.reason] = (entry.reasons[notice.reason] ?? 0) + 1
  if (notice.reason === 'intimate') entry.deadline = Math.min(entry.deadline ?? Infinity, notice.createdAt + REMOVAL_DEADLINE_MS)
}

/** The activity trail's record of a decision: who decided what, never who reported it. */
function decidedEvent(subject: { table: string, id: string } | undefined, described: DescribedSubject | null, fields: { action: string, ground: string, reports: number, reason: string }) {
  return {
    type: 'report.decided' as const,
    subjectId: described?.authorId ?? null,
    ...(subject ? { targetId: subject.id } : {}),
    data: { ...fields, reason: trailText(fields.reason), ...(subject ? { table: subject.table } : {}) },
  }
}

/** The app's address, for links in the emails. */
const siteUrl = (): string => readEnv('SITE_URL')?.replace(/\/+$/, '') ?? ''

/**
 * A link a notifier typed, as an email repeats it: only one into the app
 * itself, so the form never mails anyone a link of a stranger's choosing.
 */
function onSite(url: string | undefined): string | undefined {
  try {
    return url && new URL(url).origin === new URL(siteUrl()).origin ? url : undefined
  }
  catch {
    return undefined
  }
}

/**
 * What the activity trail keeps of a reason an administrator wrote: its
 * start, as long as an event's string may be, so the event is written.
 */
const trailText = (value: string): string =>
  value.length <= EVENT_VALUE_MAX ? value : `${clip(value, EVENT_VALUE_MAX - 1)}…`

/** The addresses `notify` names, checked when the backend is defined: a typo must not wait for the first report. */
function notified(notify: ReportsOptions['notify']): string[] {
  const addresses = (typeof notify === 'string' ? [notify] : [...notify ?? []]).map(address => String(address).trim().toLowerCase())
  // A reserved domain is refused when the email goes out: it must not keep the backend from being defined.
  const wrong = addresses.find(address => ![null, 'reserved'].includes(addressProblem(address)))
  if (wrong !== undefined) throw new TypeError(`[nuxt-backend] defineBackend({ admin: { reports } }): \`notify\` holds ${JSON.stringify(wrong)}, which is not an email address.`)
  return [...new Set(addresses)]
}

/** The reasons `holdFor` names, checked: each one a report's, with a `restore` to undo it. */
function heldReasons({ holdFor, restore }: Pick<ReportsOptions, 'holdFor' | 'restore'>): readonly ReportReason[] {
  const wrong = holdFor?.find(reason => !REPORT_REASONS.includes(reason))
  if (wrong !== undefined) throw new TypeError(`[nuxt-backend] defineBackend({ admin: { reports } }): \`holdFor\` names ${JSON.stringify(wrong)}. The reasons are ${REPORT_REASONS.join(', ')}.`)
  if (holdFor?.length && typeof restore !== 'function') throw new TypeError('[nuxt-backend] defineBackend({ admin: { reports } }): `holdFor` needs `restore`: dismissing the reports of a thing it hid shows it again.')
  return holdFor ?? []
}

/** The limits the report forms spend. */
type ReportLimits = Pick<typeof DEFAULT_LIMITS, 'report' | 'reportGlobal' | 'reportAnonymousGlobal'>

/** The rate limiter the report forms spend `report`, `reportGlobal` and `reportAnonymousGlobal` of. */
export interface ReportsRateLimiter {
  limit(ctx: never, name: never, options?: never): Promise<unknown>
}

/**
 * Build the report functions over the backend component. The admin domain
 * calls it when the app passes `reports`.
 *
 * @internal
 */
export function createReports(components: { backend: unknown, rateLimiter?: unknown }, options: ReportsOptions, deps: { email: Pick<Email, 'sendTemplate'>, administrators: Administrators, reportPath: string, audit?: EventTrail, rateLimiter?: ReportsRateLimiter }) {
  if (typeof options?.describe !== 'function' || typeof options.hide !== 'function') {
    throw new TypeError('[nuxt-backend] defineBackend({ admin: { reports } }): `describe` and `hide` are functions: what a reported thing is, and how it is hidden.')
  }
  const notify = notified(options.notify)
  const holdFor = heldReasons(options)
  const backend = components.backend as { reports: ReportRefs, storage: StorageRemoval, adapter: { findOne: AdapterFindOne } }
  const refs = backend.reports
  const reads = createAccessReads(backend.adapter.findOne)
  const { email, administrators } = deps
  const fn = packagedBuilders({ components: components as never, administrators })
  const audit = deps.audit ?? setupAudit(components as never)
  const limiter = (deps.rateLimiter as RateLimiter<ReportLimits> | undefined) ?? (components.rateLimiter
    ? new RateLimiter(components.rateLimiter as never, { report: DEFAULT_LIMITS.report, reportGlobal: DEFAULT_LIMITS.reportGlobal, reportAnonymousGlobal: DEFAULT_LIMITS.reportAnonymousGlobal })
    : undefined)

  /** A subject's id as an id of its table, or `null` when it is none (or the table is not the app's). */
  const normalized = (ctx: GenericQueryCtx<GenericDataModel>, subject: { table: string, id: string }): ReportSubject | null => {
    try {
      const id = ctx.db.normalizeId(subject.table as never, subject.id)
      return id ? { table: subject.table, id } : null
    }
    catch {
      return null
    }
  }

  /** What `describe` says of a subject; `null` when it is gone, may not be reported, or `describe` threw. */
  const describe = async (ctx: GenericQueryCtx<GenericDataModel>, subject: { table: string, id: string }): Promise<DescribedSubject | null> => {
    const id = normalized(ctx, subject)
    if (!id) return null
    try {
      const described = await options.describe(ctx, id)
      // What the functions hand on, whatever else the app's answer holds.
      return described ? { title: described.title, ...(described.url !== undefined ? { url: described.url } : {}), ...(described.authorId !== undefined ? { authorId: described.authorId } : {}), ...(described.files !== undefined ? { files: described.files } : {}) } : null
    }
    catch (error) {
      logBackend('warn', 'reports.describe_failed', 'reports.describe threw for a reported row: the Reports tab shows it as gone.', error)
      return null
    }
  }

  /** Where `locate` places a notice's link; `null` without `locate`, for a link it does not place, or one it threw on. */
  const locate = async (ctx: GenericQueryCtx<GenericDataModel>, url: string | null): Promise<{ table: string, id: string } | null> => {
    if (!options.locate || !url) return null
    try {
      const found = await options.locate(ctx, new URL(url))
      return found ? { table: found.table, id: String(found.id) } : null
    }
    catch {
      return null
    }
  }

  /** An account's address, read fresh; `null` once it is gone. */
  const addressOf = async (ctx: GenericQueryCtx<GenericDataModel>, userId: string): Promise<string | null> => {
    const user = await ctx.runQuery(backend.adapter.findOne, { model: 'user', where: [{ field: '_id', value: userId }] }) as { email?: string | null } | null
    return user?.email ?? null
  }

  /** Send one of the duty emails; a failure is logged, never thrown: the decision stands, and the log says who to write to. */
  async function send<Name extends 'reportReceived' | 'noticeReceived' | 'noticeDecided' | 'contentRestricted' | 'appealDecided'>(ctx: Parameters<Email['sendTemplate']>[0], template: Name, data: EmailData<Name>, options: { locale?: string, idempotencyKey: string }): Promise<void> {
    try {
      await email.sendTemplate(ctx, template as never, data as never, { ...(options.locale ? { locale: options.locale } : {}), idempotencyKey: options.idempotencyKey })
    }
    catch (error) {
      logBackend('error', 'reports.email_unsent', `A ${String(template)} email could not be sent: tell the person yourself.`, error)
    }
  }

  const record = async (ctx: GenericMutationCtx<GenericDataModel>, event: Parameters<typeof audit.recordBackendEvent>[1]): Promise<void> => {
    try {
      await audit.recordBackendEvent(ctx as never, event)
    }
    catch (error) {
      logBackend('warn', 'audit.record_failed', `A ${event.type} event was not recorded; the decision went through.`, error)
    }
  }

  /** Hide a reported thing until someone decides on it. Answers whether it is held; a `hide` that throws leaves it shown, and the report filed. */
  async function hold(ctx: GenericMutationCtx<GenericDataModel>, subject: { table: string, id: string }): Promise<boolean> {
    const id = normalized(ctx, subject)
    if (!id || !await ctx.runMutation(refs.hold, { subject, held: true })) return false
    try {
      await options.hide(ctx, id)
      return true
    }
    catch (error) {
      await ctx.runMutation(refs.hold, { subject, held: false })
      logBackend('error', 'reports.hold_failed', 'reports.hide threw for a report that hides at once: the content is still shown. Hide it yourself.', error)
      return false
    }
  }

  /** What every report sets off once it is filed: the hold `holdFor` asks for, the urgent log line, and the email to `notify`. */
  async function received(ctx: GenericMutationCtx<GenericDataModel>, { reason, subject, described, notice }: { reason: ReportReason, subject: { table: string, id: string } | null, described: DescribedSubject | null, notice?: string }): Promise<void> {
    const urgent = URGENT_REASONS.includes(reason)
    const held = subject && holdFor.includes(reason) ? await hold(ctx, subject) : false
    if (urgent) logBackend('error', 'reports.urgent', `A report gives the reason ${reason}: decide on it in the admin console's Reports tab now.`)
    // One a day for each thing and reason, however many people report it.
    const about = subject ? `${subject.table}:${subject.id}` : `notice:${notice}`
    const day = new Date(Date.now()).toISOString().slice(0, 10)
    for (const address of notify) {
      await send(ctx, 'reportReceived', { email: address, reason, urgent, held, ...(described ? { title: described.title } : {}), siteUrl: siteUrl() }, { idempotencyKey: `nuxt-backend:report-received:${about}:${reason}:${day}:${address}` })
    }
  }

  const reportContent = fn.mutation('reportContent', {
    // A report is the person's own: an administrator visiting the account makes none.
    policy: { access: 'user', sensitive: true },
    // Its own `report` limit is far tighter than `write`.
    limit: false,
    args: { subject: vSubject, reason: vReason, details: v.optional(v.string()), website: v.optional(v.string()) },
    returns: v.null(),
    handler: async (ctx, args) => {
      const identity = (await ctx.auth.getUserIdentity())!
      // The honeypot, a field people never see: a form that filled it is a bot's, and files nothing.
      if (args.website?.trim()) {
        logBackend('info', 'reports.honeypot', 'A report filled the honeypot; nothing was filed.')
        return null
      }
      const account = await reads.account(ctx, identity.subject)
      if (!account || account.banned) throw backendError('forbidden', { reason: 'banned' }, '[nuxt-backend] This account cannot report content.')
      const subject = checkedSubject(args.subject)
      const details = text(args.details, 'details', false)
      const described = await describe(ctx, subject)
      if (!described) throw backendError('invalid_input', { field: 'subject' }, `[nuxt-backend] reportContent: nothing of '${subject.table}' has that id, or reports.describe does not describe it.`)
      if (limiter) await limiter.limit(ctx as never, 'report', { key: identity.subject, throws: true })
      await ctx.runMutation(refs.fileReport, { subject, reporterId: identity.subject, reason: args.reason, ...(details ? { details } : {}) })
      await received(ctx, { reason: args.reason, subject, described })
      return null
    },
  })

  // The form's send is an action, for its bot check; what files the notice reads and hides the app's rows, so it is a mutation of its own.
  const receiveNotice = fn.mutation('receiveNotice', {
    policy: { access: 'internal' },
    args: {
      subject: v.optional(vSubject),
      url: v.string(),
      reason: vReason,
      details: v.string(),
      notifier: v.object({ name: v.optional(v.string()), email: v.optional(v.string()), locale: v.optional(v.string()) }),
      signature: v.optional(v.string()),
    },
    returns: v.string(),
    handler: async (ctx, notice): Promise<string> => {
      const described = describedOnce(ctx)
      const subject = await placeOf(ctx, { hint: notice.subject ?? null, url: notice.url }, described)
      // Holding a thing takes its own row; any other notice waits on its own, for the tab to place.
      const id = await ctx.runMutation(refs.fileNotice, subject && holdFor.includes(notice.reason) ? { ...notice, subject, placed: true } : notice)
      await received(ctx, { reason: notice.reason, subject, described: subject && await described(subject), notice: id })
      return id
    },
  })
  const receiveByName = makeFunctionReference<'mutation', CheckedNotice, string>(RECEIVE_NOTICE_FUNCTION)

  /**
   * Spend the limits of one notice: its mailbox's (`me+1@` is `me@`), or,
   * without an address, which only child sexual abuse material may leave
   * out, the browser's the bot check proved. Each kind has a deployment
   * ceiling of its own, so anonymous notices never close the form to anyone
   * who gives an address.
   */
  const limitNotice = async (ctx: object, address: string | undefined): Promise<void> => {
    if (!limiter) return
    const visitor = address ? undefined : provenVisitor(ctx)
    const key = address ? `notice:${await addressDigest(mailboxOf(address))}` : visitor && `notice-visitor:${visitor}`
    if (key) await limiter.limit(ctx as never, 'report', { key, throws: true })
    await limiter.limit(ctx as never, address ? 'reportGlobal' : 'reportAnonymousGlobal', { throws: true })
  }

  const sendNotice = fn.action('sendNotice', {
    policy: { access: 'public' },
    args: {
      url: v.string(),
      reason: vReason,
      details: v.string(),
      name: v.optional(v.string()),
      email: v.optional(v.string()),
      goodFaith: v.boolean(),
      signature: v.optional(v.string()),
      subject: v.optional(vSubject),
      locale: v.optional(v.string()),
      human: v.optional(v.union(v.string(), v.null())),
      website: v.optional(v.string()),
    },
    returns: v.null(),
    handler: async (ctx, input) => {
      // The honeypot: a form that filled it is a bot's. It is told nothing went wrong, and nothing is filed, mailed or counted.
      if (input.website?.trim()) {
        logBackend('info', 'reports.honeypot', 'A notice filled the honeypot; nothing was filed, mailed or counted.')
        return null
      }
      const notice = checkedNotice(input)
      const address = notice.notifier.email
      // The bot check first: a refused call spends none of the limits.
      await verifyHuman(ctx, input.human, { action: 'report', ...(address ? { subject: address } : {}) })
      await limitNotice(ctx, address)
      const id = await ctx.runMutation(receiveByName, notice)
      if (address) {
        const locale = notice.notifier.locale
        const url = onSite(notice.url)
        await send(ctx, 'noticeReceived', { email: address, ...(url ? { url } : {}), intimate: notice.reason === 'intimate' }, { ...(locale ? { locale } : {}), idempotencyKey: `nuxt-backend:notice-received:${id}` })
      }
      return null
    },
  })

  const getAppeal = fn.query('getAppeal', {
    policy: { access: 'public' },
    args: { token: v.string() },
    returns: v.union(vAppealView, v.null()),
    handler: async (ctx, { token }): Promise<Appeal | null> => {
      if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null
      const found = await ctx.runQuery(refs.appealOf, { tokenHash: await sha256Hex(token) })
      if (!found) return null
      const described = found.subject ? await describe(ctx, found.subject) : null
      return { title: described?.title ?? null, action: found.action, reason: found.reason, ground: found.ground, at: found.at, until: found.until, appeal: found.appeal }
    },
  })

  const appealDecision = fn.mutation('appealDecision', {
    policy: { access: 'public' },
    args: { token: v.string(), text: v.string() },
    returns: v.null(),
    handler: async (ctx, args) => {
      const body = text(args.text, 'appeal', true)!
      const outcome = typeof args.token === 'string' && args.token.length >= 16 && args.token.length <= 128
        ? await ctx.runMutation(refs.fileAppeal, { tokenHash: await sha256Hex(args.token), text: body })
        : 'unknown'
      if (outcome === 'unknown') throw backendError('invalid_input', { field: 'token' }, '[nuxt-backend] This appeal link names no decision.')
      if (outcome === 'expired') throw backendError('invalid_input', { field: 'token', reason: 'appeal_expired' }, '[nuxt-backend] This decision can no longer be appealed: six months have passed.')
      if (outcome === 'appealed_already') throw backendError('invalid_input', { field: 'token', reason: 'appealed_already' }, '[nuxt-backend] This decision was appealed already.')
      await record(ctx, { type: 'report.appealed', actor: null, subjectId: null })
      return null
    },
  })

  const getAdminReports = fn.query('getAdminReports', {
    policy: { access: 'admin' },
    args: {},
    // Refused (`forbidden`) to anyone but an administrator now, in person.
    returns: vReportsConsole,
    handler: async (ctx): Promise<AdminReports> => {
      const rows = await ctx.runQuery(refs.reportsConsole, {})
      const subjects: ReportedSubject[] = rows.subjects.map(subjectView)
      const described = describedOnce(ctx)
      const notices = await placeNotices(ctx, rows.notices, subjects, described)
      for (const entry of subjects) {
        entry.described = await described(entry.subject)
        const authorId = entry.described?.authorId
        entry.author = authorId ? { id: authorId, email: await addressOf(ctx, authorId) } : null
      }
      subjects.sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity) || b.open - a.open || b.updatedAt - a.updatedAt)
      const appeals: ReportAppeal[] = []
      for (const appeal of rows.appeals) {
        const { authorId: _author, ...decision } = appeal.decision
        appeals.push({ ...appeal, decision, described: appeal.subject ? await describe(ctx, appeal.subject) : null })
      }
      return { subjects, notices, appeals }
    },
  })

  /** `describe` for one console read: each subject described once. */
  function describedOnce(ctx: GenericQueryCtx<GenericDataModel>): (subject: { table: string, id: string }) => Promise<DescribedSubject | null> {
    const known = new Map<string, Promise<DescribedSubject | null>>()
    return (subject) => {
      const key = `${subject.table}:${subject.id}`
      if (!known.has(key)) known.set(key, describe(ctx, subject))
      return known.get(key)!
    }
  }

  /**
   * The thing a notice on its own belongs under: the one it names, else the
   * one `locate` says its link points at, either only once `describe` knows
   * it, since both come from whoever sent the notice. The Reports tab lists
   * it there, and that thing's decision closes it.
   */
  async function placeOf(ctx: GenericQueryCtx<GenericDataModel>, { hint, url }: Pick<ConsoleRows['notices'][number], 'hint' | 'url'>, described: ReturnType<typeof describedOnce>): Promise<{ table: string, id: string } | null> {
    if (hint && await described(hint)) return hint
    const located = await locate(ctx, url)
    return located && await described(located) ? located : null
  }

  /**
   * File each notice on its own under its thing. Answers the notices left
   * on their own, intimate-image removal requests first by their deadline.
   */
  async function placeNotices(ctx: GenericQueryCtx<GenericDataModel>, rows: ConsoleRows['notices'], subjects: ReportedSubject[], described: ReturnType<typeof describedOnce>): Promise<ReportNotice[]> {
    const notices: ReportNotice[] = []
    for (const { hint, ...notice } of rows) {
      const at = await placeOf(ctx, { hint, url: notice.url }, described)
      if (at) placeNotice(subjects, at, notice)
      else notices.push({ ...notice, deadline: notice.reason === 'intimate' ? notice.createdAt + REMOVAL_DEADLINE_MS : null })
    }
    return notices.sort((a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity) || b.createdAt - a.createdAt)
  }

  /** The open notices on their own that the Reports tab files under a thing: closed with its decision. */
  const noticesOn = async (ctx: GenericQueryCtx<GenericDataModel>, subject: { table: string, id: string }): Promise<string[]> => {
    const described = describedOnce(ctx)
    const ids: string[] = []
    for (const notice of await ctx.runQuery(refs.unplacedNotices, {})) {
      const at = await placeOf(ctx, notice, described)
      if (at?.table === subject.table && at.id === subject.id) ids.push(notice.id)
    }
    return ids
  }

  /** The target of a decision as the component takes it: a notice on its own, or a thing with the notices filed under it, none once `describe` no longer knows it. */
  const targetOf = async (ctx: GenericQueryCtx<GenericDataModel>, subject: { table: string, id: string } | undefined, notice: string | undefined, known: boolean): Promise<Covered & { subject?: { table: string, id: string }, notice?: string }> => {
    if (!subject) return { notice: notice! }
    return known ? { subject, hinted: true, notices: await noticesOn(ctx, subject) } : { subject }
  }

  /** The refusal of `removeCopies` where nothing asks for it: it deletes other people's files, for good. */
  const copiesRefused = (why: string) => backendError('invalid_input', { field: 'removeCopies' }, `[nuxt-backend] decideReport: ${why}`)

  /** The files a decision deletes with every identical copy; none unless the administrator chose it, refused where it hides nothing or the thing shows no files. */
  const filesToRemove = (chosen: boolean | undefined, action: 'hidden' | 'dismissed', described: DescribedSubject | null): string[] => {
    if (!chosen) return []
    if (action !== 'hidden' || !described?.files?.length) throw copiesRefused('`removeCopies` goes with `hide`, on a subject whose `reports.describe` names its `files`.')
    return described.files
  }

  /** Delete the files a decision names with every identical copy, on a signed request alone: the refusal takes the whole decision back, `hide` included. */
  const removeFiles = async (ctx: GenericMutationCtx<GenericDataModel>, storageIds: string[], decided: Decided): Promise<void> => {
    if (!storageIds.length) return
    if (!decided.removal) throw copiesRefused('`removeCopies` needs a signed intimate-image removal request on the subject. Hide it without, or wait for one.')
    await ctx.runMutation(backend.storage.removeCopies, { storageIds, decision: decided.decisionId })
  }

  const decideReport = fn.mutation('decideReport', {
    policy: { access: 'admin', recentSignIn: true },
    args: { subject: v.optional(vSubject), notice: v.optional(v.string()), action: v.union(v.literal('hide'), v.literal('dismiss')), reason: v.string(), ground: v.optional(v.union(v.literal('illegal'), v.literal('terms'))), removeCopies: v.optional(v.boolean()) },
    returns: v.null(),
    handler: async (ctx, args) => {
      const adminId = await callerId(ctx)
      const reason = text(args.reason, 'reason', true)!
      const ground = args.ground ?? 'terms'
      if (!args.subject === !args.notice) throw backendError('invalid_input', { field: 'subject' }, '[nuxt-backend] decideReport: name the `subject`, or a `notice` sent without one.')
      const action = args.action === 'hide' ? 'hidden' as const : 'dismissed' as const
      const subject = args.subject ? checkedSubject(args.subject) : undefined
      const described = subject ? await describe(ctx, subject) : null
      const files = filesToRemove(args.removeCopies, action, described)
      if (subject && action === 'hidden') await hideSubject(ctx, subject, described)
      // The author may appeal a decision that hid their content: the link's token, its hash kept.
      const appealToken = action === 'hidden' && described?.authorId ? randomToken() : undefined
      const target = await targetOf(ctx, subject, args.notice, described !== null)
      const decided = await ctx.runMutation(refs.decide, { ...target, action, reason, ground, by: adminId, ...await appealFields(described, appealToken) })
      if (!decided) throw backendError('invalid_input', { field: subject ? 'subject' : 'notice' }, '[nuxt-backend] decideReport: nothing open to decide there.')
      await removeFiles(ctx, files, decided)
      if (decided.restore) await restoreSubject(ctx, subject)
      await tellDecision(ctx, { decided, described, action, reason, ground, appealToken })
      if (decided.more) await closeMore(ctx, { decision: decided.decisionId, hinted: target.hinted, notices: target.notices, url: described?.url })
      await record(ctx, decidedEvent(subject, described, { action, ground, reports: decided.reports, reason }))
      return null
    },
  })

  const closeReportsRef = makeFunctionReference<'mutation', CloseArgs>(CLOSE_REPORTS_FUNCTION) as unknown as FunctionReference<'mutation', 'internal', CloseArgs>

  /** Close the next batch of a decision's reports in a transaction of its own. The decision itself stands already. */
  async function closeMore(ctx: GenericMutationCtx<GenericDataModel>, args: CloseArgs): Promise<void> {
    await ctx.scheduler.runAfter(0, closeReportsRef, args)
  }

  const closeReports = fn.mutation('closeReports', {
    policy: { access: 'internal' },
    args: { decision: v.string(), hinted: v.optional(v.boolean()), notices: v.optional(v.array(v.string())), url: v.optional(v.string()) },
    returns: v.null(),
    handler: async (ctx, { url, ...covered }) => {
      const closed = await ctx.runMutation(refs.closeDecided, covered)
      if (!closed) return null
      await tellNotifiers(ctx, closed.notifiers, { decision: covered.decision, outcome: closed.action === 'hidden' ? 'removed' : 'kept', reason: closed.reason, url })
      if (closed.more) await closeMore(ctx, { ...covered, url })
      return null
    },
  })

  /** What a decision keeps of its author and its appeal link: the author `describe` names, and the token's hash. */
  async function appealFields(described: DescribedSubject | null, appealToken: string | undefined): Promise<{ authorId?: string, appealTokenHash?: string }> {
    return {
      ...(described?.authorId ? { authorId: described.authorId } : {}),
      ...(appealToken ? { appealTokenHash: await sha256Hex(appealToken) } : {}),
    }
  }

  /** Run the app's `hide` on a subject, refused when `describe` does not know it or it names no row. */
  async function hideSubject(ctx: GenericMutationCtx<GenericDataModel>, subject: { table: string, id: string }, described: DescribedSubject | null): Promise<void> {
    // A subject comes from whoever reported it: only one `describe` knows is the app's to hide.
    if (!described) throw backendError('invalid_input', { field: 'subject' }, `[nuxt-backend] decideReport: reports.describe answers null for this subject of '${subject.table}', so there is nothing to hide. Dismiss its reports instead.`)
    const id = normalized(ctx, subject)
    if (!id) throw backendError('invalid_input', { field: 'subject' }, `[nuxt-backend] decideReport: nothing of '${subject.table}' has that id.`)
    await options.hide(ctx, id)
  }

  /** Run the app's `restore` on a subject; `false` without one, or when the row is gone. */
  async function restoreSubject(ctx: GenericMutationCtx<GenericDataModel>, subject: { table: string, id: string } | undefined | null): Promise<boolean> {
    const id = subject ? normalized(ctx, subject) : null
    if (!id || !options.restore || !await ctx.db.get(id.table, id.id)) return false
    await options.restore(ctx, id)
    return true
  }

  /** Email a decision's outcome to each notifier (Art. 16(5)), once an address. */
  async function tellNotifiers(ctx: GenericMutationCtx<GenericDataModel>, notifiers: Decided['notifiers'], { decision, outcome, reason, url: shown }: { decision: string, outcome: 'kept' | 'removed' | 'handled', reason: string, url: string | undefined }): Promise<void> {
    for (const notifier of notifiers) {
      const locale = notifier.locale
      const url = onSite(notifier.url) ?? shown
      await send(ctx, 'noticeDecided', { email: notifier.email, ...(url ? { url } : {}), outcome, reason }, { ...(locale ? { locale } : {}), idempotencyKey: `nuxt-backend:notice-decided:${decision}:${notifier.email}` })
    }
  }

  /** Email a decision: its outcome to each notifier, and the statement of reasons to the author of what was hidden (Art. 17). */
  async function tellDecision(ctx: GenericMutationCtx<GenericDataModel>, { decided, described, action, reason, ground, appealToken }: {
    decided: Decided
    described: DescribedSubject | null
    action: 'hidden' | 'dismissed'
    reason: string
    ground: 'illegal' | 'terms'
    appealToken: string | undefined
  }): Promise<void> {
    // A notice on its own hides nothing of the app's and matches no copies: its sender hears it was acted on, never that it was removed.
    const outcome = action === 'dismissed' ? 'kept' as const : described ? 'removed' as const : 'handled' as const
    await tellNotifiers(ctx, decided.notifiers, { decision: decided.decisionId, outcome, reason, url: described?.url })
    const authorEmail = appealToken && described?.authorId ? await addressOf(ctx, described.authorId) : null
    if (!authorEmail || !described) return
    await send(ctx, 'contentRestricted', {
      email: authorEmail,
      title: described.title,
      reason,
      ground,
      notice: decided.notice,
      appealUrl: `${siteUrl()}${deps.reportPath}#${APPEAL_FRAGMENT}${appealToken}`,
      appealUntil: Date.now() + APPEAL_WINDOW_MS,
    }, { idempotencyKey: `nuxt-backend:content-restricted:${decided.decisionId}` })
  }

  const flagCrime = fn.mutation('flagCrime', {
    policy: { access: 'admin', recentSignIn: true },
    args: { subject: v.optional(vSubject), notice: v.optional(v.string()), note: v.optional(v.string()) },
    returns: v.null(),
    handler: async (ctx, args) => {
      const adminId = await callerId(ctx)
      if (!args.subject === !args.notice) throw backendError('invalid_input', { field: 'subject' }, '[nuxt-backend] flagCrime: name the `subject`, or a `notice` sent without one.')
      const note = text(args.note, 'note', false)
      const subject = args.subject ? checkedSubject(args.subject) : undefined
      const flagged = await ctx.runMutation(refs.flagCrime, { ...(subject ? { subject } : { notice: args.notice! }), by: adminId, ...(note ? { note } : {}) })
      if (!flagged) throw backendError('invalid_input', { field: subject ? 'subject' : 'notice' }, '[nuxt-backend] flagCrime: nothing was reported there.')
      await record(ctx, { type: 'report.crime_flagged', subjectId: null, ...(subject ? { targetId: subject.id, data: { table: subject.table } } : { targetId: args.notice!, data: {} }) })
      return null
    },
  })

  const decideAppeal = fn.mutation('decideAppeal', {
    policy: { access: 'admin', recentSignIn: true },
    args: { appealId: v.string(), outcome: v.union(v.literal('uphold'), v.literal('reverse')), reason: v.string() },
    returns: v.object({ restored: v.boolean() }),
    handler: async (ctx, args) => {
      const adminId = await callerId(ctx)
      const reason = text(args.reason, 'reason', true)!
      const outcome = args.outcome === 'reverse' ? 'reversed' as const : 'upheld' as const
      const decided = await ctx.runMutation(refs.decideAppeal, { appeal: args.appealId, outcome, reason, by: adminId })
      if (!decided) throw backendError('invalid_input', { field: 'appealId' }, '[nuxt-backend] decideAppeal: no open appeal has that id.')
      const restored = decided.restore && await restoreSubject(ctx, decided.subject)
      const described = decided.subject ? await describe(ctx, decided.subject) : null
      const authorEmail = decided.authorId ? await addressOf(ctx, decided.authorId) : null
      if (authorEmail) {
        await send(ctx, 'appealDecided', { email: authorEmail, title: described?.title ?? '', outcome, reason }, { idempotencyKey: `nuxt-backend:appeal-decided:${args.appealId}` })
      }
      await record(ctx, {
        type: 'report.appeal_decided',
        subjectId: decided.authorId,
        ...(decided.subject ? { targetId: decided.subject.id } : {}),
        data: { outcome, reason: trailText(reason) },
      })
      return { restored }
    },
  })

  return { reportContent, sendNotice, receiveNotice, getAppeal, appealDecision, getAdminReports, decideReport, closeReports, flagCrime, decideAppeal } as unknown as ReportsApi
}
