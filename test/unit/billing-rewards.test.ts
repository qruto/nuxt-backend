import { describe, expect, it, vi } from 'vitest'
import { backendError } from '#hub/errors'
import { createRewards } from '../../src/convex/billing/rewards'

// A referral's pack is the credit ledger's grant: a deployment whose provider
// key is gone still gives it.

describe('the referral reward in credits', () => {
  it('grants the pack on the ledger once per referral, with no provider key', async () => {
    const grantCredits = Symbol('grantCredits')
    const runMutation = vi.fn(async () => ({ granted: true }))
    const rewards = createRewards({
      billTo: 'workspace',
      config: {},
      components: { backend: { adapter: {}, ledger: { grantCredits } } },
      adapter: { catalog: { packs: { credits500: { name: '500 credits', price: 2000, credits: { meter: 'credits', units: 500 } } } } },
      requireProviderAccess: () => {
        throw backendError('unavailable', { service: 'billing', reason: 'not_configured' })
      },
    } as never, {} as never, {} as never, {} as never, {} as never)
    await rewards.grantPack({ runMutation } as never, { referralId: 'ref_1', to: { userId: 'ada', entityId: 'ws_1', email: 'delivered@resend.dev' }, pack: 'credits500' })
    expect(runMutation).toHaveBeenCalledExactlyOnceWith(grantCredits, { userId: 'ws_1', meterId: 'credits', amount: 500, externalId: 'referral:ref_1', source: 'pack', rollover: true })
  })
})
