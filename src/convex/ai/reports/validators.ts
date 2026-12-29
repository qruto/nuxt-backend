import { v } from 'convex/values'
import { REPORT_REASONS } from './rules.js'

// What the Reports tab and the appeal page read, as the functions answer it.

/** Why someone reported content: one of `REPORT_REASONS`. */
export const vReason = v.union(...REPORT_REASONS.map(reason => v.literal(reason)))
/** The app's row a report names: its table and its id. */
export const vSubject = v.object({ table: v.string(), id: v.string() })
const vCrime = v.object({ at: v.number(), by: v.string(), note: v.optional(v.string()) })
const vAction = v.union(v.literal('hidden'), v.literal('dismissed'))

/** What the app's `describe` says of a subject, as the functions hand it on. */
export const vDescribed = v.object({ title: v.string(), url: v.optional(v.string()), authorId: v.optional(v.string()), files: v.optional(v.array(v.string())) })

/** One report or notice as the Reports tab shows it. */
export const vReportView = v.object({
  id: v.string(),
  kind: v.union(v.literal('report'), v.literal('notice')),
  reason: vReason,
  details: v.union(v.string(), v.null()),
  url: v.union(v.string(), v.null()),
  notifier: v.union(v.object({ name: v.union(v.string(), v.null()), email: v.union(v.string(), v.null()) }), v.null()),
  signature: v.union(v.string(), v.null()),
  crime: v.union(vCrime, v.null()),
  createdAt: v.number(),
})

/** One report or notice, with its removal deadline when it asks for one. */
const vReportNotice = vReportView.extend({ deadline: v.union(v.number(), v.null()) })

/** What the component and the tab both say of a reported thing, beside its reports. */
export const vSubjectState = v.object({
  open: v.number(),
  reasons: v.record(v.string(), v.number()),
  crime: v.union(vCrime, v.null()),
  heldAt: v.union(v.number(), v.null()),
  updatedAt: v.number(),
})

/** Everything the Reports tab shows. */
export const vReportsConsole = v.object({
  subjects: v.array(vSubjectState.extend({
    subject: vSubject,
    described: v.union(vDescribed, v.null()),
    author: v.union(v.object({ id: v.string(), email: v.union(v.string(), v.null()) }), v.null()),
    notices: v.array(vReportNotice),
    more: v.boolean(),
    deadline: v.union(v.number(), v.null()),
  })),
  notices: v.array(vReportNotice),
  appeals: v.array(v.object({
    id: v.string(),
    text: v.string(),
    createdAt: v.number(),
    decision: v.object({ action: vAction, reason: v.string(), at: v.number() }),
    subject: v.union(vSubject, v.null()),
    described: v.union(vDescribed, v.null()),
  })),
})

/** A decision as its appeal link shows it. */
export const vAppealView = v.object({
  title: v.union(v.string(), v.null()),
  action: vAction,
  reason: v.string(),
  ground: v.union(v.literal('illegal'), v.literal('terms')),
  at: v.number(),
  until: v.number(),
  appeal: v.union(v.object({ status: v.union(v.literal('open'), v.literal('upheld'), v.literal('reversed')), createdAt: v.number(), reason: v.union(v.string(), v.null()) }), v.null()),
})
