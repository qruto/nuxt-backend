import { createFunctionHandle, makeFunctionReference } from 'convex/server'
import { RUN_BILLING_EFFECTS_FUNCTION } from '../core/constants.js'
import { logBackend } from '../core/log.js'
import type { BillingContext } from './context.js'
import { ProviderHttpError } from './providers/types.js'
import type { RunWriteCtx } from './types/base.js'

// The meter mirror: one way, from the credit ledger to the provider's
// usage meters, where the provider has them (`capabilities.meters`). The
// ledger is the record: a spend settles here first, and the mirror reports
// only its overage after, the units the entity's credits could not cover
// (an `allowOverage` spend past the balance), under the entity's customer
// at the provider, through `usage.ingest`, which dedupes by the spend's
// own id. A spend credits covered is never ingested: the provider grants
// no credits on its meter, so a usage price there would bill the included
// and pack credits as overage. The outbox runner
// sends what is pending, a batch at a time; a refusal the provider may
// lift is tried again later. A batch it refuses for good is split in
// halves until the spends it refuses are found, each alone: those are set
// aside (`refused`), which `doctor` reports as drift, and the rest are
// sent, so one bad spend never holds back every spend after it. Nothing
// ever writes the ledger from the provider's meter, and nothing of the
// provider is asked while a spend settles: the ledger works with none
// connected, and what is owed to a meter waits in the ledger until the
// deployment has a key.

/** How many spends one ingest sends. */
export const MIRROR_BATCH = 100

/** When a mirror the provider could not take now is tried again. */
export const MIRROR_RETRY_MS = 10 * 60_000

/** The provider's ingest of usage. */
type Ingest = NonNullable<NonNullable<ReturnType<NonNullable<BillingContext['adapter']>['client']>['usage']>['ingest']>

/** A refusal of what the spends hold, which splitting the batch narrows down: never one of the token, the meter or the provider. */
const refusesTheSpends = (error: unknown): boolean => error instanceof ProviderHttpError && (error.statusCode === 400 || error.statusCode === 422)

/** A pending spend, as the mirror sends it. */
interface Unmirrored { externalId: string, customerId: string, meterId: string, name: string, amount: number, at: number }

/** One spend as the ledger settled it, before the mirror: `overage`, what of it credits did not cover. */
export interface SettledSpend { userId: string, meterId: string, name: string, amount: number, overage?: number, externalId: string }

export function createLedgerMirror({ adapter, accessToken, components, creditMeters }: BillingContext) {
  const records = components.backend.records
  // A meter counts the events its filter names, by the property it sums: the meter's own, never the spend's name.
  const meters = new Map(Object.entries(creditMeters).map(([key, meter]) => [meter.meterId, { name: meter.eventName ?? key, property: meter.property }]))
  const usageOf = (row: Unmirrored) => {
    const meter = meters.get(row.meterId)
    return { id: row.externalId, customerId: row.customerId, meter: meter?.name ?? row.name, ...(meter?.property ? { property: meter.property } : {}), units: row.amount, at: row.at }
  }
  const runnerReference = makeFunctionReference<'action', Record<string, never>>(RUN_BILLING_EFFECTS_FUNCTION)
  let handle: Promise<string | undefined> | undefined
  const runnerHandle = () => handle ??= createFunctionHandle(runnerReference).catch(() => {
    handle = undefined
    return undefined
  })

  /**
   * Record a settled spend in the ledger's usage, and queue the mirror of
   * its overage where the provider has meters and the entity a customer
   * there: a spend credits covered, or of an entity the provider does not
   * know (the free plan's), stays here. Whether it has meters is the
   * adapter's own table to say, so no client is built and no key needed:
   * the action that spent has run, and must not fail over the mirror.
   */
  const recordSpend = async (ctx: RunWriteCtx, spend: SettledSpend): Promise<void> => {
    const customerId = (spend.overage ?? 0) > 0 && adapter.capabilities.meters ? await ctx.runQuery(records.customerOf, { entityId: spend.userId, provider: adapter.name }) : null
    const runner = customerId ? await runnerHandle() : undefined
    await ctx.runMutation(records.recordUsage, { ...spend, ...(customerId && runner ? { mirror: { customerId, runner } } : {}) })
  }

  /**
   * Send spends to the provider's meter, and mark each one it took. A send
   * it refuses for what the spends hold (400, 422) is split in halves, each
   * sent on its own, down to the single spends it refuses, which are marked
   * refused. Answers how many those were. Any other refusal (a token without
   * the scope, a meter gone: 401, 403, 404, a 5xx) says nothing of the
   * spends, so it throws and leaves every one pending, having marked what
   * the provider took before it.
   */
  const send = async (ctx: RunWriteCtx, ingestion: Ingest, rows: Unmirrored[]): Promise<number> => {
    try {
      await ingestion(rows.map(usageOf))
    }
    catch (error) {
      if (!refusesTheSpends(error)) throw error
      if (rows.length === 1) {
        await ctx.runMutation(records.markMirrored, { externalIds: [rows[0]!.externalId], refused: true })
        return 1
      }
      const half = Math.ceil(rows.length / 2)
      return await send(ctx, ingestion, rows.slice(0, half)) + await send(ctx, ingestion, rows.slice(half))
    }
    await ctx.runMutation(records.markMirrored, { externalIds: rows.map(row => row.externalId) })
    return 0
  }

  /**
   * Send one batch of pending spends to the provider's meter. Answers when
   * the runner is to run again for the mirror: at once after a full batch,
   * later after a refusal the provider may lift, `null` when nothing
   * waits, or nothing can be sent before the deployment has the provider's
   * key (the spends stay pending, for the first run that has it).
   */
  const mirrorBatch = async (ctx: RunWriteCtx): Promise<number | null> => {
    if (!adapter.capabilities.meters) return null
    const rows = await ctx.runQuery(records.unmirroredUsage, { limit: MIRROR_BATCH })
    if (rows.length === 0) return null
    if (!accessToken) {
      logBackend('warn', 'billing.meter_mirror_failed', 'Spends of the credit ledger wait for the provider\'s meter: the deployment has no BILLING_ACCESS_TOKEN. They are sent once it has one. The ledger is the record, so every balance stands.')
      return null
    }
    try {
      const ingestion = adapter.client().usage?.ingest
      if (!ingestion) return null
      const refused = await send(ctx, ingestion, rows)
      if (refused > 0) logBackend('error', 'billing.meter_mirror_failed', `The provider's meter refused ${refused} spends of the credit ledger for good: they are set aside, and \`nuxt-backend doctor\` reports the drift. The rest were sent. The ledger is the record, so every balance stands.`)
    }
    catch (error) {
      logBackend('error', 'billing.meter_mirror_failed', 'The provider\'s meter did not take spends of the credit ledger for now: they are sent again in 10 minutes. The ledger is the record, so every balance stands.', error)
      return Date.now() + MIRROR_RETRY_MS
    }
    return rows.length === MIRROR_BATCH ? Date.now() : null
  }

  return { recordSpend, mirrorBatch }
}
