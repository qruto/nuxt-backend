import { describe, expect, it, vi } from 'vitest'
import { v } from 'convex/values'
import { priceTokens } from 'nuxt-backend/ai'
import type { CreditsBalanceEvent } from '../../src/convex/ai/config'
import { setupAi, type AiComponents } from '#hub/ai'
import { createAiContext } from '../../src/convex/ai/context'
import { createMetering } from '../../src/convex/ai/metering'
import type { BillingDomain as Billing } from '../../src/convex/billing/types/surface'
import { BILLING_SETTLE } from '../../src/convex/billing/context'
import type { SettleOutcome } from '#hub/billing-records'
import type { Reservation } from 'nuxt-backend/billing'
import { backendError } from '#hub/errors'

const components = {
  backend: {
    ai: {
      createRequest: 'ref:ai.createRequest',
      getByStream: 'ref:ai.getByStream',
    },
    billing: {
      finalize: 'ref:billing.finalize',
      release: 'ref:billing.release',
      attachReleaseJob: 'ref:billing.attachReleaseJob',
    },
    costs: { record: 'ref:costs.record', summary: 'ref:costs.summary' },
    adapter: { findOne: 'ref:adapter.findOne' },
    flags: { get: 'ref:flags.get' },
  },
} as unknown as AiComponents

function makeBilling(overrides: Partial<Billing> = {}): Billing {
  const reservation: Reservation = { entityId: 'org_1', externalId: 'ext_1', reserved: true, meter: 'credits', meterId: 'm1', value: 1 }
  const billing = {
    // The caller, checked as billing checks it: a member of org_1.
    requireEntity: vi.fn(async () => ({ kind: 'workspace', id: 'org_1', email: 'a@b.co' })),
    reserveCredits: vi.fn(async () => reservation),
    settleSpend: vi.fn(async () => {}),
    releaseSpend: vi.fn(async () => {}),
    recordEvent: vi.fn(async () => {}),
    ...overrides,
  } as unknown as Billing
  // What the component's settle answers, as the package's own billing hands it to the AI kit.
  BILLING_SETTLE.set(billing, async (ctx, reservation, options) => {
    await billing.settleSpend(ctx, reservation, options)
    return await (ctx as unknown as { runMutation: (ref: unknown, args: unknown) => Promise<SettleOutcome> }).runMutation('ref:billing.finalize', { userId: reservation.entityId, externalId: reservation.externalId, finalAmount: options?.finalAmount })
  })
  return billing
}

/** What the component's `finalize` mutation hands back — the balance after a settle. */
type FinalizeOutcome = {
  settled: boolean
  released: number
  balance: number
  balanceBefore: number
  releaseJobId?: string
}

const identityCtx = (finalizeOutcome: Partial<FinalizeOutcome> = {}) => ({
  auth: { getUserIdentity: async () => ({ subject: 'user_1', email: 'a@b.co', sessionId: 'session_1' }) },
  runMutation: vi.fn(async (ref: unknown, _args?: unknown) => {
    if (ref === 'ref:billing.finalize') {
      return { settled: true, released: 0, balance: 10, balanceBefore: 11, ...finalizeOutcome } satisfies FinalizeOutcome
    }
    return ref === 'ref:ai.createRequest' ? 'stream_1' : null
  }),
  // The caller's account and session, as the builder reads them fresh before a write: present, not banned, not ended.
  runQuery: vi.fn(async (_ref: unknown, args?: { model?: string }) => (args?.model === 'user' ? { role: 'user' } : args?.model === 'session' ? { userId: 'user_1' } : null)),
  scheduler: { runAfter: vi.fn(async () => 'job_1'), cancel: vi.fn(async () => {}) },
})

/** The registered action carries `_handler` (invocable in tests, like convex-test does). */
function invoke(action: unknown, ctx: unknown, args: unknown): Promise<unknown> {
  const fn = action as { _handler?: (ctx: unknown, args: unknown) => Promise<unknown> }
  if (!fn._handler) throw new Error('registered action has no _handler')
  return fn._handler(ctx, args)
}

/** The args of the single `finalize` call made on this ctx. */
function finalizeCall(ctx: ReturnType<typeof identityCtx>) {
  const call = ctx.runMutation.mock.calls.find(([ref]) => ref === 'ref:billing.finalize')
  return call?.[1] as { userId: string, externalId: string, finalAmount?: number } | undefined
}

describe('setupAi().meteredAction', () => {
  it('rate limits, reserves, runs, then settles — in that order', async () => {
    const order: string[] = []
    const billing = makeBilling({
      reserveCredits: vi.fn(async () => {
        order.push('reserve')
        return { entityId: 'org_1', externalId: 'e', reserved: true, meterId: 'm1', value: 2 } as Reservation
      }) as never,
      settleSpend: vi.fn(async () => {
        order.push('settle')
      }) as never,
    })
    const limiter = { limit: vi.fn(async () => {
      order.push('limit')
      return { ok: true }
    }) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never, cors: { origin: 'https://app.test' } })

    const action = ai.meteredAction({
      meter: 'credits',
      cost: args => (args as { long?: boolean }).long ? 2 : 1,
      args: {},
      returns: v.object({ chargedTo: v.string(), cost: v.any() }),
      handler: async (ctx) => {
        order.push('handler')
        return { chargedTo: ctx.usage.entityId, cost: ctx.usage.cost }
      },
    })
    const result = await invoke(action, identityCtx(), { long: true })

    expect(order).toEqual(['limit', 'reserve', 'handler', 'settle'])
    expect(result).toEqual({ chargedTo: 'org_1', cost: 2 })
    expect(billing.reserveCredits).toHaveBeenCalledWith(expect.anything(), { userId: 'org_1', meter: 'credits', value: 2 })
    expect(limiter.limit).toHaveBeenCalledWith(expect.anything(), 'ai', { key: 'org_1', throws: true })
  })

  it('checks the caller as a member who spends in person before anything is counted', async () => {
    // A removed member, or an administrator impersonating one: billing refuses them.
    const refusal = backendError('forbidden', { reason: 'impersonating' })
    const billing = makeBilling({
      requireEntity: vi.fn(async () => {
        throw refusal
      }) as never,
    })
    const limiter = { limit: vi.fn(async () => ({ ok: true })) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ran' })

    await expect(invoke(action, identityCtx(), {})).rejects.toBe(refusal)
    expect(billing.requireEntity).toHaveBeenCalledWith(expect.anything(), { access: 'member', impersonation: 'refused' })
    // Nothing spent on the workspace's behalf: no limit, no reservation.
    expect(limiter.limit).not.toHaveBeenCalled()
    expect(billing.reserveCredits).not.toHaveBeenCalled()
  })

  it('releases the reservation when the result does not match `returns` — nothing charged', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({
      meter: 'credits',
      args: {},
      returns: v.string(),
      handler: async () => 42 as unknown as string,
    })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow(/does not match its `returns`/)
    expect(billing.releaseSpend).toHaveBeenCalled()
    expect(billing.settleSpend).not.toHaveBeenCalled()
  })

  it('releases the reservation when the handler throws — nothing charged', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({
      meter: 'credits',
      args: {},
      returns: v.null(),
      handler: async () => {
        throw new Error('model exploded')
      },
    })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow('model exploded')
    expect(billing.releaseSpend).toHaveBeenCalled()
    expect(billing.settleSpend).not.toHaveBeenCalled()
  })

  it('charge: start settles before running and never releases', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({
      meter: 'credits',
      charge: 'start',
      args: {},
      returns: v.null(),
      handler: async () => {
        throw new Error('upstream consumed anyway')
      },
    })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow('upstream consumed anyway')
    expect(billing.settleSpend).toHaveBeenCalled()
    expect(billing.releaseSpend).not.toHaveBeenCalled()
  })

  it('meter: false skips billing entirely but still rate-limits and requires auth', async () => {
    const billing = makeBilling()
    const limiter = { limit: vi.fn(async () => ({ ok: false, retryAfter: 4000 })) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never })
    const action = ai.meteredAction({
      meter: false,
      args: {},
      returns: v.string(),
      handler: async () => 'ran',
    })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow(/Rate limit reached. Try again in 4s/)
    expect(billing.reserveCredits).not.toHaveBeenCalled()

    const anonymous = { auth: { getUserIdentity: async () => null } }
    await expect(invoke(action, anonymous, {})).rejects.toMatchObject({ data: { code: 'unauthenticated' } })
  })

  it('refuses as rate_limited without a wait when the limiter\'s is no number', async () => {
    const billing = makeBilling()
    const limiter = { limit: vi.fn(async () => ({ ok: false, retryAfter: Number.POSITIVE_INFINITY })) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never })
    const action = ai.meteredAction({ meter: false, args: {}, returns: v.string(), handler: async () => 'ran' })

    const refusal = await invoke(action, identityCtx(), {}).catch((error: unknown) => error)
    expect(refusal).toMatchObject({ data: { code: 'rate_limited', limit: 'ai' } })
    expect((refusal as { data: Record<string, unknown> }).data).not.toHaveProperty('retryAfter')
  })

  it('carries the acting user on every ingested event (member attribution)', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })

    await invoke(action, identityCtx(), {})

    expect(billing.settleSpend).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { finalAmount: 1, metadata: { userId: 'user_1' } },
    )
  })

  it('forwards allowOverage to the spend so a pay-as-you-go meter can go negative', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({ meter: 'usage', allowOverage: true, args: {}, returns: v.string(), handler: async () => 'ok' })

    await invoke(action, identityCtx(), {})

    expect(billing.reserveCredits).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'org_1', meter: 'usage', value: 1, allowOverage: true },
    )
  })
})

describe('setupAi() finalized cost — reserve an estimate, settle the actual', () => {
  const reservation: Reservation = { entityId: 'org_1', externalId: 'ext_1', reserved: true, meter: 'credits', meterId: 'm1', value: 500 }

  function finalizedAi(overrides: Partial<Billing> = {}) {
    const billing = makeBilling({ reserveCredits: vi.fn(async () => reservation) as never, ...overrides })
    return { billing, ai: setupAi(components, { billing }) }
  }

  it('reserves the estimate, ingests the actual, and releases the remainder', async () => {
    const { billing, ai } = finalizedAi()
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: result => result.tokens },
      args: {},
      returns: v.object({ tokens: v.number() }),
      handler: async () => ({ tokens: 120 }),
    })
    const ctx = identityCtx({ released: 380, balance: 880, balanceBefore: 1000 })

    await invoke(action, ctx, {})

    // Reserved the ceiling…
    expect(billing.reserveCredits).toHaveBeenCalledWith(expect.anything(), { userId: 'org_1', meter: 'credits', value: 500 })
    // …ingested what was actually spent, against the reservation as reserved…
    expect(billing.settleSpend).toHaveBeenCalledWith(
      expect.objectContaining({}),
      expect.objectContaining({ value: 500, reserved: true }),
      expect.objectContaining({ finalAmount: 120 }),
    )
    // …and the component settles at 120, handing the other 380 back.
    expect(finalizeCall(ctx)).toEqual({ userId: 'org_1', externalId: 'ext_1', finalAmount: 120 })
  })

  it('settles at zero when the run cost nothing: the whole reservation goes back', async () => {
    const { billing, ai } = finalizedAi()
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: () => 0 },
      args: {},
      returns: v.object({}),
      handler: async () => ({}),
    })
    const ctx = identityCtx()

    await invoke(action, ctx, {})

    expect(billing.settleSpend).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ finalAmount: 0 }))
    expect(finalizeCall(ctx)).toEqual({ userId: 'org_1', externalId: 'ext_1', finalAmount: 0 })
  })

  // `finalize` is the app's code. A cost that is no amount at all must never
  // reach the balance (a NaN there makes every later guard pass), and the work
  // is done — so the reservation, the agreed ceiling, is charged and the bug
  // logged rather than the caller losing a result it already has.
  it.each([
    ['NaN', Number.NaN],
    ['negative', -3],
    ['negative infinity', Number.NEGATIVE_INFINITY],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('charges the reservation when finalize returns a %s cost', async (_label, cost) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { billing, ai } = finalizedAi()
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: () => cost },
      args: {},
      returns: v.string(),
      handler: async () => 'done',
    })
    const ctx = identityCtx()

    await expect(invoke(action, ctx, {})).resolves.toBe('done')

    expect(billing.settleSpend).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ finalAmount: 500 }))
    expect(finalizeCall(ctx)?.finalAmount).toBe(500)
    expect(error).toHaveBeenCalledWith(expect.stringContaining('is not an amount of zero or more — charging the 500 credits reserved'))
    error.mockRestore()
  })

  it('returns the result and charges the reservation when finalize throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { billing, ai } = finalizedAi()
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: () => { throw new Error('no price for this model') } },
      args: {},
      returns: v.string(),
      handler: async () => 'done',
    })
    const ctx = identityCtx()

    await expect(invoke(action, ctx, {})).resolves.toBe('done')

    expect(finalizeCall(ctx)?.finalAmount).toBe(500)
    expect(billing.releaseSpend).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ai.cost_finalize_failed'), expect.objectContaining({ message: 'no price for this model' }))
    error.mockRestore()
  })

  it('clamps a final amount above the reservation — the estimate is the ceiling', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { ai } = finalizedAi()
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: () => 900 },
      args: {},
      returns: v.object({}),
      handler: async () => ({}),
    })
    const ctx = identityCtx()

    await invoke(action, ctx, {})

    expect(finalizeCall(ctx)?.finalAmount).toBe(500)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('exceeds the 500 credits reserved'))
    warn.mockRestore()
  })

  it('settles the whole reservation when the cost is a plain number', async () => {
    const { ai } = finalizedAi()
    const action = ai.meteredAction({ meter: 'credits', cost: 500, args: {}, returns: v.string(), handler: async () => 'ok' })
    const ctx = identityCtx()

    await invoke(action, ctx, {})

    expect(finalizeCall(ctx)).toEqual({ userId: 'org_1', externalId: 'ext_1', finalAmount: 500 })
  })

  it('releases the full reservation when the provider event fails to ingest', async () => {
    const { billing, ai } = finalizedAi({
      settleSpend: vi.fn(async () => {
        throw new Error('provider down')
      }) as never,
    })
    const action = ai.meteredAction({
      meter: 'credits',
      cost: { estimate: 500, finalize: () => 10 },
      args: {},
      returns: v.object({}),
      handler: async () => ({}),
    })
    const ctx = identityCtx()

    await expect(invoke(action, ctx, {})).rejects.toThrow('provider down')
    expect(billing.releaseSpend).toHaveBeenCalledWith(expect.anything(), reservation)
    expect(finalizeCall(ctx)).toBeUndefined()
  })
})

// A metered call's cost is counted against the budget window and reserved
// against the balance. A negative one would hand window tokens back and credit
// the balance; a NaN would slip past both comparisons. Refused up front.
describe('setupAi() refuses a metered cost that is not a positive amount', () => {
  it.each([
    ['negative', -1],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('a %s cost throws before the rate limit, the budget or the reservation', async (_label, cost) => {
    const billing = makeBilling()
    const limiter = { limit: vi.fn(async () => ({ ok: true })) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget: { units: 100, period: 60_000 } })
    const action = ai.meteredAction({ meter: 'credits', cost: () => cost, args: {}, returns: v.string(), handler: async () => 'ran' })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow(/a metered call's `cost` must be a finite number above zero/)
    expect(limiter.limit).not.toHaveBeenCalled()
    expect(billing.reserveCredits).not.toHaveBeenCalled()
  })

  it('a stream start refuses the same way, before it creates a stream', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const { start } = ai.stream({ name: 'negative', meter: 'credits', cost: -5, args: {}, handler: async () => {} })
    const ctx = identityCtx()

    await expect(invoke(start, ctx, {})).rejects.toThrow(/must be a finite number above zero/)
    expect(billing.reserveCredits).not.toHaveBeenCalled()
    expect(ctx.runMutation).not.toHaveBeenCalled()
  })

  it('leaves an unmetered call’s cost alone — it moves no credits', async () => {
    const ai = setupAi(components, { billing: makeBilling() })
    const action = ai.meteredAction({ meter: false, cost: 0, args: {}, returns: v.string(), handler: async () => 'ran' })

    await expect(invoke(action, identityCtx(), {})).resolves.toBe('ran')
  })
})

describe('setupAi() finalized cost — the reservation is checked again at settle', () => {
  it('passes the reservation unchanged and the amount spent as finalAmount', async () => {
    const reservation: Reservation = { entityId: 'org_1', externalId: 'ext_1', reserved: true, meter: 'credits', meterId: 'm1', value: 40 }
    const billing = makeBilling({ reserveCredits: vi.fn(async () => reservation) as never })
    const ai = setupAi(components, { billing })
    const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 40, finalize: () => 25 }, args: {}, returns: v.object({}), handler: async () => ({}) })

    await invoke(action, identityCtx(), {})

    expect(billing.settleSpend).toHaveBeenCalledWith(
      expect.anything(),
      reservation,
      { finalAmount: 25, metadata: { userId: 'user_1' } },
    )
  })
})

describe('setupAi() budget — a fixed window over credits, per billing entity', () => {
  const budget = { units: 100, period: 60_000 }

  it('consumes the spend value from the entity window before reserving', async () => {
    const billing = makeBilling({
      reserveCredits: vi.fn(async () => (
        { entityId: 'org_1', externalId: 'e', reserved: true, meterId: 'm1', value: 30 } as Reservation
      )) as never,
    })
    const limiter = { limit: vi.fn(async () => ({ ok: true })) }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
    const action = ai.meteredAction({ meter: 'credits', cost: 30, args: {}, returns: v.string(), handler: async () => 'ok' })

    await invoke(action, identityCtx(), {})

    expect(limiter.limit).toHaveBeenNthCalledWith(2, expect.anything(), 'aiBudget', {
      key: 'org_1',
      count: 30,
      config: { kind: 'fixed window', rate: 100, period: 60_000 },
      throws: true,
    })
  })

  it('rejects the call — without reserving — once the window is spent', async () => {
    const billing = makeBilling()
    const limiter = {
      limit: vi.fn(async (_ctx: unknown, name: string) =>
        name === 'aiBudget' ? { ok: false, retryAfter: 30_000 } : { ok: true }),
    }
    const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })

    const refusal = invoke(action, identityCtx(), {})
    await expect(refusal).rejects.toThrow(/Credit budget reached — 100 credits per window. Resets in 30s/)
    await expect(refusal).rejects.toMatchObject({ data: { code: 'rate_limited', limit: 'aiBudget', retryAfter: 30_000 } })
    expect(billing.reserveCredits).not.toHaveBeenCalled()
  })

  it('refuses a single spend that could never fit the window', async () => {
    const limiter = { limit: vi.fn(async () => ({ ok: true })) }
    const ai = setupAi(components, { billing: makeBilling(), rateLimiter: limiter as never, budget })
    const action = ai.meteredAction({ meter: 'credits', cost: 500, args: {}, returns: v.string(), handler: async () => 'ok' })

    await expect(invoke(action, identityCtx(), {})).rejects.toThrow(/costs 500 credits but the budget is 100 per window/)
  })

  it('leaves unmetered actions out of the budget', async () => {
    const limiter = { limit: vi.fn(async () => ({ ok: true })) }
    const ai = setupAi(components, { billing: makeBilling(), rateLimiter: limiter as never, budget })
    const action = ai.meteredAction({ meter: false, args: {}, returns: v.string(), handler: async () => 'ok' })

    await invoke(action, identityCtx(), {})

    expect(limiter.limit).toHaveBeenCalledTimes(1)
    expect(limiter.limit).toHaveBeenCalledWith(expect.anything(), 'ai', { key: 'org_1', throws: true })
  })

  it('needs a rate limiter to enforce against', () => {
    expect(() => setupAi(components, { billing: makeBilling(), budget }))
      .toThrow(/needs a `rateLimiter`/)
  })

  describe('gives back what a call did not spend', () => {
    const window = { kind: 'fixed window', rate: 100, period: 60_000 }
    const reserving = (value: number) => makeBilling({
      reserveCredits: vi.fn(async () => (
        { entityId: 'org_1', externalId: 'e', reserved: true, meterId: 'm1', value } as Reservation
      )) as never,
    })
    const crediting = () => ({ limit: vi.fn(async () => ({ ok: true })), credit: vi.fn(async () => {}) })

    it('credits the rest of the estimate to the window it counted in', async () => {
      const limiter = crediting()
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await invoke(action, identityCtx(), {})

      expect(limiter.credit).toHaveBeenCalledTimes(1)
      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'aiBudget', { key: 'org_1', count: 18, config: window })
    })

    it('credits a budget under its own limit name', async () => {
      const limiter = crediting()
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget: { ...budget, limit: 'draftBudget' } })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await invoke(action, identityCtx(), {})

      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'draftBudget', { key: 'org_1', count: 18, config: window })
    })

    it('credits an overage spend, which reserves nothing', async () => {
      const limiter = crediting()
      const billing = makeBilling({
        reserveCredits: vi.fn(async () => ({ entityId: 'org_1', externalId: 'e', reserved: false, value: 30 } as Reservation)) as never,
      })
      const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await invoke(action, identityCtx(), {})

      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'aiBudget', { key: 'org_1', count: 18, config: window })
    })

    it.each([
      ['settles at its estimate', { estimate: 30, finalize: () => 30 }],
      ['finalizes above its estimate', { estimate: 30, finalize: () => 45 }],
      ['has a fixed cost', 30],
    ])('credits nothing for a run that %s', async (_label, cost) => {
      const limiter = crediting()
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost, args: {}, returns: v.string(), handler: async () => 'ok' })

      await invoke(action, identityCtx(), {})

      expect(limiter.credit).not.toHaveBeenCalled()
    })

    it('credits nothing under charge: \'start\', even when the run fails', async () => {
      const limiter = crediting()
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({
        meter: 'credits',
        cost: 30,
        charge: 'start',
        args: {},
        returns: v.null(),
        handler: async () => {
          throw new Error('boom')
        },
      })

      await expect(invoke(action, identityCtx(), {})).rejects.toThrow('boom')

      expect(limiter.credit).not.toHaveBeenCalled()
    })

    it('credits nothing for an unmetered action, which never counted', async () => {
      const limiter = crediting()
      const ai = setupAi(components, { billing: makeBilling(), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({
        meter: false,
        args: {},
        returns: v.null(),
        handler: async () => {
          throw new Error('boom')
        },
      })

      await expect(invoke(action, identityCtx(), {})).rejects.toThrow('boom')

      expect(limiter.credit).not.toHaveBeenCalled()
    })

    it('credits the whole estimate of a run that throws', async () => {
      const limiter = crediting()
      const billing = reserving(30)
      const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({
        meter: 'credits',
        cost: 30,
        args: {},
        returns: v.null(),
        handler: async () => {
          throw new Error('boom')
        },
      })

      await expect(invoke(action, identityCtx(), {})).rejects.toThrow('boom')

      expect(billing.releaseSpend).toHaveBeenCalledTimes(1)
      expect(limiter.credit).toHaveBeenCalledTimes(1)
      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'aiBudget', { key: 'org_1', count: 30, config: window })
    })

    it('credits the whole estimate once when the provider event never lands', async () => {
      const limiter = crediting()
      const billing = makeBilling({
        reserveCredits: reserving(30).reserveCredits,
        settleSpend: vi.fn(async () => {
          throw new Error('provider down')
        }),
      })
      const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await expect(invoke(action, identityCtx(), {})).rejects.toThrow('provider down')

      expect(limiter.credit).toHaveBeenCalledTimes(1)
      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'aiBudget', { key: 'org_1', count: 30, config: window })
    })

    it('credits the cost of a call the balance refuses, and rethrows the refusal', async () => {
      const limiter = crediting()
      const billing = makeBilling({
        reserveCredits: vi.fn(async () => {
          throw new Error('Insufficient credits')
        }) as never,
      })
      const ai = setupAi(components, { billing, rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: 30, args: {}, returns: v.string(), handler: async () => 'ok' })

      await expect(invoke(action, identityCtx(), {})).rejects.toThrow('Insufficient credits')

      expect(limiter.credit).toHaveBeenCalledWith(expect.anything(), 'aiBudget', { key: 'org_1', count: 30, config: window })
    })

    it('leaves a limiter without credit as it was', async () => {
      const limiter = { limit: vi.fn(async () => ({ ok: true })) }
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await expect(invoke(action, identityCtx(), {})).resolves.toBe('ok')
    })

    it('never fails a settled run over a credit that did not land', async () => {
      const limiter = { limit: vi.fn(async () => ({ ok: true })), credit: vi.fn(async () => {
        throw new Error('limiter down')
      }) }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const ctx = identityCtx()
      const ai = setupAi(components, { billing: reserving(30), rateLimiter: limiter as never, budget })
      const action = ai.meteredAction({ meter: 'credits', cost: { estimate: 30, finalize: () => 12 }, args: {}, returns: v.string(), handler: async () => 'ok' })

      await expect(invoke(action, ctx, {})).resolves.toBe('ok')

      expect(finalizeCall(ctx)).toMatchObject({ finalAmount: 12 })
      warn.mockRestore()
    })
  })
})

describe('setupAi() low-balance hooks', () => {
  const events: CreditsBalanceEvent[] = []
  const hooks = {
    'credits:low': (_ctx: unknown, event: CreditsBalanceEvent) => {
      events.push(event)
    },
  }

  async function spend(outcome: Partial<FinalizeOutcome>) {
    events.length = 0
    const ai = setupAi(components, { billing: makeBilling(), credits: { lowBalanceThreshold: 100 }, hooks })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })
    await invoke(action, identityCtx(outcome), {})
    return events
  }

  it('fires once on the crossing, then stays quiet below the threshold', async () => {
    expect(await spend({ balanceBefore: 101, balance: 99 })).toEqual([
      expect.objectContaining({ entityId: 'org_1', userId: 'user_1', balance: 99, previousBalance: 101, spent: 2, threshold: 100 }),
    ])
    // The next spend starts below the line — the crossing already happened.
    expect(await spend({ balanceBefore: 99, balance: 97 })).toEqual([])
    // Landing exactly on the threshold counts as crossing it.
    expect(await spend({ balanceBefore: 105, balance: 100 })).toHaveLength(1)
    // Still above it: nothing.
    expect(await spend({ balanceBefore: 200, balance: 150 })).toEqual([])
  })

  it('fires credits:exhausted when the balance crosses zero', async () => {
    const seen: string[] = []
    const ai = setupAi(components, {
      billing: makeBilling(),
      credits: { lowBalanceThreshold: 100 },
      hooks: { 'credits:low': () => seen.push('low'), 'credits:exhausted': () => seen.push('exhausted') },
    })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })

    // One spend can cross both lines at once; each fires once.
    await invoke(action, identityCtx({ balanceBefore: 105, balance: -2 }), {})
    expect(seen).toEqual(['low', 'exhausted'])

    // An entity already under the threshold only crosses zero.
    seen.length = 0
    await invoke(action, identityCtx({ balanceBefore: 3, balance: -2 }), {})
    expect(seen).toEqual(['exhausted'])

    // And once it is negative, nothing fires again.
    seen.length = 0
    await invoke(action, identityCtx({ balanceBefore: -2, balance: -5 }), {})
    expect(seen).toEqual([])
  })

  it('records each crossing on the shared event path, for the entity, hooks or not', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing, credits: { lowBalanceThreshold: 100 } })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })
    await invoke(action, identityCtx({ balanceBefore: 105, balance: -2 }), {})
    expect(billing.recordEvent).toHaveBeenCalledWith(expect.anything(), 'org_1', { type: 'billing.credits_low', data: { balance: -2, threshold: 100, meter: 'credits' } })
    expect(billing.recordEvent).toHaveBeenCalledWith(expect.anything(), 'org_1', { type: 'billing.credits_exhausted', data: { balance: -2, meter: 'credits' } })
    // Without a threshold only the balance's end is recorded; staying below it, nothing.
    const quiet = makeBilling()
    const spender = setupAi(components, { billing: quiet }).meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })
    await invoke(spender, identityCtx({ balanceBefore: 150, balance: 90 }), {})
    await invoke(spender, identityCtx({ balanceBefore: -2, balance: -5 }), {})
    expect(quiet.recordEvent).not.toHaveBeenCalled()
  })

  it('never fails a settled spend because a hook threw', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const ai = setupAi(components, {
      billing: makeBilling(),
      credits: { lowBalanceThreshold: 100 },
      hooks: {
        'credits:low': () => {
          throw new Error('notification service down')
        },
      },
    })
    const action = ai.meteredAction({ meter: 'credits', args: {}, returns: v.string(), handler: async () => 'ok' })

    await expect(invoke(action, identityCtx({ balanceBefore: 101, balance: 99 }), {})).resolves.toBe('ok')
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Credit balance hook failed'), expect.any(Error))
    error.mockRestore()
  })
})

describe('setupAi().stream', () => {
  it('rejects duplicate stream names', () => {
    const ai = setupAi(components, { billing: makeBilling() })
    const definition = { name: 'echo', meter: false as const, args: {}, handler: async () => {} }
    ai.stream(definition)
    expect(() => ai.stream(definition)).toThrow(/Duplicate ai.stream name/)
  })

  it('creates the stream with the wait after which nobody can open it: five minutes, the app\'s `streamTimeout`, or none', async () => {
    const waits = async (meter: 'credits' | false, options: { streamTimeout?: number | false }) => {
      const ctx = identityCtx()
      const { start } = setupAi(components, { billing: makeBilling(), ...options }).stream({ name: 'timed', meter, args: {}, handler: async () => {} })
      expect(await invoke(start, ctx, {})).toEqual({ streamId: 'stream_1' })
      // One write makes the request, its stream and its timer: nothing else is armed.
      expect(ctx.scheduler.runAfter).not.toHaveBeenCalled()
      return (ctx.runMutation.mock.calls.find(([ref]) => ref === 'ref:ai.createRequest')![1] as { expireAfter?: number }).expireAfter
    }
    expect(await waits('credits', {})).toBe(5 * 60 * 1000)
    expect(await waits(false, {})).toBe(5 * 60 * 1000)
    expect(await waits('credits', { streamTimeout: 30_000 })).toBe(30_000)
    expect(await waits('credits', { streamTimeout: false })).toBeUndefined()
  })

  it('keeps a stream\'s text for as long as `streamRetention` says, never past the 30 days an export counts on', () => {
    for (const streamRetention of [0, -1, Number.NaN, 31 * 24 * 60 * 60 * 1000]) {
      expect(() => setupAi(components, { billing: makeBilling(), streamRetention } as never)).toThrow(/at most 30 days/)
    }
  })

  it('gives the credits back when the stream cannot be created', async () => {
    const billing = makeBilling()
    const ai = setupAi(components, { billing })
    const ctx = identityCtx()
    const run = ctx.runMutation.getMockImplementation() as (ref: unknown, ...rest: unknown[]) => Promise<unknown>
    ctx.runMutation.mockImplementation((async (ref: unknown, ...rest: unknown[]) => {
      if (ref === 'ref:ai.createRequest') throw new Error('write conflict')
      return run(ref, ...rest)
    }) as never)

    await expect(invoke(ai.stream({ name: 'uncreated', meter: 'credits', args: {}, handler: async () => {} }).start, ctx, {})).rejects.toThrow('write conflict')
    expect(billing.releaseSpend).toHaveBeenCalledOnce()
  })
})

describe('the release of a run that settles in another function', () => {
  const armed = async (reserved: boolean, options: { streamTimeout?: number | false } = {}, ctx = identityCtx()) => {
    const { armRelease } = createMetering(createAiContext(components, { billing: makeBilling(), ...options }))
    await armRelease(ctx as never, { entityId: 'org_1', externalId: 'ext_1', reserved, value: 1 })
    return ctx
  }

  it('is armed for five minutes and kept with the reservation, whose settle cancels it', async () => {
    const ctx = await armed(true)
    expect(ctx.scheduler.runAfter).toHaveBeenCalledWith(5 * 60 * 1000, 'ref:billing.release', { userId: 'org_1', externalId: 'ext_1' })
    expect(ctx.runMutation).toHaveBeenCalledWith('ref:billing.attachReleaseJob', { userId: 'org_1', externalId: 'ext_1', jobId: 'job_1' })
  })

  it('is not armed when nothing is held, or with `streamTimeout: false`', async () => {
    expect((await armed(false)).scheduler.runAfter).not.toHaveBeenCalled()
    expect((await armed(true, { streamTimeout: false })).scheduler.runAfter).not.toHaveBeenCalled()
  })

  it('fails nothing when it cannot be armed: the hold lapses by itself', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = identityCtx()
    ctx.scheduler.runAfter = vi.fn(async () => {
      throw new Error('scheduling refused')
    }) as never
    await armed(true, {}, ctx)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Could not schedule the reservation release'), expect.any(Error))
    warn.mockRestore()
  })
})

describe('priceTokens', () => {
  const prices = {
    'fast-1': { input: 3, output: 15, per: 1_000_000 },
    'deep-1': { input: 15, output: 75, cachedInput: 1.5, per: 1_000_000 },
    'per-token': { input: 1, output: 2 },
  }

  it('prices input and output at the model\'s rates', () => {
    expect(priceTokens({ model: 'per-token', input: 10, output: 5 }, prices)).toBe(20)
    expect(priceTokens({ model: 'fast-1', input: 1_000_000, output: 0 }, prices)).toBe(3)
    expect(priceTokens({ model: 'fast-1', input: 12_000, output: 800 }, prices)).toBeCloseTo(0.048, 6)
  })

  it('bills cached input at its own rate, or as plain input when unpriced', () => {
    // deep-1 prices cache reads at a tenth of fresh input.
    expect(priceTokens({ model: 'deep-1', input: 0, output: 0, cachedInput: 1_000_000 }, prices)).toBe(1.5)
    // fast-1 has no cached rate — those tokens are ordinary input.
    expect(priceTokens({ model: 'fast-1', input: 500_000, output: 0, cachedInput: 500_000 }, prices)).toBe(3)
  })

  it('bills input written to the cache at its own rate, or as plain input when unpriced', () => {
    const usage = { input: 100_000, output: 0, cachedInput: 200_000, cacheWrite: 400_000 }
    const cached = { ...prices, 'deep-1': { ...prices['deep-1'], cacheWrite: 18.75 } }
    expect(priceTokens({ model: 'deep-1', ...usage }, cached)).toBeCloseTo(1.5 + 0.3 + 7.5, 9)
    expect(priceTokens({ model: 'deep-1', ...usage }, prices)).toBeCloseTo(1.5 + 0.3 + 6, 9)
  })

  it('takes a table-wide `per` and lets an entry override it', () => {
    const table = { a: { input: 2, output: 4 }, b: { input: 2, output: 4, per: 1_000 } }
    expect(priceTokens({ model: 'a', input: 1_000_000, output: 0 }, table, { per: 1_000_000 })).toBe(2)
    expect(priceTokens({ model: 'b', input: 1_000, output: 0 }, table, { per: 1_000_000 })).toBe(2)
  })

  it('rounds and floors only when asked', () => {
    const usage = { model: 'fast-1', input: 12_000, output: 800 }
    expect(priceTokens(usage, prices, { round: 'up' })).toBe(1)
    expect(priceTokens(usage, prices, { round: 'nearest' })).toBe(0)
    expect(priceTokens(usage, prices, { minimum: 1 })).toBe(1)
  })

  it('refuses to price an unknown model rather than charging nothing', () => {
    expect(() => priceTokens({ model: 'mystery', input: 1, output: 1 }, prices))
      .toThrow(/no price for model 'mystery'/)
    expect(() => priceTokens({ model: 'a', input: 1, output: 1 }, { a: { input: 1, output: 1, per: 0 } }))
      .toThrow(/must be a positive number of tokens/)
  })

  it('is pure — the same usage always prices the same', () => {
    const usage = { model: 'deep-1', input: 3_000, output: 1_200, cachedInput: 900 }
    expect(priceTokens(usage, prices)).toBe(priceTokens(usage, prices))
    expect(usage).toEqual({ model: 'deep-1', input: 3_000, output: 1_200, cachedInput: 900 })
  })
})
