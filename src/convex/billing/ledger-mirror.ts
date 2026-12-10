import { createFunctionHandle, makeFunctionReference } from 'convex/server'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { logBackend } from '../core/log.js'
import type { BillingContext } from './context.js'
import { ProviderHttpError } from './providers/types.js'
import type { RunWriteCtx } from './types/base.js'

// The meter mirror: one way, from the credit ledger to the provider's
// usage meters, where the provider has them (`capabilities.meters`). The
// ledger is the record: a spend settles here first, and the mirror reports
// it after, under the entity's customer at the provider, through
// `usage.ingest`, which dedupes by the spend's own id. The outbox runner
// sends what is pending, a batch at a time; a refusal the provider may
// lift is tried again later, one it will not leaves the spends pending,
// which `doctor` reports as drift. Nothing ever writes the ledger from the
// provider's meter.

/** How many spends one ingest sends. */
export const MIRROR_BATCH = 100

/** When a mirror the provider could not take now is tried again. */
export const MIRROR_RETRY_MS = 10 * 60_000

/** One spend as the ledger settled it, before the mirror. */
export interface SettledSpend { userId: string, meterId: string, name: string, amount: number, externalId: string }

export function createLedgerMirror({ adapter, components }: BillingContext) {
  const records = components.backend.records
  const runnerReference = makeFunctionReference<'action', Record<string, never>>(RUN_BILLING_EFFECTS_FUNCTION)
  let handle: Promise<string | undefined> | undefined
  const runnerHandle = () => handle ??= createFunctionHandle(runnerReference).catch(() => {
    handle = undefined
    return undefined
  })

  /** The provider's ingest, where its meters mirror the ledger. */
  const ingest = () => adapter?.capabilities.meters ? adapter.client().usage?.ingest : undefined

  /**
   * Record a settled spend in the ledger's usage, and queue its mirror
   * where the provider has meters and the entity a customer there: a spend
   * of an entity the provider does not know (the free plan's) stays here.
   */
  const recordSpend = async (ctx: RunWriteCtx, spend: SettledSpend): Promise<void> => {
    const customerId = adapter && ingest() ? await ctx.runQuery(records.customerOf, { entityId: spend.userId, provider: adapter.name }) : null
    const runner = customerId ? await runnerHandle() : undefined
    await ctx.runMutation(records.recordUsage, { ...spend, ...(customerId && runner ? { mirror: { customerId, runner } } : {}) })
  }

  /**
   * Send one batch of pending spends to the provider's meter. Answers when
   * the runner is to run again for the mirror: at once after a full batch,
   * later after a refusal the provider may lift, `null` when nothing waits
   * or nothing will change by waiting.
   */
  const mirrorBatch = async (ctx: RunWriteCtx): Promise<number | null> => {
    const send = ingest()
    if (!send) return null
    const rows = await ctx.runQuery(records.unmirroredUsage, { limit: MIRROR_BATCH })
    if (rows.length === 0) return null
    try {
      await send(rows.map(row => ({ id: row.externalId, customerId: row.customerId, meter: row.name, units: row.amount, at: row.at })))
    }
    catch (error) {
      const retryable = !(error instanceof ProviderHttpError) || error.retryable
      logBackend('error', 'billing.meter_mirror_failed', `The provider's meter did not take ${rows.length} spends of the credit ledger${retryable ? ': they are sent again in 10 minutes' : ', and refused them for good: they stay pending, and `nuxt-backend doctor` reports the drift'}. The ledger is the record, so every balance stands.`, error)
      return retryable ? Date.now() + MIRROR_RETRY_MS : null
    }
    await ctx.runMutation(records.markMirrored, { externalIds: rows.map(row => row.externalId) })
    return rows.length === MIRROR_BATCH ? Date.now() : null
  }

  return { recordSpend, mirrorBatch }
}
