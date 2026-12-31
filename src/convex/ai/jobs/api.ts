import { type Auth, paginationOptsValidator } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { callerIdOf, identityOf } from '../../core/caller.js'
import { backendError } from '../../core/errors.js'
import { chargeInFlight, MAX_CONCURRENCY, type QueuePolicy, refundInFlight } from '../jobs-policy.js'
import { logBackend } from '../../core/log.js'
import { callerId } from '../../core/packaged.js'
import { hasAnyRole, isAdministratorNow, requireAdministratorInPerson } from '../../core/policy.js'
import { vAdminJobPage, vJobView, vQueueOverview } from '../validators.js'
import { APP_OWNER, released, reservationOf, type JobQueueComponents, type Job, type AdminJob, type QueueChange, type JobQueue, type Ctx, type ReadCtx, type JobRow, defined, chargedOf, createQueueCore, joinLine, type QueueCore, type QueueLine, type QueueOptions } from './queue.js'
import { createBilling } from './billing.js'
import { createRun, type QueueRun } from './run.js'

export type { JobQueueComponents, JobEnd, JobQueueOptions, JobProgress, JobChargeOptions, JobContext, StepResult, JobDefinition, JobStepContext, JobStepDefinition, Job, CancelOptions, AdminJob, QueueChange, EnqueueOptions, JobQueue } from './queue.js'
export { vJobEnd } from './queue.js'

/**
 * Declare the app's generation queue, once, in `backend/jobs.ts`: kinds of
 * jobs (`jobs.define`) run their steps (`jobs.step`) in a fair line with
 * tiers from plan features, each model under a limit that adapts to `429`s,
 * credits held while a job waits, charged when it starts and refunded when
 * it fails, and each job's cost reported to the billing provider.
 *
 * @example
 * ```ts [backend/jobs.ts]
 * import { MINUTE } from 'nuxt-backend/server'
 * import { backend } from './backend'
 *
 * export const jobs = backend.ai.defineQueue({
 *   concurrency: 3,
 *   tiers: { priority: { feature: 'priority_queue', headStart: 10 * MINUTE }, standard: {} },
 * })
 *
 * export const { getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob, runQueue, billJob } = jobs
 * ```
 */
export function defineJobQueue(components: JobQueueComponents, options: QueueOptions): JobQueue {
  const core = createQueueCore(components, options)
  const { enqueue, countBudget, holdCredits } = joinLine(core)
  const { billStep, chargeMade, requireRefundableMeter, billJob } = createBilling(core)
  const { define, step, runQueue, afterEnd, cancelRunning } = createRun(core, { billStep, chargeMade, requireRefundableMeter })
  const { getJob, get, cancelJob, cancel, getQueue, listJobs, setQueue, retryJob, discardJob } = createApi(core, { countBudget, holdCredits, afterEnd, cancelRunning })

  return {
    define,
    step,
    enqueue,
    get,
    cancel,
    getJob, cancelJob, getQueue, listJobs, setQueue, retryJob, discardJob, runQueue, billJob,
  } as unknown as JobQueue
}

/** The functions behind `useJob()` and the admin console's Queue tab, and the queue's own reads and cancel for the app's code. */
function createApi(core: QueueCore, { countBudget, holdCredits, afterEnd, cancelRunning }: Pick<QueueLine, 'countBudget' | 'holdCredits'> & Pick<QueueRun, 'afterEnd' | 'cancelRunning'>) {
  const { billing, paused, aiConfig, queue, provenanceRows, policy, guest, models, reads, administrators, fn, record, schedulePick, scheduleRefund, defaultsOf } = core

  /** The caller's own entity, or `null` for a caller with none. */
  const callerEntity = async (ctx: ReadCtx & { auth: Auth }): Promise<string | null> => {
    try {
      return (await billing.requireEntity(ctx as never, { access: 'member' })).id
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
    if (hasAnyRole(role ?? '', ['owner', 'admin'])) return true
    return await isAdmin(ctx, 'cancelJob')
  }

  /** Whether the caller may read this job: who started it, a member of the workspace that pays, an administrator. */
  const mayRead = async (ctx: ReadCtx & { auth: Auth }, job: JobRow, userId: string): Promise<boolean> =>
    job.userId === userId || (await callerEntity(ctx)) === job.owner || await isAdmin(ctx, 'getJob')

  /** A job as its readers see it: its standing while it waits, its provenance once done. */
  const viewOf = async (ctx: ReadCtx, job: JobRow, canCancel: boolean): Promise<Job> => {
    const standing = job.status === 'queued'
      ? await ctx.runQuery(queue.standing, { jobId: job._id, policy, pausedAi: await paused(ctx, 'ai'), now: Date.now() })
      : null
    const view = jobViewOf(job, standing, canCancel)
    if (job.status !== 'done' || !aiConfig.provenance) return view
    const inputs = await ctx.runQuery(provenanceRows.jobProvenanceInputs, { jobId: job._id })
    return { ...view, provenance: { models: job.usage?.models ?? [], finishedAt: job.endedAt ?? job.joinedAt, inputs } }
  }

  // A job for who started it, the workspace that pays and an administrator; `null` for anyone else.
  const getJob = fn.query('jobs.getJob', {
    policy: { access: 'user' },
    args: { jobId: v.string() },
    returns: v.union(vJobView, v.null()),
    handler: async (ctx, { jobId }): Promise<Job | null> => {
      const identity = await identityOf(ctx)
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
    return defined({ ...view, owner: job.owner, userId: job.userId, apiKey: job.apiKey, args: job.args })
  }

  /**
   * Cancel a live job, once the caller was checked: a waiting one ends at
   * once, as any end does (its hold back, the `'job:ended'` hook told); a running one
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

  // Stopping a job is a way out: it spends no `write`, so a drained bucket never keeps a spend running.
  const cancelJob = fn.mutation('jobs.cancelJob', {
    // Cancelling forfeits what a running job was charged, or charges what it made: the person's own act, never a visit's.
    policy: { access: 'user', sensitive: true },
    limit: false,
    args: { jobId: v.string(), refund: v.optional(v.boolean()) },
    returns: v.null(),
    handler: async (ctx, { jobId, refund }) => {
      const caller = await callerId(ctx)
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      if (!job || !await mayCancel(ctx, job, caller)) throw backendError('forbidden', { reason: 'not_allowed' }, '[nuxt-backend] cancelJob: this job is not yours to cancel.')
      if (refund) await requireAdministrator(ctx, 'cancelJob({ refund })')
      await cancelLive(ctx, job, caller, refund === true)
      return null
    },
  })

  const cancel: JobQueue['cancel'] = async (ctx, jobId, cancelOptions = {}) => {
    const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
    if (!job) return null
    // The app's own mutation decided who may: the caller, when a person or an API key calls, is who canceled it.
    return await cancelLive(ctx, job, await callerIdOf(ctx) ?? APP_OWNER, cancelOptions.refund === true)
  }

  // The Queue tab: for administrators in person, refused (`forbidden`) to anyone else.
  const getQueue = fn.query('jobs.getQueue', {
    policy: { access: 'admin' },
    args: {},
    returns: vQueueOverview,
    handler: async (ctx) => {
      const { guests, ...overview } = await ctx.runQuery(queue.overview, { policy, models }) as Omit<Infer<typeof vQueueOverview>, 'pausedAi' | 'guests'> & { guests: { running: number, waiting: number } }
      // The guest jobs' count, once the queue takes guests (`backend.ai.defineQueue({ guest })`).
      return { ...overview, guests: guest ? guests : null, pausedAi: await paused(ctx, 'ai') }
    },
  })

  const listJobs = fn.query('jobs.listJobs', {
    policy: { access: 'admin' },
    args: { paginationOpts: paginationOptsValidator, deadLetters: v.optional(v.boolean()) },
    returns: vAdminJobPage,
    handler: async (ctx, { paginationOpts, deadLetters }) => {
      const page = await ctx.runQuery(queue.list, defined({ paginationOpts, deadLetters: deadLetters || undefined })) as { page: JobRow[], isDone: boolean, continueCursor: string }
      return { ...page, page: page.page.map(adminViewOf) }
    },
  })

  const vNullable = v.optional(v.union(v.number(), v.null()))
  const setQueue = fn.mutation('jobs.setQueue', {
    policy: { access: 'admin', recentSignIn: true },
    args: {
      paused: v.optional(v.boolean()),
      concurrency: vNullable,
      tier: v.optional(v.object({ name: v.string(), perOwner: vNullable, dedicated: vNullable, budget: v.optional(v.union(v.object({ units: v.number() }), v.null())) })),
      model: v.optional(v.object({ id: v.string(), perMinute: v.optional(v.number()), min: v.optional(v.number()), max: v.optional(v.number()) })),
    },
    returns: v.null(),
    handler: async (ctx, change) => {
      const actor = await callerId(ctx)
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

  const retryJob = fn.mutation('jobs.retryJob', {
    policy: { access: 'admin', recentSignIn: true },
    args: { jobId: v.string() },
    returns: v.null(),
    handler: async (ctx, { jobId }) => {
      const actor = await callerId(ctx)
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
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
      // A charge that died on its way kept the last run's hold: it goes back before the new one is taken.
      const left = job.charged || job.charging === undefined ? undefined : reservationOf(job)
      if (left) await billing.releaseSpend(ctx as never, released(left))
      const hold = carry ? undefined : await holdCredits(ctx, job.owner, job.meter ?? false, job.cost)
      await ctx.runMutation(queue.requeue, defined({ jobId, hold, carry: carry || undefined, ...budget, policy }))
      await billing.recordEvent(ctx as never, job.owner, { type: 'job.retried', actor, data: { kind: job.kind } } as never)
      await schedulePick(ctx)
      return null
    },
  })

  const discardJob = fn.mutation('jobs.discardJob', {
    policy: { access: 'admin', recentSignIn: true },
    args: { jobId: v.string() },
    returns: v.null(),
    handler: async (ctx, { jobId }) => {
      await ctx.runMutation(queue.discard, { jobId })
      return null
    },
  })

  return { getJob, get, cancelJob, cancel, getQueue, listJobs, setQueue, retryJob, discardJob }
}

/** A job as `getJob` reads it: its standing while it waits, its result once done, its refusal once failed. */
function jobViewOf(job: JobRow, standing: { waitingOn: string, position: number | null, estimatedWait?: number } | null, canCancel: boolean): Job {
  return defined({
    id: job._id,
    kind: job.kind,
    status: job.status,
    waitingOn: standing?.waitingOn as Job['waitingOn'],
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
  })
}

/** A job as the admin console lists it. */
function adminViewOf(job: JobRow): AdminJob {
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
    joinedAt: job.joinedAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    error: job.error,
    lastError: job.lastError,
    deadLetter: job.deadLetter === true,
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
