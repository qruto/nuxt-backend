import { WorkflowManager, type WorkflowComponent } from '@convex-dev/workflow'
import { createFunctionHandle, type FunctionReference, type GenericActionCtx, type GenericDataModel, type GenericMutationCtx, type GenericQueryCtx, getFunctionName, makeFunctionReference, type RegisteredAction, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { getConvexSize, type ObjectType, type PropertyValidators, v, type Value } from 'convex/values'
import { callerOf, personOf } from '../../core/caller.js'
import type { ComponentApi } from '../../components/backend/_generated/component.js'
import { clip } from '../../core/text.js'
import { backendError, getBackendError } from '../../core/errors.js'
import { budgetPeriod, checkQueuePolicy, DEFAULT_CONCURRENCY, DEFAULT_MODEL_LIMIT, DEFAULT_STALL_AFTER, JOB_ARGS_MAX, type JobMade, type JobTier, type QueuePolicy, windowStartOf } from '../jobs-policy.js'
import { logBackend } from '../../core/log.js'
import { createAccessReads } from '../../core/policy.js'
import { type EventTrail, setupAudit } from '../../events/index.js'
import type { Reservation } from '../../billing/types/records.js'
import { type FeatureBenefit, grantsFeature } from '../../billing/catalog.js'
import { BILLING_ACCESS, BILLING_SOLD } from '../../billing/context.js'
import { requireCreditAmount } from '../../billing/credits.js'
import type { Ai, AiModel, MeteredModel, SetupAiConfig } from '../config.js'
import { AI_CONTEXTS } from '../context.js'
import { catalogPayload } from '../job-errors.js'
import type { ModerationInput, ModerationSubject } from '../moderation.js'
import type { AiImageModel, meteredImageModel } from '../images.js'
import type { AiSpeechModel, AiTranscriptionModel, AiVideoModel, SpeechModelObject, TranscriptionModelObject, VideoModelObject } from '../media.js'
import { modelRefusal, requireModelId, routeModel } from '../models.js'
import { provenVisitor } from '../../core/visitor.js'
import type { ImageStoreContext, JobProvenance, MediaStoreContext, ProvenanceRefs } from '../provenance/index.js'
import type { BalanceChange } from '../balance.js'

export type { JobTier } from '../jobs-policy.js'

// The generation queue: `backend.ai.defineQueue` in backend/jobs.ts. Jobs run as
// durable workflows on the app's Workflow component; the queue's policy
// lives in the backend component (components/backend/jobs.ts) and in
// jobs-policy.ts. The queue's own functions are exported from
// backend/jobs.ts with `jobs.api`, and the queue schedules them by name:
// `jobs:runQueue` (the pick, the stall sweep, progress and each workflow's
// end) and `jobs:billJob` (the charge, the refund and the cost report).

/** The module `backend.ai.defineQueue` lives in: the queue schedules its own functions there, by name. */
const MODULE = 'jobs'
export const RUN_QUEUE = makeFunctionReference<'mutation'>(`${MODULE}:runQueue`) as unknown as FunctionReference<'mutation', 'internal'>
export const BILL_JOB = makeFunctionReference<'action'>(`${MODULE}:billJob`) as unknown as FunctionReference<'action', 'internal'>

/** How long a queued job's credits are held: a week, the longest a reservation may last. */
export const HOLD_MS = 7 * 24 * 60 * 60 * 1000

/** How many times a failed job's refund is tried before it waits for an administrator: about four hours of tries. */
export const REFUND_ATTEMPTS = 8

/** The wait before a refund's next try: a minute, doubling, at most two hours. */
export const billBackoff = (attempt: number): number => Math.min(2 ** attempt * 60_000, 2 * 60 * 60 * 1000)

/** How many times a hold or a charge waits for a balance or a customer billing has not synced yet before the job fails: about five minutes of waits. */
export const BILL_WAITS = 6

/** The wait before such a hold or charge is tried again: five seconds, doubling. */
export const billWait = (attempt: number): number => 5000 * 2 ** attempt

/** How many times the claim at sign-up looks for the new account's workspace: about a minute of tries. */
export const CLAIM_ATTEMPTS = 7

/** The wait before the claim's next look: a second, doubling. */
export const claimBackoff = (attempt: number): number => 2 ** attempt * 1000

/** How long a step's model calls may run, unless it sets its own `timeout`: three minutes, or less under a shorter `stallAfter`. */
export const DEFAULT_STEP_TIMEOUT = 3 * 60 * 1000

/** How many times a step may find no free turn before its job fails: about a day at one call a minute. */
export const MAX_WAITS = 1500

/** The owner of a job the app runs for itself (`billTo: 'app'`): the images its steps store are the app's, in no account's quota, export or erasure. */
export const APP_OWNER = 'app'

/** The prefix of a failed workflow's message that carries a catalog error from the job's handler. */
export const CATALOG_MARK = 'nuxt-backend:job-error:'

/** The components `backend.ai.defineQueue` reads from your generated `components` object. */
export interface JobQueueComponents {
  /** The `backend` component: the queue's rows live there, and the jobs run on its workflows. */
  backend: object
}

/** The backend component's handles the queue calls. */
type JobBackend = Pick<ComponentApi<'backend'>, 'jobs' | 'adapter' | 'billing' | 'workflow'> & Partial<Pick<ComponentApi<'backend'>, 'flags' | 'audit'>>

/** Jobs a signed-out visitor may start (`backend.ai.defineQueue({ guest })`). */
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
 * How a job ended, as the `'job:ended'` hook receives it. Use these as the
 * `args` of a function the hook hands it to (`internalAction({ args: vJobEnd, handler })`).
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
}

/** A job's end as the `'job:ended'` hook receives it ({@link vJobEnd}). */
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
}

/** The app's `'job:ended'` hook, as `defineBackend` hands it to the queue. */
export type OnJobEnd = (ctx: GenericMutationCtx<GenericDataModel>, end: JobEnd) => unknown

/** What the queue is built with: the app's options, and what `defineBackend` adds. */
export type QueueOptions = JobQueueOptions & { ai: Ai, onJobEnd?: OnJobEnd }

/** Where a model's limit starts, and the range it adapts within, in calls a minute. */
export interface JobModelLimit {
  perMinute: number
  /** The floor a `429` halves it to. Default `1`. */
  min?: number
  /** The ceiling clean calls grow it to. Default `30`. */
  max?: number
}

/** What `backend.ai.defineQueue` takes. Jobs share the `ai` key's billing, model route, `ai` rate limit and `pause_ai` switch. */
export interface JobQueueOptions {
  /** How many jobs run at once across the app. Default `3`; the admin console changes it without a deploy. */
  concurrency?: number
  /** Running jobs one owner may have, for a tier that sets none. Default `1`. */
  perOwner?: number
  /** What each plan gets in the line, best first. See `JobTier`. */
  tiers?: Record<string, JobTier>
  /** Where each model's limit starts. A model not listed starts at 6 calls a minute, between 1 and 30. */
  models?: Record<string, JobModelLimit>
  /** How long a running job may go without a sign of life before it fails and is refunded, in ms. Default 5 minutes. */
  stallAfter?: number
  /** The Workflow component the jobs run on. Default: the package's own. */
  workflow?: WorkflowComponent
  /**
   * Let a signed-out visitor start jobs of the kinds defined with
   * `guest: true`, after `verifyHuman` in the same mutation: free, under
   * the `aiGlobal` limit, at the guest rank, and claimed by the account
   * that signs up in their browser.
   */
  guest?: GuestJobs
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
   * A balance short of the credits fails the job before anything is
   * charged; a balance billing has not synced yet is waited for first.
   * `metadata` goes on the usage event beside the queue's own, within the
   * provider's limits ({@link JobChargeOptions.metadata}): past them,
   * `job.charge` throws.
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
   * fails, costs nothing. One canceled before it pays for what its steps
   * made: the share of `cost` that `job.progress` tells, the step under way
   * included, or the whole `cost` when the job never told its progress.
   */
  charge?: 'start' | 'output'
  /**
   * A signed-out visitor may start it too (`backend.ai.defineQueue({ guest })`):
   * free for them, the app pays. A member who starts it pays as for any
   * other kind.
   */
  guest?: boolean
  /**
   * What to check with the safety classifier (`defineBackend({ ai: { moderation } })`),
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
export interface JobStepContext extends ImageStoreContext, MediaStoreContext {
  /** The model to call: the step's own, or another by id or object. */
  model: (model?: AiModel) => MeteredModel
  /**
   * The image model to call with the AI SDK's `generateImage`: the step's
   * own, or another by id or object. Through the same route as `ctx.model()`
   * (`defineBackend({ ai: { routes } })` included), and metered the same way: its cost
   * counts in the job's cost report, the Costs tab and `spendLimit`, and
   * `ctx.storeImage` names it in the image's provenance.
   */
  image: (model?: AiImageModel) => ImageModelOf
  /**
   * The video model to call with the AI SDK's `experimental_generateVideo`:
   * the step's own, or another by id or object, routed and metered as
   * `ctx.image()` is. A video takes minutes: give the step a `timeout` to
   * match, under the queue's `stallAfter`.
   */
  video: (model?: AiVideoModel) => VideoModelObject
  /**
   * The text-to-speech model to call with the AI SDK's `generateSpeech`:
   * the step's own, or another by id or object, routed and metered as
   * `ctx.image()` is. The Convex AI Gateway reports no cost for speech, so
   * a call through it counts nothing in the cost report.
   */
  speech: (model?: AiSpeechModel) => SpeechModelObject
  /**
   * The speech-to-text model to call with the AI SDK's `transcribe`: the
   * step's own, or another by id or object, routed and metered as
   * `ctx.image()` is.
   */
  transcription: (model?: AiTranscriptionModel) => TranscriptionModelObject
  /** Aborted when the step's `timeout` runs out: every call through `ctx.model()`, `ctx.image()` and the others gets it, beside any signal of its own. */
  signal: AbortSignal
  /**
   * Settings to spread into the AI SDK's call (`generateText`,
   * `generateImage`, `generateSpeech`, …): no retries of the AI SDK's own (the queue retries the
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
   * The model its calls go to, by its id, whatever it makes: the step
   * takes a turn from this model's limit before it runs, and `ctx.model()`,
   * `ctx.image()`, `ctx.video()`, `ctx.speech()` and `ctx.transcription()`
   * call it when named no other.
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
export interface Job {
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
   * What made its result, once it is `done` and `defineBackend({ ai: { provenance } })` is
   * on: the models its steps called, when it finished, and the ids of the
   * inputs its `ctx.storeImage` calls named.
   */
  provenance?: JobProvenance
  /**
   * The credits it was charged so far: its `cost` once charged at start,
   * what `job.charge` or a cancel charged for a kind charged by output, `0`
   * before a charge. A failed or canceled job's refund may still be on its way.
   */
  charged: number
  /** Put in line `{ free: true }`: it holds, charges and counts nothing. */
  free: boolean
}

/** A job as `jobs.get` reads it for your own functions: `getJob`'s view, with who owns it and its args. */
export interface JobRecord extends Omit<Job, 'canCancel'> {
  /** Who pays for it: a billing entity, `guest:<visitor>` or `app`. */
  owner: string
  /** Who put it in line, when somebody signed in did. */
  userId?: string
  /** The API key that put it in line, by id, when one did. */
  apiKey?: string
  /** The args it was put in line with. */
  args: unknown
}

/** What `jobs.cancel` takes. */
export interface CancelOptions {
  /** Give a running job's credits back as well. Default `false`: it stays charged, or, for a kind charged by output, pays for what it made so far. */
  refund?: boolean
}

/** A job as the admin console lists it. */
export interface AdminJob {
  id: string
  kind: string
  owner: string
  userId?: string
  tier?: string
  status: Job['status']
  /** A job a signed-out visitor started: `owner` is `guest:<visitor>` until a sign-up claims it. */
  guest: boolean
  attempts: number
  retries: number
  cost: number
  /** What `job.charge` charged, for a kind charged by output. */
  price?: number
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

/** The queue `backend.ai.defineQueue` returns: what your code calls, and the functions `backend/jobs.ts` exports. */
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
  get: (ctx: Pick<GenericQueryCtx<GenericDataModel>, 'runQuery'>, jobId: string) => Promise<JobRecord | null>
  /**
   * Cancel a job from a mutation of yours, whoever started it: a waiting job
   * leaves the line and its hold goes back; a running one stops after its
   * current step, charged unless `refund` (a kind charged by output: for
   * what it made, once that step is over). Resolves with how it was, or
   * `null` for a job that had already ended or is none. The `'job:ended'` hook hears of
   * the end. Decide in your mutation who may cancel it.
   */
  cancel: (ctx: GenericMutationCtx<GenericDataModel>, jobId: string, options?: CancelOptions) => Promise<'queued' | 'running' | null>
  // The functions behind `useJob()` and the admin console's Queue tab: export each from `backend/jobs.ts`, by these names.
  getJob: RegisteredQuery<'public', { jobId: string }, Promise<Job | null>>
  cancelJob: RegisteredMutation<'public', { jobId: string, refund?: boolean }, Promise<null>>
  getQueue: RegisteredQuery<'public', Record<string, never>, Promise<unknown>>
  listJobs: RegisteredQuery<'public', { paginationOpts: { numItems: number, cursor: string | null }, deadLetters?: boolean }, Promise<unknown>>
  setQueue: RegisteredMutation<'public', QueueChange & Record<string, unknown>, Promise<null>>
  retryJob: RegisteredMutation<'public', { jobId: string }, Promise<null>>
  discardJob: RegisteredMutation<'public', { jobId: string }, Promise<null>>
  /** Internal: the pick, the stall sweep, a job's progress and each job's end. */
  runQueue: RegisteredMutation<'internal', Record<string, unknown>, Promise<null>>
  /** Internal: a job's charge, refund, cost report and low-balance notice. */
  billJob: RegisteredAction<'internal', { op: 'charge' | 'hold' | 'refund' | 'moderate' | 'balance', jobId: string, attempt?: number, amount?: number, change?: { balance: number, balanceBefore: number }, metadata?: Record<string, string>, input?: ModerationInput & Pick<ModerationSubject, 'subject' | 'stage'> }, Promise<null | { blocked: Record<string, unknown> } | { wait: number }>>
}

export type Ctx = GenericMutationCtx<GenericDataModel>
export type ActionCtx = GenericActionCtx<GenericDataModel>
/** A read's ctx: only its `runQuery`, so a ctx typed by the app's own schema fits. */
export type ReadCtx = Parameters<JobQueue['get']>[0]
export type StepOutcome = { value?: unknown, ok: true } | { wait: number } | { retry: number } | { fail: Record<string, unknown> }
export type JobRow = {
  _id: string
  kind: string
  args: unknown
  owner: string
  userId?: string
  apiKey?: string
  visitor?: string
  status: Job['status']
  tier?: string
  cost: number
  meter?: string
  hold?: Omit<Reservation, 'entityId'>
  charged: boolean
  refunded: boolean
  charging?: number
  free?: boolean
  /** What `job.charge` charged, for a kind that charges by output. */
  price?: number
  refundOwed?: 'pending' | 'given_up'
  refundAt?: number
  workflowId?: string
  attempts: number
  retries: number
  progress?: JobProgress
  /** What its steps made so far: what a cancel charges a kind charged by output for. */
  made?: JobMade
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
export function markedError(error: unknown): Error {
  const payload = catalogPayload(error)
  return payload ? new Error(`${CATALOG_MARK}${JSON.stringify(payload)}`) : (error instanceof Error ? error : new Error(String(error)))
}

/** A catalog error's payload read back from a failed workflow's message. */
export function payloadOfMessage(message: string): Record<string, unknown> | undefined {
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
export const payloadOf = (error: unknown): Record<string, unknown> => catalogPayload(error) ?? { code: 'unavailable', service: 'ai', reason: 'job_failed' }

export const failure = (reason: 'provider_refused' | 'stalled' | 'job_failed') => ({ code: 'unavailable', service: 'ai', reason })

/** The fields that are set: a Convex value has no `undefined` in it. */
export function defined<T extends Record<string, unknown>>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T
}

/** The provider's own text for an error, for administrators only. */
export const errorText = (error: unknown): string => clip(error instanceof Error ? `${error.name}: ${error.message}` : String(error), 500)

/** The credits a job was charged: its `cost`, or what `job.charge` charged; `0` before a charge. */
export function chargedOf(job: JobRow): number {
  return job.charged ? job.price ?? job.cost : 0
}

/** A hold to let go by its id: one an earlier try took and never noted is still let go, and none is a no-op. */
export const released = (hold: Reservation): Reservation => ({ ...hold, reserved: true })
/** A reservation as the job row keeps it. */
export const holdData = (hold: Reservation) => defined({ externalId: hold.externalId, reserved: hold.reserved, value: hold.value, meter: hold.meter, meterId: hold.meterId })
export const reservationOf = (job: JobRow): Reservation | undefined => job.hold && defined({ ...job.hold, entityId: job.owner, apiKey: job.apiKey })

/** The trail the queue records on: the app's, or the component's own for a queue built without one. */
const trailOf = (config: SetupAiConfig, components: JobQueueComponents): EventTrail | undefined =>
  config.audit ?? ((components.backend as JobBackend).audit ? setupAudit(components as never) : undefined)

/**
 * Which of the tiers' features each of the catalog's products grants, for
 * the component, which has no catalog: passed with the policy, so a plan a
 * deploy changed puts its next job in the tier it has now.
 */
function plansOfTiers(tiers: QueuePolicy['tiers'], sold: ReadonlyMap<string, readonly FeatureBenefit[]> = new Map()): NonNullable<QueuePolicy['plans']> {
  const features = [...new Set(tiers.flatMap(tier => tier.feature ?? []))]
  if (features.length === 0) return []
  return [...sold].map(([productId, grants]) => ({ productId, features: features.filter(feature => grants.some(grant => grantsFeature(grant, feature))) }))
}

/** What the queue's parts share: the app's options, its AI and billing setup, the component's handles and the queue's policy. */
export function createQueueCore(components: JobQueueComponents, options: QueueOptions) {
  const context = AI_CONTEXTS.get(options.ai)
  if (!context) throw new TypeError('[nuxt-backend] backend.ai.defineQueue: no AI domain to run jobs on. Set the `ai` key in defineBackend.')
  const { billing, rateLimiter, paused, refuseAi, config: aiConfig, routing } = context
  const backend = components.backend as JobBackend
  const workflow = new WorkflowManager(options.workflow ?? backend.workflow)
  const queue = backend.jobs
  const provenanceRows = (components.backend as unknown as { ai: ProvenanceRefs }).ai

  const tiers = Object.entries(options.tiers ?? {}).map(([name, tier]) => ({ name, ...tier }))
  const plans = plansOfTiers(tiers, BILLING_SOLD.get(billing))
  const policy: QueuePolicy = {
    concurrency: options.concurrency ?? DEFAULT_CONCURRENCY,
    perOwner: options.perOwner ?? 1,
    stallAfter: options.stallAfter ?? DEFAULT_STALL_AFTER,
    tiers,
    ...(plans.length > 0 ? { plans } : {}),
  }
  checkQueuePolicy(policy)
  const guest = options.guest
  if (guest !== undefined) {
    if (!(Number.isInteger(guest.perVisitor) && guest.perVisitor >= 1)) throw new TypeError('[nuxt-backend] backend.ai.defineQueue: `guest.perVisitor` is a whole number of 1 or more.')
    // Guest jobs are the app's cost, capped by `aiGlobal`. `defineBackend` always gives the limiter: an assertion, not a case an app meets.
    if (!rateLimiter) throw new TypeError('[nuxt-backend] backend.ai.defineQueue({ guest }): no rate limiter.')
  }
  const models = Object.entries(options.models ?? {}).map(([model, limit]) => {
    requireModelId(model, 'backend.ai.defineQueue({ models })')
    const resolved = { model, perMinute: limit.perMinute, min: limit.min ?? DEFAULT_MODEL_LIMIT.min, max: limit.max ?? DEFAULT_MODEL_LIMIT.max }
    if (!(resolved.min >= 1 && resolved.min <= resolved.perMinute && resolved.perMinute <= resolved.max)) {
      throw new Error(`[nuxt-backend] backend.ai.defineQueue: model \`${model}\` needs 1 ≤ min ≤ perMinute ≤ max.`)
    }
    return resolved
  })
  const modelDefaults = new Map(models.map(({ model, ...limit }) => [model, limit]))

  const reads = createAccessReads(backend.adapter.findOne as never)
  const { administrators, fn } = context
  const audit = trailOf(aiConfig, components)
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

  /** Tell of a balance a charge took down in a mutation, which runs no hook: in an action of its own. */
  const scheduleBalance = (ctx: { scheduler: Ctx['scheduler'] }, jobId: string, { balance, balanceBefore }: BalanceChange) =>
    ctx.scheduler.runAfter(0, BILL_JOB, { op: 'balance', jobId, change: { balance, balanceBefore } })

  /** A model's starting limit, when the queue lists it: as the component's calls take it. */
  const defaultsOf = (model: string | undefined) => {
    const defaults = model === undefined ? undefined : modelDefaults.get(model)
    return defaults ? { defaults } : {}
  }
  const lease = () => Date.now() + policy.stallAfter

  /** Refuse a job when a model the queue lists, or the AI domain's, has no route on this deployment. */
  const requireModelRoutes = (): void => {
    for (const model of [...modelDefaults.keys(), ...(aiConfig.model === undefined ? [] : [aiConfig.model])]) {
      const route = routeModel(model, undefined, routing)
      if (route.route === 'missing') throw modelRefusal(route)
    }
  }

  return { options, context, billing, rateLimiter, paused, refuseAi, aiConfig, routing, workflow, backend, queue, provenanceRows, policy, guest, models, modelDefaults, reads, administrators, fn, record, schedulePick, scheduleRefund, scheduleBalance, defaultsOf, lease, requireModelRoutes }
}

/** The queue's shared state, as {@link createQueueCore} builds it. */
export type QueueCore = ReturnType<typeof createQueueCore>

/** Joining the line: a job's price, its caller's checks, its budget and its hold. */
export function joinLine(core: QueueCore) {
  const { billing, rateLimiter, refuseAi, backend, queue, policy, guest, schedulePick, requireModelRoutes } = core

  // ── Joining the line ────────────────────────────────────────────────────

  /** The plans and packs on sale that grant any of `features` and the owner lacks, cheapest tier first. */
  const offersFor = async (ctx: Ctx, owner: string, features: readonly string[]): Promise<{ plans: string[], packs: string[] }> => {
    const offers = { plans: new Set<string>(), packs: new Set<string>() }
    for (const feature of features) {
      try {
        await billing.requireFeature(ctx as never, feature, { userId: owner })
      }
      catch (error) {
        const refusal = getBackendError(error)
        if (refusal?.code !== 'feature_required') throw error
        for (const plan of refusal.data.plans ?? []) offers.plans.add(plan)
        for (const pack of refusal.data.packs ?? []) offers.packs.add(pack)
      }
    }
    return { plans: [...offers.plans], packs: [...offers.packs] }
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
          const offers = await offersFor(ctx, owner, [tier.feature!])
          if (offers.plans.length + offers.packs.length > 0) throw backendError('feature_required', { feature: tier.feature!, ...offers }, `[nuxt-backend] This job costs ${cost} credits, over the ${units} a day this plan's queue allows.`)
        }
        throw backendError('invalid_input', { field: 'cost', reason: 'over_budget', need: cost, units }, `[nuxt-backend] This job costs ${cost} credits, over any budget of the queue (${units} here).`)
      }
      if (state.used + cost > units) {
        const fitting = better.filter(tier => tier.units === undefined || state.used + cost <= tier.units)
        const { plans } = await offersFor(ctx, owner, fitting.map(tier => tier.feature!))
        const retryAfter = windowStart + period - now
        throw backendError('rate_limited', { limit: 'jobBudget', retryAfter, plans }, `[nuxt-backend] The queue's budget for this window is spent: ${state.used} of ${units} credits.`)
      }
    }
    await ctx.runMutation(queue.countBudget, { owner, windowStart, cost, force: true })
    return { budgetWindow: windowStart, budgetCounted: cost }
  }

  /**
   * A kind's price for these args, asked of the kind itself (its args
   * checked by its validator). Every job passes here first, so this is where
   * arguments too large for the line to read are refused.
   */
  const quoteOf = async (ctx: Ctx, kindRef: FunctionReference<'mutation', 'internal'>, args: Record<string, unknown>) => {
    const name = getFunctionName(kindRef)
    const quoted = await ctx.runMutation(kindRef, { quote: args } as never) as { quote?: { meter: string | false, cost: number, guest?: boolean } } | null
    if (!quoted?.quote) throw new TypeError(`[nuxt-backend] jobs.enqueue: ${name} is no jobs.define export.`)
    const size = getConvexSize(args as Value)
    if (size > JOB_ARGS_MAX) {
      throw backendError('invalid_input', { field: 'args', reason: 'oversized', need: size, units: JOB_ARGS_MAX }, `[nuxt-backend] jobs.enqueue: ${name}'s arguments are ${size} bytes, over the ${JOB_ARGS_MAX} a job may carry. Keep a large input in a table or in file storage, and pass its id.`)
    }
    const { meter, cost, guest: forGuests = false } = quoted.quote
    if (meter !== false) requireCreditAmount(cost, `jobs.enqueue: ${name}'s \`cost\``)
    else if (!(Number.isFinite(cost) && cost >= 0)) throw new Error(`[nuxt-backend] jobs.enqueue: ${name}'s \`cost\` is a number of 0 or more.`)
    return { meter, cost, forGuests }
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
   * here, as before: no step would find credits there. In a call by an API
   * key, a hold past the key's monthly cap is refused.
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
    // 1. The caller: signed in, a member of the paying workspace, in person, or a program of it;
    // signed out, a visitor verifyHuman proved, for a kind open to guests.
    const caller = await callerOf(ctx)
    if (!caller) return await enqueueGuest(ctx, kindRef, args, cost, forGuests)
    const owner = (await billing.requireEntity(ctx as never, BILLING_ACCESS.spend)).id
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
      userId: personOf(caller),
      apiKey: caller.kind === 'key' ? caller.id : undefined,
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

  return { enqueue, countBudget, holdCredits }
}

/** Joining the line, as {@link joinLine} builds it. */
export type QueueLine = ReturnType<typeof joinLine>
