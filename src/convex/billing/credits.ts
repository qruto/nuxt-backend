import type { Auth } from 'convex/server'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingEntitlements } from './entitlements.js'
import { createLedgerMirror } from './ledger-mirror.js'
import type { RunWriteCtx } from './types/base.js'
import type { SpendReservation } from './types/records.js'
import type { BillingDomain } from './types/surface.js'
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
  const { components, cache, resolveMeter, requireEntity } = context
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

  // Reserve → settle. The balance is the guard: `debit` is an atomic
  // conditional decrement (Convex mutations serialize), so two concurrent
  // spends can never both pass, and there is no provider read on the spend
  // path at all. Closing the reservation is the spend, which the usage
  // history keeps; where the provider meters usage, the ledger mirror
  // reports it after. Split into reserve/settle/release so `setupAi` (and the
  // streaming HTTP dispatcher, which settles in a different function than it
  // reserved in) compose the same semantics — `spendCredits` is the one-call
  // form.
  const reserveCredits: BillingDomain['reserveCredits'] = async (ctx, event) => {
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

  const settleSpend: BillingDomain['settleSpend'] = async (ctx, reservation, options = {}) => {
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
    // A spend the caller closes itself (metered AI: `reserved: false`) reads its overage off the reservation it still holds.
    const overage = reservation.reserved
      ? await closeSpent(ctx, reservation, value)
      : reservation.meterId ? await ctx.runQuery(cache.spendOverage, { userId: reservation.entityId, meterId: reservation.meterId, externalId: reservation.externalId, amount: value }) : undefined
    if (reservation.meterId) await mirror.recordSpend(ctx, { userId: reservation.entityId, meterId: reservation.meterId, name, amount: value, externalId: reservation.externalId, ...(overage === undefined ? {} : { overage }) })
  }

  /**
   * Close a reservation at `value`, and answer what of it the balance
   * could not cover: the overage (an `allowOverage` spend past the
   * credits), the only part a provider's usage price bills. One already
   * gone was settled before (the same spend, settled twice), released
   * (nothing is charged twice), or lapsed (its debit stays spent), so
   * nothing is taken again, and `undefined` is answered.
   */
  const closeSpent = async (ctx: RunWriteCtx, reservation: SpendReservation, value: number): Promise<number | undefined> => {
    const closed = await ctx.runMutation(cache.finalize, { userId: reservation.entityId, externalId: reservation.externalId, finalAmount: value })
    return closed.settled ? closed.overage ?? 0 : undefined
  }

  const releaseSpend: BillingDomain['releaseSpend'] = async (ctx, reservation) => {
    if (!reservation.reserved) return
    await ctx.runMutation(cache.release, { userId: reservation.entityId, externalId: reservation.externalId })
  }

  const spendCredits: BillingDomain['spendCredits'] = async (ctx, event) => {
    const reservation = await reserveCredits(ctx, event)
    await settleSpend(ctx, reservation, { name: event.name, metadata: event.metadata, timestamp: event.timestamp })
  }

  /**
   * Give credits back on a sum meter (e.g. a generation the user rejected):
   * a grant of the ledger, once per `externalId`, so a retried refund under
   * the same key credits once. Count meters cannot be compensated: their
   * events only count up. Answers whether the grant was new.
   */
  const refund = async (ctx: RunWriteCtx & { auth?: Auth }, event: Parameters<BillingDomain['refundCredits']>[1]): Promise<boolean> => {
    // A negative refund would ingest a positive event: a charge, not a refund.
    const value = requireCreditAmount(event.value, 'refundCredits: `value`')
    const entityId = event.userId ?? await callerEntityId(ctx, 'refundCredits')
    const meter = resolveMeter({ meter: event.meter })
    if (!meter?.property) {
      throw new Error(
        `[nuxt-backend] refundCredits: meter '${event.meter}' has no \`property\` (count meter) — only sum meters can be refunded.`,
      )
    }
    const granted = await ctx.runMutation(components.backend.ledger.grantCredits, { userId: entityId, meterId: meter.meterId, amount: value, externalId: `refund:${event.externalId ?? crypto.randomUUID()}`, source: 'grant', rollover: true })
    return granted.granted
  }

  const refundCredits: BillingDomain['refundCredits'] = async (ctx, event) => {
    await refund(ctx, event)
  }

  return { reserveCredits, settleSpend, releaseSpend, spendCredits, refundCredits, refund }
}

/** The credit operations of one `setupBilling` call. */
export type BillingCredits = ReturnType<typeof createCredits>
