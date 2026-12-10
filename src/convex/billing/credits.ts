import { eventsIngest } from '@polar-sh/sdk/funcs/eventsIngest.js'
import type { Auth } from 'convex/server'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingEntitlements } from './entitlements.js'
import { createLedgerMirror } from './ledger-mirror.js'
import type { EventsIngestRequest, RunWriteCtx } from './types/base.js'
import type { SpendReservation } from './types/records.js'
import type { Billing } from './types/surface.js'
import { backendError } from '../core/errors.js'

/**
 * Refuse a credit amount that is not a finite number above zero (`orZero`:
 * zero or more), before it reaches the cached balance or the provider. A
 * negative spend would credit the balance and ingest a usage event that
 * grants credits; a `NaN` would leave the balance `NaN`, and every guard
 * comparison after that passes. `setupAi` checks a call's cost with it too,
 * before the budget window counts it.
 */
export function requireCreditAmount(value: unknown, label: string, { orZero = false } = {}): number {
  if (typeof value === 'number' && Number.isFinite(value) && (orZero ? value >= 0 : value > 0)) return value
  throw new Error(`[nuxt-backend] ${label} must be a finite number ${orZero ? 'of zero or more' : 'above zero'} — got ${String(value)}.`)
}

/** A long hold's length as the cache's `debit` takes it: checked, and left out without one. */
function holdArgs(hold: number | undefined): { hold?: number } {
  return hold === undefined ? {} : { hold: requireCreditAmount(hold, 'reserveCredits: `hold`') }
}

/** Prepaid credits: reserve, settle, release, spend and refund. */
export function createCredits(
  context: BillingContext,
  { refreshEntitlements }: BillingEntitlements,
) {
  const { provider, adapter, reads, components, cache, resolveMeter, requireEntity, unwrapProvider } = context
  const mirror = createLedgerMirror(context)
  /**
   * The caller's billing entity, for a spend or refund without an explicit
   * `userId`, or the refusal: `unauthenticated` when nobody is signed in
   * (a hand-built context with no `auth` has no caller to resolve),
   * `forbidden` for an impersonating administrator or someone no longer a
   * member of the workspace (read fresh), else `no_workspace`. Server code
   * that passes `userId` has decided who pays itself.
   */
  const callerEntityId = async (ctx: RunWriteCtx & { auth?: Auth }, what: string): Promise<string> => {
    // Server code with no caller: say how to name the entity instead.
    if (!await ctx.auth?.getUserIdentity()) {
      throw backendError('unauthenticated', {}, `[nuxt-backend] ${what}: no billing entity — pass \`userId\` or call from an authenticated context.`)
    }
    return (await requireEntity(ctx, BILLING_ACCESS.spend)).userId
  }

  // Reserve → ingest → settle. The cached balance is the guard: `debit` is an
  // atomic conditional decrement (Convex mutations serialize), so two
  // concurrent spends can never both pass, and there is no live provider read
  // on the spend path at all. The provider event remains the only durable
  // record; a failed ingest releases the reservation, so a failed run never
  // consumes credits. Split into reserve/settle/release so `setupAi` (and the
  // streaming HTTP dispatcher, which settles in a different function than it
  // reserved in) compose the same semantics — `spendCredits` is the one-call
  // form.
  const reserveCredits: Billing['reserveCredits'] = async (ctx, event) => {
    const value = requireCreditAmount(event.value ?? 1, 'spendCredits: `value`')
    const entityId = event.userId ?? await callerEntityId(ctx, 'spendCredits')
    const meter = resolveMeter(event)
    const externalId = event.externalId ?? crypto.randomUUID()

    if (!meter) {
      return { entityId, externalId, reserved: false, value }
    }
    // Configured count meters count events — one event is one credit, so a
    // multi-credit spend has no representable event shape. Raw `meterId`
    // spends skip this: the caller owns the event shape there.
    if (meter.key && !meter.property && value !== 1) {
      throw new Error(
        `[nuxt-backend] spendCredits: meter '${meter.key}' counts events (no \`property\` configured) — `
        + 'spend value must be 1 per event, or configure a sum meter with a `property`.',
      )
    }
    const debitArgs = { userId: entityId, meterId: meter.meterId, amount: value, externalId, allowOverage: event.allowOverage, ...holdArgs(event.hold) }
    let result = await ctx.runMutation(cache.debit, debitArgs)
    if (!result.ok && (result.reason === 'no-row' || result.reason === 'no-meter') && event.allowRefresh !== false) {
      // Cold cache (granted but never synced) — self-heal once, then retry.
      // Needs an action ctx (the provider read fetches); mutation callers pass
      // `allowRefresh: false` and surface the sync hint instead.
      await refreshEntitlements(ctx as RunWriteCtx, entityId)
      result = await ctx.runMutation(cache.debit, debitArgs)
    }
    if (!result.ok && result.reason === 'insufficient') {
      throw backendError(
        'insufficient_credits',
        // A balance that is no number (the guard fails closed on one) reads as none left.
        { meter: meter.key, balance: Number.isFinite(result.balance) ? result.balance : 0, need: value },
        `[nuxt-backend] Insufficient credits — balance ${result.balance}, need ${value}. Top up to continue.`,
      )
    }
    if (!result.ok) {
      throw backendError(
        'not_ready',
        { reason: 'not_synced' },
        `[nuxt-backend] Credit balance not synced yet for ${entityId} — call syncEntitlements (or open a billing view) and retry.`,
      )
    }
    return { entityId, externalId, reserved: true, meter: meter.key, meterId: meter.meterId, value }
  }

  /**
   * Report a settled spend to the provider as its usage event, by the
   * entity's id. A refused report releases the reservation (or keeps
   * `value` held, with `keepReservation`) and throws.
   */
  const ingestSpend = async (ctx: Parameters<Billing['settleSpend']>[0], reservation: Parameters<Billing['settleSpend']>[1], { name, value, property }: { name: string, value: number, property?: string }, options: NonNullable<Parameters<Billing['settleSpend']>[2]>): Promise<void> => {
    try {
      if (!await reads.customerId(ctx, reservation.entityId)) {
        throw backendError('not_ready', { reason: 'no_customer' }, `[nuxt-backend] No billing customer for ${reservation.entityId}. Start a checkout first.`)
      }
      const metadata = property
        ? { ...options.metadata, [property]: value }
        : options.metadata
      // By the entity's id, never a member's: usage counts against the customer.
      const events: EventsIngestRequest['events'] = [{
        name,
        externalCustomerId: reservation.entityId,
        metadata,
        externalId: reservation.externalId,
        timestamp: options.timestamp,
      }]
      unwrapProvider(await eventsIngest(provider.polar, { events }), 'usage report')
    }
    catch (error) {
      // Kept, what it would charge stays held in the same transaction that
      // lets the rest go: a release and a fresh hold would leave a moment in
      // which another spend could take the credits a retry then bills.
      if (reservation.reserved) await ctx.runMutation(cache.release, { userId: reservation.entityId, externalId: reservation.externalId, ...(options.keepReservation ? { keep: value } : {}) })
      throw error
    }
  }

  const settleSpend: Billing['settleSpend'] = async (ctx, reservation, options = {}) => {
    // A reservation is plain data that crosses function boundaries, so it is
    // checked like any other input before an event is ingested on its word.
    const reserved = requireCreditAmount(reservation.value, 'settleSpend: the reservation\'s `value`')
    const final = options.finalAmount === undefined
      ? reserved
      : requireCreditAmount(options.finalAmount, 'settleSpend: `finalAmount`', { orZero: true })
    const meter = resolveMeter(reservation)
    const name = options.name ?? meter?.eventName ?? meter?.key
    if (!name) {
      throw new Error('[nuxt-backend] settleSpend: pass `name`, or a configured `meter` whose key/eventName names the event.')
    }
    // The estimate is the ceiling: settling above it would be a second,
    // unguarded debit — the reservation is what made the spend safe against a
    // concurrent one.
    const value = Math.min(final, reserved)
    if (value === 0) {
      // Nothing was spent, so there is no event to ingest (on a count meter
      // one would bill a credit); closing at zero hands the reservation back.
      if (reservation.reserved) await ctx.runMutation(cache.settle, { userId: reservation.entityId, externalId: reservation.externalId, finalAmount: 0 })
      return
    }
    // Where the backend keeps the records the cache is the record: closing the reservation is the spend, and the usage history keeps it.
    if (!adapter) await ingestSpend(ctx, reservation, { name, value, property: meter?.property }, options)
    if (reservation.reserved) await closeSpent(ctx, reservation, value)
    if (adapter && reservation.meterId) await mirror.recordSpend(ctx, { userId: reservation.entityId, meterId: reservation.meterId, name, amount: value, externalId: reservation.externalId })
  }

  /**
   * Close a reservation whose event the provider took, at `value`. One that
   * was gone by the time the event landed (an earlier attempt whose ingest
   * failed released it, or it lapsed) is taken from the cached balance
   * again: the provider consumed the credits all the same, and the cache is
   * the only spend guard. Where the backend keeps the records no provider took an event:
   * a reservation already gone was settled before (the same spend, settled
   * twice), released (nothing is charged twice), or lapsed (its debit stays
   * spent), so nothing is taken again.
   */
  const closeSpent = async (ctx: RunWriteCtx, reservation: SpendReservation, value: number): Promise<void> => {
    const keys = { userId: reservation.entityId, externalId: reservation.externalId }
    const closed = await ctx.runMutation(cache.finalize, { ...keys, finalAmount: value })
    if (closed.settled || !reservation.meterId || adapter) return
    const taken = await ctx.runMutation(cache.debit, { ...keys, meterId: reservation.meterId, amount: value, allowOverage: true })
    if (taken.ok) await ctx.runMutation(cache.settle, { ...keys, finalAmount: value })
  }

  const releaseSpend: Billing['releaseSpend'] = async (ctx, reservation) => {
    if (!reservation.reserved) return
    await ctx.runMutation(cache.release, { userId: reservation.entityId, externalId: reservation.externalId })
  }

  const spendCredits: Billing['spendCredits'] = async (ctx, event) => {
    const reservation = await reserveCredits(ctx, event)
    await settleSpend(ctx, reservation, { name: event.name, metadata: event.metadata, timestamp: event.timestamp })
  }

  /**
   * Give credits back on a sum meter (e.g. a generation the user rejected):
   * ingests a compensating negative-value event, then optimistically
   * re-credits the cache. Count meters cannot be compensated — their events
   * only count up. An `externalId` the provider already holds is a
   * duplicate it drops, so a retried refund under the same key credits the
   * cache once too. An entity never synced is read from the provider first,
   * so the cache has a row to hold the credit. Answers whether the event was
   * new.
   */
  const refund = async (ctx: RunWriteCtx & { auth?: Auth }, event: Parameters<Billing['refundCredits']>[1]): Promise<boolean> => {
    // A negative refund would ingest a positive event: a charge, not a refund.
    const value = requireCreditAmount(event.value, 'refundCredits: `value`')
    const entityId = event.userId ?? await callerEntityId(ctx, 'refundCredits')
    const meter = resolveMeter({ meter: event.meter })
    if (!meter?.property) {
      throw new Error(
        `[nuxt-backend] refundCredits: meter '${event.meter}' has no \`property\` (count meter) — only sum meters can be refunded.`,
      )
    }
    // Where the backend keeps the records the credit is a grant of the ledger, once per key.
    if (adapter) {
      const granted = await ctx.runMutation(components.backend.ledger.grantCredits, { userId: entityId, meterId: meter.meterId, amount: value, externalId: `refund:${event.externalId ?? crypto.randomUUID()}`, source: 'grant', rollover: true })
      return granted.granted
    }
    if (!await reads.customerId(ctx, entityId)) {
      throw backendError('not_ready', { reason: 'no_customer' }, `[nuxt-backend] No billing customer for ${entityId}.`)
    }
    // With no cached row, the credit below would land nowhere, and a read of the provider that does not count the event yet would show none.
    if (!await ctx.runQuery(cache.getByUser, { userId: entityId })) await refreshEntitlements(ctx, entityId)
    const externalId = event.externalId ?? crypto.randomUUID()
    const result = await eventsIngest(provider.polar, {
      events: [{
        name: meter.eventName ?? meter.key ?? event.meter,
        externalCustomerId: entityId,
        metadata: { ...event.metadata, [meter.property]: -value },
        externalId,
      }],
    })
    const { inserted, duplicates } = unwrapProvider(result, 'usage refund')
    if (inserted === 0 && duplicates > 0) return false
    // Kept from a provider read for a few minutes: the provider applies the event a moment after it takes it.
    await ctx.runMutation(cache.credit, { userId: entityId, meterId: meter.meterId, amount: value, externalId })
    return true
  }

  const refundCredits: Billing['refundCredits'] = async (ctx, event) => {
    await refund(ctx, event)
  }

  const reportCost: Billing['reportCost'] = async (ctx, report) => {
    // Costs are reported to Polar's cost insights; Stripe, Dodo and Creem have none.
    if (adapter) return
    if (!await reads.customerId(ctx, report.userId)) return
    const llm = report.llm
    const metadata = {
      ...(report.cents === undefined ? {} : { _cost: { amount: report.cents, currency: 'usd' } }),
      ...(llm
        ? {
            _llm: {
              vendor: llm.vendor,
              model: llm.model,
              inputTokens: llm.inputTokens,
              outputTokens: llm.outputTokens,
              totalTokens: llm.inputTokens + llm.outputTokens + (llm.cachedInputTokens ?? 0),
              ...(llm.cachedInputTokens ? { cachedInputTokens: llm.cachedInputTokens } : {}),
            },
          }
        : {}),
    }
    const result = await eventsIngest(provider.polar, {
      events: [{
        name: report.name,
        externalCustomerId: report.userId,
        externalId: report.externalId,
        ...(report.parentId ? { parentId: report.parentId } : {}),
        ...(report.memberId ? { externalMemberId: report.memberId } : {}),
        metadata: metadata as never,
      }],
    })
    unwrapProvider(result, 'cost report')
  }

  return { reserveCredits, settleSpend, releaseSpend, spendCredits, refundCredits, refund, reportCost }
}

/** The credit operations of one `setupBilling` call. */
export type BillingCredits = ReturnType<typeof createCredits>
