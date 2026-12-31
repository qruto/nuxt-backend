import type { WorkflowCtx } from '@convex-dev/workflow'
import { v } from 'convex/values'
import { getBackendError } from '../../core/errors.js'
import { logBackend } from '../../core/log.js'
import type { Reservation, SettleOutcome } from '../../billing/types/records.js'
import { BILLING_METERS } from '../../billing/context.js'
import { usageMetadata } from '../../billing/usage-metadata.js'
import { catalogPayload } from '../job-errors.js'
import type { ModerationInput } from '../moderation.js'
import { createBalance, type BalanceChange } from '../balance.js'
import { settledAmount } from '../metering.js'
import { callerKey } from '../../core/caller.js'
import { BILL_JOB, HOLD_MS, REFUND_ATTEMPTS, billBackoff, BILL_WAITS, billWait, CATALOG_MARK, type ActionCtx, type Ctx, type JobRow, payloadOf, failure, defined, errorText, released, holdData, reservationOf, type QueueCore } from './queue.js'

/** The queue's billing: each job's hold, charge, refund and safety check, as its workflow's steps and `billJob`. */
export function createBilling(core: QueueCore) {
  const { context, aiConfig, billing, queue, fn, scheduleRefund, scheduleBalance, lease } = core
  const balance = createBalance({ config: aiConfig, billing })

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

  /**
   * What a billing step of the workflow answers: nothing (it went
   * through), a refusal that fails the job (`blocked`), or a wait for
   * billing to sync before it is tried again.
   */
  type BillOutcome = { blocked: Record<string, unknown> } | { wait: number }

  /** A refusal no retry changes: the balance is short of the credits, or the API key that started the job is over its monthly cap. */
  const isShortfall = (error: unknown): boolean => ['insufficient_credits', 'quota_exceeded'].includes(getBackendError(error)?.code ?? '')

  /** A refusal that waits: billing has not synced the balance yet (`not_synced`). */
  const isUnsynced = (error: unknown): boolean => getBackendError(error)?.code === 'not_ready'

  /** Whether a hold's or a charge's refusal is waited out ({@link billingRefused}): billing not synced yet, with waits left. */
  const waitsForBilling = (error: unknown, attempt: number): boolean => isUnsynced(error) && attempt < BILL_WAITS

  /** What takes a job's hold again, under its own id: for the same balance, meter and API key. */
  const retaken = ({ entityId, meter, meterId, externalId, apiKey }: Reservation) => defined({ userId: entityId, meter, meterId, externalId, apiKey, hold: HOLD_MS })

  /** The usage event's metadata for a job's charge: the app's own, then the queue's, which win. */
  const chargeTags = (job: JobRow, metadata: Record<string, string> | undefined): Record<string, string> =>
    defined({ ...metadata, userId: job.userId, job: job.kind }) as Record<string, string>

  /**
   * Why a hold or a charge was refused, recorded on the job: a shortfall
   * fails the job at once; billing not synced yet (a balance never read)
   * waits and is tried again, up to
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

  /**
   * Tell of a balance a job's charge took across its low mark or zero, as of
   * any metered call: on the activity, by the member or the API key that
   * started the job, and to the app's hooks. The charge stands whatever happens here.
   */
  const tellBalance = async (ctx: ActionCtx, job: JobRow, change: BalanceChange): Promise<void> => {
    const { userId, apiKey, hold } = job
    const actor = userId ?? (apiKey === undefined ? undefined : callerKey({ kind: 'key', id: apiKey }))
    if (!hold || !actor) return
    try {
      await balance.tell(ctx as never, defined({ entityId: job.owner, userId, apiKey, meter: hold.meter, meterId: hold.meterId }), change, { userId: actor })
    }
    catch (error) {
      logBackend('error', 'ai.balance_hook_failed', `Job ${job._id} was charged, but its low-balance events could not be recorded.`, error)
    }
  }

  /** {@link tellBalance} from a mutation, which runs no hook: `billJob` does it. The charge stands here too. */
  const tellLater = async (ctx: Ctx, job: JobRow, change: BalanceChange): Promise<void> => {
    try {
      await scheduleBalance(ctx, job._id, change)
    }
    catch (error) {
      logBackend('error', 'ai.balance_hook_failed', `Job ${job._id} was charged, but its low-balance events could not be scheduled.`, error)
    }
  }

  /** `job.charge(0)`: nothing made, nothing billed. The hold goes back, and the job is charged nothing. */
  const chargeNothing = async (ctx: ActionCtx, job: JobRow, hold: Reservation): Promise<undefined> => {
    await billing.releaseSpend(ctx as never, released(hold))
    const { refund } = await ctx.runMutation(queue.mark, { jobId: job._id, charged: true as const, price: 0 })
    if (refund) await scheduleRefund(ctx, job._id)
    return undefined
  }

  /**
   * Charge a job's held credits, as its workflow's first step: only while
   * the job still runs and nobody canceled it. The hold is taken again under
   * the same id first, a no-op while it stands: after an attempt whose
   * ingest failed let it go, or a wait past its week let it lapse, the
   * credits are taken again, or the job fails short of them, so the
   * provider never bills what the cached balance still shows. Billing not
   * synced yet is waited out with the hold still taken, so the try after
   * the wait never finds its credits spent elsewhere. A job that ended
   * after an earlier try claimed its charge left the hold to it: it goes back.
   */
  const charge = async (ctx: ActionCtx, job: JobRow, amount?: number, metadata?: Record<string, string>, attempt = 0): Promise<BillOutcome | undefined> => {
    const hold = reservationOf(job)
    if (job.charged || !hold) return
    const claim = await ctx.runMutation(queue.claimCharge, { jobId: job._id })
    if (claim === 'charged') return
    if (claim === 'ended' && job.charging !== undefined) await billing.releaseSpend(ctx as never, released(hold))
    if (claim === 'ended') throw new Error(`[nuxt-backend] Job ${job._id} ended before its charge: nothing was billed.`)
    // Charged by output: what it made, never above what it held; the rest goes back with the settle.
    const price = amount === undefined ? undefined : settledAmount(job.cost, amount)
    if (price === 0) return await chargeNothing(ctx, job, hold)
    let held: Reservation | undefined
    let outcome: SettleOutcome | undefined
    try {
      // A hold that lapsed is taken again for what the job charges, not its whole cost.
      held = await billing.reserveCredits(ctx as never, { ...retaken(hold), value: price ?? job.cost })
      // The job's hold id is the event's idempotency key: a charge run again never bills twice.
      outcome = await balance.settle(ctx as never, held, defined({ finalAmount: price, metadata: chargeTags(job, metadata) }))
    }
    catch (error) {
      return await chargeRefused(ctx, job, held ?? hold, attempt, error)
    }
    // A job that ended while its charge was on its way gets it back at once.
    const { refund: owed } = await ctx.runMutation(queue.mark, defined({ jobId: job._id, charged: true as const, price }))
    if (owed) await scheduleRefund(ctx, job._id)
    else if (outcome?.settled) await tellBalance(ctx, job, outcome)
  }

  /**
   * Charge a canceled job's hold `price`, in the transaction that settles
   * it, and answer what was charged. A hold that lapsed is taken again; one
   * whose credits are gone by then goes back whole, and nothing is charged:
   * the cancel stands either way.
   */
  const chargeMade = async (ctx: Ctx, job: JobRow, hold: Reservation, price: number): Promise<number> => {
    try {
      if (price > 0) {
        const held = await billing.reserveCredits(ctx as never, { ...retaken(hold), value: price, allowRefresh: false })
        const outcome = await balance.settle(ctx as never, held, { finalAmount: price, metadata: chargeTags(job, undefined) })
        if (outcome?.settled && balance.crosses(outcome)) await tellLater(ctx, job, outcome)
        return price
      }
    }
    catch (error) {
      logBackend('error', 'ai.job_cancel_uncharged', `Job ${job._id} was canceled after it made something worth ${price} credits, which could not be charged: nothing was.`, error)
    }
    await billing.releaseSpend(ctx as never, released(hold))
    return 0
  }

  /**
   * A refused charge: waited out with its hold still taken, for billing not
   * synced yet, so no other spend takes its credits meanwhile; else its
   * hold let go and the refusal recorded, the job failed
   * ({@link billingRefused}).
   */
  const chargeRefused = async (ctx: ActionCtx, job: JobRow, hold: Reservation, attempt: number, error: unknown): Promise<BillOutcome | undefined> => {
    const kept = waitsForBilling(error, attempt) && await ctx.runMutation(queue.chargeWaits, { jobId: job._id })
    if (!kept) await billing.releaseSpend(ctx as never, released(hold))
    return await billingRefused(ctx, job, error, attempt)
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
    let held: Reservation
    try {
      held = await billing.reserveCredits(ctx as never, { ...retaken(hold), value: job.cost })
    }
    catch (error) {
      return await billingRefused(ctx, job, error, attempt)
    }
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

  const billJob = fn.action('jobs.billJob', {
    policy: { access: 'internal' },
    args: {
      op: v.union(v.literal('charge'), v.literal('hold'), v.literal('refund'), v.literal('moderate'), v.literal('balance')),
      jobId: v.string(),
      attempt: v.optional(v.number()),
      /** What `job.charge` charges, for a kind charged by output. */
      amount: v.optional(v.number()),
      /** What a canceled job's charge did to the balance. */
      change: v.optional(v.object({ balance: v.number(), balanceBefore: v.number() })),
      /** The app's own metadata for the usage event (`job.charge(n, { metadata })`). */
      metadata: v.optional(v.record(v.string(), v.string())),
      input: v.optional(v.object({ text: v.optional(v.string()), images: v.optional(v.array(v.string())), subject: v.optional(v.string()), stage: v.optional(v.string()) })),
    },
    returns: v.union(v.null(), v.object({ blocked: v.any() }), v.object({ wait: v.number() })),
    handler: async (ctx, { op, jobId, attempt, amount, change, metadata, input }): Promise<null | BillOutcome> => {
      if (op === 'moderate') return await moderateJob(ctx, jobId, input)
      const job = await ctx.runQuery(queue.get, { jobId }) as JobRow | null
      if (!job) return null
      if (op === 'charge') return await charge(ctx, job, amount, metadata, attempt) ?? null
      if (op === 'hold') return await takeHold(ctx, job, attempt) ?? null
      if (op === 'refund') await refund(ctx, job, attempt)
      if (op === 'balance' && change) await tellBalance(ctx, job, change)
      return null
    },
  })

  return { billStep, chargeMade, requireRefundableMeter, billJob }
}

/** The keys the queue adds to every charge's metadata: `userId`, `job` and the meter's amount. */
const QUEUE_METADATA_KEYS = 3

/**
 * `job.charge`'s metadata, checked against what a usage event takes: an
 * object of string values, within the billing provider's limits. Past them
 * the provider would refuse the charge on every try, so it throws here,
 * where the job's code called it.
 */
export function checkedMetadata(metadata: Record<string, string>): Record<string, string> {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata) || Object.values(metadata).some(value => typeof value !== 'string')) {
    throw new TypeError('[nuxt-backend] job.charge: `metadata` is an object of string values, such as `{ stripId }`.')
  }
  return usageMetadata(metadata, 'job.charge', { keys: QUEUE_METADATA_KEYS, names: 'the queue adds `userId`, `job` and the meter\'s amount' })
}

/** The billing part, as {@link createBilling} builds it. */
export type QueueBilling = ReturnType<typeof createBilling>
