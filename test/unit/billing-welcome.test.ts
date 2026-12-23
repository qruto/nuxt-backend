import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { backendError } from '#hub/errors'
import type { BillingContext } from '../../src/convex/billing/context'
import { createWelcomeCredits, welcomeKey } from '../../src/convex/billing/welcome'
import { keyedHash } from '../../src/convex/core/secrets'
import { sha256Hex } from '../../src/convex/core/tokens'

// The welcome grant's every outcome, over stand-ins for the ledger and the
// cache: who it is claimed for, what it gives, what it leaves alone, what it
// retries (by throwing) and what it only logs. The grant end to end, on the
// fake provider, is test/convex-component/billing-welcome-credits.test.ts.

const WELCOME = { meter: 'credits', units: 8 }
const OWNER = { userId: 'u_1', email: 'Ada.Lovelace+work@Example.com' }

function welcome(options: { grant?: typeof WELCOME | null, deleting?: boolean, claimed?: boolean, refund?: () => Promise<boolean>, queue?: () => Promise<void> } = {}) {
  const refund = vi.fn(options.refund ?? (async () => true))
  const queueWelcome = vi.fn(options.queue ?? (async () => {}))
  const runMutation = vi.fn(async () => options.claimed ?? true)
  const context = {
    catalogIds: options.grant === null ? {} : { welcome: options.grant ?? WELCOME },
    entityDeleting: async () => options.deleting ?? false,
    cache: { claimWelcome: 'ref:claimWelcome' },
  } as unknown as BillingContext
  const scheduler = { runAfter: vi.fn() }
  const ctx = { runMutation, scheduler } as never
  return { ...createWelcomeCredits(context, { refund }, { queueWelcome }), ctx, scheduler, refund, queueWelcome, runMutation }
}

beforeEach(() => vi.stubEnv('AUTH_SECRET', '200:current-secret,100:older-secret'))
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('queueing the welcome grant', () => {
  it('claims the owner\'s one grant by their address\'s hash, tags and dots out, then queues it', async () => {
    const credits = welcome()
    await credits.queue(credits.ctx, 'ws_1', OWNER)
    expect(credits.runMutation).toHaveBeenCalledWith('ref:claimWelcome', { address: await keyedHash('current-secret', 'welcome:adalovelace@example.com'), previous: [await keyedHash('older-secret', 'welcome:adalovelace@example.com'), await sha256Hex('adalovelace@example.com')], entityId: 'ws_1' })
    expect(credits.queueWelcome).toHaveBeenCalledWith(credits.ctx, 'ws_1')
  })

  it('queues nothing for an owner with no address', async () => {
    const credits = welcome()
    await credits.queue(credits.ctx, 'ws_1', { userId: 'u_1', email: '' })
    expect(credits.runMutation).not.toHaveBeenCalled()
    expect(credits.queueWelcome).not.toHaveBeenCalled()
  })

  it('queues nothing once another entity of the person holds it, or without a grant in the catalog', async () => {
    const taken = welcome({ claimed: false })
    await taken.queue(taken.ctx, 'ws_2', OWNER)
    expect(taken.queueWelcome).not.toHaveBeenCalled()
    const none = welcome({ grant: null })
    await none.queue(none.ctx, 'ws_1', OWNER)
    expect(none.runMutation).not.toHaveBeenCalled()
  })

  it('never fails the start it follows', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const refused = welcome({ queue: () => Promise.reject(new Error('workpool unavailable')) })
    await expect(refused.queue(refused.ctx, 'ws_1', OWNER)).resolves.toBeUndefined()
    expect(error.mock.calls.flat().join('\n')).toContain('billing.welcome_credits_unqueued')
  })
})

describe('the welcome grant', () => {
  it('grants the catalog\'s units keyed by the entity, and schedules nothing after: the ledger wrote the balance with the grant', async () => {
    const credits = welcome()
    expect(await credits.run(credits.ctx, 'ws_1')).toBe('granted')
    expect(credits.refund).toHaveBeenCalledWith(credits.ctx, { userId: 'ws_1', meter: 'credits', value: 8, externalId: 'welcome:ws_1', metadata: { reason: 'welcome' } })
    expect(credits.scheduler.runAfter).not.toHaveBeenCalled()
    expect(welcomeKey('ws_1')).toBe('welcome:ws_1')
  })

  it('answers granted_before when the ledger held the grant already', async () => {
    const credits = welcome({ refund: async () => false })
    expect(await credits.run(credits.ctx, 'ws_1')).toBe('granted_before')
  })

  it('gives nothing without a grant in the catalog, or to an entity being erased', async () => {
    for (const [options, outcome] of [[{ grant: null }, 'none'], [{ deleting: true }, 'gone']] as const) {
      const credits = welcome(options)
      expect(await credits.run(credits.ctx, 'ws_1')).toBe(outcome)
      expect(credits.refund).not.toHaveBeenCalled()
    }
  })

  it('throws a refusal, for the workpool to retry', async () => {
    const refused = backendError('unavailable', { service: 'billing', reason: 'provider_refused' })
    const credits = welcome({ refund: () => Promise.reject(refused) })
    await expect(credits.run(credits.ctx, 'ws_1')).rejects.toBe(refused)
  })
})
