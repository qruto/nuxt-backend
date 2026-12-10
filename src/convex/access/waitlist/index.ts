import { RateLimiter } from '@convex-dev/rate-limiter'
import { Resend } from 'resend'
import type { FunctionReference, RegisteredAction, RegisteredMutation, RegisteredQuery } from 'convex/server'
import { v } from 'convex/values'
import { admissionEmail, admissionProblem, type AccessPhase } from '../tickets.js'
import { firstVerified } from '../../core/secrets.js'
import { readEnv } from '../../core/delivery.js'
import { backendError } from '../../core/errors.js'
import { logBackend } from '../../core/log.js'
import { type BackendPaths, resolveBackendPaths } from '../../core/paths.js'
import {
  addressDigest,
  answersProblem,
  checkedQuestions,
  readStatusToken,
  SOURCE_FORM,
  WAITLIST_SOURCE_MAX,
  WAITLIST_WAVE_MAX,
  WAITLIST_WAVE_PLAN_MAX,
  type WaitlistQuestions,
  type WaitlistRule,
  type WaitlistStatus,
} from './rules.js'
import type { Email } from '../../email/index.js'
import { verifyHuman } from '../../core/functions.js'
import type { Access, AccessComponents, AccessCtx } from '../index.js'
import { DEFAULT_LIMITS } from '../../core/rate-limit.js'
import { callerId } from '../../core/packaged.js'
import { vWaitlistCaps, vWaitlistConsole, vWaitlistQuestions, vWaitlistStatus, vWaitlistStatusView } from './validators.js'

// The waitlist: what `backend/waitlist.ts` builds with `setupWaitlist`. The
// rows, the queue and the launch-news mirror live in the `backend`
// component (`components/backend/waitlist.ts`); the sign-in hooks record an
// entry when a new address's code checks in early access
// (`auth/launch-gate.ts`, through `setupAccess`'s gate). This file holds
// what the app serves: the join, a place by its signed link, leaving, and
// the Waitlist tab's functions.

/** Where a waiting person stands against the next wave an administrator planned: in it or not, never its size. */
export interface WaitlistWaveStanding {
  /** When the wave opens, epoch ms; `null` when no date is set. */
  opensAt: number | null
  /** Whether the person is in it now (a later friend of someone else may still move them out). */
  included: boolean
  /** How many more friends would put them in it: 0 when in it, `null` when sharing is off or the friend cap leaves no room for that many. */
  friendsShort: number | null
}

/** One person's standing, as their status page reads it. */
export interface WaitlistStatusView {
  status: WaitlistStatus
  /** The place among the people waiting, 1-based; `null` once the person is no longer waiting, and always where rank is private (`place: { rank: false }`). */
  position: number | null
  /** How many people wait; 0 where rank is private. */
  total: number
  /** When the code proved the address, epoch ms: the date the line goes by. Friends never move it; they move the place. 0 on `useWaitlist`'s stand-in before the live status answers. */
  joinedAt: number
  /** The friends who joined through their link and count. */
  friends: number
  /** The most friends that count for one person; `null` for no limit, 0 when sharing is off. */
  cap: number | null
  /** How far up the line friends (and a friend's welcome) moved them, in ms; 0 once they stop waiting. */
  credit: number
  /** How far each friend moves them, in ms; 0 when sharing is off. */
  perFriend: number
  /** Where they stand against the planned wave; `null` when none is planned or they no longer wait. */
  wave: WaitlistWaveStanding | null
  /** The code of their share link: `?ref=<shareCode>` on the page that holds the form. */
  shareCode: string
  /** Whether they asked for launch news. */
  launchNews: boolean
}

/** What a join leaves behind in `useWaitlist` and the form's `joined` event: the place a verified address holds. */
export interface WaitlistPlace extends WaitlistStatusView {
  /** The signed token of the status link, `/waitlist#<token>`. */
  token: string
}

/** One entry as the Waitlist tab lists it. */
export interface WaitlistEntryRow {
  id: string
  email: string
  status: WaitlistStatus
  source: string
  answers: Record<string, string>
  locale: string | null
  note: string | null
  /** When the code proved the address, epoch ms. */
  verifiedAt: number
  /** The friends who joined through its link. */
  boost: number
  /** Whether it asked for launch news. */
  launchNews: boolean
  /** The state of its contact at the email provider: `pending`, `synced`, `drift` or `skipped`; `null` without launch news. */
  mirror: string | null
  /** `abuse` for an entry removed as abuse. */
  declinedFor: string | null
}

/** Everything the Waitlist tab shows. */
export interface WaitlistConsole {
  counts: Record<WaitlistStatus, number>
  /** The contacts waiting to be written to the email provider, and those that drifted from their entries. */
  mirror: { pending: number, drift: number }
  /** The oldest entries of the chosen status (waiting by default), at most 200. */
  entries: WaitlistEntryRow[]
  /** The questions the app asks, with their choices: the filter's. */
  questions: WaitlistQuestions
  /** The next wave as planned: how many from the front of the line, and when it opens; `null` when none is planned. */
  wave: { size: number, opensAt: number | null } | null
}

/** The room a wave has, read from the services that bound it. */
export interface WaitlistCaps {
  /** The sign-in codes new addresses may still ask for this hour; `null` when no rate limiter is mounted. */
  codes: { left: number, limit: number } | null
  /** The email plan's quota for today; `null` when the provider's usage could not be read. */
  emails: { used: number, limit: number | null } | null
}

/** The public functions `backend/waitlist.ts` re-exports. */
export interface WaitlistApi {
  /** The questions the form asks beside the address, with their choices, for `useWaitlist` and `<WaitlistForm>`. Anyone may read them. */
  getWaitlistQuestions: RegisteredQuery<'public', Record<string, never>, Promise<WaitlistQuestions>>
  /**
   * Begin a join: check the phase, the answers and the bot check, and keep
   * the answers until the sign-in code proves the address. A public action
   * (the bot check needs `fetch`). The client then asks for the code, which
   * spends `signUpOtpGlobal`. Refused as `invalid_input` on a question's
   * field, `forbidden` (reason `bot_check`, or `waitlist_closed` outside
   * early access) or `rate_limited`.
   */
  joinWaitlist: RegisteredAction<'public', { email: string, answers?: Record<string, string>, launchNews?: boolean, launchNewsText?: string, source?: string, ref?: string, locale?: string, human?: string | null }, Promise<{ join: string }>>
  /** A person's standing, by the signed token of their status link; `null` for a token that was not signed here or an entry that is gone. */
  waitlistStatus: RegisteredQuery<'public', { token: string }, Promise<WaitlistStatusView | null>>
  /** Leave the list by the signed token: the entry and the contact are removed. */
  leaveWaitlist: RegisteredMutation<'public', { token: string }, Promise<null>>
  /** The Waitlist tab. Refused (`forbidden`) to anyone who is not an administrator now. */
  getWaitlistConsole: RegisteredQuery<'public', { status?: WaitlistStatus, domain?: string, source?: string, question?: string, answer?: string }, Promise<WaitlistConsole>>
  /** Admit entries by id, or the next `next` in line. An administrator's, in person, with a recent sign-in; each gets one "You're in" email. */
  admitWaitlist: RegisteredMutation<'public', { ids?: string[], next?: number }, Promise<{ admitted: number }>>
  /** Decline entries, or remove them as abuse (which takes back what they gave the friends who shared with them). An administrator's, in person, with a recent sign-in. */
  declineWaitlist: RegisteredMutation<'public', { ids: string[], abuse?: boolean }, Promise<{ declined: number }>>
  /** Keep a note on an entry. An administrator's, in person, with a recent sign-in. */
  noteWaitlist: RegisteredMutation<'public', { id: string, note: string }, Promise<null>>
  /** The room a wave has. Refused (`forbidden`) to anyone who is not an administrator now. */
  getWaitlistCaps: RegisteredAction<'public', Record<string, never>, Promise<WaitlistCaps>>
  /**
   * Plan the next wave: `size` people from the front of the line, opening at
   * `opensAt` (epoch ms) if a date is set; `size: null` clears the plan.
   * Each waiting person then reads whether they are in it, never its size.
   * An administrator's, in person, with a recent sign-in.
   */
  planWaitlistWave: RegisteredMutation<'public', { size: number | null, opensAt?: number | null }, Promise<null>>
}

/** The app's waitlist: `backend.access.waitlist`, from the `access.waitlist` key of `defineBackend`. */
export interface Waitlist {
  /** The questions asked beside the address. */
  questions: WaitlistQuestions
  /** The rule the line runs on, from `setupAccess({ waitlist })`: how sharing moves people, and whether a person reads their rank. */
  rule: WaitlistRule
  /** The public functions `backend/waitlist.ts` re-exports. */
  api: WaitlistApi
  /**
   * The people who asked for launch news, as the email provider holds them:
   * the ids of the segment and the topic the mirror writes to, for a launch
   * announcement. `null` before the first contact is written.
   */
  launchAudience: (ctx: Pick<AccessCtx, 'runQuery'>) => Promise<{ segmentId: string, topicId: string } | null>
}

export interface SetupWaitlistOptions {
  /** The `setupAccess` instance the waitlist is built on: its phases, its administrators and its tickets. */
  access: Access
  /** The app's `setupEmail` instance: the "You're in" email goes through it, so its overrides restyle it. */
  email: Pick<Email, 'sendTemplate'>
  /** Questions asked beside the address: each key holds the choices an answer must be one of (at most 5 questions of 20 choices). */
  questions?: WaitlistQuestions
  /**
   * Your `setupRateLimiter` instance, for the join's limits (`waitlistJoin`,
   * `waitlistJoinGlobal`). Default: the rate limiter component mounted as
   * `rateLimiter`, with the package's limits.
   */
  rateLimiter?: { limit: (ctx: { runQuery: never, runMutation: never }, name: 'waitlistJoin' | 'waitlistJoinGlobal', options?: { key?: string, throws?: boolean }) => Promise<{ ok: boolean, retryAfter?: number }> }
  /**
   * The app's paths, from the `paths.generated.ts` the Nuxt module writes
   * from nuxt.config: the "You're in" email links an admitted person to
   * `{SITE_URL}{paths.login}` (`pages.login`, `/login` by default).
   */
  paths?: Partial<BackendPaths>
}

interface WaitlistRefs {
  waitlist: {
    stage: FunctionReference<'mutation', 'internal', { email: string, key: string, answers?: Record<string, string>, launchNews?: { text: string }, source: string, ref?: string, locale?: string }, null>
    place: FunctionReference<'query', 'internal', { id: string, rank?: boolean, perFriend?: number | null }, { status: WaitlistStatus, position: number | null, total: number, boost: number, credit: number, shareCode: string, launchNews: boolean, verifiedAt: number, wave: WaitlistWaveStanding | null } | null>
    planWave: FunctionReference<'mutation', 'internal', { wave: { size: number, opensAt?: number } | null }, null>
    leave: FunctionReference<'mutation', 'internal', { id: string }, null>
    queue: FunctionReference<'query', 'internal', { limit: number }, string[]>
    admit: FunctionReference<'mutation', 'internal', { ids: string[], max?: number, label?: string, createdBy?: string }, Array<{ id: string, email: string, locale: string | null }>>
    decline: FunctionReference<'mutation', 'internal', { ids: string[], abuse?: boolean }, number>
    note: FunctionReference<'mutation', 'internal', { id: string, note: string }, null>
    consoleRows: FunctionReference<'query', 'internal', { status?: WaitlistStatus, domain?: string, source?: string, question?: string, answer?: string }, Omit<WaitlistConsole, 'questions'>>
    audience: FunctionReference<'query', 'internal', Record<string, never>, { segmentId: string, topicId: string } | null>
  }
}

/** What an admission names: the entries or how many are next, within a wave. */
function checkedWave(ids: string[] | undefined, next: number | undefined): void {
  if (next !== undefined && (!Number.isInteger(next) || next < 1 || next > WAITLIST_WAVE_MAX)) {
    throw backendError('invalid_input', { field: 'next' }, `[nuxt-backend] admitWaitlist: next is a whole number from 1 to ${WAITLIST_WAVE_MAX}.`)
  }
  if (ids && ids.length > WAITLIST_WAVE_MAX) throw backendError('invalid_input', { field: 'ids', reason: 'too_many' }, `[nuxt-backend] admitWaitlist: at most ${WAITLIST_WAVE_MAX} entries at a time.`)
  if (!ids && next === undefined) throw backendError('invalid_input', { field: 'ids' }, '[nuxt-backend] admitWaitlist: pass the entries (`ids`) or how many are next (`next`).')
}

/** The plan `planWaitlistWave` takes, checked: a size within a planned wave's bounds, and a date that is a time. */
function checkedPlan(size: number | null, opensAt: number | null | undefined): { size: number, opensAt?: number } | null {
  if (size === null) return null
  if (!Number.isInteger(size) || size < 1 || size > WAITLIST_WAVE_PLAN_MAX) throw backendError('invalid_input', { field: 'size' }, `[nuxt-backend] planWaitlistWave: the size is a whole number from 1 to ${WAITLIST_WAVE_PLAN_MAX}.`)
  if (opensAt !== undefined && opensAt !== null && !Number.isFinite(opensAt)) throw backendError('invalid_input', { field: 'opensAt' }, '[nuxt-backend] planWaitlistWave: the opening date is a time in epoch milliseconds.')
  return { size, ...(typeof opensAt === 'number' ? { opensAt } : {}) }
}

/** The words of the launch-news box the person agreed to, kept with the time as the record of consent: the form sends the ones it showed, else these. */
const LAUNCH_NEWS_TEXT = 'Email me when it launches'

/** The most characters of those words kept. */
const LAUNCH_NEWS_TEXT_MAX = 200

/** The source of a join, when the form names one: short, and plain. */
const SOURCE_SHAPE = /^[\w.:/-]+$/

/** Whether `site` is an app URL to link people to. */
const siteUrl = (): string | undefined => readEnv('SITE_URL')?.replace(/\/+$/, '')

/**
 * Run a waitlist for early access: joins proven by the sign-in code (the
 * double opt-in), a place for everyone waiting, a boost for each friend who
 * joins through their link, waves an administrator admits from the console's
 * Waitlist tab, and a mirror of the people who asked for launch news to the
 * email provider. It is built on {@link Access}: an app whose phases
 * include `early-access` records an entry whenever a new address's code
 * checks, and an admitted entry is a ticket.
 *
 * @example
 * ```ts [backend/waitlist.ts]
 * import { setupWaitlist } from 'nuxt-backend/access'
 * import { components } from './_generated/api'
 * import { access } from './access'
 * import { email } from './email'
 * import { paths } from './paths.generated'
 *
 * export const waitlist = setupWaitlist(components, {
 *   access,
 *   email,
 *   paths,
 *   questions: { role: ['Writer', 'Illustrator', 'Reader'] },
 * })
 *
 * export const { getWaitlistQuestions, joinWaitlist, waitlistStatus, leaveWaitlist, getWaitlistConsole, admitWaitlist, declineWaitlist, noteWaitlist, getWaitlistCaps, planWaitlistWave } = waitlist.api
 * ```
 */
export function setupWaitlist(components: AccessComponents, options: SetupWaitlistOptions): Waitlist {
  if (!options.access?.internals) {
    throw new TypeError('[nuxt-backend] setupWaitlist: `access` is not a setupAccess instance. Pass the app\'s, from access.ts: `setupWaitlist(components, { access, email })`.')
  }
  if (typeof (options.email as Partial<Email> | undefined)?.sendTemplate !== 'function') {
    throw new TypeError('[nuxt-backend] setupWaitlist: `email` is not a setupEmail instance. Pass the app\'s, from email.ts: `setupWaitlist(components, { access, email })`.')
  }
  const { access, email } = options
  const questions = checkedQuestions(options.questions)
  // The rule is the access's (setupAccess({ waitlist })): the sign-in page records entries by it too.
  const rule: WaitlistRule = access.internals.waitlistRule
  // Where an admitted person signs up: the sign-in page, wherever nuxt.config moves it.
  const signInPath = resolveBackendPaths(options.paths, 'setupWaitlist').login
  const refs = access.internals.refs as WaitlistRefs & Record<string, unknown>
  const { secrets, builders: fn } = access.internals
  const audit = access.internals.audit
  const own = components.rateLimiter
    ? new RateLimiter(components.rateLimiter as never, { waitlistJoin: DEFAULT_LIMITS.waitlistJoin, waitlistJoinGlobal: DEFAULT_LIMITS.waitlistJoinGlobal, signUpOtpGlobal: DEFAULT_LIMITS.signUpOtpGlobal })
    : undefined
  const limiter = options.rateLimiter ?? own

  /** The entry a status token names, if the token was signed here. */
  const entryOf = async (token: string): Promise<string | null> => firstVerified(secrets(), value => readStatusToken(value, token))

  const sharing = rule.boost.cap === null || rule.boost.cap > 0

  /** A wave's friends-short count only where the cap leaves room for that many more friends. */
  const reachable = (wave: WaitlistWaveStanding, friends: number): WaitlistWaveStanding =>
    wave.friendsShort !== null && rule.boost.cap !== null && wave.friendsShort > rule.boost.cap - friends ? { ...wave, friendsShort: null } : wave

  /** An entry's standing, as its status page reads it: the place and the count only where rank is shown. */
  async function placeFor(ctx: Pick<AccessCtx, 'runQuery'>, id: string): Promise<WaitlistStatusView | null> {
    const place = await ctx.runQuery(refs.waitlist.place, { id, rank: rule.rank, perFriend: sharing ? rule.boost.perFriend : null })
    if (!place) return null
    return {
      status: place.status,
      position: place.position,
      total: place.total,
      joinedAt: place.verifiedAt,
      friends: place.boost,
      cap: rule.boost.cap,
      credit: place.credit,
      perFriend: sharing ? rule.boost.perFriend : 0,
      wave: place.wave && reachable(place.wave, place.boost),
      shareCode: place.shareCode,
      launchNews: place.launchNews,
    }
  }

  const getWaitlistQuestions = fn.query('getWaitlistQuestions', { policy: { access: 'public' }, args: {}, returns: vWaitlistQuestions, handler: async () => questions as Record<string, string[]> })

  /** What a join is checked for before anything is spent on it: the address, the phase, the answers and the source. Answers the source to keep. */
  async function checkedJoin(ctx: Pick<AccessCtx, 'runQuery'>, input: { answers?: Record<string, string>, source?: string }, address: string): Promise<string> {
    if (admissionProblem(address) === 'malformed') throw backendError('invalid_input', { field: 'email' }, '[nuxt-backend] joinWaitlist: not an email address.')
    const phase: AccessPhase = await access.phase(ctx)
    if (phase !== 'early-access') throw backendError('forbidden', { reason: 'waitlist_closed', phase }, `[nuxt-backend] joinWaitlist: the app is ${phase}, not in early access.`)
    const problem = answersProblem(questions, input.answers)
    if (problem) throw backendError('invalid_input', { field: problem.field, reason: problem.reason }, `[nuxt-backend] joinWaitlist: "${problem.field}" ${problem.reason === 'unknown_question' ? 'is no question of this waitlist' : 'is not one of its choices'}.`)
    const source = input.source?.trim()
    if (source === undefined) return SOURCE_FORM
    if (!source || source.length > WAITLIST_SOURCE_MAX || !SOURCE_SHAPE.test(source)) {
      throw backendError('invalid_input', { field: 'source' }, `[nuxt-backend] joinWaitlist: a source is 1-${WAITLIST_SOURCE_MAX} letters, digits or . : / - _.`)
    }
    return source
  }

  const joinWaitlist = fn.action('joinWaitlist', {
    policy: { access: 'public' },
    args: {
      email: v.string(),
      answers: v.optional(v.record(v.string(), v.string())),
      launchNews: v.optional(v.boolean()),
      launchNewsText: v.optional(v.string()),
      source: v.optional(v.string()),
      ref: v.optional(v.string()),
      locale: v.optional(v.string()),
      human: v.optional(v.union(v.string(), v.null())),
    },
    returns: v.object({ join: v.string() }),
    handler: async (ctx, input): Promise<{ join: string }> => {
      const address = admissionEmail(input.email)
      const source = await checkedJoin(ctx, input, address)
      // The bot check first: a refused call spends none of the limits.
      await verifyHuman(ctx, input.human, { action: 'waitlist', subject: address })
      if (limiter) {
        await limiter.limit(ctx as never, 'waitlistJoin', { key: await addressDigest(address), throws: true })
        await limiter.limit(ctx as never, 'waitlistJoinGlobal', { throws: true })
      }
      // The browser that began the join keeps its key, and its code check carries it back.
      const join = crypto.randomUUID()
      await ctx.runMutation(refs.waitlist.stage, {
        email: address,
        key: join,
        ...(input.answers && Object.keys(input.answers).length ? { answers: input.answers } : {}),
        ...(input.launchNews ? { launchNews: { text: input.launchNewsText?.trim().slice(0, LAUNCH_NEWS_TEXT_MAX) || LAUNCH_NEWS_TEXT } } : {}),
        source,
        ...(input.ref?.trim() ? { ref: input.ref.trim().slice(0, 32) } : {}),
        ...(input.locale?.trim() ? { locale: input.locale.trim().slice(0, 35) } : {}),
      })
      return { join }
    },
  })

  const waitlistStatus = fn.query('waitlistStatus', {
    policy: { access: 'public' },
    args: { token: v.string() },
    returns: v.union(vWaitlistStatusView, v.null()),
    handler: async (ctx, { token }): Promise<WaitlistStatusView | null> => {
      const id = await entryOf(token)
      return id ? placeFor(ctx, id) : null
    },
  })

  const leaveWaitlist = fn.mutation('leaveWaitlist', {
    policy: { access: 'public' },
    args: { token: v.string() },
    returns: v.null(),
    handler: async (ctx, { token }) => {
      const id = await entryOf(token)
      if (!id) return null
      await ctx.runMutation(refs.waitlist.leave, { id })
      await audit.recordBackendEvent(ctx, { type: 'waitlist.left', actor: null })
      return null
    },
  })

  const getWaitlistConsole = fn.query('getWaitlistConsole', {
    policy: { access: 'admin' },
    args: { status: v.optional(vWaitlistStatus), domain: v.optional(v.string()), source: v.optional(v.string()), question: v.optional(v.string()), answer: v.optional(v.string()) },
    // Refused (`forbidden`) to anyone but an administrator now, in person.
    returns: vWaitlistConsole,
    handler: async (ctx, filter) => {
      const rows = await ctx.runQuery(refs.waitlist.consoleRows, filter)
      return { ...rows, questions: questions as Record<string, string[]> }
    },
  })

  /** Each person admitted gets one plain "You're in" email; the ticket stands when it cannot be sent, and an operator reads the log and writes to them. */
  async function sendAdmitted(ctx: Parameters<Email['sendTemplate']>[0], person: { id: string, email: string, locale: string | null }): Promise<void> {
    try {
      await email.sendTemplate(ctx, 'waitlistAdmitted', { email: person.email, signInUrl: `${siteUrl() ?? ''}${signInPath}` }, { ...(person.locale ? { locale: person.locale } : {}), idempotencyKey: `nuxt-backend:waitlist-admitted:${person.id}` })
    }
    catch (error) {
      logBackend('warn', 'waitlist.admitted_unsent', 'A waitlist entry was admitted but its "You\'re in" email was not sent.', error)
    }
  }

  const admitWaitlist = fn.mutation('admitWaitlist', {
    policy: { access: 'admin', recentSignIn: true },
    args: { ids: v.optional(v.array(v.string())), next: v.optional(v.number()) },
    returns: v.object({ admitted: v.number() }),
    handler: async (ctx, { ids, next }): Promise<{ admitted: number }> => {
      const adminId = await callerId(ctx)
      checkedWave(ids, next)
      // The next in line, in the order of the queue; the queue may run a few
      // seconds behind, so it is read with room to spare and cut at `next`.
      const chosen = ids ?? await ctx.runQuery(refs.waitlist.queue, { limit: (next ?? 0) * 2 + 20 })
      const admitted = await ctx.runMutation(refs.waitlist.admit, { ids: chosen, ...(next !== undefined ? { max: next } : {}), createdBy: adminId })
      for (const person of admitted) await sendAdmitted(ctx, person)
      if (admitted.length) await audit.recordBackendEvent(ctx, { type: 'waitlist.admitted', data: { count: admitted.length } })
      return { admitted: admitted.length }
    },
  })

  const declineWaitlist = fn.mutation('declineWaitlist', {
    policy: { access: 'admin', recentSignIn: true },
    args: { ids: v.array(v.string()), abuse: v.optional(v.boolean()) },
    returns: v.object({ declined: v.number() }),
    handler: async (ctx, { ids, abuse }): Promise<{ declined: number }> => {
      if (ids.length > WAITLIST_WAVE_MAX) throw backendError('invalid_input', { field: 'ids', reason: 'too_many' }, `[nuxt-backend] declineWaitlist: at most ${WAITLIST_WAVE_MAX} entries at a time.`)
      const declined = await ctx.runMutation(refs.waitlist.decline, { ids, ...(abuse ? { abuse } : {}) })
      if (declined) await audit.recordBackendEvent(ctx, { type: 'waitlist.declined', data: { count: declined, abuse: Boolean(abuse) } })
      return { declined }
    },
  })

  const noteWaitlist = fn.mutation('noteWaitlist', {
    policy: { access: 'admin', recentSignIn: true },
    args: { id: v.string(), note: v.string() },
    returns: v.null(),
    handler: async (ctx, input) => {
      await ctx.runMutation(refs.waitlist.note, input)
      return null
    },
  })

  const getWaitlistCaps = fn.action('getWaitlistCaps', {
    policy: { access: 'admin' },
    args: {},
    returns: vWaitlistCaps,
    handler: async (ctx): Promise<WaitlistCaps> => {
      return readCaps(own as never, ctx)
    },
  })

  const planWaitlistWave = fn.mutation('planWaitlistWave', {
    policy: { access: 'admin', recentSignIn: true },
    args: { size: v.union(v.null(), v.number()), opensAt: v.optional(v.union(v.null(), v.number())) },
    returns: v.null(),
    handler: async (ctx, { size, opensAt }) => {
      const wave = checkedPlan(size, opensAt)
      await ctx.runMutation(refs.waitlist.planWave, { wave })
      await audit.recordBackendEvent(ctx, { type: 'waitlist.wave_planned', data: wave ? { size: wave.size, ...(wave.opensAt !== undefined ? { opensAt: wave.opensAt } : {}) } : {} })
      return null
    },
  })

  return {
    questions,
    rule,
    launchAudience: ctx => ctx.runQuery(refs.waitlist.audience, {}),
    api: { getWaitlistQuestions, joinWaitlist, waitlistStatus, leaveWaitlist, getWaitlistConsole, admitWaitlist, declineWaitlist, noteWaitlist, getWaitlistCaps, planWaitlistWave } as unknown as WaitlistApi,
  }
}

/**
 * The room a wave has: the sign-in codes new addresses may still ask for
 * this hour (the rate limiter's `signUpOtpGlobal`), and the email plan's
 * quota for today, as the provider's usage endpoint reports it.
 */
async function readCaps(limiter: Pick<RateLimiter<typeof DEFAULT_LIMITS>, 'getValue'> | undefined, ctx: Pick<AccessCtx, 'runQuery'>): Promise<WaitlistCaps> {
  const limit = DEFAULT_LIMITS.signUpOtpGlobal.rate
  let codes: WaitlistCaps['codes'] = null
  if (limiter) {
    try {
      const { value } = await limiter.getValue(ctx as never, 'signUpOtpGlobal')
      codes = { left: Math.max(0, Math.min(limit, Math.floor(value))), limit }
    }
    catch (error) {
      logBackend('warn', 'waitlist.caps_unread', 'The sign-in code budget could not be read for the Waitlist tab.', error)
    }
  }
  const key = readEnv('EMAIL_API_KEY')
  let emails: WaitlistCaps['emails'] = null
  if (key) {
    try {
      const usage = await new Resend(key).usage.get()
      if (!usage.error) emails = { used: usage.data.emails.daily.used, limit: usage.data.emails.daily.limit }
    }
    catch (error) {
      logBackend('warn', 'waitlist.caps_unread', 'The email provider\'s usage could not be read for the Waitlist tab.', error)
    }
  }
  return { codes, emails }
}

export { LAUNCH_NEWS_TEXT }
