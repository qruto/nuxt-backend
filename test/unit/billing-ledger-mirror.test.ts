import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { BillingContext } from '../../src/convex/billing/context'
import { createLedgerMirror, MIRROR_BATCH, MIRROR_RETRY_MS } from '../../src/convex/billing/ledger-mirror'
import { ProviderHttpError } from '../../src/convex/billing/providers/types'

// The meter mirror (billing/ledger-mirror.ts) against a stubbed component
// and provider: which spends it queues, what one batch sends and marks,
// and when the runner is to run again.

vi.mock('convex/server', async original => ({ ...await original<typeof import('convex/server')>(), createFunctionHandle: async () => 'function://runner' }))

const records = { customerOf: 'customerOf', recordUsage: 'recordUsage', unmirroredUsage: 'unmirroredUsage', markMirrored: 'markMirrored' }
const NOW = Date.UTC(2027, 0, 10)

let ingest: ReturnType<typeof vi.fn>
let pending: Array<{ externalId: string, customerId: string, name: string, amount: number, at: number }>
let calls: Array<[string, Record<string, unknown>]>

const contextOf = (meters: boolean) => ({
  adapter: { name: 'stripe', capabilities: { meters }, client: () => ({ usage: { ingest } }) },
  components: { backend: { records } },
}) as unknown as BillingContext

const ctx = {
  runQuery: async (reference: string, args: Record<string, unknown>) => {
    calls.push([reference, args])
    if (reference === 'customerOf') return args.entityId === 'w1' ? 'cus_1' : null
    return pending.slice(0, Number(args.limit))
  },
  runMutation: async (reference: string, args: Record<string, unknown>) => {
    calls.push([reference, args])
    return null
  },
} as never

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  ingest = vi.fn(async () => {})
  pending = []
  calls = []
  return () => {
    vi.useRealTimers()
  }
})

const spend = (userId: string) => ({ userId, meterId: 'credits', name: 'ai_tokens', amount: 3, externalId: `spend-${userId}` })
const row = (index: number) => ({ externalId: `s${index}`, customerId: 'cus_1', name: 'ai_tokens', amount: 3, at: NOW - index })

describe('the meter mirror', () => {
  test('queues a spend under the entity\'s customer where the provider has meters; one of an entity it does not know, or with no meters, stays here', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    await mirror.recordSpend(ctx, spend('w1'))
    await mirror.recordSpend(ctx, spend('w2'))
    await createLedgerMirror(contextOf(false)).recordSpend(ctx, spend('w1'))
    expect(calls.filter(([reference]) => reference === 'recordUsage').map(([, args]) => args.mirror)).toEqual([{ customerId: 'cus_1', runner: 'function://runner' }, undefined, undefined])
    // No meters: the customer is not even looked up.
    expect(calls.filter(([reference]) => reference === 'customerOf')).toHaveLength(2)
  })

  test('sends a batch as usage records by the spend\'s id, marks it, and runs again at once after a full batch', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = [row(1), row(2)]
    expect(await mirror.mirrorBatch(ctx)).toBeNull()
    expect(ingest).toHaveBeenCalledWith([{ id: 's1', customerId: 'cus_1', meter: 'ai_tokens', units: 3, at: NOW - 1 }, { id: 's2', customerId: 'cus_1', meter: 'ai_tokens', units: 3, at: NOW - 2 }])
    expect(calls.find(([reference]) => reference === 'markMirrored')?.[1]).toEqual({ externalIds: ['s1', 's2'] })
    pending = Array.from({ length: MIRROR_BATCH + 5 }, (_, index) => row(index))
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW)
  })

  test('leaves a refused batch pending: tried again in 10 minutes when the provider may take it later, never when it refused it for good', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = [row(1)]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ingest.mockRejectedValueOnce(new ProviderHttpError('stripe', 'usage report', 503))
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW + MIRROR_RETRY_MS)
    ingest.mockRejectedValueOnce(new ProviderHttpError('stripe', 'usage report', 400))
    expect(await mirror.mirrorBatch(ctx)).toBeNull()
    expect(calls.some(([reference]) => reference === 'markMirrored')).toBe(false)
  })

  test('does nothing where the provider has no meters, or nothing waits', async () => {
    expect(await createLedgerMirror(contextOf(false)).mirrorBatch(ctx)).toBeNull()
    expect(await createLedgerMirror(contextOf(true)).mirrorBatch(ctx)).toBeNull()
    expect(ingest).not.toHaveBeenCalled()
  })
})
