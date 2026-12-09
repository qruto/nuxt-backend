import { WorkflowManager, type WorkflowComponent, type WorkflowCtx } from '@convex-dev/workflow'
import {
  type Auth,
  createFunctionHandle,
  type FunctionReference,
  type GenericActionCtx,
  type GenericDataModel,
  type GenericMutationCtx,
  type GenericQueryCtx,
  getFunctionName,
  internalActionGeneric,
  internalMutationGeneric,
  makeFunctionReference,
  mutationGeneric,
  paginationOptsValidator,
  queryGeneric,
  type RegisteredAction,
  type RegisteredMutation,
  type RegisteredQuery,
} from 'convex/server'
import { type ObjectType, type PropertyValidators, v } from 'convex/values'
import type { ComponentApi } from '../components/backend/_generated/component.js'
import { DEFAULT_ADMIN_ROLES } from '../core/constants.js'
import { backendError, getBackendError } from '../core/errors.js'
import {
  budgetPeriod,
  bucketOf,
  chargeInFlight,
  checkQueuePolicy,
  DEFAULT_CONCURRENCY,
  DEFAULT_MODEL_LIMIT,
  DEFAULT_STALL_AFTER,
  type JobTier,
  MAX_CONCURRENCY,
  type QueuePolicy,
  refundInFlight,
  retryDelay,
  STEP_ATTEMPTS,
  windowStartOf,
} from './jobs-policy.js'
import { logBackend } from '../core/log.js'
import { type Administrators, createAccessReads, isAdministratorNow, requireAdministratorInPerson } from '../core/policy.js'
import { setupAudit } from '../events/index.js'
import type { CostReport, SpendReservation } from '../billing/index.js'
import { BILLING_ACCESS, BILLING_METERS, BILLING_TO } from '../billing/context.js'
import { requireCreditAmount } from '../billing/credits.js'
import { providerFailurePasses, providerRefusesForGood } from '../billing/provider-failure.js'
import type { Ai, AiModel, MeteredModel } from './config.js'
import { AI_CONTEXTS } from './context.js'
import { usageOf } from './costs.js'
import { catalogPayload, classifyStepError, EMPTY_ATTEMPTS, failurePayload, isPassing, modelOutcomeOf } from './job-errors.js'
import type { ModerationInput, ModerationSubject } from './moderation.js'
import { type AiImageModel, meteredImageModel } from './images.js'
import { settledAmount } from './metering.js'
import { meteredModel, type ModelCall, modelIdOf, modelRefusal, requireModelId, routeModel } from './models.js'
import { provenVisitor } from '../core/visitor.js'
import { imageStore, type ImageStoreContext, type JobProvenance, type ProvenanceRefs } from './provenance/index.js'

export type { JobTier } from './jobs-policy.js'

// The generation queue: `defineJobQueue` in backend/jobs.ts. Jobs run as
// durable workflows on the app's Workflow component; the queue's policy
// lives in the backend component (components/backend/jobs.ts) and in
// jobs-policy.ts. The queue's own functions are exported from
// backend/jobs.ts with `jobs.api`, and the queue schedules them by name:
// `jobs:runQueue` (the pick, the stall sweep, progress and each workflow's
// end) and `jobs:billJob` (the charge, the refund and the cost report).

/** The module `defineJobQueue` lives in: the queue schedules its own functions there, by name. */
const MODULE = 'jobs'
const RUN_QUEUE = makeFunctionReference<'mutation'>(`${MODULE}:runQueue`) as unknown as FunctionReference<'mutation', 'internal'>
const BILL_JOB = makeFunctionReference<'action'>(`${MODULE}:billJob`) as unknown as FunctionReference<'action', 'internal'>

/** How long a queued job's credits are held: a week, the longest a reservation may last. */
const HOLD_MS = 7 * 24 * 60 * 60 * 1000

/** How many times a failed job's refund is tried before it waits for an administrator: about four hours of tries. */
const REFUND_ATTEMPTS = 8

/** How many times an owed charge is tried, the first in the job itself, before it is given up: about two hours of tries. */
const OWED_ATTEMPTS = 8

/** The wait before a refund's or an owed charge's next try: a minute, doubling, at most two hours. */
const billBackoff = (attempt: number): number => Math.min(2 ** attempt * 60_000, 2 * 60 * 60 * 1000)

/** How many times a hold or a charge waits for a balance or a customer billing has not synced yet before the job fails: about five minutes of waits. */
const BILL_WAITS = 6

/** The wait before such a hold or charge is tried again: five seconds, doubling. */
const billWait = (attempt: number): number => 5000 * 2 ** attempt

/** How many times the claim at sign-up looks for the new account's workspace: about a minute of tries. */
const CLAIM_ATTEMPTS = 7

/** The wait before the claim's next look: a second, doubling. */
const claimBackoff = (attempt: number): number => 2 ** attempt * 1000

/** How long a step's model calls may run, unless it sets its own `timeout`: three minutes, or less under a shorter `stallAfter`. */
const DEFAULT_STEP_TIMEOUT = 3 * 60 * 1000

/** How many times a step may find no free turn before its job fails: about a day at one call a minute. */
const MAX_WAITS = 1500

/** The owner of a job the app runs for itself (`billTo: 'app'`): the images its steps store are the app's, in no account's quota, export or erasure. */
const APP_OWNER = 'app'

/** The prefix of a failed workflow's message that carries a catalog error from the job's handler. */
const CATALOG_MARK = 'nuxt-backend:job-error:'

/** The components `defineJobQueue` reads from your generated `components` object. */
export interface JobQueueComponents {
  /** The `backend` component: the queue's rows live there. */
  backend: object
  /** The Workflow component the jobs run on, as the scaffold mounts it. */
  workflow?: WorkflowComponent
}

/** The backend component's handles the queue calls. */
type JobBackend = Pick<ComponentApi<'backend'>, 'jobs' | 'adapter' | 'billing'> & Partial<Pick<ComponentApi<'backend'>, 'flags' | 'audit'>>

/** Jobs a signed-out visitor may start (`defineJobQueue({ guest })`). */
export interface GuestJobs {
  /**
   * How many jobs one visitor (one browser, by its cookie) may start before
   * signing up: `1` is one free try. Counts the jobs that wait, run or are
   * done; a failed or canceled one gives its try back. A done one stays
   * used for the visitor cookie's year, after its record is pruned.
   */
  perVisitor: number
}

/**
 * How a job ended, as `onJobEnd` receives it: use these as your function's
 * `args` (`internalMutation({ args: vJobEnd, handler })`).
 */
export const vJobEnd = {
  /** The job's id, as `jobs.enqueue` returned it. */
  jobId: v.string(),
  /** Its `jobs.define` export, as `module:name`. */
  kind: v.string(),
  /** How it ended. A stall is `failed`, its `error` reason `stalled`. */
  status: v.union(v.literal('done'), v.literal('failed'), v.literal('canceled')),
  /** Why it failed, as a catalog error payload: `{ code, ...fields }`. */
  error: v.optional(v.any()),
  /** The args it was put in line with. */
  args: v.any(),
  /**
   * Which run ended: `0` for the first, one more for each administrator's
   * retry. Every run ends, and is heard, once: a later run's end is the
   * newer news, so a retried job's `done` wins over its earlier `failed`.
   */
  retries: v.number(),
  /** When this run ended, in ms since the epoch. */
  endedAt: v.number(),
  /**
   * The credits this run was charged: its `cost`, or what `job.charge`
   * charged; `0` for a run charged nothing. A refund may still be on its
   * way for a failed or canceled one: the queue gives it.
   */
  charged: v.number(),
  /** Put in line `{ free: true }`: it held, charged and counted nothing. */
  free: v.boolean(),
  /**
   * The credits its charge still owes, for a kind charged by output whose
   * `job.charge` the provider refused for now: the job is `done` (or
   * canceled without a refund), its result stands, its hold stays taken and
   * the queue tries the charge again in the background. `onOwedCharge`
   * hears how that ends. Absent when nothing is owed.
   */
  owed: v.optional(v.number()),
}

/** A job's end as `onJobEnd` receives it ({@link vJobEnd}). */
export type JobEnd = {
  jobId: string
  kind: string
  status: 'done' | 'failed' | 'canceled'
  error?: Record<string, unknown>
  args: unknown
  retries: number
  endedAt: number
  charged: number
  free: boolean
  owed?: number
}

/**
 * Your internal mutation, or action, that hears of every job's end: taking
 * `vJobEnd` as its args, passed by its reference (`internal.prints.ended`).
 */
export type OnJobEnd = FunctionReference<'mutation' | 'action', 'internal', JobEnd>

/**
 * How an owed charge ended, as `onOwedCharge` receives it: use these as
 * your function's `args` (`internalMutation({ args: vOwedCharge, handler })`).
 */
export const vOwedCharge = {
  /** The job's id, as `jobs.enqueue` returned it. */
  jobId: v.string(),
  /** Its `jobs.define` export, as `module:name`. */
  kind: v.string(),
  /** The args it was put in line with. */
  args: v.any(),
  /** Which run of the job charged it, as `vJobEnd` counts them. */
  retries: v.number(),
  /**
   * `charged`: the provider took the charge at last, under the same
   * idempotency key, so it is billed once. `given_up`: every try failed,
   * or the provider refused it in a way no try changes (a revoked access
   * token), so it was given up at once; the hold went back and the job
   * stays uncharged, for an administrator's retry from the Queue tab
   * (`retryJob`).
   */
  status: v.union(v.literal('charged'), v.literal('given_up')),
  /** The credits it owed: what `job.charge` charged. */
  credits: v.number(),
  /** When it ended, in ms since the epoch. */
  at: v.number(),
}

/** An owed charge's end as `onOwedCharge` receives it ({@link vOwedCharge}). */
export type OwedCharge = {
  jobId: string
  kind: string
  args: unknown
  retries: number
  status: 'charged' | 'given_up'
  credits: number
  at: number
}

/** Your internal mutation, or action, that hears how an owed charge ended: taking `vOwedCharge` as its args. */
export type OnOwedCharge = FunctionReference<'mutation' | 'action', 'internal', OwedCharge>

/** Where a model's limit starts, and the range it adapts within, in calls a minute. */
export interface JobModelLimit {
  perMinute: number
  /** The floor a `429` halves it to. Default `1`. */
  min?: number
  /** The ceiling clean calls grow it to. Default `30`. */
  max?: number
}

export interface DefineJobQueueOptions {
  /** Your `setupAi(...)` instance: jobs share its billing, its model route, its `ai` rate limit and the `pause_ai` switch. */
  ai: Ai
  /** How many jobs run at once across the app. Default `3`; the admin console changes it without a deploy. */
  concurrency?: number
  /** Running jobs one owner may have, for a tier that sets none. Default `1`. */
  perOwner?: number
  /** What each plan gets in the line, best first. See {@link JobTier}. */
  tiers?: Record<string, JobTier>
  /** Where each model's limit starts. A model not listed starts at 6 calls a minute, between 1 and 30. */
  models?: Record<string, JobModelLimit>
  /** How long a running job may go without a sign of life before it fails and is refunded, in ms. Default 5 minutes. */
  stallAfter?: number
  /** The Workflow component the jobs run on. Default `components.workflow`. */
  workflow?: WorkflowComponent
  /**
   * Let a signed-out visitor start jobs of the kinds defined with
   * `guest: true`, after `verifyHuman` in the same mutation: free, under
   * the `aiGlobal` limit, at the guest rank, and claimed by the account
   * that signs up in their browser. Needs setupAi's `rateLimiter`.
   */
  guest?: GuestJobs
  /**
   * Hear of every job's end: done, failed, stalled, or canceled while it
   * waited or ran, with its id, kind, args, error, run (`retries`) and
   * `endedAt`. Your internal mutation or action, by its reference, taking
   * `vJobEnd`: settle what your own rows say about the job (fail its
   * document, tell its owner) without a sweep of your own. Credits are the
   * queue's: it lets the hold go and schedules the refund as the job ends,
   * or, while a charge is still on its way, once that charge lands. Never
   * settle credits here.
   *
   * @guarantee
   * - Runs: as its own function, scheduled by the transaction that ended the job, once it commits
   * - Delivery: once per run of a job, whichever way it ended, except a job erased with its owner's account, which ends unheard; a mutation runs exactly once, an action at most once
   * - Order: after the job's row reads its end; a retried job's runs are heard in turn, `retries` counting up; ends of different jobs run in no set order
   * - When it throws: the failure is the hook's own, in the deployment's logs; the job's end and the queue's handling of its credits stand
   * - Idempotency: an administrator's retry runs a failed job again, and it ends again: compare `retries` with the run you last recorded, and let a later run's end win
   */
  onJobEnd?: OnJobEnd
  /**
   * Hear how a charge the queue owed ended: a kind charged by output whose
   * `job.charge` the provider refused for a passing reason ends `done`
   * with `owed` on its `onJobEnd`, and the queue tries the charge again
   * in the background. This hears it `charged` once it lands, or
   * `given_up` after its last try, or at once when the provider refuses it
   * in a way no try changes (a revoked access token), with the job's id,
   * kind, args, run and the credits it owed. Your internal mutation or action, by its
   * reference, taking `vOwedCharge`: settle what your rows say about the
   * charge. Never move credits here.
   *
   * @guarantee
   * - Runs: as its own function, scheduled by the transaction that recorded how the charge ended, once it commits
   * - Delivery: once per owed charge that ends, `charged` or `given_up`; an administrator's retry of a given-up charge owes it again, and it ends again
   * - Order: after `onJobEnd` was scheduled for the run that owed it, unless the charge landed or was given up while the job still ran, when it may run first; owed charges of different jobs end in no set order
   * - When it throws: the failure is the hook's own, in the deployment's logs; the charge's outcome stands
   * - Idempotency: a retried charge that lands after it gave up is heard `charged` after `given_up`: let the later one win
   */
  onOwedCharge?: OnOwedCharge
}

/** How far a job got, as `job.progress` reports it. */
export interface JobProgress {
  done: number
  total: number
  label?: string
}

/** What `job.charge` takes beside the credits. */
export interface JobChargeOptions {
  /**
   * More of your own string metadata for the usage event, such as the id
   * of what the job made (`{ stripId }`): merged with the queue's
   * `userId` and `job`, which win over keys of the same name. Within the
   * billing provider's limits on a usage event: at most 47 keys (it takes
   * 50, and the queue adds `userId`, `job` and the meter's amount), each of
   * 1 to 40 ASCII characters, not starting with `_` (the provider's own
   * keys, such as `_cost` and `_llm`) or `$`, and values of at most 500
   * characters. `job.charge` throws a `TypeError` past them.
   */
  metadata?: Record<string, string>
}

/** What a job's handler gets: its id, and the durable calls it orders. */
export interface JobContext {
  /** The job's id. */
  id: string
  /**
   * Run a step and return what it returned. A step that finds no free turn
   * at its model, or answers `429`, a timeout or a passing provider error,
   * is waited for and run again, up to 4 attempts.
   */
  run: <Step extends FunctionReference<'action', 'internal'>>(step: Step, args: Omit<Step['_args'], 'queuedJob'>) => Promise<StepResult<Step['_returnType']>>
  /** Report how far the job got: `useJob` shows it, and it tells the queue the job is alive. */
  progress: (progress: JobProgress) => Promise<void>
  /**
   * Charge what the job made, for a kind defined with `charge: 'output'`:
   * `credits`, at most the `cost` held when it joined; the rest of the
   * hold goes back unbilled. Once: a later call changes nothing. A job that
   * fails after it is refunded what it was charged. Throws in a kind that
   * charges at start; does nothing in a job put in line `{ free: true }`.
   *
   * A balance short of the credits fails the job. A refusal that may pass
   * (the provider down or rate limiting, no billing customer yet) leaves
   * the charge owed: the job runs on and ends `done`, its hold stays
   * taken, and the queue tries the charge again in the background
   * (`onOwedCharge`). A billing provider that refuses the charge itself,
   * such as a revoked access token, gives it up at once: the job runs on
   * and ends `done` uncharged, its hold back, `onOwedCharge` hears
   * `given_up`, and `ai.job_charge_refused` is logged. `metadata` goes on the usage event
   * beside the queue's own, within the provider's limits
   * ({@link JobChargeOptions.metadata}): past them, `job.charge` throws.
   */
  charge: (credits: number, options?: JobChargeOptions) => Promise<void>
}

/**
 * What a step returned, as `job.run` hands it back: the `value` member of the
 * step's registered return type. Its other member, a record of any keys,
 * is the queue's own outcome and never reaches the handler.
 */
export type StepResult<Returned> = 0 extends (1 & Returned)
  ? unknown
  : Returned extends { value: infer Value } ? (string extends keyof Returned ? never : Value) : never

/** A kind of job: `jobs.define`. */
export interface JobDefinition<Args extends PropertyValidators, Result> {
  /** The credit meter its price is held from and charged to, or `false` for a free job. */
  meter: string | false
  /**
   * Its price in credits: a number, or read from the args once when it
   * joins. Default `1`. With `charge: 'output'`, the most it may cost:
   * what is held while it waits and runs.
   */
  cost?: number | ((args: ObjectType<Args>) => number)
  /**
   * When its credits are charged: `'start'` (the default), the whole
   * `cost` as its first step; or `'output'`, what the handler passes to
   * `job.charge(n)` once it knows what it made, the hold taken again as
   * its first step. An `'output'` job that ends without `job.charge`, or
   * fails, or is canceled before it, costs nothing.
   */
  charge?: 'start' | 'output'
  /**
   * A signed-out visitor may start it too (`defineJobQueue({ guest })`):
   * free for them, the app pays. A member who starts it pays as for any
   * other kind.
   */
  guest?: boolean
  /**
   * What to check with the safety classifier (`setupAi({ moderation })`),
   * from the args: as the job's first step, before the charge. A job the
   * policy blocks fails with `invalid_input`, reason `content_blocked`,
   * and its hold is released; one flagged in a category the policy lets
   * through runs, recorded. Its flag names the job and its starter; add
   * `subject` and `stage` to name them in your words.
   */
  moderate?: (args: ObjectType<Args>) => ModerationInput & Pick<ModerationSubject, 'subject' | 'stage'>
  args: Args
  /** The steps, in order. Runs as a durable workflow: read data and call models in steps, never here. */
  handler: (job: JobContext, args: ObjectType<Args>) => Promise<Result>
}

/** What a step's handler gets beside the action context. */
export interface JobStepContext extends ImageStoreContext {
  /** The model to call: the step's own, or another by id or object. */
  model: (model?: AiModel) => MeteredModel
  /**
   * The image model to call with the AI SDK's `generateImage`: the step's
   * own, or another by id or object. Through the same route as `ctx.model()`
   * (`setupAi({ routes })` included), and metered the same way: its cost
   * counts in the job's cost report, the Costs tab and `spendLimit`, and
   * `ctx.storeImage` names it in the image's provenance.
   */
  image: (model?: AiImageModel) => ImageModelOf
  /** Aborted when the step's `timeout` runs out: every `ctx.model()` and `ctx.image()` call gets it unless it brings its own. */
  signal: AbortSignal
  /**
   * Settings to spread into `generateText`, `streamText` or
   * `generateImage`: no retries of the AI SDK's own (the queue retries the
   * step, under the model's limit), and the step's `signal`.
   */
  callSettings: { maxRetries: 0, abortSignal: AbortSignal }
  /**
   * The job it runs for, which attempt this is, and who it is for: its
   * `owner`, the billing entity that pays (a workspace, an account under
   * `billTo: 'user'`, `guest:<visitor>` or `app`), and `userId`, the
   * account that started it, when somebody signed in did. `ai.moderate`
   * and `ai.requireSafe` called in the step name them on a flag unless
   * told otherwise.
   */
  job: StepJob
}

/** The job a step runs for, as `ctx.job` names it. */
export interface StepJob {
  id: string
  attempt: number
  owner: string
  userId?: string
}

/** The image model `ctx.image()` returns: an AI SDK image model. */
export type ImageModelOf = ReturnType<typeof meteredImageModel>

/** A step of a job: `jobs.step`. */
export interface JobStepDefinition<Args extends PropertyValidators, Result> {
  /**
   * The model its calls go to, a language or an image model's id: the step
   * takes a turn from this model's limit before it runs, and `ctx.model()`
   * or `ctx.image()` calls it when named no other.
   */
  model?: AiModel
  /**
   * How long its model calls may run, in ms, before they are aborted and the
   * attempt is tried again as a timeout. Default 3 minutes, or 80% of
   * `stallAfter` when that is less; it must be shorter than `stallAfter`.
   */
  timeout?: number
  args: Args
  handler: (ctx: GenericActionCtx<GenericDataModel> & JobStepContext, args: ObjectType<Args>) => Promise<Result>
}

/** A job as `getJob` reads it, for `useJob`. */
export interface JobView {
  id: string
  kind: string
  status: 'queued' | 'running' | 'done' | 'failed' | 'canceled'
  waitingOn?: 'line' | 'owner' | 'paused'
  position?: number | null
  estimatedWait?: number
  progress?: JobProgress
  result?: unknown
  /** Why it failed, as a catalog error payload: `{ code, ...fields }`. */
  error?: Record<string, unknown>
  joinedAt: number
  startedAt?: number
  endedAt?: number
  /** Whether the caller may cancel it. */
  canCancel: boolean
  /**
   * What made its result, once it is `done` and `setupAi({ provenance })` is
   * on: the models its steps called, when it finished, and the ids of the
   * inputs its `ctx.storeImage` calls named.
   */
  provenance?: JobProvenance
  /**
   * The credits it was charged so far: its `cost` once charged at start,
   * what `job.charge` charged for a kind charged by output, `0` before a
   * charge. A failed or canceled job's refund may still be on its way.
   */
  charged: number
  /** Put in line `{ free: true }`: it holds, charges and counts nothing. */
  free: boolean
  /**
   * A charge it still owes, for a kind charged by output whose
   * `job.charge` the provider refused: the credits, and whether the queue
   * gave up trying (`givenUp`, after its last try or at once for a refusal
   * no try changes) or still tries. `charged` reads
   * `0` until it lands. Absent when nothing is owed.
   */
  owed?: JobOwed
}

/** A charge a job still owes ({@link JobView.owed}). */
export interface JobOwed {
  credits: number
  givenUp: boolean
}

/** A job as `jobs.get` reads it for your own functions: `getJob`'s view, with who owns it and its args. */
export interface JobRecord extends Omit<JobView, 'canCancel'> {
  /** Who pays for it: a billing entity, `guest:<visitor>` or `app`. */
  owner: string
  /** Who put it in line, when somebody signed in did. */
  userId?: string
  /** The args it was put in line with. */
  args: unknown
}

/** What `jobs.cancel` takes. */
export interface CancelOptions {
  /** Give a running job's charged credits back as well. Default `false`: a running job stays charged for what it made so far. */
  refund?: boolean
}

/** A job as the admin console lists it. */
export interface AdminJobView {
  id: string
  kind: string
  owner: string
  userId?: string
  tier?: string
  status: JobView['status']
  /** A job a signed-out visitor started: `owner` is `guest:<visitor>` until a sign-up claims it. */
  guest: boolean
  attempts: number
  retries: number
  cost: number
  /** What `job.charge` charged, for a kind charged by output. */
  price?: number
  /** A charge it still owes ({@link JobView.owed}): an administrator's retry tries a given-up one again. */
  owed?: JobOwed
  joinedAt: number
  startedAt?: number
  endedAt?: number
  error?: Record<string, unknown>
  /** The provider's own text for the last failed attempt, cut to 500 characters. */
  lastError?: string
  deadLetter: boolean
}

/** What `setQueue` takes. Each tier field takes `null` to go back to `backend/jobs.ts`. */
export interface QueueChange {
  paused?: boolean
  concurrency?: number | null
  tier?: { name: string, perOwner?: number | null, dedicated?: number | null, budget?: { units: number } | null }
  model?: { id: string, perMinute?: number, min?: number, max?: number }
}

/** The functions behind `useJob()` and the admin console's Queue tab, to re-export from `backend/jobs.ts`. */
export interface JobQueueApi {
  getJob: RegisteredQuery<'public', { jobId: string }, Promise<JobView | null>>
  cancelJob: RegisteredMutation<'public', { jobId: string, refund?: boolean }, Promise<null>>
  getQueue: RegisteredQuery<'public', Record<string, never>, Promise<unknown>>
  listJobs: RegisteredQuery<'public', { paginationOpts: { numItems: number, cursor: string | null }, deadLetters?: boolean }, Promise<unknown>>
  setQueue: RegisteredMutation<'public', QueueChange & Record<string, unknown>, Promise<null>>
  retryJob: RegisteredMutation<'public', { jobId: string }, Promise<null>>
  discardJob: RegisteredMutation<'public', { jobId: string }, Promise<null>>
  /** Internal: the pick, the stall sweep, a job's progress and each job's end. */
  runQueue: RegisteredMutation<'internal', Record<string, unknown>, Promise<null>>
  /** Internal: a job's charge, refund and cost report. */
  billJob: RegisteredAction<'internal', { op: 'charge' | 'hold' | 'refund' | 'owed' | 'report' | 'moderate', jobId: string, attempt?: number, amount?: number, metadata?: Record<string, string>, input?: ModerationInput & Pick<ModerationSubject, 'subject' | 'stage'> }, Promise<null | { blocked: Record<string, unknown> } | { wait: number }>>
}

/** What `jobs.enqueue` takes beside the kind and its args. */
export interface EnqueueOptions {
  /** Who owns and pays for the job: the caller's billing entity (`'entity'`, the default), or the app itself (`'app'`, a `meter: false` kind). */
  billTo?: 'entity' | 'app'
  /**
   * Run this one job of a metered kind for nothing: it holds no credits,
   * is never charged and counts in no tier's budget. Your mutation decides
   * who gets it, such as a plan's monthly free generation.
   */
  free?: boolean
}

/** The queue `defineJobQueue` returns. */
export interface JobQueue {
  /** Declare a kind of job. Export it: Convex registers it by name. */
  define: <Args extends PropertyValidators, Result>(definition: JobDefinition<Args, Result>) => RegisteredMutation<'internal', Record<string, unknown>, Promise<unknown>>
  /** Declare a step a job runs: an internal action whose `ctx.model()` calls its model. Export it. */
  step: <Args extends PropertyValidators, Result>(definition: JobStepDefinition<Args, Result>) => RegisteredAction<'internal', ObjectType<Args> & { queuedJob?: { id: string, attempt: number } }, Promise<{ value: Result } | Record<string, unknown>>>
  /**
   * Put a job in line from a mutation of yours: checks the caller, the
   * `pause_ai` switch, the model route, the `ai` limit, the tier's budget and
   * the credits, in that order; a refusal throws and rolls the mutation
   * back. Resolves with the job's id.
   *
   * `{ billTo: 'app' }` puts in line a job the app runs for itself, such as
   * content it seeds for everyone: a `meter: false` kind, owned by the app
   * rather than the caller's billing entity, with nobody signed in needed.
   * It checks `pause_ai`, the model route and the `aiGlobal` limit, counts
   * in no budget, and the images its steps store are the app's: in no
   * account's quota, export or erasure, read with `storage.fileUrl` and
   * deleted with `storage.release`. Decide in your mutation who may start it.
   */
  enqueue: <Kind extends FunctionReference<'mutation', 'internal'>>(ctx: GenericMutationCtx<GenericDataModel>, job: Kind, args: Record<string, unknown>, options?: EnqueueOptions) => Promise<{ jobId: string }>
  /**
   * Read a job from a query or mutation of yours, whoever owns it: `getJob`'s
   * view, with its owner and args, and its place in line while it waits.
   * `null` for an id that is no job. Decide in your function who may see it.
   */
  get: (ctx: GenericQueryCtx<GenericDataModel>, jobId: string) => Promise<JobRecord | null>
  /**
   * Cancel a job from a mutation of yours, whoever started it: a waiting job
   * leaves the line and its hold goes back; a running one stops after its
   * current step, charged unless `refund`. Resolves with how it was, or
   * `null` for a job that had already ended or is none. `onJobEnd` hears of
   * the end. Decide in your mutation who may cancel it.
   */
  cancel: (ctx: GenericMutationCtx<GenericDataModel>, jobId: string, options?: CancelOptions) => Promise<'queued' | 'running' | null>
  api: JobQueueApi
}

type Ctx = GenericMutationCtx<GenericDataModel>
type ActionCtx = GenericActionCtx<GenericDataModel>
type ReadCtx = GenericQueryCtx<GenericDataModel>
type StepOutcome = { value?: unknown, ok: true } | { wait: number } | { retry: number } | { fail: Record<string, unknown> }
type JobRow = {
  _id: string
  kind: string
  args: unknown
  owner: string
  userId?: string
  visitor?: string
  status: JobView['status']
  tier?: string
  cost: number
  meter?: string
  hold?: Omit<SpendReservation, 'entityId'>
  charged: boolean
  refunded: boolean
  charging?: number
  free?: boolean
  /** What `job.charge` charged, for a kind that charges by output. */
  price?: number
  refundOwed?: 'pending' | 'given_up'
  refundAt?: number
  chargeOwed?: 'pending' | 'given_up'
  chargeAt?: number
  chargeMetadata?: Record<string, string>
  workflowId?: string
  attempts: number
  retries: number
  progress?: JobProgress
  result?: unknown
  error?: Record<string, unknown>
  lastError?: string
  usage?: { usd?: number, input: number, output: number, cached: number, models: string[] }
  deadLetter?: boolean
  joinedAt: number
  startedAt?: number
  endedAt?: number
  budgetCounted: number
  refund?: boolean
  cancel?: { by: string, refund: boolean }
}

/** The error a failed workflow carries: a catalog error's payload behind a mark, else the plain message. */
function markedError(error: unknown): Error {
  const payload = catalogPayload(error)
  return payload ? new Error(`${CATALOG_MARK}${JSON.stringify(payload)}`) : (error instanceof Error ? error : new Error(String(error)))
}

/** A catalog error's payload read back from a failed workflow's message. */
function payloadOfMessage(message: string): Record<string, unknown> | undefined {
  const at = message.indexOf(CATALOG_MARK)
  if (at === -1) return undefined
  const json = message.slice(at + CATALOG_MARK.length).split('\n')[0]!
  try {
    const payload = JSON.parse(json) as Record<string, unknown>
    return typeof payload.code === 'string' ? payload : undefined
  }
  catch {
    return undefined
  }
}

/** A refusal's payload, as the job row keeps it. */
const payloadOf = (error: unknown): Record<string, unknown> => catalogPayload(error) ?? { code: 'unavailable', service: 'ai', reason: 'job_failed' }

const failure = (reason: 'provider_refused' | 'stalled' | 'job_failed') => ({ code: 'unavailable', service: 'ai', reason })

/** The fields that are set: a Convex value has no `undefined` in it. */
function defined<T extends Record<string, unknown>>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T
}

/** The provider's own text for an error, for administrators only. */
const errorText = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 500)

/**
 * Declare the app's generation queue, once, in `backend/jobs.ts`: kinds of
 * jobs (`jobs.define`) run their steps (`jobs.step`) in a fair line with
 * tiers from plan features, each model under a limit that adapts to `429`s,
 * credits held while a job waits, charged when it starts and refunded when
 * it fails, and each job's cost reported to the billing provider.
 *
 * @example
 * ```ts
 * // backend/jobs.ts
 * import { defineJobQueue } from 'nuxt-backend/ai'
 * import { MINUTE } from 'nuxt-backend/rate-limit'
 * import { components } from './_generated/api'
 * import { ai } from './ai'
 *
 * export const jobs = defineJobQueue(components, {
 *   ai,
 *   concurrency: 3,
 *   tiers: { priority: { feature: 'priority_queue', headStart: 10 * MINUTE }, standard: {} },
 * })
 *
 * export const { getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob, runQueue, billJob } = jobs.api
 * ```
 */
export function defineJobQueue(components: JobQueueComponents, options: DefineJobQueueOptions): JobQueue {
  const context = AI_CONTEXTS.get(options.ai)
  if (!context) throw new TypeError('[nuxt-backend] defineJobQueue: `ai` is not a setupAi instance. Pass the app\'s, from ai.ts.')
  const { billing, rateLimiter, paused, refuseAi, config: aiConfig, routing } = context
  const workflowComponent = options.workflow ?? components.workflow
  if (!workflowComponent) throw new TypeError('[nuxt-backend] defineJobQueue: no Workflow component. Mount `@convex-dev/workflow` in convex.config.ts as `workflow`, or pass `workflow`.')
  const workflow = new WorkflowManager(workflowComponent)
  const backend = components.backend as JobBackend
  const queue = backend.jobs
  const provenanceRows = (components.backend as unknown as { ai: ProvenanceRefs }).ai

  const policy: QueuePolicy = {
    concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
    perOwner: options.perOwner ?? 1,
    stallAfter: options.stallAfter ?? DEFAULT_STALL_AFTER,
    tiers: Object.entries(options.tiers ?? {}).map(([name, tier]) => ({ name, ...tier })),
  }
  checkQueuePolicy(policy)
  const guest = options.guest
  if (guest !== undefined) {
    if (!(Number.isInteger(guest.perVisitor) && guest.perVisitor >= 1)) throw new TypeError('[nuxt-backend] defineJobQueue: `guest.perVisitor` is a whole number of 1 or more.')
    if (!rateLimiter) throw new TypeError('[nuxt-backend] defineJobQueue({ guest }): guest jobs spend the app-wide `aiGlobal` limit, so setupAi needs a `rateLimiter`.')
  }
  const models = Object.entries(options.models ?? {}).map(([model, limit]) => {
    requireModelId(model, 'defineJobQueue({ models })')
    const resolved = { model, perMinute: limit.perMinute, min: limit.min ?? DEFAULT_MODEL_LIMIT.min, max: limit.max ?? DEFAULT_MODEL_LIMIT.max }
    if (!(resolved.min >= 1 && resolved.min <= resolved.perMinute && resolved.perMinute <= resolved.max)) {
      throw new Error(`[nuxt-backend] defineJobQueue: model \`${model}\` needs 1 ≤ min ≤ perMinute ≤ max.`)
    }
    return resolved
  })
  const modelDefaults = new Map(models.map(({ model, ...limit }) => [model, limit]))

  const reads = createAccessReads(backend.adapter.findOne as never)
  const administrators: Administrators = { roles: DEFAULT_ADMIN_ROLES, userIds: [] }
  const audit = backend.audit ? setupAudit(components as never) : undefined
  const record = async (ctx: Ctx, event: Parameters<NonNullable<typeof audit>['recordBackendEvent']>[1]): Promise<void> => {
    try {
      await audit?.recordBackendEvent(ctx as never, event)
    }
    catch (error) {
      logBackend('warn', 'audit.record_failed', `A ${event.type} event was not recorded; the change went through.`, error)
    }
  }

  const schedulePick = (ctx: { scheduler: Ctx['scheduler'] }) => ctx.scheduler.runAfter(0, RUN_QUEUE, { op: 'pick' })
  const scheduleRefund = (ctx: { scheduler: Ctx['scheduler'] }, jobId: string, attempt = 0, delay = 0) =>
    ctx.scheduler.runAfter(delay, BILL_JOB, { op: 'refund', jobId, ...(attempt > 0 ? { attempt } : {}) })
  const scheduleOwed = (ctx: { scheduler: Ctx['scheduler'] }, jobId: string, attempt: number, delay: number) =>
    ctx.scheduler.runAfter(delay, BILL_JOB, { op: 'owed', jobId, attempt })

  // ── Kinds and steps ─────────────────────────────────────────────────────

  /** How a charge's step is tried: three times, two seconds apart and doubling. */
  const BILL_RETRY = { maxAttempts: 3, initialBackoffMs: 2000, base: 2 }

  /**
   * Run a billing step of the job's workflow: one that waits for billing
   * to sync (`{ wait }`) sleeps and is run again, its try counted; one
   * that refuses the job (`{ blocked }`) fails it with that refusal.
   */
  const billStep = async (step: WorkflowCtx, args: { op: 'charge' | 'hold' | 'moderate', jobId: string, amount?: number, metadata?: Record<string, string>, input?: unknown }): Promise<void> => {
    for (let attempt = 0; ; attempt++) {
      const billed = await step.runAction(BILL_JOB, { ...args, ...(attempt > 0 ? { attempt } : {}) }, { retry: BILL_RETRY }) as BillOutcome | null
      if (billed && 'wait' in billed) {
        await step.sleep(billed.wait)
        continue
      }
      if (billed?.blocked) throw new Error(`${CATALOG_MARK}${JSON.stringify(billed.blocked)}`)
      return
    }
  }

  const jobContext = (step: WorkflowCtx, jobId: string, mode: 'start' | 'output'): JobContext => ({
    id: jobId,
    run: (async (stepRef: FunctionReference<'action', 'internal'>, args: Record<string, unknown>) => {
      let attempt = 1
      let waits = 0
      for (;;) {
        const outcome = await step.runAction(stepRef, { ...args, queuedJob: { id: jobId, attempt } }, { retry: false }) as StepOutcome
        if ('ok' in outcome) return outcome.value
        if ('wait' in outcome && ++waits <= MAX_WAITS) {
          await step.sleep(outcome.wait)
          continue
        }
        if ('retry' in outcome && attempt < STEP_ATTEMPTS) {
          await step.sleep(outcome.retry)
          attempt++
          continue
        }
        // The step recorded why; the job ends with it, as a catalog error.
        throw new Error(`${CATALOG_MARK}${JSON.stringify('fail' in outcome ? outcome.fail : failure('provider_refused'))}`)
      }
    }) as JobContext['run'],
    progress: async (progress) => {
      await step.runMutation(RUN_QUEUE, { op: 'progress', jobId, progress }, { inline: true })
    },
    charge: async (credits, chargeOptions = {}) => {
      if (mode !== 'output') throw new TypeError('[nuxt-backend] job.charge: this kind charges its whole `cost` as it starts. Define it with `charge: \'output\'` to charge what the job made.')
      requireCreditAmount(credits, 'job.charge: `credits`', { orZero: true })
      const metadata = chargeOptions.metadata === undefined ? undefined : checkedMetadata(chargeOptions.metadata)
      await billStep(step, defined({ op: 'charge' as const, jobId, amount: credits, metadata }))
    },
  })

  /**
   * Refuse a count meter where a job is defined: a failed job's refund is a
   * negative usage event, which only a sum meter takes. A meter the catalog
   * does not hold yet (before the first `billing sync`) passes here, so the
   * module still loads and deploys, and a job of it is refused as it is put
   * in line instead.
   */
  const requireRefundableMeter = (meter: string): void => {
    let resolved: { property?: string } | null | undefined
    try {
      resolved = BILLING_METERS.get(billing)?.({ meter })
    }
    catch {
      return
    }
    if (resolved && !resolved.property) {
      throw new TypeError(`[nuxt-backend] jobs.define: meter '${meter}' counts events, so a failed job's credits could never go back. Price jobs on a sum meter (one with a \`property\`).`)
    }
  }

  const define: JobQueue['define'] = (definition) => {
    if (definition.meter !== false) requireRefundableMeter(definition.meter)
    if (definition.meter !== false && typeof definition.cost === 'number') requireCreditAmount(definition.cost, 'jobs.define: `cost`')
    const mode = definition.charge ?? 'start'
    if (mode !== 'start' && mode !== 'output') throw new TypeError('[nuxt-backend] jobs.define: `charge` is \'start\' or \'output\'.')
    if (mode === 'output' && definition.meter === false) throw new TypeError('[nuxt-backend] jobs.define: a `meter: false` kind charges nothing, so it cannot charge by output.')
    const kind = workflow.define({
      args: { jobId: v.string(), args: v.any() },
      handler: async (step, { jobId, args }): Promise<unknown> => {
        // The safety check first: a flagged job is never charged, and its hold goes back as it ends.
        if (definition.moderate) await billStep(step, { op: 'moderate', jobId, input: definition.moderate(args as never) })
        // A kind charged at start pays its whole cost now; one charged by
        // output takes its hold again (a balance read for the first time, a
        // hold past its week) and pays at `job.charge`.
        if (definition.meter !== false) await billStep(step, { op: mode === 'output' ? 'hold' : 'charge', jobId })
        try {
          return await definition.handler(jobContext(step, jobId, mode), args as never)
        }
        catch (error) {
          throw markedError(error)
        }
      },
    }) as unknown as { _handler: (ctx: Ctx, args: Record<string, unknown>) => Promise<unknown> }
    return internalMutationGeneric({
      args: {
        workflowId: v.optional(v.string()),
        generationNumber: v.optional(v.number()),
        args: v.optional(v.any()),
        startAsync: v.optional(v.boolean()),
        onComplete: v.optional(v.string()),
        context: v.optional(v.any()),
        // The queue asks a kind for its price where it joins: checked against the kind's args.
        quote: v.optional(v.object(definition.args)),
      },
      returns: v.any(),
      handler: async (ctx, { quote, ...rest }) => {
        if (quote !== undefined) {
          const cost = typeof definition.cost === 'function' ? definition.cost(quote as never) : (definition.cost ?? 1)
          return { quote: { meter: definition.meter, cost, guest: definition.guest === true } }
        }
        return await kind._handler(ctx, rest)
      },
    }) as never
  }

  /** A model's starting limit, when the queue lists it: as the component's calls take it. */
  const defaultsOf = (model: string | undefined) => {
    const defaults = model === undefined ? undefined : modelDefaults.get(model)
    return defaults ? { defaults } : {}
  }
  const lease = () => Date.now() + policy.stallAfter

  /** A turn from the model's bucket; none free, and the wait until one frees up, as the step's outcome. */
  const takeTurn = async (ctx: ActionCtx, jobId: string, modelId: string | undefined): Promise<StepOutcome | undefined> => {
    if (!modelId || !rateLimiter) return undefined
    const limit = await ctx.runQuery(queue.modelLimit, { model: modelId, ...defaultsOf(modelId) })
    const turn = await rateLimiter.limit(ctx as never, 'jobModel' as never, { key: modelId, config: bucketOf(limit.perMinute) })
    if (turn.ok) return undefined
    const wait = Math.max(1000, turn.retryAfter ?? 1000)
    await ctx.runMutation(queue.touch, { jobId, until: lease() + wait })
    return { wait }
  }

  /** What a failed attempt hands `job.run`: wait and try again, or fail the job with a catalog error it recorded. */
  const failedAttempt = async (ctx: ActionCtx, attempt: { jobId: string, attempt: number, modelId?: string }, error: unknown, calls: ModelCall[]): Promise<StepOutcome> => {
    const { jobId, modelId } = attempt
    const failed = classifyStepError(error, calls)
    const text = errorText(error)
    logBackend('warn', 'ai.job_step_failed', `Job ${jobId}, attempt ${attempt.attempt}: a step failed (${failed.kind}).`, error)
    await ctx.runMutation(queue.touch, defined({ jobId, until: lease(), lastError: text, usage: usageOf(calls), spendLimitUsd: aiConfig.spendLimit?.usdPerDay }))
    const outcome = modelOutcomeOf(failed)
    if (modelId && outcome) await ctx.runMutation(queue.recordModel, { model: modelId, outcome, ...defaultsOf(modelId) })
    // An empty image answer is tried once more at most: each try bills the prompt again.
    if (isPassing(failed) && attempt.attempt < (failed.kind === 'empty' ? EMPTY_ATTEMPTS : STEP_ATTEMPTS)) {
      const wait = retryDelay(attempt.attempt, failed.kind === 'empty' ? undefined : failed.retryAfter, `${jobId}:${modelId ?? ''}`)
      await ctx.runMutation(queue.touch, { jobId, until: lease() + wait })
      return { retry: wait }
    }
    const payload = failurePayload(failed)
    await ctx.runMutation(queue.recordError, { jobId, error: payload, lastError: text })
    return { fail: payload }
  }

  const step: JobQueue['step'] = (definition) => {
    if (definition.model !== undefined) requireModelId(definition.model, 'jobs.step')
    const modelId = definition.model === undefined ? undefined : modelIdOf(definition.model)
    const timeout = definition.timeout ?? Math.min(DEFAULT_STEP_TIMEOUT, Math.floor(policy.stallAfter * 0.8))
    if (!(Number.isFinite(timeout) && timeout > 0 && timeout < policy.stallAfter)) {
      throw new TypeError(`[nuxt-backend] jobs.step: \`timeout\` is a number of ms above 0 and below the queue's \`stallAfter\` (${policy.stallAfter}), or the job would be failed as stalled while its step still runs.`)
    }
    return internalActionGeneric({
      args: { ...definition.args, queuedJob: v.optional(v.object({ id: v.string(), attempt: v.number() })) },
      returns: v.any(),
      handler: async (ctx, { queuedJob, ...args }): Promise<StepOutcome> => {
        if (!queuedJob) throw new Error('[nuxt-backend] A jobs.step runs through job.run in a job\'s handler.')
        const { id: jobId, attempt } = queuedJob
        // A turn from the model's bucket first: none free, and the step waits without counting an attempt.
        const waiting = await takeTurn(ctx, jobId, modelId)
        if (waiting) return waiting
        const whose = await ctx.runMutation(queue.touch, { jobId, until: lease(), attempt: true })
        const job: StepJob = defined({ id: jobId, attempt, owner: whose?.owner ?? APP_OWNER, userId: whose?.userId })
        const calls: ModelCall[] = []
        // The step's deadline: every model call gets it, and a timeout is tried again like a provider's.
        const deadline = new AbortController()
        const timer = setTimeout(() => deadline.abort(Object.assign(new Error(`The step timed out after ${timeout / 1000}s.`), { name: 'TimeoutError' })), timeout)
        const pick = (model?: AiModel): MeteredModel => {
          const chosen = model ?? definition.model ?? aiConfig.model
          if (chosen === undefined) throw new Error('[nuxt-backend] ctx.model(): no model to call — set `model` on the step or on setupAi, or pass one.')
          requireModelId(chosen, 'ctx.model()')
          return meteredModel(routeModel(chosen, undefined, routing), calls, routing.region, deadline.signal)
        }
        const image = (model?: AiImageModel): ImageModelOf => {
          const chosen = model ?? (typeof definition.model === 'string' ? definition.model : undefined)
          if (chosen === undefined) throw new Error('[nuxt-backend] ctx.image(): no image model to call — set `model` on the step to an image model\'s id, or pass one.')
          if (typeof chosen === 'string') requireModelId(chosen, 'ctx.image()')
          return meteredImageModel(chosen, calls, { routing, signal: deadline.signal })
        }
        const callSettings = { maxRetries: 0 as const, abortSignal: deadline.signal }
        let value: unknown
        try {
          const storeImage = imageStore(ctx, aiConfig.provenance, provenanceRows, { jobId, calls, model: modelId })
          value = await definition.handler(Object.assign(ctx, { model: pick, image, signal: deadline.signal, callSettings, job, storeImage }) as never, args as never)
        }
        catch (error) {
          return await failedAttempt(ctx, { jobId, attempt, modelId }, error, calls)
        }
        finally {
          clearTimeout(timer)
        }
        const usage = usageOf(calls)
        await ctx.runMutation(queue.touch, defined({ jobId, until: lease(), usage, spendLimitUsd: aiConfig.spendLimit?.usdPerDay }))
        for (const model of usage?.models ?? []) await ctx.runMutation(queue.recordModel, { model, outcome: 'ok', ...defaultsOf(model) })
        return { ok: true, value }
      },
    }) as never
  }

  // ── Joining the line ────────────────────────────────────────────────────

  /** The plans on sale that grant any of `features` and the owner lacks, cheapest tier first. */
  const plansFor = async (ctx: Ctx, owner: string, features: readonly string[]): Promise<string[]> => {
    const plans: string[] = []
    for (const feature of features) {
      try {
        await billing.requireFeature(ctx as never, feature, { userId: owner })
      }
      catch (error) {
        const refusal = getBackendError(error)
        if (refusal?.code !== 'feature_required') throw error
        for (const plan of refusal.data.plans ?? []) if (!plans.includes(plan)) plans.push(plan)
      }
    }
    return plans
  }

  /** Count the job's cost in its owner's budget window, or refuse it as the tier's budget says. */
  const countBudget = async (ctx: Ctx, owner: string, cost: number, force = false): Promise<{ budgetWindow?: number, budgetCounted: number }> => {
    const period = budgetPeriod(policy)
    if (period === undefined) return { budgetCounted: 0 }
    const now = Date.now()
    const windowStart = windowStartOf(now, period)
    const state = await ctx.runQuery(queue.ownerState, { owner, windowStart, policy })
    const units = state.tiers[state.rank]?.units
    if (!force && units !== undefined) {
      // Better tiers that would take this job, cheapest first (the last-listed fits the smallest upgrade).
      const better = state.tiers.slice(0, state.rank).filter(tier => tier.feature).reverse()
      if (cost > units) {
        const fitting = better.filter(tier => tier.units === undefined || tier.units >= cost)
        for (const tier of fitting) {
          const plans = await plansFor(ctx, owner, [tier.feature!])
          if (plans.length > 0) throw backendError('feature_required', { feature: tier.feature!, plans }, `[nuxt-backend] This job costs ${cost} credits, over the ${units} a day this plan's queue allows.`)
        }
        throw backendError('invalid_input', { field: 'cost', reason: 'over_budget', need: cost, units }, `[nuxt-backend] This job costs ${cost} credits, over any budget of the queue (${units} here).`)
      }
      if (state.used + cost > units) {
        const fitting = better.filter(tier => tier.units === undefined || state.used + cost <= tier.units)
        const plans = await plansFor(ctx, owner, fitting.map(tier => tier.feature!))
        const retryAfter = windowStart + period - now
        throw backendError('rate_limited', { limit: 'jobBudget', retryAfter, plans }, `[nuxt-backend] The queue's budget for this window is spent: ${state.used} of ${units} credits.`)
      }
    }
    await ctx.runMutation(queue.countBudget, { owner, windowStart, cost, force: true })
    return { budgetWindow: windowStart, budgetCounted: cost }
  }

  /** A kind's price for these args, asked of the kind itself (its args checked by its validator). */
  const quoteOf = async (ctx: Ctx, kindRef: FunctionReference<'mutation', 'internal'>, args: Record<string, unknown>) => {
    const name = getFunctionName(kindRef)
    const quoted = await ctx.runMutation(kindRef, { quote: args } as never) as { quote?: { meter: string | false, cost: number, guest?: boolean } } | null
    if (!quoted?.quote) throw new TypeError(`[nuxt-backend] jobs.enqueue: ${name} is no jobs.define export.`)
    const { meter, cost, guest: forGuests = false } = quoted.quote
    if (meter !== false) requireCreditAmount(cost, `jobs.enqueue: ${name}'s \`cost\``)
    else if (!(Number.isFinite(cost) && cost >= 0)) throw new Error(`[nuxt-backend] jobs.enqueue: ${name}'s \`cost\` is a number of 0 or more.`)
    return { meter, cost, forGuests }
  }

  /** Refuse a job when a model the queue lists, or setupAi's, has no route on this deployment. */
  const requireModelRoutes = (): void => {
    for (const model of [...modelDefaults.keys(), ...(aiConfig.model === undefined ? [] : [aiConfig.model])]) {
      const route = routeModel(model, undefined, routing)
      if (route.route === 'missing') throw modelRefusal(route)
    }
  }

  /** The `ai` rate limit, per owner. */
  const limitCalls = async (ctx: Ctx, owner: string): Promise<void> => {
    if (!rateLimiter) return
    const { ok, retryAfter } = await rateLimiter.limit(ctx as never, 'ai', { key: owner, throws: true })
    if (!ok) throw backendError('rate_limited', defined({ limit: 'ai', retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined }), '[nuxt-backend] Rate limit reached.')
  }

  /**
   * Hold a job's credits while it waits; nothing for a free job. A balance
   * this deployment never read (`not_synced`, and no billing row at all)
   * cannot be refreshed from a mutation: the job joins holding nothing yet,
   * and its first step reads the balance and takes the hold, or fails the
   * job short of credits. A balance read without a credit meter is refused
   * here, as before: no step would find credits there.
   */
  const holdCredits = async (ctx: Ctx, owner: string, meter: string | false, cost: number) => {
    if (meter === false) return undefined
    const externalId = `job-${crypto.randomUUID()}`
    try {
      return holdData(await billing.reserveCredits(ctx as never, { userId: owner, meter, value: cost, externalId, hold: HOLD_MS, allowRefresh: false }))
    }
    catch (error) {
      const refusal = getBackendError(error)
      if (refusal?.code !== 'not_ready' || (refusal.data as { reason?: string }).reason !== 'not_synced') throw error
      if (await ctx.runQuery(backend.billing.getByUser, { userId: owner })) throw error
      return { externalId, reserved: false, value: cost, meter }
    }
  }

  /** The app-wide `aiGlobal` limit, unkeyed: what bounds the jobs the app pays for itself. */
  const limitGlobal = async (ctx: Ctx): Promise<void> => {
    const { ok, retryAfter } = await rateLimiter!.limit(ctx as never, 'aiGlobal', { throws: true })
    if (!ok) throw backendError('rate_limited', defined({ limit: 'aiGlobal', retryAfter: Number.isFinite(retryAfter) ? retryAfter : undefined }), '[nuxt-backend] Rate limit reached.')
  }

  /**
   * A signed-out caller's job: a kind defined with `guest: true`, from a
   * visitor `verifyHuman` proved in this mutation, under `perVisitor`, then
   * `pause_ai`, the model routes and the `aiGlobal` limit. It holds no
   * credits and counts in no budget: the app pays.
   */
  const enqueueGuest = async (ctx: Ctx, kindRef: FunctionReference<'mutation', 'internal'>, args: Record<string, unknown>, cost: number, forGuests: boolean): Promise<{ jobId: string }> => {
    const visitor = provenVisitor(ctx)
    if (!guest || !forGuests || !visitor) throw backendError('unauthenticated', {}, '[nuxt-backend] Sign in to start this job.')
    if (await ctx.runQuery(queue.visitorJobs, { visitor }) >= guest.perVisitor) {
      throw backendError('unauthenticated', {}, '[nuxt-backend] This browser has used its free jobs: sign up to start more.')
    }
    await refuseAi(ctx)
    requireModelRoutes()
    await limitGlobal(ctx)
    const jobId = await ctx.runMutation(queue.join, {
      kind: getFunctionName(kindRef),
      args,
      owner: `guest:${visitor}`,
      visitor,
      cost,
      budgetCounted: 0,
      policy,
      // The claim at sign-up wakes the queue by this handle.
      wake: await createFunctionHandle(RUN_QUEUE),
    })
    await schedulePick(ctx)
    return { jobId }
  }

  /**
   * A job the app runs for itself (`billTo: 'app'`): a free kind, owned by
   * the app, under `pause_ai`, the model routes and the `aiGlobal` limit.
   * It holds no credits and counts in no budget; the caller is the app's
   * mutation to decide.
   */
  const enqueueForApp = async (ctx: Ctx, kindRef: FunctionReference<'mutation', 'internal'>, args: Record<string, unknown>, meter: string | false, cost: number): Promise<{ jobId: string }> => {
    if (meter !== false) throw new TypeError(`[nuxt-backend] jobs.enqueue: ${getFunctionName(kindRef)} charges the \`${meter}\` meter; a job the app pays for (billTo: 'app') is a \`meter: false\` kind.`)
    await refuseAi(ctx)
    requireModelRoutes()
    if (rateLimiter) await limitGlobal(ctx)
    const jobId = await ctx.runMutation(queue.join, { kind: getFunctionName(kindRef), args, owner: APP_OWNER, cost, budgetCounted: 0, policy })
    await schedulePick(ctx)
    return { jobId }
  }

  const enqueue: JobQueue['enqueue'] = async (ctx, kindRef, args, options = {}) => {
    const { meter, cost, forGuests } = await quoteOf(ctx, kindRef, args)
    if (options.billTo === 'app') return await enqueueForApp(ctx, kindRef, args, meter, cost)
    if (options.billTo !== undefined && options.billTo !== 'entity') throw new TypeError('[nuxt-backend] jobs.enqueue: `billTo` is \'entity\' or \'app\'.')
    // 1. The caller: signed in, a member of the paying workspace, in person;
    // signed out, a visitor verifyHuman proved, for a kind open to guests.
    const identity = await ctx.auth.getUserIdentity()
    if (!identity) return await enqueueGuest(ctx, kindRef, args, cost, forGuests)
    const owner = (await billing.requireEntity(ctx as never, BILLING_ACCESS.spend)).userId
    // 2. The pause_ai switch. 3. The model routes. 4. The `ai` rate limit.
    await refuseAi(ctx)
    requireModelRoutes()
    await limitCalls(ctx, owner)
    // 5. The tier's budget. 6. The credits, held while the job waits. A free job counts and holds nothing.
    const free = options.free === true
    const budget = free ? { budgetCounted: 0 } : await countBudget(ctx, owner, cost)
    const hold = free ? undefined : await holdCredits(ctx, owner, meter, cost)
    const jobId = await ctx.runMutation(queue.join, defined({
      kind: getFunctionName(kindRef),
      args,
      owner,
      userId: identity.subject,
      cost: free ? 0 : cost,
      meter: meter === false || free ? undefined : meter,
      hold,
      ...budget,
      ...(free ? { free: true } : {}),
      policy,
    }))
    await schedulePick(ctx)
    return { jobId }
  }

  /**
   * What a billing step of the workflow answers: nothing (it went
   * through), a refusal that fails the job (`blocked`), or a wait for
   * billing to sync before it is tried again.
   */
  type BillOutcome = { blocked: Record<string, unknown> } | { wait: number }

  /** A refusal no retry changes: the balance is short of the credits. */
  const isShortfall = (error: unknown): boolean => getBackendError(error)?.code === 'insufficient_credits'

  /** A refusal that waits: billing has not synced the balance (`not_synced`) or the customer (`no_customer`) yet. */
  const isUnsynced = (error: unknown): boolean => getBackendError(error)?.code === 'not_ready'

  /** Whether a hold's or a charge's refusal is waited out ({@link billingRefused}): billing not synced yet, with waits left. */
  const waitsForBilling = (error: unknown, attempt: number): boolean => isUnsynced(error) && attempt < BILL_WAITS

  /**
   * A refusal a charge by output waits out as an owed charge: billing not
   * synced yet, or a provider failure that may pass (no answer, a `408`,
   * `429` or `5xx`). A provider that refuses the request itself, such as a
   * revoked access token (`401`), would refuse every try
   * (`providerRefusesForGood`): that charge is given up at once, the job
   * still `done`; charged at start, the job fails, its hold back.
   */
  const isPassingRefusal = (error: unknown): boolean => isUnsynced(error) || providerFailurePasses(error)

  /** A hold to let go by its id: one an earlier try took and never noted is still let go, and none is a no-op. */
  const released = (hold: SpendReservation): SpendReservation => ({ ...hold, reserved: true })

  /** A reservation as the job row keeps it. */
  const holdData = (hold: SpendReservation) => defined({ externalId: hold.externalId, reserved: hold.reserved, value: hold.value, meter: hold.meter, meterId: hold.meterId })
  const reservationOf = (job: JobRow): SpendReservation | undefined => job.hold && { ...job.hold, entityId: job.owner }

  /** The usage event's metadata for a job's charge: the app's own, then the queue's, which win. */
  const chargeTags = (job: JobRow, metadata: Record<string, string> | undefined): Record<string, string> =>
    defined({ ...metadata, userId: job.userId, job: job.kind }) as Record<string, string>

  // ── The queue's own functions ───────────────────────────────────────────

  /**
   * The app's `onJobEnd`, scheduled in the transaction that ended the job.
   * Scheduling never fails the end: a refusal is logged, and the hold's
   * release and the refund stand.
   */
  const announceEnd = async (ctx: Ctx, job: JobRow): Promise<void> => {
    const onJobEnd = options.onJobEnd
    if (!onJobEnd || (job.status !== 'done' && job.status !== 'failed' && job.status !== 'canceled')) return
    try {
      await ctx.scheduler.runAfter(0, onJobEnd as FunctionReference<'mutation', 'internal'>, defined({ jobId: job._id, kind: job.kind, status: job.status, error: job.status === 'failed' ? job.error : undefined, args: job.args, retries: job.retries, endedAt: job.endedAt ?? Date.now(), charged: chargedOf(job), free: job.free === true, owed: job.chargeOwed === 'pending' ? job.price : undefined }))
    }
    catch (error) {
      logBackend('error', 'ai.job_end_unannounced', `Job ${job._id} ended ${job.status}, but onJobEnd could not be scheduled.`, error)
    }
  }

  /** After a job ended: its hold let go, its credits refunded, its cost reported, as its end asks, and the app told. */
  const afterEnd = async (ctx: Ctx, job: JobRow & { owedDropped?: boolean }): Promise<void> => {
    const hold = reservationOf(job)
    // A charge on its way settles the hold, or lets it go, itself; an owed charge the end dropped lets it go here.
    if (hold && !job.charged && (job.charging === undefined || job.owedDropped)) await billing.releaseSpend(ctx as never, released(hold))
    if (job.refundOwed === 'pending') await scheduleRefund(ctx, job._id)
    if (job.status !== 'canceled' && job.usage && job.startedAt !== undefined) await ctx.scheduler.runAfter(0, BILL_JOB, { op: 'report', jobId: job._id })
    await announceEnd(ctx, job)
  }

  /** Fail a running job whose lease ran out: refunded, and its workflow canceled. */
  const failStalled = async (ctx: Ctx, { jobId, workflowId }: { jobId: string, workflowId?: string }): Promise<void> => {
    await ctx.runMutation(queue.recordError, { jobId, error: failure('stalled'), replace: true })
    const ended = await ctx.runMutation(queue.finish, { jobId, outcome: 'failed' }) as JobRow | null
    if (ended) await afterEnd(ctx, ended)
    logBackend('error', 'ai.job_stalled', `Job ${jobId} showed no sign of life for ${policy.stallAfter / 1000}s: failed and refunded.`)
    if (!workflowId) return
    try {
      await workflow.cancel(ctx, workflowId as never)
    }
    catch (error) {
      logBackend('warn', 'ai.job_cancel_failed', `The stalled job ${jobId}'s workflow could not be canceled.`, error)
    }
  }

  /** Fail the running jobs whose lease ran out, then fill the free slots. */
  const runPick = async (ctx: Ctx): Promise<void> => {
    for (const stalled of await ctx.runQuery(queue.stalled, { now: Date.now() })) await failStalled(ctx, stalled)
    const pausedAi = await paused(ctx, 'ai')
    // The component's sweep wakes the queue by this handle (crons.ts): no timer of the app's own while jobs run.
    const wake = await createFunctionHandle(RUN_QUEUE)
    const { started } = await ctx.runMutation(queue.pick, { policy, pausedAi, wake })
    for (const job of started) {
      const workflowId = await workflow.start(ctx, makeFunctionReference<'mutation'>(job.kind) as never, { jobId: job.jobId, args: job.args } as never, {
        onComplete: RUN_QUEUE as never,
        context: { jobId: job.jobId },
      })
      await ctx.runMutation(queue.attachWorkflow, { jobId: job.jobId, workflowId })
    }
  }

  /** A workflow's end (the Workflow component's onComplete): the job ends as its workflow did. */
  const endJob = async (ctx: Ctx, jobId: string, result: WorkflowResult): Promise<void> => {
    const ended = await ctx.runMutation(queue.finish, { jobId, ...endOf(jobId, result) }) as JobRow | null
    if (ended) await afterEnd(ctx, ended)
  }

  /**
   * The claim at sign-up, once the account's first session made its
   * workspace: the visitor's jobs the account claimed (in the auth library's
   * user-create hook) move to its billing entity, the workspace or, with
   * `billTo: 'user'`, the account, and the app's own rows follow through
   * `setupAi({ guest: { claim } })`. Without a workspace yet, it looks again
   * a little later, for about a minute.
   */
  const claimGuests = async (ctx: Ctx, userId: string, attempt: number): Promise<void> => {
    const member = await ctx.runQuery(backend.adapter.findOne, { model: 'member', where: [{ field: 'userId', value: userId }] }) as { organizationId?: string } | null
    const workspaceId = member?.organizationId
    if (!workspaceId) {
      if (attempt + 1 < CLAIM_ATTEMPTS) await ctx.scheduler.runAfter(claimBackoff(attempt), RUN_QUEUE, { op: 'claim', userId, attempt: attempt + 1 })
      else logBackend('error', 'ai.guest_claim_failed', `Account ${userId} has no workspace a minute after signing up: its guest jobs stay under their visitor.`)
      return
    }
    const owner = (BILLING_TO.get(billing) ?? 'workspace') === 'user' ? userId : workspaceId
    const jobIds = await ctx.runMutation(queue.moveClaimed, { userId, owner })
    const claim = aiConfig.guest?.claim
    if (jobIds.length === 0 || !claim) return
    try {
      await ctx.runMutation(claim, { jobIds, workspaceId, userId })
    }
    catch (error) {
      // The app's claim rolls back on its own; the jobs stay the account's.
      logBackend('error', 'ai.guest_claim_failed', `setupAi({ guest: { claim } }) threw for account ${userId}: its rows that name the jobs stay where they were.`, error)
    }
  }

  /** Tell the app how an owed charge ended, in the transaction that recorded it. */
  const announceCharge = async (ctx: Ctx, job: JobRow, status: OwedCharge['status']): Promise<void> => {
    const onOwedCharge = options.onOwedCharge
    if (!onOwedCharge) return
    try {
      await ctx.scheduler.runAfter(0, onOwedCharge as FunctionReference<'mutation', 'internal'>, { jobId: job._id, kind: job.kind, args: job.args, retries: job.retries, status, credits: job.price ?? 0, at: Date.now() })
    }
    catch (error) {
      logBackend('error', 'ai.job_charge_unannounced', `Job ${job._id}'s owed charge ended ${status}, but onOwedCharge could not be scheduled.`, error)
    }
  }

  /**
   * An owed charge's step, in one transaction with what it schedules: owed
   * (`owe`), its first try a minute on; refused in a way no try changes
   * (`refused`), given up at once; tried and failed (`retry`), the next one
   * due; given up, its hold back; or charged at last, refunded at once when
   * the job ended needing its credits back. Each end is heard.
   */
  type OwedStep = { jobId: string, outcome: 'owe' | 'refused' | 'retry' | 'given_up' | 'charged', attempt?: number, price?: number, metadata?: Record<string, string> }

  /** Let a job's hold go, when it holds one and was never charged. */
  const releaseHold = async (ctx: Ctx, job: JobRow): Promise<void> => {
    const hold = reservationOf(job)
    if (hold && !job.charged) await billing.releaseSpend(ctx as never, released(hold))
  }

  /** An owed charge's next try: the first a minute on (`owe`), or the next one after a failed try (`retry`). */
  const owedTry = async (ctx: Ctx, job: JobRow, step: OwedStep): Promise<void> => {
    const first = step.outcome === 'owe'
    const attempt = first ? 1 : step.attempt ?? 1
    const delay = billBackoff(attempt - 1)
    const at = Date.now() + delay
    const owed = first
      ? await ctx.runMutation(queue.oweCharge, defined({ jobId: job._id, price: step.price ?? 0, at, metadata: step.metadata }))
      : await ctx.runMutation(queue.chargeTried, { jobId: job._id, outcome: 'retry', at })
    // A job that ended meanwhile owes nothing: the hold taken for it goes back.
    if (owed) await scheduleOwed(ctx, job._id, attempt, delay)
    else await releaseHold(ctx, job)
  }

  /**
   * A job's charge the provider refused in a way no try changes, for a kind
   * charged by output: owed and given up at once, with no try in the
   * background, its hold back, and heard `given_up`, for an administrator's
   * retry once the cause is fixed. A job that ended meanwhile owes nothing,
   * and its hold goes back all the same.
   */
  const refusedForGood = async (ctx: Ctx, job: JobRow, step: OwedStep): Promise<void> => {
    const owed = await ctx.runMutation(queue.oweCharge, defined({ jobId: job._id, price: step.price ?? 0, at: Date.now(), metadata: step.metadata, givenUp: true }))
    await releaseHold(ctx, job)
    if (owed) await announceCharge(ctx, { ...job, price: step.price }, 'given_up')
  }

  const recordOwed = async (ctx: Ctx, step: OwedStep): Promise<void> => {
    const { jobId, outcome } = step
    const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
    if (!job) return
    if (outcome === 'owe' || outcome === 'retry') return await owedTry(ctx, job, step)
    if (outcome === 'refused') return await refusedForGood(ctx, job, step)
    if (outcome === 'given_up') {
      if (!await ctx.runMutation(queue.chargeTried, { jobId, outcome: 'given_up' })) return
      await releaseHold(ctx, job)
      return await announceCharge(ctx, job, 'given_up')
    }
    const { refund } = await ctx.runMutation(queue.mark, { jobId, charged: true as const, price: job.price })
    if (refund) await scheduleRefund(ctx, jobId)
    if (job.chargeOwed !== undefined) await announceCharge(ctx, job, 'charged')
  }

  const runQueue = internalMutationGeneric({
    args: {
      op: v.optional(v.union(v.literal('pick'), v.literal('progress'), v.literal('claim'), v.literal('owed'))),
      jobId: v.optional(v.string()),
      // A claim at sign-up: the account, and how many times it looked for its workspace.
      userId: v.optional(v.string()),
      attempt: v.optional(v.number()),
      progress: v.optional(v.object({ done: v.number(), total: v.number(), label: v.optional(v.string()) })),
      // An owed charge's step: how its try went, what it owes, and the usage event's metadata.
      outcome: v.optional(v.union(v.literal('owe'), v.literal('refused'), v.literal('retry'), v.literal('given_up'), v.literal('charged'))),
      price: v.optional(v.number()),
      metadata: v.optional(v.record(v.string(), v.string())),
      // A workflow's end (the Workflow component's onComplete).
      workflowId: v.optional(v.string()),
      result: v.optional(v.any()),
      context: v.optional(v.any()),
    },
    returns: v.null(),
    handler: async (ctx, args) => {
      if (args.op === 'pick') {
        await runPick(ctx)
        return null
      }
      if (args.op === 'progress') {
        await ctx.runMutation(queue.touch, { jobId: args.jobId!, until: lease(), progress: checkedProgress(args.progress) })
        return null
      }
      if (args.op === 'claim') {
        if (args.userId) await claimGuests(ctx, args.userId, args.attempt ?? 0)
        return null
      }
      if (args.op === 'owed') {
        if (args.jobId && args.outcome) await recordOwed(ctx, defined({ jobId: args.jobId, outcome: args.outcome, attempt: args.attempt, price: args.price, metadata: args.metadata }))
        return null
      }
      const jobId = (args.context as { jobId?: string } | undefined)?.jobId
      if (jobId && args.result) await endJob(ctx, jobId, args.result as WorkflowResult)
      // A workflow's end runs inside the Workflow component's own call: the next pick, which starts workflows, runs on its own.
      await schedulePick(ctx)
      return null
    },
  })

  /**
   * Why a hold or a charge was refused, recorded on the job: a shortfall
   * fails the job at once; billing not synced yet (a balance never read, a
   * customer not made yet) waits and is tried again, up to
   * {@link BILL_WAITS} times, then fails the job with its refusal; anything
   * else is thrown, and tried again.
   */
  const billingRefused = async (ctx: ActionCtx, job: JobRow, error: unknown, attempt: number): Promise<BillOutcome> => {
    if (waitsForBilling(error, attempt)) {
      const wait = billWait(attempt)
      await ctx.runMutation(queue.touch, { jobId: job._id, until: lease() + wait, lastError: errorText(error) })
      logBackend('warn', 'ai.job_billing_wait', `Job ${job._id}: billing is not synced for its owner yet; trying again in ${wait / 1000}s.`, error)
      return { wait }
    }
    const short = isShortfall(error) || isUnsynced(error) ? payloadOf(error) : undefined
    await ctx.runMutation(queue.recordError, { jobId: job._id, error: short ?? (getBackendError(error) ? payloadOf(error) : failure('provider_refused')), lastError: errorText(error) })
    if (short) return { blocked: short }
    throw error
  }

  /** `job.charge(0)`: nothing made, nothing billed. The hold goes back, and the job is charged nothing. */
  const chargeNothing = async (ctx: ActionCtx, job: JobRow, hold: SpendReservation): Promise<undefined> => {
    await billing.releaseSpend(ctx as never, released(hold))
    const { refund } = await ctx.runMutation(queue.mark, { jobId: job._id, charged: true as const, price: 0 })
    if (refund) await scheduleRefund(ctx, job._id)
    return undefined
  }

  /**
   * Keep an owed charge's credits held under the job's hold id while the
   * charge is owed. A settle the provider refused kept them
   * (`keepReservation`), what it would charge and no more, so this is a
   * no-op while that hold stands, and no other spend ever finds them free.
   * A hold that is gone all the same (past its week, or dropped by a
   * provider sync after a refund) is taken again past the balance, as the
   * provider bills what the job made all the same. A balance that cannot be
   * read keeps nothing held; the charge is tried anyway.
   */
  const holdOwed = async (ctx: ActionCtx, job: JobRow, hold: SpendReservation, price: number): Promise<void> => {
    try {
      await billing.reserveCredits(ctx as never, { userId: job.owner, meter: hold.meter, meterId: hold.meterId, value: price, externalId: hold.externalId, hold: HOLD_MS, allowOverage: true })
    }
    catch (error) {
      logBackend('warn', 'ai.job_charge_unheld', `Job ${job._id}: its owed charge's credits could not be held again; the charge is still tried.`, error)
    }
  }

  /**
   * Owe a job's charge, for a kind charged by output whose `job.charge` the
   * provider refused for a passing reason: its credits kept held, and the
   * charge tried in the background from a minute on. The job runs on.
   */
  const oweCharge = async (ctx: ActionCtx, job: JobRow, hold: SpendReservation, price: number, metadata: Record<string, string> | undefined, error: unknown): Promise<undefined> => {
    await holdOwed(ctx, job, hold, price)
    await ctx.runMutation(queue.touch, { jobId: job._id, until: lease(), lastError: errorText(error) })
    await ctx.runMutation(RUN_QUEUE, defined({ op: 'owed' as const, jobId: job._id, outcome: 'owe' as const, price, metadata }))
    logBackend('warn', 'ai.job_charge_owed', `Job ${job._id}: the billing provider refused its charge of ${price} credits for now. The job runs on, and its charge is tried again in the background.`, error)
    return undefined
  }

  /**
   * Give a job's charge up at once, for a kind charged by output whose
   * `job.charge` the provider refused in a way no try changes (a revoked
   * access token, a product or meter it does not have): the job runs on and
   * keeps what it made, the charge is owed given up with no try in the
   * background, its hold goes back, and the error is logged for the
   * operator. An administrator's retry tries it once the cause is fixed.
   */
  const giveUpCharge = async (ctx: ActionCtx, job: JobRow, price: number, metadata: Record<string, string> | undefined, error: unknown): Promise<undefined> => {
    await ctx.runMutation(queue.touch, { jobId: job._id, until: lease(), lastError: errorText(error) })
    await ctx.runMutation(RUN_QUEUE, defined({ op: 'owed' as const, jobId: job._id, outcome: 'refused' as const, price, metadata }))
    logBackend('error', 'ai.job_charge_refused', `Job ${job._id}: the billing provider refused its charge of ${price} credits in a way no retry changes. The job keeps its result uncharged, and its hold went back. Fix what the error names, then retry the charge from the Queue tab.`, error)
    return undefined
  }

  /**
   * Charge a job's held credits, as its workflow's first step: only while
   * the job still runs and nobody canceled it. The hold is taken again under
   * the same id first, a no-op while it stands: after an attempt whose
   * ingest failed let it go, or a wait past its week let it lapse, the
   * credits are taken again, or the job fails short of them, so the
   * provider never bills what the cached balance still shows. Charged by
   * output (`amount`), a refusal that may pass ({@link isPassingRefusal})
   * leaves the charge owed instead of failing a job that made what it
   * charges for. Charged at start, billing not synced yet is waited out
   * with the hold still taken, so the try after the wait never finds its
   * credits spent elsewhere.
   */
  const charge = async (ctx: ActionCtx, job: JobRow, amount?: number, metadata?: Record<string, string>, attempt = 0): Promise<BillOutcome | undefined> => {
    const hold = reservationOf(job)
    // An owed charge is the job's one charge: a later `job.charge` changes nothing.
    if (job.charged || !hold || job.chargeOwed !== undefined) return
    const claim = await ctx.runMutation(queue.claimCharge, { jobId: job._id })
    if (claim === 'charged') return
    if (claim === 'ended') throw new Error(`[nuxt-backend] Job ${job._id} ended before its charge: nothing was billed.`)
    // Charged by output: what it made, never above what it held; the rest goes back with the settle.
    const price = amount === undefined ? undefined : settledAmount(job.cost, amount)
    if (price === 0) return await chargeNothing(ctx, job, hold)
    let held: SpendReservation | undefined
    try {
      // A hold that lapsed is taken again for what the job charges, not its whole cost.
      held = await billing.reserveCredits(ctx as never, { userId: job.owner, meter: hold.meter, meterId: hold.meterId, value: price ?? job.cost, externalId: hold.externalId, hold: HOLD_MS })
      // The job's hold id is the event's idempotency key: a charge run again never bills twice.
      // A refused settle keeps what it charges held: below, an owed charge keeps it, and any other refusal lets it go.
      await billing.settleSpend(ctx as never, held, defined({ finalAmount: price, metadata: chargeTags(job, metadata), keepReservation: true }))
    }
    catch (error) {
      return await chargeRefused(ctx, job, held ?? hold, { price, metadata, attempt }, error)
    }
    // A job that ended while its charge was on its way gets it back at once.
    const { refund: owed } = await ctx.runMutation(queue.mark, defined({ jobId: job._id, charged: true as const, price }))
    if (owed) await scheduleRefund(ctx, job._id)
  }

  /**
   * A refused charge. Charged by output: owed for a refusal that may pass,
   * given up at once for one the provider repeats on every try
   * ({@link giveUpCharge}), the job `done` either way. Otherwise: waited out
   * with the hold the refused settle kept, for billing not synced yet, so
   * no other spend takes its credits meanwhile; else its hold let go and the
   * refusal recorded, the job failed ({@link billingRefused}).
   */
  const chargeRefused = async (ctx: ActionCtx, job: JobRow, hold: SpendReservation, tried: { price?: number, metadata?: Record<string, string>, attempt: number }, error: unknown): Promise<BillOutcome | undefined> => {
    const { price, metadata, attempt } = tried
    if (price !== undefined && isPassingRefusal(error)) return await oweCharge(ctx, job, hold, price, metadata, error)
    if (price !== undefined && providerRefusesForGood(error)) return await giveUpCharge(ctx, job, price, metadata, error)
    const kept = waitsForBilling(error, attempt) && await ctx.runMutation(queue.chargeWaits, { jobId: job._id })
    if (!kept) await billing.releaseSpend(ctx as never, released(hold))
    return await billingRefused(ctx, job, error, attempt)
  }

  /**
   * Give an owed charge up, its hold back, after its last try, or after a
   * try the provider refused in a way no later try changes: logged as such,
   * so the operator sees which.
   */
  const giveUpOwed = async (ctx: ActionCtx, job: JobRow, price: number, tries: number, error: unknown): Promise<void> => {
    await ctx.runMutation(RUN_QUEUE, { op: 'owed', jobId: job._id, outcome: 'given_up' })
    if (providerRefusesForGood(error)) logBackend('error', 'ai.job_charge_refused', `Job ${job._id}: the billing provider refused its owed charge of ${price} credits in a way no retry changes, so it was given up at once: the job stays uncharged, and its hold went back. Fix what the error names, then retry the charge from the Queue tab.`, error)
    else logBackend('error', 'ai.job_charge_given_up', `Job ${job._id}'s owed charge of ${price} credits failed ${tries} times: the job stays uncharged, and its hold went back. Retry it from the Queue tab to charge it.`, error)
  }

  /**
   * Try an owed charge again, in the background: under the job's hold id,
   * so the provider bills it once however many tries reach it. One that
   * fails is tried again a minute later, doubling, up to
   * {@link OWED_ATTEMPTS} tries in all; after that, or at once for a refusal
   * the provider repeats on every try, it is given up, its hold goes back,
   * and the job stays uncharged for an administrator's retry.
   * `onOwedCharge` hears either end.
   */
  const settleOwed = async (ctx: ActionCtx, job: JobRow, attempt: number): Promise<void> => {
    const hold = reservationOf(job)
    if (job.chargeOwed !== 'pending' || job.charged || !hold || job.price === undefined) return
    const price = job.price
    try {
      // Settled from the job's hold, which a refused try keeps; a hold that is gone is taken from the balance as the charge lands.
      await billing.settleSpend(ctx as never, released({ ...hold, value: price }), { finalAmount: price, metadata: chargeTags(job, job.chargeMetadata), keepReservation: true })
    }
    catch (error) {
      const next = attempt + 1
      if (next >= OWED_ATTEMPTS || providerRefusesForGood(error)) return await giveUpOwed(ctx, job, price, next, error)
      await holdOwed(ctx, job, hold, price)
      await ctx.runMutation(RUN_QUEUE, { op: 'owed', jobId: job._id, outcome: 'retry', attempt: next })
      logBackend('warn', 'ai.job_charge_retry', `Job ${job._id}'s owed charge failed; trying again in ${billBackoff(attempt) / 1000}s.`, error)
      return
    }
    await ctx.runMutation(RUN_QUEUE, { op: 'owed', jobId: job._id, outcome: 'charged' })
  }

  /**
   * Take a job's hold again as it starts, for a kind charged by output: a
   * no-op while it stands; a balance read for the first time, or a hold past
   * its week, is taken now, or the job fails short of credits before any
   * model is called. A hold taken for a job that ended meanwhile goes back.
   */
  const takeHold = async (ctx: ActionCtx, job: JobRow, attempt = 0): Promise<BillOutcome | undefined> => {
    const hold = reservationOf(job)
    if (job.charged || !hold) return
    // A job that ended meanwhile: a hold an earlier try took and never noted goes back by its id.
    if (job.status !== 'running') {
      await billing.releaseSpend(ctx as never, released(hold))
      return
    }
    let held: SpendReservation
    try {
      held = await billing.reserveCredits(ctx as never, { userId: job.owner, meter: hold.meter, meterId: hold.meterId, value: job.cost, externalId: hold.externalId, hold: HOLD_MS })
    }
    catch (error) {
      return await billingRefused(ctx, job, error, attempt)
    }
    if (hold.reserved) return
    const live = await ctx.runMutation(queue.holdTaken, { jobId: job._id, hold: holdData(held) })
    if (!live) await billing.releaseSpend(ctx as never, held)
  }

  /**
   * Give a failed job's charged credits back. A try that fails is tried
   * again, a minute later and doubling, up to {@link REFUND_ATTEMPTS} tries;
   * after that the job stays owed, and an administrator's retry runs it on
   * the charge it already paid.
   */
  const refund = async (ctx: ActionCtx, job: JobRow, attempt = 0): Promise<void> => {
    const hold = reservationOf(job)
    if (job.refundOwed !== 'pending' || job.refunded || !job.meter || !hold) return
    try {
      // The refund's own idempotency key: a try run again never refunds twice.
      // What it was charged: its whole cost, or what `job.charge` charged.
      await billing.refundCredits(ctx as never, { userId: job.owner, meter: job.meter, value: job.price ?? job.cost, externalId: `${hold.externalId}-refund` })
    }
    catch (error) {
      const next = attempt + 1
      if (next >= REFUND_ATTEMPTS) {
        await ctx.runMutation(queue.refundTried, { jobId: job._id, outcome: 'given_up' })
        logBackend('error', 'ai.job_refund_failed', `Job ${job._id}'s refund failed ${REFUND_ATTEMPTS} times: its credits are still owed. Retry the job to run it on the charge it paid.`, error)
        return
      }
      const delay = billBackoff(attempt)
      await ctx.runMutation(queue.refundTried, { jobId: job._id, outcome: 'retry', at: Date.now() + delay })
      await scheduleRefund(ctx, job._id, next, delay)
      logBackend('warn', 'ai.job_refund_retry', `Job ${job._id}'s refund failed; trying again in ${delay / 1000}s.`, error)
      return
    }
    await ctx.runMutation(queue.refundTried, { jobId: job._id, outcome: 'refunded' })
  }

  /** Send what a job's model calls cost to the billing provider's cost insights. */
  const reportJobCost = async (ctx: ActionCtx, job: JobRow): Promise<void> => {
    const report = costReportOf(job)
    if (!report) return
    try {
      await billing.reportCost(ctx as never, report)
    }
    catch (error) {
      // A report that did not land costs the person nothing: logged, never retried into a loop.
      logBackend('warn', 'ai.job_cost_unreported', `Job ${job._id}'s cost was not reported to the billing provider.`, error)
    }
  }

  /**
   * A job's safety check, as its first step: flagged content blocks the job
   * as the policy says, and the flag names the job, its starter and owner. A
   * refusal the check throws (a gone image, a classifier with no verdict)
   * fails the job as it is.
   */
  const moderateJob = async (ctx: ActionCtx, jobId: string, input: (ModerationInput & { subject?: string, stage?: string }) | undefined): Promise<null | { blocked: Record<string, unknown> }> => {
    try {
      const { subject, stage, ...checked } = input ?? {}
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      await context.moderation.requireSafe(ctx, checked, defined({ userId: job?.userId, owner: job?.owner, subject: subject ?? jobId, stage: stage ?? 'job' }))
      return null
    }
    catch (error) {
      const payload = catalogPayload(error)
      if (payload) return { blocked: payload }
      throw error
    }
  }

  const billJob = internalActionGeneric({
    args: {
      op: v.union(v.literal('charge'), v.literal('hold'), v.literal('refund'), v.literal('owed'), v.literal('report'), v.literal('moderate')),
      jobId: v.string(),
      attempt: v.optional(v.number()),
      /** What `job.charge` charges, for a kind charged by output. */
      amount: v.optional(v.number()),
      /** The app's own metadata for the usage event (`job.charge(n, { metadata })`). */
      metadata: v.optional(v.record(v.string(), v.string())),
      input: v.optional(v.object({ text: v.optional(v.string()), images: v.optional(v.array(v.string())), subject: v.optional(v.string()), stage: v.optional(v.string()) })),
    },
    returns: v.union(v.null(), v.object({ blocked: v.any() }), v.object({ wait: v.number() })),
    handler: async (ctx, { op, jobId, attempt, amount, metadata, input }): Promise<null | BillOutcome> => {
      if (op === 'moderate') return await moderateJob(ctx, jobId, input)
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      if (!job) return null
      if (op === 'charge') return await charge(ctx, job, amount, metadata, attempt) ?? null
      if (op === 'hold') return await takeHold(ctx, job, attempt) ?? null
      if (op === 'refund') await refund(ctx, job, attempt)
      else if (op === 'owed') await settleOwed(ctx, job, attempt ?? 1)
      else await reportJobCost(ctx, job)
      return null
    },
  })

  /** The caller's own entity, or `null` for a caller with none. */
  const callerEntity = async (ctx: ReadCtx & { auth: Auth }): Promise<string | null> => {
    try {
      return (await billing.requireEntity(ctx as never, { access: 'member' })).userId
    }
    catch {
      return null
    }
  }

  const requireAdministrator = (ctx: Ctx, what: string) => requireAdministratorInPerson(ctx as never, reads, administrators, what)
  const isAdmin = (ctx: ReadCtx & { auth: Auth }, what: string) => isAdministratorNow(ctx as never, reads, administrators, what)

  /** Whether the caller may cancel this job: who started it, the workspace's owners and admins, an administrator. */
  const mayCancel = async (ctx: ReadCtx & { auth: Auth }, job: JobRow, userId: string): Promise<boolean> => {
    if (job.userId === userId) return true
    const role = await reads.memberRole(ctx as never, userId, job.owner)
    if (role === 'owner' || role === 'admin') return true
    return await isAdmin(ctx, 'cancelJob')
  }

  /** Whether the caller may read this job: who started it, a member of the workspace that pays, an administrator. */
  const mayRead = async (ctx: ReadCtx & { auth: Auth }, job: JobRow, userId: string): Promise<boolean> =>
    job.userId === userId || (await callerEntity(ctx)) === job.owner || await isAdmin(ctx, 'getJob')

  /** A job as its readers see it: its standing while it waits, its provenance once done. */
  const viewOf = async (ctx: ReadCtx, job: JobRow, canCancel: boolean): Promise<JobView> => {
    const standing = job.status === 'queued'
      ? await ctx.runQuery(queue.standing, { jobId: job._id, policy, pausedAi: await paused(ctx, 'ai'), now: Date.now() })
      : null
    const view = jobViewOf(job, standing, canCancel)
    if (job.status !== 'done' || !aiConfig.provenance) return view
    const inputs = await ctx.runQuery(provenanceRows.jobProvenanceInputs, { jobId: job._id })
    return { ...view, provenance: { models: job.usage?.models ?? [], finishedAt: job.endedAt ?? job.joinedAt, inputs } }
  }

  const getJob = queryGeneric({
    args: { jobId: v.string() },
    handler: async (ctx, { jobId }): Promise<JobView | null> => {
      const identity = await ctx.auth.getUserIdentity()
      const job = identity ? await ctx.runQuery(queue.get, { jobId }) as JobRow | null : null
      if (!identity || !job || !await mayRead(ctx, job, identity.subject)) return null
      const live = job.status === 'queued' || job.status === 'running'
      return await viewOf(ctx, job, live && await mayCancel(ctx, job, identity.subject))
    },
  })

  const get: JobQueue['get'] = async (ctx, jobId) => {
    const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
    if (!job) return null
    const { canCancel: _, ...view } = await viewOf(ctx, job, false)
    return defined({ ...view, owner: job.owner, userId: job.userId, args: job.args })
  }

  /**
   * Stop a running job's workflow. One that already finished, though its
   * end never reached the job (its onComplete threw), cannot be canceled:
   * the job ends canceled here instead, as the cancel asked.
   */
  const cancelRunning = async (ctx: Ctx, job: JobRow): Promise<void> => {
    // A job whose workflow is not attached yet is canceled as its workflow starts.
    if (!job.workflowId) return
    try {
      await workflow.cancel(ctx, job.workflowId as never)
      return
    }
    catch (error) {
      logBackend('warn', 'ai.job_cancel_failed', `Job ${job._id}'s workflow could not be canceled, as it is no longer running: the job ends canceled here.`, error)
    }
    const ended = await ctx.runMutation(queue.finish, { jobId: job._id, outcome: 'canceled' }) as JobRow | null
    if (ended) await afterEnd(ctx, ended)
  }

  /**
   * Cancel a live job, once the caller was checked: a waiting one ends at
   * once, as any end does (its hold back, `onJobEnd` told); a running one
   * is marked, and ends as its workflow's cancel completes it.
   */
  const cancelLive = async (ctx: Ctx, job: JobRow, by: string, refund: boolean): Promise<'queued' | 'running' | null> => {
    if (job.status !== 'queued' && job.status !== 'running') return null
    const out = await ctx.runMutation(queue.cancel, { jobId: job._id, by, refund }) as (JobRow & { was: string }) | null
    if (out?.was === 'queued') {
      await afterEnd(ctx, { ...out, status: 'canceled' })
      await schedulePick(ctx)
    }
    if (out?.was === 'running') await cancelRunning(ctx, job)
    const was = out?.was === 'queued' || out?.was === 'running' ? out.was : null
    // The trail names the caller, or nobody for the app's own code.
    if (was) await billing.recordEvent(ctx as never, job.owner, { type: 'job.canceled', data: { kind: job.kind, refunded: refund || was === 'queued', running: was === 'running' } } as never)
    return was
  }

  const cancelJob = mutationGeneric({
    args: { jobId: v.string(), refund: v.optional(v.boolean()) },
    returns: v.null(),
    handler: async (ctx, { jobId, refund }) => {
      const identity = await ctx.auth.getUserIdentity()
      if (!identity) throw backendError('unauthenticated', {}, '[nuxt-backend] Sign in to cancel a job.')
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      if (!job || !await mayCancel(ctx, job, identity.subject)) throw backendError('forbidden', { reason: 'not_allowed' }, '[nuxt-backend] cancelJob: this job is not yours to cancel.')
      if (refund) await requireAdministrator(ctx, 'cancelJob({ refund })')
      await cancelLive(ctx, job, identity.subject, refund === true)
      return null
    },
  })

  const cancel: JobQueue['cancel'] = async (ctx, jobId, cancelOptions = {}) => {
    const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
    if (!job) return null
    // The app's own mutation decided who may: the caller, when somebody signed in, is who canceled it.
    const caller = (await ctx.auth.getUserIdentity())?.subject
    return await cancelLive(ctx, job, caller ?? APP_OWNER, cancelOptions.refund === true)
  }

  const getQueue = queryGeneric({
    args: {},
    handler: async (ctx) => {
      if (!await isAdmin(ctx, 'getQueue')) return null
      const { guests, ...overview } = await ctx.runQuery(queue.overview, { policy, models }) as { guests: { running: number, waiting: number } }
      // The guest jobs' count, once the queue takes guests (`defineJobQueue({ guest })`).
      return { ...overview, guests: guest ? guests : null, pausedAi: await paused(ctx, 'ai') }
    },
  })

  const listJobs = queryGeneric({
    args: { paginationOpts: paginationOptsValidator, deadLetters: v.optional(v.boolean()) },
    handler: async (ctx, { paginationOpts, deadLetters }) => {
      if (!await isAdmin(ctx, 'listJobs')) return { page: [], isDone: true, continueCursor: '' }
      const page = await ctx.runQuery(queue.list, defined({ paginationOpts, deadLetters: deadLetters || undefined })) as { page: JobRow[], isDone: boolean, continueCursor: string }
      return { ...page, page: page.page.map(adminViewOf) }
    },
  })

  const vNullable = v.optional(v.union(v.number(), v.null()))
  const setQueue = mutationGeneric({
    args: {
      paused: v.optional(v.boolean()),
      concurrency: vNullable,
      tier: v.optional(v.object({ name: v.string(), perOwner: vNullable, dedicated: vNullable, budget: v.optional(v.union(v.object({ units: v.number() }), v.null())) })),
      model: v.optional(v.object({ id: v.string(), perMinute: v.optional(v.number()), min: v.optional(v.number()), max: v.optional(v.number()) })),
    },
    returns: v.null(),
    handler: async (ctx, change) => {
      const actor = await requireAdministrator(ctx, 'setQueue')
      checkConcurrency(change.concurrency)
      const tier = change.tier && tierChangeOf(policy, change.tier)
      const model = change.model && modelChangeOf(change.model, await ctx.runQuery(queue.modelLimit, { model: change.model.id, ...defaultsOf(change.model.id) }))
      await ctx.runMutation(queue.setQueue, defined({ paused: change.paused, concurrency: change.concurrency, tier, model }))
      await record(ctx, { type: 'job.queue_changed', actor, subjectId: actor, data: defined({ change: changeKindOf(change), tier: tier?.name, model: model?.model }) } as never)
      await schedulePick(ctx)
      return null
    },
  })

  /**
   * An administrator's retry of a job whose charge gave up, done, still
   * running or canceled without a refund: the charge is owed again, its
   * credits held again, and it is tried at once; the job's result stands.
   * One already owed again (a second click) is left to its tries. `false`
   * for any other job, a failed one included: its retry runs it again.
   */
  const retryOwedCharge = async (ctx: Ctx, job: JobRow | null, actor: string): Promise<boolean> => {
    if (job?.chargeOwed === undefined || job.charged || job.status === 'failed' || (job.status === 'canceled' && job.cancel?.refund === true)) return false
    if (job.chargeOwed === 'pending') return true
    const hold = reservationOf(job)
    const price = job.price ?? 0
    if (hold && await ctx.runMutation(queue.oweCharge, { jobId: job._id, price, at: Date.now(), again: true })) {
      await billing.reserveCredits(ctx as never, { userId: job.owner, meter: hold.meter, meterId: hold.meterId, value: price, externalId: hold.externalId, hold: HOLD_MS, allowOverage: true, allowRefresh: false }).catch(() => undefined)
      await scheduleOwed(ctx, job._id, 1, 0)
      await billing.recordEvent(ctx as never, job.owner, { type: 'job.charge_retried', actor, data: { kind: job.kind, credits: price } } as never)
    }
    return true
  }

  /**
   * A job charged by output never runs on its old charge: what it made then
   * is no price for the rerun. Its charge goes back first, then the rerun
   * takes a fresh hold: this retry gives the charge back, and the next one,
   * once it lands, runs the job again. `false` when nothing is to give back.
   */
  const refundBeforeRetry = async (ctx: Ctx, job: JobRow): Promise<boolean> => {
    if (!(job.price !== undefined && job.charged && !job.refunded && job.price > 0)) return false
    if (await ctx.runMutation(queue.oweRefund, { jobId: job._id })) await scheduleRefund(ctx, job._id)
    logBackend('info', 'ai.job_refund_retry', `Job ${job._id} was charged by output and never refunded: its refund is tried again first. Retry it once the refund lands.`)
    return true
  }

  const retryJob = mutationGeneric({
    args: { jobId: v.string() },
    returns: v.null(),
    handler: async (ctx, { jobId }) => {
      const actor = await requireAdministrator(ctx, 'retryJob')
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      if (await retryOwedCharge(ctx, job, actor)) return null
      if (!job?.deadLetter || job.status !== 'failed') throw backendError('invalid_input', { field: 'jobId', reason: 'not_dead_letter' }, '[nuxt-backend] retryJob: only a failed job in the dead letters goes back in line.')
      if (refundInFlight(job)) throw backendError('invalid_input', { field: 'jobId', reason: 'refund_pending' }, '[nuxt-backend] retryJob: this job\'s refund is still on its way. Retry it once the refund lands.')
      if (chargeInFlight(job)) throw backendError('invalid_input', { field: 'jobId', reason: 'charge_pending' }, '[nuxt-backend] retryJob: this job\'s charge may still land. Retry it in a few minutes.')
      // A job charged by output gets its old charge back before it runs again:
      // this retry only gives it back, so it counts nothing in the budget.
      if (await refundBeforeRetry(ctx, job)) return null
      // An administrator's retry counts in the owner's window now, and is never refused for it.
      // A guest job counts in none, also once claimed: the app pays for it.
      const budget = job.visitor === undefined ? await countBudget(ctx, job.owner, job.cost, true) : { budgetCounted: 0 }
      // A charge at start that was never refunded carries over: the new run neither holds nor charges again.
      const carry = job.charged && !job.refunded && job.price === undefined
      const hold = carry ? undefined : await holdCredits(ctx, job.owner, job.meter ?? false, job.cost)
      await ctx.runMutation(queue.requeue, defined({ jobId, hold, carry: carry || undefined, ...budget, policy }))
      await billing.recordEvent(ctx as never, job.owner, { type: 'job.retried', actor, data: { kind: job.kind } } as never)
      await schedulePick(ctx)
      return null
    },
  })

  const discardJob = mutationGeneric({
    args: { jobId: v.string() },
    returns: v.null(),
    handler: async (ctx, { jobId }) => {
      await requireAdministrator(ctx, 'discardJob')
      await ctx.runMutation(queue.discard, { jobId })
      return null
    },
  })

  return {
    define,
    step,
    enqueue,
    get,
    cancel,
    api: { getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob, runQueue, billJob } as unknown as JobQueueApi,
  }
}

// ── What the queue's functions read and write, as plain data ──────────────

/** How a workflow ended, as its onComplete hands it over. */
type WorkflowResult = { kind: 'success', returnValue: unknown } | { kind: 'failed', error: string } | { kind: 'canceled' }

/** A job's end, from its workflow's: done with its result, failed with the catalog error it carried, or canceled. */
function endOf(jobId: string, result: WorkflowResult): { outcome: 'done' | 'failed' | 'canceled', result?: unknown, error?: Record<string, unknown> } {
  if (result.kind === 'success') return defined({ outcome: 'done' as const, result: result.returnValue })
  if (result.kind === 'canceled') return { outcome: 'canceled' }
  const carried = payloadOfMessage(result.error)
  if (!carried) logBackend('error', 'ai.job_failed', `Job ${jobId} failed.`, result.error)
  return { outcome: 'failed', error: carried ?? failure('job_failed') }
}

/** `job.progress` as the job row keeps it, checked. */
function checkedProgress(progress: JobProgress | undefined): JobProgress {
  const { done, total } = progress ?? { done: Number.NaN, total: Number.NaN }
  if (Number.isFinite(done) && Number.isFinite(total) && done >= 0 && total >= 0) return progress!
  throw new TypeError('[nuxt-backend] job.progress: `done` and `total` are numbers of 0 or more.')
}

/** A job as `getJob` reads it: its standing while it waits, its result once done, its refusal once failed. */
function jobViewOf(job: JobRow, standing: { waitingOn: string, position: number | null, estimatedWait?: number } | null, canCancel: boolean): JobView {
  return defined({
    id: job._id,
    kind: job.kind,
    status: job.status,
    waitingOn: standing?.waitingOn as JobView['waitingOn'],
    position: standing?.position,
    estimatedWait: standing?.estimatedWait,
    progress: job.progress,
    result: job.status === 'done' ? job.result : undefined,
    error: job.status === 'failed' ? job.error : undefined,
    joinedAt: job.joinedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    canCancel,
    charged: chargedOf(job),
    free: job.free === true,
    owed: owedOf(job),
  })
}

/** A charge a job still owes, for a kind charged by output: its credits, and whether its tries gave up. */
function owedOf(job: JobRow): JobOwed | undefined {
  return job.chargeOwed === undefined || job.charged ? undefined : { credits: job.price ?? 0, givenUp: job.chargeOwed === 'given_up' }
}

/** The billing provider's limits on a usage event's metadata: 50 keys, each of 40 characters at most, and string values of 500. */
const EVENT_METADATA = { keys: 50, keyLength: 40, valueLength: 500 }

/** The keys the queue adds to every charge's metadata: `userId`, `job` and the meter's amount. */
const QUEUE_METADATA_KEYS = 3

/**
 * A metadata key both a usage event and the job's billing step take: 1 to
 * 40 printable ASCII characters, the first neither `_` (the provider's own
 * keys) nor `$`.
 */
const METADATA_KEY = /^[\x20-\x23\x25-\x5E\x60-\x7E][\x20-\x7E]{0,39}$/

/**
 * `job.charge`'s metadata, checked against what a usage event takes: an
 * object of string values, within the billing provider's limits. Past them
 * the provider would refuse the charge on every try, so it throws here,
 * where the job's code called it.
 */
function checkedMetadata(metadata: Record<string, string>): Record<string, string> {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata) || Object.values(metadata).some(value => typeof value !== 'string')) {
    throw new TypeError('[nuxt-backend] job.charge: `metadata` is an object of string values, such as `{ stripId }`.')
  }
  const keys = Object.keys(metadata)
  const most = EVENT_METADATA.keys - QUEUE_METADATA_KEYS
  if (keys.length > most) {
    throw new TypeError(`[nuxt-backend] job.charge: \`metadata\` has ${keys.length} keys, over the ${most} of your own a usage event takes: the billing provider takes ${EVENT_METADATA.keys}, and the queue adds \`userId\`, \`job\` and the meter's amount.`)
  }
  for (const key of keys) {
    if (!METADATA_KEY.test(key)) {
      throw new TypeError(`[nuxt-backend] job.charge: \`metadata\` key ${JSON.stringify(key)} is no key a usage event takes: 1 to ${EVENT_METADATA.keyLength} ASCII characters, not starting with \`_\` (the billing provider's own keys, such as \`_cost\` and \`_llm\`) or \`$\`.`)
    }
    const length = [...metadata[key]!].length
    if (length > EVENT_METADATA.valueLength) {
      throw new TypeError(`[nuxt-backend] job.charge: \`metadata.${key}\` is ${length} characters, over the ${EVENT_METADATA.valueLength} a usage event takes.`)
    }
  }
  return { ...metadata }
}

/** The credits a job was charged: its `cost`, or what `job.charge` charged; `0` before a charge. */
function chargedOf(job: JobRow): number {
  return job.charged ? job.price ?? job.cost : 0
}

/** A job as the admin console lists it. */
function adminViewOf(job: JobRow): AdminJobView {
  return defined({
    id: job._id,
    kind: job.kind,
    owner: job.owner,
    userId: job.userId,
    tier: job.tier,
    status: job.status,
    guest: job.visitor !== undefined,
    attempts: job.attempts,
    retries: job.retries,
    cost: job.cost,
    price: job.price,
    owed: owedOf(job),
    joinedAt: job.joinedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    error: job.error,
    lastError: job.lastError,
    deadLetter: job.deadLetter === true,
  })
}

/** The cost insights event for a finished job: its cost in cents and its tokens, a child of its charge. */
function costReportOf(job: JobRow): CostReport | undefined {
  const usage = job.usage
  // A guest job's cost is the app's own, also once claimed: no customer's; and so is an app job's.
  if (!usage || job.visitor !== undefined || job.owner === APP_OWNER) return undefined
  const model = usage.models[0]
  const llm = model && { vendor: model.includes('/') ? model.split('/')[0]! : 'unknown', model, inputTokens: usage.input, outputTokens: usage.output, ...(usage.cached ? { cachedInputTokens: usage.cached } : {}) }
  return defined({
    userId: job.owner,
    name: 'job.cost',
    externalId: `${job._id}-${job.retries}-cost`,
    parentId: job.charged ? job.hold?.externalId : undefined,
    cents: usage.usd === undefined ? undefined : usage.usd * 100,
    llm: llm || undefined,
    memberId: job.userId,
  })
}

/** Refuse a value `setQueue` cannot take, on the field it names. */
function refuseChange(field: string, why: string): never {
  throw backendError('invalid_input', { field }, `[nuxt-backend] setQueue: ${why}`)
}

/** A whole number of `least` or more; `null` and `undefined` pass (back to the code, and unchanged). */
const wholeOrUnset = (value: number | null | undefined, least: number) => value === undefined || value === null || (Number.isInteger(value) && value >= least)

function checkConcurrency(concurrency: number | null | undefined): void {
  if (concurrency === undefined || concurrency === null) return
  if (!(Number.isInteger(concurrency) && concurrency >= 0 && concurrency <= MAX_CONCURRENCY)) refuseChange('concurrency', `\`concurrency\` is a whole number from 0 to ${MAX_CONCURRENCY}.`)
}

/** A tier's retune, checked against the tier in code. */
function tierChangeOf(policy: QueuePolicy, change: NonNullable<QueueChange['tier']>) {
  const coded = policy.tiers.find(entry => entry.name === change.name)
  if (!coded) return refuseChange('tier', `there is no tier \`${change.name}\` in backend/jobs.ts.`)
  if (!wholeOrUnset(change.perOwner, 1)) refuseChange('perOwner', '`perOwner` is a whole number of 1 or more.')
  if (!wholeOrUnset(change.dedicated, 0)) refuseChange('dedicated', '`dedicated` is a whole number of 0 or more.')
  if (!coded.feature && (change.dedicated ?? 0) > 0) refuseChange('dedicated', 'the catch-all tier keeps no dedicated slots.')
  const units = change.budget === undefined ? undefined : change.budget?.units ?? null
  if (typeof units === 'number' && !(Number.isFinite(units) && units > 0)) refuseChange('budget', 'budget `units` is a number above 0.')
  if (typeof units === 'number' && !coded.budget) refuseChange('budget', `tier \`${coded.name}\` has no budget in backend/jobs.ts, so it cannot gain one here.`)
  return defined({ name: change.name, perOwner: change.perOwner, dedicated: change.dedicated, budgetUnits: units })
}

/** A model's retune over its limit now, checked. */
function modelChangeOf(change: NonNullable<QueueChange['model']>, current: { perMinute: number, min: number, max: number }) {
  const model = { model: change.id, perMinute: change.perMinute ?? current.perMinute, min: change.min ?? current.min, max: change.max ?? current.max }
  if (!(model.min >= 1 && model.min <= model.perMinute && model.perMinute <= model.max)) refuseChange('model', 'a model needs 1 ≤ min ≤ perMinute ≤ max.')
  return model
}

/** What a queue change did, for the activity trail. */
function changeKindOf(change: QueueChange): string {
  if (change.paused !== undefined) return change.paused ? 'paused' : 'resumed'
  if (change.concurrency !== undefined) return 'concurrency'
  return change.tier ? 'tier' : 'model'
}
