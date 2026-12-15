/// <reference types="vite/client" />
import { afterAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, internalActionGeneric, makeFunctionReference } from 'convex/server'
import { v } from 'convex/values'
import type { TestConvex } from 'convex-test'
import type { BillingCatalog } from '#hub/catalog'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import type { Backend } from 'nuxt-backend/server'
import { asUser, defineBackendTestApp, seedBilling } from 'nuxt-backend/test'
import { registrationBackend } from '../helpers/registration-backend'

// The credit ledger is the package's own: an app that gives credits away
// with no billing provider connected (no BILLING_* variable at all) spends,
// grants, refunds and reads them like any other. Through the scaffold an
// app gets, each call as the app makes it.

const SCAFFOLD = '../fixtures/registration/backend/'

vi.mock('../fixtures/registration/backend/billing.catalog', () => ({ default: {
  meters: { credits: { property: 'amount' } },
  plans: {
    free: { name: 'Free', prices: { month: 0 }, credits: { meter: 'credits', units: 8, once: true } },
    pro: { name: 'Pro', prices: { month: 1200 }, credits: { meter: 'credits', units: 500 } },
  },
} satisfies BillingCatalog }))

// AI on, as the app's backend.ts turns it on.
vi.mock('../fixtures/registration/backend/config.generated', async (original) => {
  const { config } = await original<{ config: object }>()
  return { config: { ...config, ai: {} } }
})

for (const name of ['BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET', 'BILLING_PROVIDER']) vi.stubEnv(name, undefined)
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'ledger-alone-secret-0123456789abcdefghijklmnopq')

const ran = vi.fn()
const own = async () => {
  const { ai, billing } = await registrationBackend<Backend>()
  type LedgerCall = (ctx: never, args: { userId: string, value: number }) => Promise<unknown>
  const ledger = (call: LedgerCall) => internalActionGeneric({
    args: { userId: v.string(), value: v.number() },
    handler: async (ctx, args) => {
      await call(ctx as never, args)
    },
  })
  return {
    draw: ai.meteredAction({ meter: 'credits', cost: 3, args: {}, returns: v.string(), handler: async () => {
      ran()
      return 'a strip'
    } }),
    spend: ledger((ctx, args) => billing.spendCredits(ctx, { ...args, meter: 'credits' })),
    spendPast: ledger((ctx, args) => billing.spendCredits(ctx, { ...args, meter: 'credits', allowOverage: true })),
    refund: ledger((ctx, args) => billing.refundCredits(ctx, { ...args, meter: 'credits' })),
  }
}

const testApp = defineBackendTestApp(defineSchema({}), {
  ...import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts']),
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
  [`${SCAFFOLD}strips.ts`]: own,
})

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const { testKit } = (componentsGeneric() as unknown as { backend: { testKit: { putRecord: FunctionReference<'mutation', 'internal', { table: string, row: object }> } } }).backend
const publicFn = <Kind extends 'query' | 'action'>(path: string) => makeFunctionReference<Kind>(path) as FunctionReference<Kind, 'public'>
const internalAction = (path: string) => makeFunctionReference<'action'>(path) as unknown as FunctionReference<'action', 'internal'>

let t: TestConvex<ReturnType<typeof defineSchema>>
const fetched = vi.fn(async () => {
  throw new Error('nothing may be asked of a provider')
})
const errors = vi.spyOn(console, 'error').mockImplementation(() => {})

beforeEach(() => {
  vi.stubGlobal('fetch', fetched)
  fetched.mockClear()
  ran.mockClear()
  errors.mockClear()
  t = testApp()
})

afterAll(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

type Caller = Awaited<ReturnType<typeof asUser>>
const credits = async (caller: Caller) => (await caller.query(publicFn<'query'>('backend:getCredits'), {}) as { meters: Array<{ balance: number }> } | null)?.meters[0]?.balance
const usage = async (caller: Caller) => (await caller.action(publicFn<'action'>('backend:listUsageEvents'), {}) as { items: Array<{ units: number }> }).items.map(event => event.units)
const ledger = (name: 'spend' | 'spendPast' | 'refund', caller: Caller, value: number) => t.action(internalAction(`strips:${name}`), { userId: caller.workspaceId, value })
const runOutbox = () => t.action(internalAction('backend:runBillingEffects'), {})
const pending = async () => (await t.query(components.backend.records.unmirroredUsage, { limit: 10 })).map(row => row.amount)

describe('the credit ledger with no billing provider', () => {
  test('a metered action runs the model once, settles, and answers; a spend past the balance settles too', async () => {
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { credits: { credits: 5 } })
    expect(await ada.action(publicFn<'action'>('strips:draw'), {})).toBe('a strip')
    expect(ran).toHaveBeenCalledTimes(1)
    expect(await credits(ada)).toBe(2)
    await ledger('spend', ada, 1)
    await ledger('spendPast', ada, 4)
    expect(await usage(ada)).toEqual([4, 1, 3])
    // No provider knows the workspace: what it owes goes nowhere, and the runner has nothing to send.
    expect(await pending()).toEqual([])
    await runOutbox()
    expect(fetched).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
  })

  test('the free plan starts with its welcome credits, and a refund credits the balance', async () => {
    const ada = await asUser(t)
    // As a new workspace starts, then the welcome run its start queues.
    expect(await t.action(internalAction('backend:startFreePlan'), { entityId: ada.workspaceId, kind: 'workspace' })).toBe('started')
    expect(await t.action(internalAction('backend:startFreePlan'), { entityId: ada.workspaceId, welcome: true })).toBe('granted')
    expect(await credits(ada)).toBe(8)
    await ledger('spend', ada, 5)
    await ledger('refund', ada, 2)
    expect(await credits(ada)).toBe(5)
    expect(fetched).not.toHaveBeenCalled()
  })

  // The key is gone while a trial is due to end: the read is put off, and the runner goes on to the effects and the mirror.
  test('the outbox runner puts off a read it has no key for', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ada = await asUser(t)
    const now = Date.now()
    await t.mutation(testKit.putRecord, { table: 'billingSubscriptions', row: {
      provider: 'polar', subscriptionId: 'sub_1', entityId: ada.workspaceId, customerId: 'cus_1', productId: 'prod_pro', status: 'trialing', cancelAtPeriodEnd: false,
      currentPeriodStart: now - 60_000, currentPeriodEnd: now - 1000, trialEnd: now - 1000, endedAt: null, amount: 1000, currency: 'usd', pendingChange: null, resumesAt: null,
      free: false, activated: false, providerUpdatedAt: now - 60_000, createdAt: now - 60_000, wakeAt: now - 1000,
    } })
    await runOutbox()
    expect(await t.query(components.backend.pipeline.dueWakes, { provider: 'polar' })).toEqual([])
    expect(await t.query(components.backend.pipeline.nextEffectAt, { provider: 'polar' })).toBeGreaterThan(now + 59 * 60_000)
  })

  // Once linked, then the key is gone: the spend is owed to the meter, and waits for the key.
  test('a customer\'s overage waits in the ledger while the deployment has no key, and fails neither the spend nor the runner', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ada = await asUser(t)
    await seedBilling(t, ada.workspaceId!, { customer: true, credits: { credits: 1 } })
    await ledger('spendPast', ada, 4)
    expect(await usage(ada)).toEqual([4])
    await runOutbox()
    expect(await pending()).toEqual([3])
    expect(warned.mock.calls.flat().join('\n')).toContain('BILLING_ACCESS_TOKEN')
    expect(fetched).not.toHaveBeenCalled()
  })
})
