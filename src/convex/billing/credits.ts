import type { Auth, FunctionReturnType } from 'convex/server'
import { apiKeyOf, callerOf } from '../core/caller.js'
import { BILLING_ACCESS, type BillingContext } from './context.js'
import type { BillingEntitlements } from './entitlements.js'
import { createLedgerMirror } from './ledger-mirror.js'
import type { RunWriteCtx } from './types/base.js'
import type { Reservation, SettleOutcome } from './types/records.js'
import type { BillingDomain } from './types/surface.js'
import { usageMetadata } from './usage-metadata.js'
import { backendError } from '../core/errors.js'

/**
 * Refuse a credit amount that is not a finite number above zero (`orZero`:
 * zero or more), before it reaches the cached balance or the provider. A
 * negative spend would credit the balance and write a ledger entry that
 * grants credits; a `NaN` would leave the balance `NaN`, and every guard
 * comparison after that passes. The AI kit checks a call's cost with it too,
 * before the budget window counts it.
 */
export function requireCreditAmount(value: unknown, label: string, { orZero = false } = {}): number {
  if (typeof value === 'number' && Number.isFinite(value) && (orZero ? value >= 0 : value > 0)) return value
  throw new Error(`[nuxt-backend] ${label} must be a finite number ${orZero ? 'of zero or more' : 'above zero'} — got ${String(value)}.`)
}

/**
 * When a spend happened, as the usage history keeps it: now without a
 * `timestamp`, and never later than now.
 */
function spentAt(timestamp: Date | undefined): number {
  const at = timestamp === undefined ? Date.now() : timestamp.getTime()
  if (!Number.isFinite(at)) throw new TypeError('[nuxt-backend] spendCredits: `timestamp` is no valid date.')
  return Math.min(at, Date.now())
}

/** A long hold's length as the cache's `debit` takes it: checked, and left out without one. */
function holdArgs(hold: number | undefined): { hold?: number } {
  return hold === undefined ? {} : { hold: requireCreditAmount(hold, 'reserveCredits: `hold`') }
}

/** The quota an API key's monthly cap is refused under: no plan raises it, only the key's own settings. */
const KEY_CAP_QUOTA = 'api_key_credits'

/** Why the ledger refused a spend, as whoever asked for it reads it. */
function spendRefusal(
  { balance, reason, cap }: FunctionReturnType<BillingContext['cache']['debit']>,
  { entityId, meter, value, apiKey }: { entityId: string, meter: string | undefined, value: number, apiKey: string | undefined },
): Error {
  if (cap) {
    return backendError(
      'quota_exceeded',
      { quota: KEY_CAP_QUOTA, limit: cap.limit, used: cap.used, amount: value, plans: [], message: `This API key may spend ${cap.limit} credits a month, and ${cap.used} are used.` },
      `[nuxt-backend] API key ${apiKey} is over its monthly cap: ${cap.used} of ${cap.limit} credits used, ${value} more asked for.`,
    )
  }
  if (reason === 'insufficient') {
    return backendError(
      'insufficient_credits',
      // A balance that is no number (the guard fails closed on one) reads as none left.
      { meter, balance: Number.isFinite(balance) ? balance : 0, need: value },
      `[nuxt-backend] Insufficient credits — balance ${balance}, need ${value}. Top up to continue.`,
    )
  }
  return backendError(
    'not_ready',
    { reason: 'not_synced' },
    `[nuxt-backend] Credit balance not synced yet for ${entityId} — call syncEntitlements (or open a billing view) and retry.`,
  )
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
    if (!await callerOf(ctx)) {
      throw backendError('unauthenticated', {}, `[nuxt-backend] ${what}: no billing entity — pass \`userId\` or call from an authenticated context.`)
    }
    return (await requireEntity(ctx, BILLING_ACCESS.spend)).id
  }

  // Reserve → settle. The balance is the guard: `debit` is an atomic
  // conditional decrement (Convex mutations serialize), so two concurrent
  // spends can never both pass, and there is no provider read on the spend
  // path at all. Closing the reservation is the spend, which the usage
  // history keeps, written with it; where the provider meters usage, the
  // ledger mirror reports it after. Split into reserve/settle/release so the AI kit (and the
  // streaming HTTP dispatcher, which settles in a different function than it
  // reserved in) compose the same semantics — `spendCredits` is the one-call
  // form.
  const reserveCredits: BillingDomain['reserveCredits'] = async (ctx, event) => {
    const value = requireCreditAmount(event.value ?? 1, 'spendCredits: `value`')
    const entityId = event.userId ?? await callerEntityId(ctx, 'spendCredits')
    const meter = resolveMeter(event)
    const externalId = event.externalId ?? crypto.randomUUID()

    // Nothing would be charged or recorded, and the caller would never know.
    if (!meter) throw new Error('[nuxt-backend] spendCredits: name the `meter` to spend from, a key of `credits` in the billing catalog.')
    // Configured count meters count events — one event is one credit, so a
    // multi-credit spend has no representable event shape. Raw `meterId`
    // spends skip this: the caller owns the event shape there.
    if (meter.key && !meter.property && value !== 1) {
      throw new Error(
        `[nuxt-backend] spendCredits: meter '${meter.key}' counts events (no \`property\` configured) — `
        + 'spend value must be 1 per event, or configure a sum meter with a `property`.',
      )
    }
    const apiKey = event.apiKey ?? apiKeyOf(ctx)
    const spender = apiKey === undefined ? {} : { apiKey }
    const debitArgs = { userId: entityId, meterId: meter.meterId, amount: value, externalId, allowOverage: event.allowOverage, ...holdArgs(event.hold), ...spender }
    let result = await ctx.runMutation(cache.debit, debitArgs)
    if (!result.ok && (result.reason === 'no-row' || result.reason === 'no-meter') && event.allowRefresh !== false) {
      // Cold cache (granted but never synced) — self-heal once, then retry.
      // Needs an action ctx (the provider read fetches); mutation callers pass
      // `allowRefresh: false` and surface the sync hint instead.
      await refreshEntitlements(ctx as RunWriteCtx, entityId)
      result = await ctx.runMutation(cache.debit, debitArgs)
    }
    if (!result.ok) throw spendRefusal(result, { entityId, meter: meter.key, value, apiKey })
    return { entityId, externalId, reserved: true, meter: meter.key, meterId: meter.meterId, value, ...spender }
  }

  /**
   * Settle a reservation once, in one transaction: its hold closes, what it
   * did not spend goes back, and the usage history records the spend, with
   * its metadata and time, and
   * its overage queued for the provider's meter. A hold that lapsed
   * meanwhile is charged now; a spend settled before is not charged again.
   */
  const closeSpend = async (ctx: RunWriteCtx, reservation: Reservation, options: Parameters<BillingDomain['settleSpend']>[2] = {}): Promise<SettleOutcome | undefined> => {
    // A reservation is plain data that crosses function boundaries, so it is
    // checked like any other input before a spend is recorded on its word.
    const reserved = requireCreditAmount(reservation.value, 'settleSpend: the reservation\'s `value`')
    const final = options.finalAmount === undefined
      ? reserved
      : requireCreditAmount(options.finalAmount, 'settleSpend: `finalAmount`', { orZero: true })
    const meter = resolveMeter(reservation)
    const name = options.name ?? meter?.eventName ?? meter?.key
    if (!name) {
      throw new Error('[nuxt-backend] settleSpend: pass `name`, or a configured `meter` whose key/eventName names the event.')
    }
    const metadata = usageMetadata(options.metadata, 'settleSpend')
    const at = spentAt(options.timestamp)
    if (!reservation.reserved || !reservation.meterId) return
    // The estimate is the ceiling: settling above it would be a second,
    // unguarded debit — the reservation is what made the spend safe against a
    // concurrent one.
    const value = Math.min(final, reserved)
    const keys = { userId: reservation.entityId, externalId: reservation.externalId, finalAmount: value, ...(reservation.apiKey === undefined ? {} : { apiKey: reservation.apiKey }) }
    // Nothing was spent: the whole hold goes back, and nothing is recorded (on a count meter it would bill a credit).
    if (value === 0) return await ctx.runMutation(cache.finalize, keys)
    const to = await mirror.target()
    return await ctx.runMutation(cache.finalize, { ...keys, spend: { meterId: meter?.meterId ?? reservation.meterId, name, amount: value, at, ...(Object.keys(metadata).length > 0 ? { metadata } : {}), ...(to ? { mirror: to } : {}) } })
  }

  const settleSpend: BillingDomain['settleSpend'] = async (ctx, reservation, options) => {
    await closeSpend(ctx, reservation, options)
  }

  const releaseSpend: BillingDomain['releaseSpend'] = async (ctx, reservation) => {
    if (!reservation.reserved) return
    await ctx.runMutation(cache.release, { userId: reservation.entityId, externalId: reservation.externalId })
  }

  const spendCredits: BillingDomain['spendCredits'] = async (ctx, event) => {
    // What the settle would refuse is refused before any credit is held.
    usageMetadata(event.metadata, 'spendCredits')
    spentAt(event.timestamp)
    const reservation = await reserveCredits(ctx, event)
    await settleSpend(ctx, reservation, { name: event.name, metadata: event.metadata, timestamp: event.timestamp })
  }

  /**
   * Give credits back on a sum meter (e.g. a generation the user rejected):
   * a grant of the ledger, once per `externalId`, so a retried refund under
   * the same key credits once. What was spent of the plan's month ends with
   * it, and the rest never does. Count meters cannot be compensated: their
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
    const granted = await ctx.runMutation(components.backend.ledger.grantCredits, { userId: entityId, meterId: meter.meterId, amount: value, externalId: `refund:${event.externalId ?? crypto.randomUUID()}`, source: 'grant', rollover: true, unspends: true })
    return granted.granted
  }

  const refundCredits: BillingDomain['refundCredits'] = async (ctx, event) => {
    await refund(ctx, event)
  }

  return { reserveCredits, closeSpend, settleSpend, releaseSpend, spendCredits, refundCredits, refund }
}

/** The credit operations of one billing instance. */
export type BillingCredits = ReturnType<typeof createCredits>
