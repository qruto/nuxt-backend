import type { WorkflowCtx } from '@convex-dev/workflow'
import { createFunctionHandle, type FunctionReference, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import { bucketOf, madeCost, retryDelay, STEP_ATTEMPTS } from '../jobs-policy.js'
import { logBackend } from '../../core/log.js'
import { BILLING_TO } from '../../billing/context.js'
import { requireCreditAmount } from '../../billing/credits.js'
import type { AiModel, MeteredModel } from '../config.js'
import { usageOf } from '../costs.js'
import { classifyStepError, EMPTY_ATTEMPTS, failurePayload, isPassing, modelOutcomeOf } from '../job-errors.js'
import { meteredImageModel } from '../images.js'
import { meteredSpeechModel, meteredTranscriptionModel, meteredVideoModel } from '../media.js'
import { meteredModel, type ModelCall, modelIdOf, requireModelId, routeModel } from '../models.js'
import { imageStore, mediaStore } from '../provenance/index.js'
import { RUN_QUEUE, CLAIM_ATTEMPTS, claimBackoff, DEFAULT_STEP_TIMEOUT, MAX_WAITS, CATALOG_MARK, type JobProgress, type JobContext, type StepJob, type JobQueue, type Ctx, type ActionCtx, type StepOutcome, type JobRow, markedError, payloadOfMessage, failure, defined, errorText, chargedOf, released, reservationOf, type QueueCore, vJobEnd } from './queue.js'
import { checkedMetadata, type QueueBilling } from './billing.js'

/** What a run of the queue may read ahead of its pick, in bytes. */
const PICK_READS = 4 * 1024 * 1024

/** Running jobs: kinds and steps as durable workflows, and `runQueue` (the pick, the stall sweep, progress, each workflow's end and the claim at sign-up). */
export function createRun(core: QueueCore, { billStep, chargeMade, requireRefundableMeter }: Pick<QueueBilling, 'billStep' | 'chargeMade' | 'requireRefundableMeter'>) {
  const { spendLimit } = core.context
  const { options, billing, rateLimiter, paused, aiConfig, routing, workflow, backend, queue, provenanceRows, policy, fn, schedulePick, scheduleRefund, defaultsOf, lease } = core

  // ── Kinds and steps ─────────────────────────────────────────────────────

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
    return fn.mutation('jobs.define', {
      policy: { access: 'internal' },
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

  /** An attempt of a step is over: what it used and whether it made something. The last one of a canceled job settles what the job pays. */
  const endAttempt = async (ctx: ActionCtx, jobId: string, attempt: { made: boolean, usage: ReturnType<typeof usageOf>, lastError?: string }): Promise<void> => {
    const job = await ctx.runMutation(queue.touch, defined({ jobId, until: lease(), ...attempt, ...await spendLimit() }))
    if (job?.settle) await ctx.runMutation(RUN_QUEUE, { op: 'settle', jobId })
  }

  /** What a failed attempt hands `job.run`: wait and try again, or fail the job with a catalog error it recorded. */
  const failedAttempt = async (ctx: ActionCtx, attempt: { jobId: string, attempt: number, modelId?: string }, error: unknown, calls: ModelCall[]): Promise<StepOutcome> => {
    const { jobId, modelId } = attempt
    const failed = classifyStepError(error, calls)
    const text = errorText(error)
    logBackend('warn', 'ai.job_step_failed', `Job ${jobId}, attempt ${attempt.attempt}: a step failed (${failed.kind}).`, error)
    await endAttempt(ctx, jobId, { made: false, lastError: text, usage: usageOf(calls) })
    const outcome = modelOutcomeOf(failed)
    if (modelId && outcome) await ctx.runMutation(queue.recordModel, { model: modelId, outcome, ...defaultsOf(modelId) })
    // An empty answer is tried once more at most: each try bills the prompt again.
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
    return fn.action('jobs.step', {
      policy: { access: 'internal' },
      args: { ...definition.args, queuedJob: v.optional(v.object({ id: v.string(), attempt: v.number() })) },
      returns: v.any(),
      handler: async (ctx, { queuedJob, ...args }): Promise<StepOutcome> => {
        if (!queuedJob) throw new Error('[nuxt-backend] A jobs.step runs through job.run in a job\'s handler.')
        const { id: jobId, attempt } = queuedJob
        // A turn from the model's bucket first: none free, and the step waits without counting an attempt.
        const waiting = await takeTurn(ctx, jobId, modelId)
        if (waiting) return waiting
        const whose = await ctx.runMutation(queue.touch, { jobId, until: lease(), attempt: true })
        // A step the cancel did not catch before it started: its job is over, so it pays for no model call.
        if (!whose || whose.ended) return { fail: failure('job_failed') }
        const job: StepJob = defined({ id: jobId, attempt, owner: whose.owner, userId: whose.userId })
        const calls: ModelCall[] = []
        // The step's deadline: every model call gets it, and a timeout is tried again like a provider's.
        const deadline = new AbortController()
        const timer = setTimeout(() => deadline.abort(Object.assign(new Error(`The step timed out after ${timeout / 1000}s.`), { name: 'TimeoutError' })), timeout)
        const pick = (model?: AiModel): MeteredModel => {
          const chosen = model ?? definition.model ?? aiConfig.model
          if (chosen === undefined) throw new Error('[nuxt-backend] ctx.model(): no model to call — set `model` on the step or under the `ai` key of defineBackend, or pass one.')
          requireModelId(chosen, 'ctx.model()')
          return meteredModel(routeModel(chosen, undefined, routing), calls, routing.region, deadline.signal)
        }
        /** A model that makes something other than text: the one named, else the step's own id. */
        const maker = <Model, Metered>(name: 'image' | 'video' | 'speech' | 'transcription', metered: (model: Model | string, calls: ModelCall[], options: { routing: typeof routing, signal: AbortSignal }) => Metered) => (model?: Model | string): Metered => {
          const chosen = model ?? (typeof definition.model === 'string' ? definition.model : undefined)
          if (chosen === undefined) throw new Error(`[nuxt-backend] ctx.${name}(): no ${name} model to call — set \`model\` on the step to one's id, or pass one.`)
          if (typeof chosen === 'string') requireModelId(chosen, `ctx.${name}()`)
          return metered(chosen, calls, { routing, signal: deadline.signal })
        }
        const makers = {
          image: maker('image', meteredImageModel),
          video: maker('video', meteredVideoModel),
          speech: maker('speech', meteredSpeechModel),
          transcription: maker('transcription', meteredTranscriptionModel),
        }
        const callSettings = { maxRetries: 0 as const, abortSignal: deadline.signal }
        let value: unknown
        try {
          const scope = { jobId, calls, model: modelId }
          const stores = { storeImage: imageStore(ctx, aiConfig.provenance, provenanceRows, scope), storeMedia: mediaStore(ctx, aiConfig.provenance, provenanceRows, scope) }
          value = await definition.handler(Object.assign(ctx, { model: pick, ...makers, signal: deadline.signal, callSettings, job, ...stores }) as never, args as never)
        }
        catch (error) {
          return await failedAttempt(ctx, { jobId, attempt, modelId }, error, calls)
        }
        finally {
          clearTimeout(timer)
        }
        const usage = usageOf(calls)
        // A step that calls its provider itself says so by naming its `model`.
        const made = calls.length > 0 ? calls.some(call => call.state !== 'failed') : modelId !== undefined
        await endAttempt(ctx, jobId, { made, usage })
        for (const model of usage?.models ?? []) await ctx.runMutation(queue.recordModel, { model, outcome: 'ok', ...defaultsOf(model) })
        return { ok: true, value }
      },
    }) as never
  }

  // ── The queue's own functions ───────────────────────────────────────────

  /**
   * The app's `'job:ended'` hook, scheduled in the transaction that ended the job, as a run of `runQueue`: a mutation, so it runs exactly once. Nothing without the hook.
   * Scheduling never fails the end: a refusal is logged, and the hold's
   * release and the refund stand.
   */
  const announceEnd = async (ctx: Ctx, job: JobRow): Promise<void> => {
    if (!options.onJobEnd || (job.status !== 'done' && job.status !== 'failed' && job.status !== 'canceled')) return
    try {
      await ctx.scheduler.runAfter(0, RUN_QUEUE, { op: 'ended', end: defined({ jobId: job._id, kind: job.kind, status: job.status, error: job.status === 'failed' ? job.error : undefined, args: job.args, retries: job.retries, endedAt: job.endedAt ?? Date.now(), charged: chargedOf(job), free: job.free === true }) })
    }
    catch (error) {
      logBackend('error', 'ai.job_end_unannounced', `Job ${job._id} ended ${job.status}, but the job:ended hook could not be scheduled.`, error)
    }
  }

  /** Whether a job was canceled with its credits kept once a step of it had begun, before anything was charged: only a kind charged by output is. */
  const paysForMade = (job: JobRow): boolean => job.status === 'canceled' && job.cancel?.refund === false && job.made !== undefined

  /**
   * Charge a canceled job for what it made, and tell the app it ended. While
   * a step is still under way the hold stays: the step settles it as it
   * ends, or this does by itself once its lease is over.
   */
  const settleCanceled = async (ctx: Ctx, job: JobRow): Promise<void> => {
    const hold = reservationOf(job)
    if (!hold || job.charged || !paysForMade(job)) return
    const left = (job.endedAt ?? 0) + policy.stallAfter - Date.now()
    if (job.made!.running > 0 && left > 0) {
      await ctx.scheduler.runAfter(left, RUN_QUEUE, { op: 'settle', jobId: job._id })
      return
    }
    const price = await chargeMade(ctx, job, hold, madeCost(job))
    await ctx.runMutation(queue.mark, { jobId: job._id, charged: true as const, price })
    await announceEnd(ctx, { ...job, charged: true, price })
  }

  /** After a job ended: its hold let go, its credits refunded, as its end asks, and the app told. */
  const afterEnd = async (ctx: Ctx, job: JobRow): Promise<void> => {
    const hold = reservationOf(job)
    // A charge on its way settles the hold, or lets it go, itself.
    if (hold && !job.charged && job.charging === undefined) {
      if (paysForMade(job)) return await settleCanceled(ctx, job)
      await billing.releaseSpend(ctx as never, released(hold))
    }
    if (job.refundOwed === 'pending') await scheduleRefund(ctx, job._id)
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

  /**
   * Start a picked job's workflow. One that cannot start (a deploy removed
   * or renamed its kind while it waited) fails and is refunded on its own:
   * thrown out of the pick, it would take every other start back with it,
   * at each pick after this one too.
   */
  const startPicked = async (ctx: Ctx, { jobId, kind, args }: { jobId: string, kind: string, args: unknown }): Promise<boolean> => {
    let workflowId: string
    try {
      workflowId = await workflow.start(ctx, makeFunctionReference<'mutation'>(kind) as never, { jobId, args } as never, {
        onComplete: RUN_QUEUE as never,
        context: { jobId },
      })
    }
    catch (error) {
      await ctx.runMutation(queue.recordError, { jobId, error: failure('job_failed'), lastError: errorText(error) })
      const ended = await ctx.runMutation(queue.finish, { jobId, outcome: 'failed' }) as JobRow | null
      if (ended) await afterEnd(ctx, ended)
      logBackend('error', 'ai.job_unstarted', `Job ${jobId} could not start its workflow \`${kind}\`: failed and refunded.`, error)
      return false
    }
    // Not the job's own failure: thrown, it takes the start back too, so no workflow runs for a job that was refunded.
    await ctx.runMutation(queue.attachWorkflow, { jobId, workflowId })
    return true
  }

  /** Whether this transaction has read so much that a pick after it needs one of its own: a stalled job's end reads its row several times, and a large one is up to 1 MiB. */
  const readMuch = async (ctx: Ctx): Promise<boolean> => (await ctx.meta.getTransactionMetrics()).bytesRead.used > PICK_READS

  /** Try the refunds again whose last try never answered, fail the running jobs whose lease ran out, then fill the free slots. */
  const runPick = async (ctx: Ctx): Promise<void> => {
    for (const jobId of await ctx.runMutation(queue.retakeRefunds, {})) await scheduleRefund(ctx, jobId)
    for (const stalled of await ctx.runQuery(queue.stalled, { now: Date.now() })) {
      await failStalled(ctx, stalled)
      if (await readMuch(ctx)) {
        await schedulePick(ctx)
        return
      }
    }
    const pausedAi = await paused(ctx, 'ai')
    // The component's sweep wakes the queue by this handle (crons.ts): no timer of the app's own while jobs run.
    const wake = await createFunctionHandle(RUN_QUEUE)
    const { started, more } = await ctx.runMutation(queue.pick, { policy, pausedAi, wake })
    let unstarted = 0
    for (const job of started) if (!await startPicked(ctx, job)) unstarted++
    // The slots they left are for the next in line, and a slot still free for whoever this pick did not reach.
    if (unstarted > 0 || more) await schedulePick(ctx)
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
   * `defineBackend({ ai: { guest: { claim } } })`. Without a workspace yet, it looks again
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
      logBackend('error', 'ai.guest_claim_failed', `defineBackend({ ai: { guest: { claim } } }) threw for account ${userId}: its rows that name the jobs stay where they were.`, error)
    }
  }

  const runQueue = fn.mutation('jobs.runQueue', {
    policy: { access: 'internal' },
    args: {
      op: v.optional(v.union(v.literal('pick'), v.literal('progress'), v.literal('claim'), v.literal('ended'), v.literal('settle'))),
      jobId: v.optional(v.string()),
      // A claim at sign-up: the account, and how many times it looked for its workspace.
      userId: v.optional(v.string()),
      attempt: v.optional(v.number()),
      // How a job ended, for the app's hook.
      end: v.optional(v.object(vJobEnd)),
      progress: v.optional(v.object({ done: v.number(), total: v.number(), label: v.optional(v.string()) })),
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
      if (args.op === 'ended') {
        if (args.end) await options.onJobEnd?.(ctx, args.end)
        return null
      }
      if (args.op === 'settle') {
        const job = await ctx.runQuery(queue.get, { jobId: args.jobId! }) as JobRow | null
        if (job) await settleCanceled(ctx, job)
        return null
      }
      if (args.op === 'claim') {
        if (args.userId) await claimGuests(ctx, args.userId, args.attempt ?? 0)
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

  return { define, step, runQueue, afterEnd, cancelRunning }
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

/** The running part, as {@link createRun} builds it. */
export type QueueRun = ReturnType<typeof createRun>
