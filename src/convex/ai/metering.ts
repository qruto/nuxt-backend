import type { Auth, GenericActionCtx, GenericDataModel } from 'convex/server'
import type { GenericId } from 'convex/values'
import { validate } from 'convex-helpers/validators'
import type { SpendReservation } from '../billing/index.js'
import { BILLING_ACCESS } from '../billing/context.js'
import { requireCreditAmount } from '../billing/credits.js'
import type { Ai, AiModel, CreditsBalanceEvent, MeteredModel, MeteredUsage, RunCtx } from './config.js'
import type { AiContext } from './context.js'
import { failedRun, meteredModel, modelIdOf, modelRefusal, requireModelId, routeModel, type ModelCall } from './models.js'
import type { ModerationInput, ModerationSubject } from './moderation.js'
import { imageStore, type ProvenanceRefs } from './provenance/index.js'
import { estimateCost, finalizeCost, isReportedCost, requireReportedCost } from './pricing.js'
import { backendError } from '../core/errors.js'
import { logBackend } from '../core/log.js'

/** An action context that can also schedule (both metered shapes run in actions). */
type ActionRunCtx = RunCtx & GenericActionCtx<GenericDataModel>

/**
 * Refuse a metered call whose cost is not a finite number above zero, before
 * anything is spent on it: a negative cost would hand tokens back to the
 * budget window and credit the balance, a `NaN` would pass every comparison.
 * An unmetered call's cost moves nothing, so it is left alone.
 */
function requireMeteredCost({ meter, cost }: { meter: string | false, cost: number }): void {
  if (meter !== false) requireCreditAmount(cost, 'a metered call\'s `cost`')
}

/**
 * The amount a finished call settles at: its finalized cost, held to the
 * reservation. Above the estimate it is clamped down — settling beyond the
 * reservation would be a second, unguarded debit. A cost that is no amount
 * at all (`NaN`, an infinity, a negative from a buggy `finalize`) is refused
 * the same way: the work is done and its result belongs to the caller, so the
 * reservation is charged and the bug logged, never passed on to the balance.
 */
export function settledAmount(reserved: number, finalAmount: number | undefined): number {
  if (finalAmount === undefined) return reserved
  if (!Number.isFinite(finalAmount) || finalAmount < 0) {
    logBackend('error', 'ai.cost_over_reservation', `Finalized cost ${finalAmount} is not an amount of zero or more — charging the ${reserved} credits reserved. Fix the cost's finalize.`)
    return reserved
  }
  if (finalAmount > reserved) {
    logBackend('warn', 'ai.cost_over_reservation', `Finalized cost ${finalAmount} exceeds the ${reserved} credits reserved — charging the reservation. Raise the estimate.`)
    return reserved
  }
  return finalAmount
}

/**
 * The refusal of a closed limit: `rate_limited` with its name and the wait.
 * A structural limiter may answer a wait that is no number; the refusal then
 * goes out without one rather than failing the catalog's check.
 */
function limitRefusal(limit: string, retryAfter: number | undefined, detail: string, waitPhrase: string) {
  const wait = Number.isFinite(retryAfter) ? retryAfter : undefined
  const suffix = wait ? ` ${waitPhrase} ${Math.ceil(wait / 1000)}s.` : ''
  return backendError('rate_limited', { limit, retryAfter: wait }, `${detail}${suffix}`)
}

/**
 * Metered calls over the billing spend reservation: reserve before running,
 * settle what was spent (or release on failure) after, and fire the balance
 * hooks once a settle lands.
 */
export function createMetering({ config, billing, rateLimiter, cache, refuseAi, streamTimeout, requests, moderation, recordCost, routing, fn }: AiContext) {
  /**
   * Check a metered definition where it is made, so a bad model id or rate
   * fails the push rather than a call.
   */
  const checkDefinition = (definition: { model?: AiModel, cost?: unknown }, where: string): void => {
    requireModelId(definition.model, where)
    requireReportedCost(definition.cost, where)
  }

  /**
   * The model a call must be able to reach before anything is counted: the
   * one it names, or the AI domain's when its cost is the model's to report. Any
   * other model is checked when the handler calls it, and the reservation
   * released when it cannot be reached.
   */
  const requiredModel = (definition: { model?: AiModel, cost?: unknown }): AiModel | undefined =>
    definition.model ?? (isReportedCost(definition.cost) ? config.model : undefined)

  // One name and one window for the spend and the give-back: an inline config
  // the two disagreed on would credit a window the spend never counted in.
  const budget = config.budget
  const budgetLimit = budget?.limit ?? 'aiBudget'
  const budgetWindow = budget && { kind: 'fixed window', rate: budget.units, period: budget.period } as const

  /**
   * Give the budget back what a spend `prepare` counted did not use. Never
   * throws: this runs once the provider may have the event, and a budget left
   * spent costs the entity a little of its window and nothing else, the safe
   * direction to be wrong in.
   */
  const giveBackBudget = async (ctx: RunCtx, entityId: string, amount: number): Promise<void> => {
    if (!budgetWindow || !rateLimiter?.credit || !(amount > 0)) return
    try {
      await rateLimiter.credit(ctx, budgetLimit as never, { key: entityId, count: amount, config: budgetWindow })
    }
    catch (error) {
      logBackend('warn', 'ai.budget_credit_failed', `Could not give ${amount} credits back to the '${budgetLimit}' budget: they stay counted until the window resets.`, error)
    }
  }

  /**
   * Release a reservation `prepare` made, and its budget with it. Jobs hold
   * credits of their own and never count in this budget, so they call
   * `billing.releaseSpend` directly.
   */
  const releaseMetered = async (ctx: RunCtx, reservation: SpendReservation): Promise<void> => {
    await billing.releaseSpend(ctx as never, reservation)
    await giveBackBudget(ctx, reservation.entityId, reservation.value)
  }

  /**
   * The reservation of a spend the budget already counted. A refusal here
   * means nothing will run, so the budget gets the cost back: in an action the
   * count is committed by now, and in a mutation the throw undoes both.
   */
  const reserveSpend = async (
    ctx: RunCtx,
    entityId: string,
    options: { meter: string | false, cost: number, allowOverage?: boolean, allowRefresh?: false },
  ): Promise<SpendReservation> => {
    if (options.meter === false) {
      return { entityId, externalId: crypto.randomUUID(), reserved: false, value: options.cost } satisfies SpendReservation
    }
    try {
      return await billing.reserveCredits(ctx, {
        // Checked by the caller: the reservation is the entity's, not resolved again.
        userId: entityId,
        meter: options.meter,
        value: options.cost,
        // Pay-as-you-go: a meter with no credit benefit behind it has nothing
        // prepaid to draw down, so the balance is allowed below zero and the
        // provider invoices the overage.
        allowOverage: options.allowOverage,
        ...(options.allowRefresh === false ? { allowRefresh: false } : {}),
      })
    }
    catch (error) {
      await giveBackBudget(ctx, entityId, options.cost)
      throw error
    }
  }

  /**
   * `ctx.model` for one run: the run's model, or another, each recording
   * its calls into `calls`, which the settle prices.
   */
  const modelPicker = (own: AiModel | undefined, calls: ModelCall[]) => (model?: AiModel): MeteredModel => {
    const chosen = model ?? own ?? config.model
    if (chosen === undefined) {
      throw new Error('[nuxt-backend] ctx.model(): no model to call — set `model` on the action or under the `ai` key of defineBackend, or pass one.')
    }
    requireModelId(chosen, 'ctx.model()')
    return meteredModel(routeModel(chosen, undefined, routing), calls, routing.region)
  }

  /**
   * Entity + caller + rate limit + budget + reservation — shared by both
   * shapes. The caller is checked before anything is counted against the
   * entity: a member of the workspace that pays, read fresh (someone removed
   * is refused on their next call, whatever their token says), never an
   * administrator impersonating them — a spend is the member's own.
   */
  const prepare = async (
    ctx: RunCtx & { auth?: Auth },
    options: { meter: string | false, limit?: string | false, cost: number, allowOverage?: boolean, model?: AiModel, /** `false` in a mutation: a cold credit cache cannot be refreshed there. */ allowRefresh?: false, /** What the safety classifier checks before the budget and the reservation count anything, and what its flag names; in an action. */ moderate?: ModerationInput & Pick<ModerationSubject, 'subject' | 'stage'> },
  ): Promise<{ usage: MeteredUsage, reservation: SpendReservation }> => {
    requireMeteredCost(options)
    const identity = await (ctx.auth?.getUserIdentity() ?? Promise.resolve(null))
    if (!identity) {
      throw backendError('unauthenticated', {}, '[nuxt-backend] Sign in to use this feature.')
    }
    const entity = await billing.requireEntity(ctx as RunCtx & { auth: Auth }, BILLING_ACCESS.spend)
    // A sandbox without a spend limit, and the pause_ai kill switch: once the caller is known, before the model, the limits or the credits count anything.
    await refuseAi(ctx)

    // A model this deployment cannot reach would fail the run anyway: once
    // the caller is known, refuse before the rate limit, the budget or the
    // balance counts anything.
    if (options.model !== undefined) {
      const route = routeModel(options.model, undefined, routing)
      if (route.route === 'missing') throw modelRefusal(route)
    }

    // Both checks let the limiter throw its own `RateLimited` error, which
    // `getBackendError` reads as `rate_limited` with the limit's name and
    // wait; a structural limiter that answers `{ ok: false }` instead gets the
    // same code from here.
    const limitName = options.limit ?? 'ai'
    if (rateLimiter && limitName !== false) {
      const { ok, retryAfter } = await rateLimiter.limit(ctx as never, limitName as never, { key: entity.userId, throws: true })
      if (!ok) throw limitRefusal(limitName, retryAfter, '[nuxt-backend] Rate limit reached.', 'Try again in')
    }

    // The safety check, once the rate limit let the call through: a flagged
    // prompt is refused before the budget or the balance counts anything.
    if (options.moderate) {
      const { subject, stage, ...checked } = options.moderate
      await moderation.requireSafe(ctx as never, checked, { userId: identity.subject, owner: entity.userId, ...(subject ? { subject } : {}), stage: stage ?? 'prompt' })
    }

    // The budget is the same limiter, counting credits instead of calls: one
    // fixed window per billing entity, consuming `cost` tokens a spend.
    if (rateLimiter && budget && budgetWindow && options.meter !== false) {
      if (options.cost > budget.units) {
        throw new Error(
          `[nuxt-backend] This call costs ${options.cost} credits but the budget is ${budget.units} per window — it can never fit.`,
        )
      }
      const { ok, retryAfter } = await rateLimiter.limit(ctx as never, budgetLimit as never, {
        key: entity.userId,
        count: options.cost,
        config: budgetWindow,
        throws: true,
      })
      if (!ok) throw limitRefusal(budgetLimit, retryAfter, `[nuxt-backend] Credit budget reached — ${budget.units} credits per window.`, 'Resets in')
    }

    const reservation = await reserveSpend(ctx, entity.userId, options)

    return {
      usage: {
        entityId: entity.userId,
        userId: identity.subject,
        meter: options.meter === false ? undefined : options.meter,
        cost: options.cost,
      },
      reservation,
    }
  }

  /**
   * Fire the balance hooks on the *crossing*, not the level: `balanceBefore`
   * is what the balance would be without this spend, so a threshold fires
   * exactly once — the next spend starts below the line and stays quiet until
   * a top-up lifts it back over. A hook that throws must not fail a spend the
   * provider has already recorded.
   *
   * The one exception is a burst of *concurrent* spends: each computes its own
   * counterfactual, so two settling across the line together can both report
   * the crossing. Dedupe on the receiving side if that matters — this is a
   * notification signal, not a ledger entry.
   *
   * Each crossing is recorded on the shared event path as well, for the
   * entity whose balance it is (`billing.credits_low`, once the app sets a
   * threshold, and `billing.credits_exhausted`), hooks or not.
   */
  const fireBalanceHooks = async (
    ctx: GenericActionCtx<GenericDataModel>,
    usage: MeteredUsage,
    reservation: SpendReservation,
    outcome: { balance: number, balanceBefore: number },
  ): Promise<void> => {
    const hooks = config.credits
    const threshold = hooks?.lowBalanceThreshold
    const event: CreditsBalanceEvent = {
      entityId: reservation.entityId,
      userId: usage.userId,
      meter: reservation.meter,
      meterId: reservation.meterId,
      balance: outcome.balance,
      previousBalance: outcome.balanceBefore,
      spent: outcome.balanceBefore - outcome.balance,
      threshold,
    }
    const crossedLow = threshold !== undefined && outcome.balanceBefore > threshold && outcome.balance <= threshold
    const crossedZero = outcome.balanceBefore > 0 && outcome.balance <= 0
    const meter = reservation.meter ? { meter: reservation.meter } : {}
    if (crossedLow) await billing.recordEvent(ctx, reservation.entityId, { type: 'billing.credits_low', data: { balance: outcome.balance, threshold, ...meter } })
    if (crossedZero) await billing.recordEvent(ctx, reservation.entityId, { type: 'billing.credits_exhausted', data: { balance: outcome.balance, ...meter } })
    if (!hooks) return
    for (const hook of [
      crossedLow ? hooks.onCreditsLow : undefined,
      crossedZero ? hooks.onCreditsExhausted : undefined,
    ]) {
      if (!hook) continue
      try {
        await hook(ctx, event)
      }
      catch (error) {
        logBackend('error', 'ai.balance_hook_failed', 'Credit balance hook failed (the spend still settled).', error)
      }
    }
  }

  /**
   * Ingest the provider event and close the reservation at the amount actually
   * spent, handing back whatever the estimate over-reserved.
   *
   * The ingest runs with `reserved: false` so the billing layer does not close
   * the reservation itself: the cache side is one atomic `finalize` — drop the
   * entry, re-credit the remainder, report the balance and the auto-release
   * job to cancel. An ingest that fails releases the whole reservation, as
   * before: a provider event that never landed must not consume credits. A
   * final amount of zero ingests nothing and hands the whole reservation back.
   */
  const closeSpend = async (
    ctx: ActionRunCtx,
    usage: MeteredUsage,
    reservation: SpendReservation,
    options: { finalAmount?: number, metadata?: Record<string, string | number | boolean> } = {},
  ): Promise<void> => {
    const final = settledAmount(reservation.value, options.finalAmount)
    try {
      // The reservation travels as reserved; the amount spent goes as
      // `finalAmount`, which the billing layer checks against it.
      await billing.settleSpend(ctx, { ...reservation, reserved: false }, {
        finalAmount: final,
        // Member attribution: the acting user rides on every event, so
        // provider-side usage can be grouped per member of a workspace.
        metadata: { ...options.metadata, userId: usage.userId },
      })
    }
    catch (error) {
      await releaseMetered(ctx, reservation)
      throw error
    }
    // Before the `reserved` check: an overage spend reserves nothing, but the budget counted it.
    await giveBackBudget(ctx, reservation.entityId, reservation.value - final)
    if (!reservation.reserved) return
    // Past this line the provider has the event and will invoice it: the spend
    // is charged whatever happens next. So the cache bookkeeping below must
    // never throw past the ingest — a caller that caught it would "release" a
    // spend the provider has already taken, handing back credits for free.
    // Failing here instead leaves the reservation to expire on its TTL, which
    // costs the entity nothing it did not spend and self-heals on the next
    // sync — the safe direction to be wrong in.
    try {
      const outcome = await ctx.runMutation(cache.finalize, {
        userId: reservation.entityId,
        externalId: reservation.externalId,
        finalAmount: final,
      })
      // The stream's abandon timer has nothing left to release.
      if (outcome.releaseJobId) {
        await ctx.scheduler.cancel(outcome.releaseJobId as GenericId<'_scheduled_functions'>)
      }
      if (outcome.settled) await fireBalanceHooks(ctx, usage, reservation, outcome)
      else await debitLapsed(ctx, reservation, final)
    }
    catch (error) {
      logBackend(
        'error',
        'ai.reservation_close_failed',
        'The spend was ingested but its reservation could not be closed — the balance re-syncs from the provider on the next refresh.',
        error,
      )
    }
  }

  /**
   * Take a spend the provider has from the cached balance again, when its
   * reservation was gone by the time the event landed: a stream that ran
   * past its abandon timer had it released and re-credited, and the cache
   * is the only spend guard. Overage is allowed: the credits are spent.
   */
  const debitLapsed = async (ctx: ActionRunCtx, reservation: SpendReservation, amount: number): Promise<void> => {
    if (!reservation.meterId || amount === 0) return
    const keys = { userId: reservation.entityId, externalId: reservation.externalId }
    const taken = await ctx.runMutation(cache.debit, { ...keys, meterId: reservation.meterId, amount, allowOverage: true })
    if (taken.ok) await ctx.runMutation(cache.settle, { ...keys, finalAmount: amount })
  }

  /**
   * Arm the release of a reservation that settles in another function than
   * the one that reserved it (a stream, a chat reply): if that function never
   * runs or dies mid-flight, the credits come back after `streamTimeout`,
   * while the reservation is still live. The settle cancels it.
   */
  const armRelease = async (ctx: Pick<ActionRunCtx, 'scheduler' | 'runMutation'>, reservation: SpendReservation): Promise<void> => {
    if (!reservation.reserved || streamTimeout === false) return
    try {
      const jobId = await ctx.scheduler.runAfter(streamTimeout, cache.release, { userId: reservation.entityId, externalId: reservation.externalId })
      await ctx.runMutation(cache.attachReleaseJob, { userId: reservation.entityId, externalId: reservation.externalId, jobId })
    }
    catch (error) {
      // The timer is an improvement on the reservation TTL, never a
      // precondition: the work must not fail because its safety net could
      // not be armed.
      logBackend('warn', 'ai.stream_release_unscheduled', 'Could not schedule the reservation release — falling back to the pending-spend TTL.', error)
    }
  }

  /**
   * `prepare` for one call of an action or a stream: its cost estimated
   * from the call's args, the model it must reach, and what the classifier
   * checks.
   */
  const prepareCall = async (
    ctx: GenericActionCtx<GenericDataModel>,
    definition: { meter: string | false, limit?: string | false, cost?: unknown, allowOverage?: boolean, model?: AiModel, moderate?: (args: never) => ModerationInput & Pick<ModerationSubject, 'subject' | 'stage'> },
    args: Record<string, unknown>,
  ): Promise<{ cost: number, usage: MeteredUsage, reservation: SpendReservation }> => {
    const cost = estimateCost(definition.cost, args)
    const { usage, reservation } = await prepare(ctx as never, {
      meter: definition.meter,
      limit: definition.limit,
      cost,
      allowOverage: definition.allowOverage,
      model: requiredModel(definition),
      ...(definition.moderate ? { moderate: definition.moderate(args as never) } : {}),
    })
    return { cost, usage, reservation }
  }

  const meteredAction: Ai['meteredAction'] = (definition) => {
    checkDefinition(definition, 'ai.meteredAction')
    // A metered call spends the caller's credits, so it is theirs alone: a visit is refused.
    return fn.action('ai.meteredAction', {
      policy: { access: 'user', sensitive: true },
      // It spends its own named limit (`ai` by default) before anything is counted, not `write`.
      limit: false,
      args: definition.args,
      returns: definition.returns,
      // Loose internal typing: precise arg types live on MeteredActionConfig;
      // the open `Args` generic fights Convex's conditional args-array types.
      handler: (async (ctx: GenericActionCtx<GenericDataModel>, args: Record<string, unknown>) => {
        const { usage, reservation } = await prepareCall(ctx, definition, args)
        const metered = definition.meter !== false
        const calls: ModelCall[] = []
        const storeImage = imageStore(ctx, config.provenance, requests as unknown as ProvenanceRefs, { owner: usage.entityId, userId: usage.userId, calls, model: modelIdOf(definition.model ?? config.model) })
        const handlerCtx = Object.assign(ctx, { usage, model: modelPicker(definition.model, calls), storeImage })

        // What the run's calls cost, recorded once it ends, done or failed: they were paid for either way.
        const run = { userId: usage.userId, owner: usage.entityId }

        if (definition.charge === 'start') {
          // Irrevocable upstream work: charge first, no refund on failure.
          if (metered) await closeSpend(ctx as never, usage, reservation, { metadata: { charge: 'start' } })
          try {
            return await definition.handler(handlerCtx as never, args as never)
          }
          finally {
            await recordCost(ctx, run, calls)
          }
        }

        let result: unknown
        try {
          result = await definition.handler(handlerCtx as never, args as never)
          // A handler that returned after every model call failed (a
          // swallowed stream error) failed all the same.
          const failure = failedRun(calls)
          if (failure) throw failure
          // Convex checks `returns` only once the action ends, after the
          // spend settled: a result it would refuse releases the hold here.
          if (!validate(definition.returns, result)) throw new TypeError('[nuxt-backend] meteredAction: the handler\'s result does not match its `returns` validator. Nothing was charged.')
        }
        catch (error) {
          if (metered) await releaseMetered(ctx as never, reservation)
          throw error
        }
        finally {
          await recordCost(ctx, run, calls)
        }
        if (metered) {
          await closeSpend(ctx as never, usage, reservation, { finalAmount: finalizeCost(definition.cost, result, usage, calls) })
        }
        return result
      }) as never,
    })
  }

  return { prepare, prepareCall, closeSpend, releaseMetered, armRelease, meteredAction, checkDefinition, requiredModel, modelPicker }
}

export type AiMetering = ReturnType<typeof createMetering>
