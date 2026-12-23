import { v } from 'convex/values'

// The shapes the waitlist functions answer, shared by the component that
// reads the rows and the functions that hand them on.

/** Where an entry stands: waiting, admitted, declined, or joined with an account. */
export const vWaitlistStatus = v.union(v.literal('waiting'), v.literal('admitted'), v.literal('declined'), v.literal('joined'))

/** Where a waiting person stands against the planned wave. */
export const vWaveStanding = v.object({
  opensAt: v.union(v.null(), v.number()),
  included: v.boolean(),
  /** Friends short of it; 0 inside it, `null` when friends cannot move anyone. */
  friendsShort: v.union(v.null(), v.number()),
})

/** One person's standing, as their status page reads it. */
export const vWaitlistStatusView = v.object({
  status: vWaitlistStatus,
  position: v.union(v.null(), v.number()),
  total: v.number(),
  joinedAt: v.number(),
  friends: v.number(),
  cap: v.union(v.null(), v.number()),
  credit: v.number(),
  perFriend: v.number(),
  wave: v.union(v.null(), vWaveStanding),
  shareCode: v.string(),
  launchNews: v.boolean(),
})

/** One entry as the Waitlist tab lists it. */
export const vWaitlistEntryRow = v.object({
  id: v.string(),
  email: v.string(),
  status: vWaitlistStatus,
  source: v.string(),
  answers: v.record(v.string(), v.string()),
  locale: v.union(v.null(), v.string()),
  note: v.union(v.null(), v.string()),
  verifiedAt: v.number(),
  boost: v.number(),
  launchNews: v.boolean(),
  mirror: v.union(v.null(), v.string()),
  declinedFor: v.union(v.null(), v.string()),
})

/** The Waitlist tab's rows: counts, the mirror's backlog, the entries and the planned wave. */
export const vWaitlistConsoleRows = v.object({
  counts: v.object({ waiting: v.number(), admitted: v.number(), declined: v.number(), joined: v.number() }),
  mirror: v.object({ pending: v.number(), drift: v.number() }),
  entries: v.array(vWaitlistEntryRow),
  wave: v.union(v.null(), v.object({ size: v.number(), opensAt: v.union(v.null(), v.number()) })),
})

/** The questions the form asks, with their choices. */
export const vWaitlistQuestions = v.record(v.string(), v.array(v.string()))

/** Everything the Waitlist tab shows: the rows and the questions. */
export const vWaitlistConsole = v.object({ ...vWaitlistConsoleRows.fields, questions: vWaitlistQuestions })

/** The room a wave has. */
export const vWaitlistCaps = v.object({
  codes: v.union(v.null(), v.object({ left: v.number(), limit: v.number() })),
  emails: v.union(v.null(), v.object({ used: v.number(), limit: v.union(v.null(), v.number()) })),
})
