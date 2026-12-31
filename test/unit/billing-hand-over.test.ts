import { afterEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'
import type { BillingContext } from '../../src/convex/billing/context'
import { createHandOver } from '../../src/convex/billing/hand-over'
import { BillingHttpError } from '../../src/convex/billing/providers/types'

// Billing's part of a workspace that changed hands: the provider's customer
// takes its owner's address, from an action of its own, so the workspace is
// theirs whatever the provider answers.

interface Setup {
  billTo?: 'user' | 'workspace'
  customerId?: string | null
  owner?: { email: string, name: string, emailVerified: boolean } | null
  customers?: Array<{ provider: string, customerId: string }>
  /** What the provider answers; `null` for one with no way to change a customer. */
  move?: (() => Promise<void>) | null
}

const GRACE = { email: 'grace@acme.dev', name: 'Grace', emailVerified: true }

function handOverOf({ billTo = 'workspace', customerId = 'cus_1', owner = GRACE, customers = [{ provider: 'polar', customerId: 'cus_1' }], move = async () => {} }: Setup = {}) {
  const moved = move && vi.fn(move)
  const later = vi.fn(async () => {})
  const context = {
    adapter: { name: 'polar', client: () => ({ customers: moved ? { handOver: moved } : {} }) },
    billTo,
    components: { backend: { adapter: { findOne: 'findOne' }, records: { customersOf: 'customersOf' } } },
    reads: { customerId: async () => customerId },
  } as unknown as BillingContext
  const billing = createHandOver(context, { profileOf: async () => owner && { owner } } as never, { later } as never)
  const ctx = { runQuery: async (reference: string) => reference === 'findOne' ? { email: 'ada@acme.dev' } : customers } as never
  return { ...billing, ctx, later, moved, run: () => billing.handOver(ctx, { entityId: 'w1', from: 'ada' }) }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a workspace that changed hands', () => {
  it('queues its customer\'s hand-over, when billing has one of it', async () => {
    const paid = handOverOf()
    await paid.ownerChanged(paid.ctx, { entityId: 'w1', from: 'ada' })
    expect(paid.later).toHaveBeenCalledExactlyOnceWith(paid.ctx, expect.anything(), { entityId: 'w1', from: 'ada' })
    expect(getFunctionName((paid.later.mock.calls as unknown[][])[0]![1] as never)).toBe('billing:handOverCustomer')
    for (const setup of [{ customerId: null }, { billTo: 'user' }] satisfies Setup[]) {
      const none = handOverOf(setup)
      await none.ownerChanged(none.ctx, { entityId: 'w1', from: 'ada' })
      expect(none.later).not.toHaveBeenCalled()
    }
  })

  it('puts its owner of that moment on its customers at the provider in use', async () => {
    const { run, moved } = handOverOf({ customers: [{ provider: 'stripe', customerId: 'cus_old' }, { provider: 'polar', customerId: 'cus_1' }, { provider: 'polar', customerId: 'cus_2' }] })
    await run()
    const to = { email: 'grace@acme.dev', name: 'Grace', from: 'ada@acme.dev' }
    expect(moved!.mock.calls).toEqual([['cus_1', to], ['cus_2', to]])
  })

  it.each<[string, Setup]>([
    ['a provider that knows a customer by the address', { move: null }],
    ['an owner whose address nobody confirmed', { owner: { ...GRACE, emailVerified: false } }],
    ['a workspace deleted since', { owner: null }],
  ])('asks nothing for %s', async (_what, setup) => {
    const { run, moved } = handOverOf(setup)
    await expect(run()).resolves.toBeUndefined()
    if (moved) expect(moved).not.toHaveBeenCalled()
  })

  it('logs a refusal the provider would repeat, naming the customer and no address, and goes on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { run, moved } = handOverOf({ customers: [{ provider: 'polar', customerId: 'cus_1' }, { provider: 'polar', customerId: 'cus_2' }], move: async () => {
      throw new BillingHttpError('polar', 'customer hand-over', 422)
    } })
    await run()
    expect(moved).toHaveBeenCalledTimes(2)
    const line = warn.mock.calls.flat().map(String).join('\n')
    expect(line).toContain('billing.customer_not_handed_over')
    expect(line).toContain('cus_1')
    expect(line).not.toContain('@')
  })

  it('throws any other failure, for the queue to retry', async () => {
    const down = handOverOf({ move: async () => {
      throw new BillingHttpError('polar', 'customer hand-over', 503)
    } })
    await expect(down.run()).rejects.toThrow()
  })
})
