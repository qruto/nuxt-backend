import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { BillingContext } from '../../src/convex/billing/context'
import { createLedgerMirror, MIRROR_BATCH, MIRROR_RETRY_MS } from '../../src/convex/billing/ledger-mirror'
import { BillingHttpError } from '../../src/convex/billing/providers/types'

// The meter mirror (billing/ledger-mirror.ts) against a stubbed component
// and provider: which spends it queues, what one batch sends and marks,
// and when the runner is to run again.

vi.mock('convex/server', async original => ({ ...await original<typeof import('convex/server')>(), createFunctionHandle: async () => 'function://runner' }))

const records = { unmirroredUsage: 'unmirroredUsage', markMirrored: 'markMirrored' }
const NOW = Date.UTC(2027, 0, 10)

let ingest: ReturnType<typeof vi.fn>
let pending: Array<{ id: string, entityId: string, externalId: string, customerId: string, meterId: string, name: string, amount: number, at: number, metadata?: Record<string, string | number | boolean> }>
let calls: Array<[string, Record<string, unknown>]>

const contextOf = (meters: boolean, { client = () => ({ usage: { ingest } }), accessToken = 'polar_oat_fake' as string | undefined } = {}) => ({
  accessToken,
  adapter: { name: 'polar', capabilities: { meters }, client },
  components: { backend: { records } },
  // The meter sums its own property, which the mirror sends with each record.
  creditMeters: { credits: { meterId: 'mtr_credits', eventName: 'ai_tokens', property: 'amount' } },
}) as unknown as BillingContext

const ctx = {
  runQuery: async (reference: string, args: Record<string, unknown>) => {
    calls.push([reference, args])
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

const row = (index: number) => ({ id: `row${index}`, entityId: 'w1', externalId: `s${index}`, customerId: 'cus_1', meterId: 'mtr_credits', name: 'ai_spend', amount: 3, at: NOW - index })

describe('the meter mirror', () => {
  test('names the provider and the runner of a spend\'s overage, where the provider has meters', async () => {
    expect(await createLedgerMirror(contextOf(true)).target()).toEqual({ provider: 'polar', runner: 'function://runner' })
    expect(await createLedgerMirror(contextOf(false)).target()).toBeUndefined()
    expect(calls).toEqual([])
  })

  test('sends a batch as usage records by the entity and the spend\'s id, marks it, and runs again at once after a full batch', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = [row(1), row(2)]
    expect(await mirror.mirrorBatch(ctx)).toBeNull()
    expect(ingest).toHaveBeenCalledWith([{ id: 'w1:s1', customerId: 'cus_1', meter: 'ai_tokens', property: 'amount', units: 3, at: NOW - 1 }, { id: 'w1:s2', customerId: 'cus_1', meter: 'ai_tokens', property: 'amount', units: 3, at: NOW - 2 }])
    expect(calls.find(([reference]) => reference === 'markMirrored')?.[1]).toEqual({ ids: ['row1', 'row2'] })
    pending = Array.from({ length: MIRROR_BATCH + 5 }, (_, index) => row(index))
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW)
  })

  test('sends what the spend said of itself with it', async () => {
    pending = [{ ...row(1), metadata: { userId: 'ada', pages: 3 } }]
    await createLedgerMirror(contextOf(true)).mirrorBatch(ctx)
    expect(ingest).toHaveBeenCalledWith([expect.objectContaining({ id: 'w1:s1', units: 3, metadata: { userId: 'ada', pages: 3 } })])
  })

  test('leaves a batch the provider may take later pending, tried again in 10 minutes; sets a spend it refuses for good aside', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = [row(1)]
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ingest.mockRejectedValueOnce(new BillingHttpError('stripe', 'usage report', 503))
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW + MIRROR_RETRY_MS)
    expect(calls.some(([reference]) => reference === 'markMirrored')).toBe(false)
    ingest.mockRejectedValueOnce(new BillingHttpError('stripe', 'usage report', 400))
    expect(await mirror.mirrorBatch(ctx)).toBeNull()
    expect(calls.filter(([reference]) => reference === 'markMirrored').map(([, args]) => args)).toEqual([{ ids: ['row1'], refused: true }])
  })

  // A3c1 review: a token without the scope, or a meter gone, set every spend aside as refused for good, one by one.
  test.each([401, 403, 404])('leaves every spend pending on a %i, which says nothing of the spends, and tries again in 10 minutes', async (status) => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = Array.from({ length: 4 }, (_, index) => row(index))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ingest.mockRejectedValue(new BillingHttpError('polar', 'usage report', status))
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW + MIRROR_RETRY_MS)
    // One send, never split: the batch waits whole.
    expect(ingest).toHaveBeenCalledTimes(1)
    expect(calls.some(([reference]) => reference === 'markMirrored')).toBe(false)
  })

  // A3c: a batch refused for good stayed pending, and the next run sent the same batch: one bad spend held back every spend after it, for good.
  test('finds the one spend of a batch the provider refuses for good, sets it aside, and sends the rest', async () => {
    const mirror = createLedgerMirror(contextOf(true))
    pending = Array.from({ length: 8 }, (_, index) => row(index))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ingest.mockImplementation(async (sent: Array<{ id: string }>) => {
      if (sent.some(each => each.id === 'w1:s5')) throw new BillingHttpError('stripe', 'usage report', 400)
    })
    expect(await mirror.mirrorBatch(ctx)).toBeNull()
    const marked = calls.filter(([reference]) => reference === 'markMirrored').map(([, args]) => args as { ids: string[], refused?: boolean })
    expect(marked.filter(each => each.refused).flatMap(each => each.ids)).toEqual(['row5'])
    expect(marked.filter(each => !each.refused).flatMap(each => each.ids).sort()).toEqual(['row0', 'row1', 'row2', 'row3', 'row4', 'row6', 'row7'])
    // Halves down to the one: never more sends than twice the depth past the first.
    expect(ingest.mock.calls.length).toBeLessThanOrEqual(1 + 2 * Math.ceil(Math.log2(8)))
  })

  test('asks nothing of the provider while a spend settles: one that cannot even be built leaves the spend queued, and the runner tries again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const mirror = createLedgerMirror(contextOf(true, { client: () => {
      throw new Error('no client')
    } }))
    expect(await mirror.target()).toEqual({ provider: 'polar', runner: 'function://runner' })
    pending = [row(1)]
    expect(await mirror.mirrorBatch(ctx)).toBe(NOW + MIRROR_RETRY_MS)
    expect(calls.filter(([reference]) => reference === 'markMirrored')).toHaveLength(0)
    expect(error).toHaveBeenCalledOnce()
    error.mockRestore()
  })

  test('does nothing where the provider has no meters, or nothing waits', async () => {
    expect(await createLedgerMirror(contextOf(false)).mirrorBatch(ctx)).toBeNull()
    expect(await createLedgerMirror(contextOf(true)).mirrorBatch(ctx)).toBeNull()
    expect(ingest).not.toHaveBeenCalled()
  })
})
