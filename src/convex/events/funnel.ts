import { clip } from '../core/text.js'
import { isBackendEventType } from './catalog.js'

// The growth funnel's rules, runtime-neutral (no Vue, no Convex runtime):
// the steps and the dimensions a step is broken down by, the week a moment
// falls in, an answer to "How did you hear about us?", and which event kinds
// the path records. The component counts with these; the admin views read
// them.

/** One step of the funnel. */
export type FunnelStep = 'waitlist' | 'admitted' | 'signup' | 'activation' | 'trial' | 'paid'

/** One step a person reaches, counted once per account from its sign-up on. */
export type PersonStep = 'signup' | 'activation' | 'trial' | 'paid'

/** The steps, in the order people go through them. */
export const FUNNEL_STEPS = ['waitlist', 'admitted', 'signup', 'activation', 'trial', 'paid'] as const satisfies readonly FunnelStep[]

/** The steps a person reaches, in order. */
export const PERSON_STEPS = ['signup', 'activation', 'trial', 'paid'] as const satisfies readonly PersonStep[]

/**
 * What a person's steps are broken down by:
 * - `invite`: the invite code, access link or label that admitted them;
 * - `campaign`: the first campaign link (UTM) they arrived through;
 * - `referral`: the referral code they claimed;
 * - `promotion`: the catalog promotion they first paid with;
 * - `answer`: what they said when asked how they heard about the app.
 */
export const FUNNEL_DIMENSIONS = ['invite', 'campaign', 'referral', 'promotion', 'answer'] as const satisfies readonly FunnelDimension[]

/** One dimension a person step is broken down by: see `FUNNEL_DIMENSIONS`. */
export type FunnelDimension = 'invite' | 'campaign' | 'referral' | 'promotion' | 'answer'

/** The value of a dimension nothing filled: no campaign, no answer, no invite. Read as "Direct or unknown". */
export const FUNNEL_DIRECT = 'direct'

/** Where the values past the {@link FUNNEL_VALUES_MAX} with the most people are folded in the report. */
export const FUNNEL_OTHER = 'other'

/** The most values of a dimension the report lists apart, those with the most people; the rest read as {@link FUNNEL_OTHER}. */
export const FUNNEL_VALUES_MAX = 20

/** The longest value a dimension keeps, in characters. */
export const FUNNEL_VALUE_MAX = 64

/** The most weeks the funnel and its cohorts read back. */
export const FUNNEL_WEEKS_MAX = 26

/** How long after its sign-up an account may still claim its first campaign: a day, as a referral. */
export const FIRST_TOUCH_WINDOW_MS = 24 * 60 * 60 * 1000

/** One day, in milliseconds. */
const DAY_MS = 24 * 60 * 60 * 1000

/** One week, in milliseconds. */
export const WEEK_MS = 7 * DAY_MS

/** The first Monday after the epoch (1970-01-05), 00:00 UTC: weeks start on Mondays. */
const FIRST_MONDAY_MS = 4 * DAY_MS

/** The start of the week (Monday, 00:00 UTC) a moment falls in, epoch ms. */
export function weekOf(at: number): number {
  return Math.floor((at - FIRST_MONDAY_MS) / WEEK_MS) * WEEK_MS + FIRST_MONDAY_MS
}

/**
 * A dimension's value as the funnel keeps it: trimmed, lower case, at most
 * {@link FUNNEL_VALUE_MAX} characters; {@link FUNNEL_DIRECT} for nothing.
 */
export function funnelValue(value: string | null | undefined): string {
  const trimmed = clip((value ?? '').trim().toLowerCase(), FUNNEL_VALUE_MAX)
  return trimmed || FUNNEL_DIRECT
}

/**
 * The UTM parameters a campaign link carries, as `useCampaign` reads them. A
 * first touch is counted under them; a checkout stores them on the order or
 * the subscription as `utm_source`, `utm_medium`, … metadata, each value
 * trimmed and cut to 100 characters.
 */
export interface Campaign {
  source?: string
  medium?: string
  campaign?: string
  term?: string
  content?: string
}

/** The campaign a first touch is counted under: its `utm_campaign`, else its `utm_source`; `null` without either. */
export function campaignOf(touch: Campaign | undefined): string | null {
  const name = touch?.campaign?.trim() || touch?.source?.trim()
  return name ? funnelValue(name) : null
}

/** An answer's name: a lower-case letter, then letters, digits and `-`, at most 32 characters. */
const ANSWER = /^[a-z][a-z0-9-]{0,31}$/

/** The longest free text an "Other" answer keeps, in characters. */
export const SOURCE_DETAIL_MAX = 100

/** The answers `<HowDidYouHear>` offers by default, in order: `ai-assistant` makes the channel no referrer shows visible. */
export const SOURCE_ANSWERS = ['friend', 'search', 'ai-assistant', 'social', 'podcast', 'other'] as const

/** Whether `answer` can be an answer's name. */
export function isSourceAnswer(answer: string): boolean {
  return ANSWER.test(answer)
}

/** An app's own kind, as the event path takes one. */
const APP_KIND = /^app(?:\.[a-z][a-z0-9_]*)+$/

/** Whether `kind` is an event kind the path can record: one of the package's, or an app's own under `app.`. */
export function isEventKind(kind: string): boolean {
  return isBackendEventType(kind) || APP_KIND.test(kind)
}

/** One value of a dimension, with the people of each step counted under it. */
export interface FunnelBreakdownRow {
  /** The value: a campaign, an answer's name, an invite's label, a referral code, a promotion's key; `direct` for none, `other` past the values kept apart. */
  value: string
  /** A referral code's owner, by name, while the account exists. */
  label?: string
  /** The people of each step counted under it. */
  counts: Record<PersonStep, number>
}

/** One sign-up week's cohort. */
export interface FunnelCohort {
  /** The week's start (Monday, 00:00 UTC), epoch ms. */
  week: number
  /** The accounts that signed up in it. */
  size: number
  /** How many of them were active in each week from it on: the first is its own week. */
  active: number[]
}

/** The growth funnel over a run of weeks, as `getAdminFunnel` answers it. */
export interface AdminFunnel extends Record<FunnelStep, number> {
  /** How many weeks it covers. */
  weeks: number
  /** The first week's start, epoch ms. */
  since: number
  /** The last week's start, epoch ms. */
  until: number
  /** Each person step broken down by each dimension: the values with anyone in them. */
  breakdowns: Record<FunnelDimension, FunnelBreakdownRow[]>
  /** The sign-up weeks, oldest first, with their retention. */
  cohorts: FunnelCohort[]
  /** The latest "Other" answers' own words, newest first. */
  otherAnswers: string[]
}
