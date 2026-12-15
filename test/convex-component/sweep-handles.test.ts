/// <reference types="vite/client" />
import { afterAll, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, type FunctionReference, makeFunctionReference, queryGeneric } from 'convex/server'
import backendTest, { defineBackendTestApp } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'

// The handles the component's gift and referral sweeps wake the app by name
// the function of the release that registered them. `upgrade` runs
// `{ op: 'register' }` on each, which hands the component this release's.

const SCAFFOLD = '../fixtures/registration/backend/'

// The app's referral program, as its backend.ts turns it on.
vi.mock('../fixtures/registration/backend/config.generated', async (original) => {
  const { config } = await original<{ config: object }>()
  return { config: { ...config, referrals: { rewards: { referred: { trialDays: 14 } } } } }
})

vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
vi.stubEnv('SITE_URL', 'http://localhost:3000')
vi.stubEnv('AUTH_SECRET', 'sweep-handles-secret-0123456789abcdefghijklmnop')

afterAll(() => {
  vi.unstubAllEnvs()
})

const testApp = defineBackendTestApp(defineSchema({}), {
  ...import.meta.glob(['../fixtures/registration/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts']),
  [`${SCAFFOLD}_generated/api.js`]: () => Promise.resolve({}),
})
const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> & { testing: { handle: FunctionReference<'query', 'internal', { table: string }, string | null> } } }

/** The component's handle as stored, read by a module only this test mounts. */
const testing = {
  handle: queryGeneric({ handler: async (ctx, { table }: { table: string }) => (await ctx.db.query(table).first())?.wake ?? null }),
}

test.each([
  { name: 'runGiftSweep', table: 'billingGiftSweep', stale: components.backend.gifts.registerSweep },
  { name: 'runReferralSweep', table: 'referralSweep', stale: components.backend.referrals.registerSweep },
])('$name with `register` replaces a handle an earlier release registered', async ({ name, table, stale }) => {
  const t = testApp()
  t.registerComponent('backend', backendTest.schema, { ...backendTest.modules, './components/backend/testing.ts': () => Promise.resolve(testing) })
  const handle = () => t.query(components.backend.testing.handle, { table })
  await t.mutation(stale, { wake: 'function://0.6' })
  expect(await handle()).toBe('function://0.6')
  await t.action(makeFunctionReference<'action'>(`backend:${name}`) as unknown as FunctionReference<'action', 'internal', { op: 'register' }>, { op: 'register' })
  expect(await handle()).toContain(`backend:${name}`)
})
