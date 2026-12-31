import type { GenericActionCtx, GenericDataModel } from 'convex/server'
import type { SettleOutcome } from '../billing/types/records.js'
import type { BackendEventActor } from '../events/index.js'
import { BILLING_SETTLE } from '../billing/context.js'
import { logBackend } from '../core/log.js'
import type { CreditsBalanceEvent } from './config.js'
import type { AiContext } from './context.js'

/** The spend a balance is told of: whose credits, on which meter, and the member or the API key that spent them. */
export type BalanceSpend = Pick<CreditsBalanceEvent, 'entityId' | 'userId' | 'apiKey' | 'meter' | 'meterId'>

/** A meter's balance with a spend, and what it would be without it. */
export type BalanceChange = Pick<SettleOutcome, 'balance' | 'balanceBefore'>

/**
 * What a spend does to a balance, for each path that settles one: a metered
 * call, a stream, a chat, a knowledge search and a job's charge.
 */
export function createBalance({ config, billing }: Pick<AiContext, 'config' | 'billing'>) {
  /** The billing instance's settle, with what it did to the balance: nothing to tell from one the package did not make. */
  const settle = BILLING_SETTLE.get(billing) ?? (async (...args: Parameters<typeof billing.settleSpend>): Promise<SettleOutcome | undefined> => {
    await billing.settleSpend(...args)
    return undefined
  })

  /** Which of its two lines a spend took the balance down across: the app's low mark, and zero. */
  const crossed = ({ balance, balanceBefore }: BalanceChange): { low: boolean, zero: boolean } => {
    const threshold = config.credits?.lowBalanceThreshold
    return {
      low: threshold !== undefined && balanceBefore > threshold && balance <= threshold,
      zero: balanceBefore > 0 && balance <= 0,
    }
  }

  /** Whether there is anything to {@link tell} of a spend, for a caller that can only schedule it. */
  const crosses = (change: BalanceChange): boolean => Object.values(crossed(change)).some(Boolean)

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
   * threshold, and `billing.credits_exhausted`), hooks or not. `actor` names
   * who spent where no caller is signed in, as in a job.
   */
  const tell = async (ctx: GenericActionCtx<GenericDataModel>, spend: BalanceSpend, change: BalanceChange, actor?: BackendEventActor): Promise<void> => {
    const threshold = config.credits?.lowBalanceThreshold
    const { balance, balanceBefore } = change
    const { low, zero } = crossed(change)
    const by = actor ? { actor } : {}
    const meter = spend.meter ? { meter: spend.meter } : {}
    if (low && threshold !== undefined) await billing.recordEvent(ctx, spend.entityId, { type: 'billing.credits_low', ...by, data: { balance, threshold, ...meter } })
    if (zero) await billing.recordEvent(ctx, spend.entityId, { type: 'billing.credits_exhausted', ...by, data: { balance, ...meter } })
    const event: CreditsBalanceEvent = {
      entityId: spend.entityId,
      ...(spend.userId === undefined ? {} : { userId: spend.userId }),
      ...(spend.apiKey === undefined ? {} : { apiKey: spend.apiKey }),
      meter: spend.meter,
      meterId: spend.meterId,
      balance,
      previousBalance: balanceBefore,
      spent: balanceBefore - balance,
      threshold,
    }
    for (const hook of [
      low ? config.hooks?.['credits:low'] : undefined,
      zero ? config.hooks?.['credits:exhausted'] : undefined,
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

  return { settle, crosses, tell }
}
