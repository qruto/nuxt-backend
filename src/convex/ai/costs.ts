import { type FunctionReference, type GenericActionCtx, type GenericDataModel, paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'
import { logBackend } from '../core/log.js'
import { type AdapterFindOne, type Administrators, createAccessReads, isAdministratorNow } from '../core/policy.js'
import { callerId, packagedBuilders } from '../core/packaged.js'
import { vAiCosts, vModerationPage, vModerationStatement } from './validators.js'
import type { AiApi, AiComponents, AdminCosts } from './config.js'
import { type ModerationFlag, type ModerationStatement, withheldFromUploader } from './moderation.js'
import type { ModelCall } from './models.js'

// What AI costs per person: every run's model calls are recorded in the
// backend component (`costs.ts` there) against who made it and the entity
// that paid, as the job queue's steps are, and `getAdminCosts` reads them back
// for the admin console's Costs tab.

/**
 * What a run's model calls used and cost: the ones that reached a model,
 * finished or broken after they started (both were paid for). `usd` is the
 * sum the gateway reported, absent when no call reported one. A call cut
 * short was paid for too, and reports nothing: in a run charged its estimate
 * it counts at that, `estimatedUsd`. `undefined` when no call reached a model.
 */
export function usageOf(calls: readonly ModelCall[], estimatedUsd?: number) {
  const finished = calls.filter(call => call.state === 'finished' || call.state === 'failed')
  const estimated = calls.some(call => call.state === 'open') ? estimatedUsd : undefined
  if (finished.length === 0 && estimated === undefined) return undefined
  const priced = finished.filter(call => call.usd !== undefined)
  const reported = priced.reduce((sum, call) => sum + call.usd!, 0)
  return {
    ...(priced.length > 0 || estimated !== undefined ? { usd: Math.max(reported, estimated ?? 0) } : {}),
    input: finished.reduce((sum, call) => sum + call.usage.input + (call.usage.cacheWrite ?? 0), 0),
    output: finished.reduce((sum, call) => sum + call.usage.output, 0),
    cached: finished.reduce((sum, call) => sum + (call.usage.cachedInput ?? 0), 0),
    models: [...new Set(finished.map(call => call.model))],
  }
}

/** A context that can run the component's mutation: any action's. */
type RecordCtx = Pick<GenericActionCtx<GenericDataModel>, 'runMutation'>

/** What a cost record takes of the app's `spendLimit`: the limit, and the handle of the app's `'event:recorded'` hook for the event it records once reached. Empty with no limit. */
export interface SpendLimitArgs { spendLimitUsd?: number, forward?: string }

/**
 * Record a run's cost once it ended, done or failed, as the job queue
 * records a step's: what its calls cost the app, against the person who
 * made it, and checks the day against the app's `spendLimit` when it has
 * one. A run whose calls never reached a model records nothing. A record
 * that fails is logged and never fails the run: the work is done, and the
 * person has their result.
 */
export function costRecorder(costs: AiComponents['backend']['costs'], spendLimit: () => Promise<SpendLimitArgs> = async () => ({})) {
  /** `run`: who made it (absent for the app's own) and the billing entity that paid, or `app`. `estimatedUsd`: see {@link usageOf}. */
  return async (ctx: RecordCtx, run: { userId?: string, owner: string }, calls: readonly ModelCall[], estimatedUsd?: number): Promise<void> => {
    const usage = usageOf(calls, estimatedUsd)
    if (!usage) return
    const { models: _models, ...spent } = usage
    try {
      await ctx.runMutation(costs.record, { ...(run.userId ? { userId: run.userId } : {}), owner: run.owner, usage: spent, ...await spendLimit() })
    }
    catch (error) {
      logBackend('warn', 'ai.cost_unrecorded', 'What a run\'s model calls cost could not be recorded: the Costs tab and the AI spend alert miss it.', error)
    }
  }
}

/** Records a run's cost (see {@link costRecorder}). */
export type RecordCost = ReturnType<typeof costRecorder>

/**
 * `getAdminCosts` and `listAdminModerationFlags`: what AI cost per person over a
 * window and what the safety classifier flagged, for administrators now, in
 * person, whose role is read fresh; refused (`forbidden`) to anyone else,
 * an administrator acting as someone included. `getModerationStatement`:
 * a decision's statement of reasons, for the person it was about or an
 * administrator, `null` to anyone else.
 */
export function costsApi(components: AiComponents, administrators: Administrators): AiApi {
  // The builders and the reads touch no auth table until the first call: the AI domain itself reads none.
  const fn = packagedBuilders({ components: components as never, administrators })
  let reads: ReturnType<typeof createAccessReads> | undefined
  const moderation = (components.backend as unknown as { moderation?: { list: FunctionReference<'query', 'internal'>, get: FunctionReference<'query', 'internal'> } }).moderation
  const getAdminCosts = fn.query('getAdminCosts', {
    policy: { access: 'admin' },
    args: { since: v.number() },
    returns: vAiCosts,
    handler: async (ctx, { since }): Promise<AdminCosts> => await ctx.runQuery(components.backend.costs.summary, { since }),
  })
  // What the safety classifier flagged: the Moderation tab's page.
  const listAdminModerationFlags = fn.query('listAdminModerationFlags', {
    policy: { access: 'admin' },
    args: { paginationOpts: paginationOptsValidator, escalated: v.optional(v.boolean()) },
    returns: vModerationPage,
    handler: async (ctx, { paginationOpts, escalated }) => {
      if (!moderation) return { page: [], isDone: true, continueCursor: '' }
      return await ctx.runQuery(moderation.list, { paginationOpts, ...(escalated ? { escalated } : {}) })
    },
  })
  // A decision's statement of reasons (DSA Art. 17), for the person it was about or an administrator.
  const getModerationStatement = fn.query('getModerationStatement', {
    policy: { access: 'user' },
    args: { flagId: v.string() },
    returns: v.union(vModerationStatement, v.null()),
    handler: async (ctx, { flagId }): Promise<ModerationStatement | null> => {
      if (!moderation) return null
      const flag = await ctx.runQuery(moderation.get, { id: flagId }) as ModerationFlag | null
      if (!flag) return null
      reads ??= createAccessReads(components.backend.adapter.findOne as AdapterFindOne)
      const administrator = await isAdministratorNow(ctx as never, reads, administrators, 'getModerationStatement')
      // Suspected child sexual abuse material goes to the authorities, never back to who uploaded it.
      if (!administrator && (flag.userId !== await callerId(ctx) || withheldFromUploader(flag))) return null
      return statementOf(flag)
    },
  })
  return { getAdminCosts, listAdminModerationFlags, getModerationStatement } as unknown as AiApi
}

/** A recorded decision as its statement of reasons: what was decided, on what grounds, by what means and under which policy. */
function statementOf(flag: ModerationFlag): ModerationStatement {
  return {
    id: flag.id,
    at: flag.at,
    decision: flag.blocked ? 'blocked' : 'flagged',
    automated: flag.automated ?? true,
    categories: flag.categories,
    providers: flag.providers ?? [flag.model],
    ...(flag.policyVersion ? { policyVersion: flag.policyVersion } : {}),
    ...(flag.subject ? { subject: flag.subject } : {}),
    ...(flag.stage ? { stage: flag.stage } : {}),
  }
}
