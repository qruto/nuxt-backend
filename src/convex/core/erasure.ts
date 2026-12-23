// What the halves of an erasure agree on about the calls it waits on: the
// component that keeps the rows, the app's `runErasure` that
// schedules them, and the CLI that counts them (`upgrade`, `doctor`).

/** How long past its date a scheduled deletion still waits on its call, before the call counts as lost: a day. */
export const ERASURE_OVERDUE_MS = 24 * 60 * 60 * 1000

/** How long a call scheduled again has to run, before its deletion counts as lost again. */
export const ERASURE_RETIMED_MS = 60 * 60 * 1000

/**
 * Past its quick retries, how many more rounds a participant of the app's
 * that gave up gets: a provider down for longer than a few minutes, or a
 * key that lacks a scope until someone fixes it. Its plan is kept
 * meanwhile, and after the last round for an operator to run again.
 */
export const ERASURE_LATE_ROUNDS = 3

/** What the `needs_attention` alert says of an erasure nothing tries any more. */
export const ERASURE_ABANDONED = 'An erasure ran out of tries, so part of a deleted account or workspace is still stored. The `account.erasure_failed` lines of the log say which part, and what to run again. Fix the cause and run it within 30 days.'

/** How many erasures that lost their call are counted, before the count says "or more". */
export const ERASURE_LOST_COUNTED = 1000
