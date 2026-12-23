/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { DirectAggregate } from '@convex-dev/aggregate'
import aggregateComponent from '@convex-dev/aggregate/test'
import batchWorkerComponent from '@convex-dev/batch-worker/test'
import migrationsComponent from '@convex-dev/migrations/test'
import resendComponent from '@convex-dev/resend/test'
import { componentsGeneric } from 'convex/server'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { forgetFunnel } from '../../src/convex/components/backend/funnel'
import { defineFlags } from '../../src/convex/flags/rules'
import { exportedAccount } from '../helpers/account-export'

// 0.7.0 removed 0.6's A/B experiments. What a deployment on 0.6 kept of
// them stays declared until 0.8: the 0.7.0 package migrations delete it
// (each experiment with its counts, the kinds, the exposures, the trail's
// `experiment.exposed` rows, a flag's stored winner), and until they have
// run, nothing reads it but an account's export and erasure, and a
// person's own activity still leaves out the rows that would name their
// cohort. The component runs as the root app, as in
// package-migrations.test.ts, with the funnel's aggregate beside it.

type Counts = DirectAggregate<{ Key: [string, string, number], Id: string, Namespace: string }>

let t: ReturnType<typeof convexTest>
let counts: Counts

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
  migrationsComponent.register(t, 'migrations')
  aggregateComponent.register(t, 'funnelCounts')
  batchWorkerComponent.register(t, 'funnelCounts/batchWorker')
  counts = new DirectAggregate((componentsGeneric() as unknown as { funnelCounts: never }).funnelCounts, { name: undefined })
})

afterEach(() => {
  vi.useRealTimers()
})

/** One account's leftovers from a 0.6 experiment: its row, a kind, the exposure, its counts and its trail row. */
async function leftovers(userId: string) {
  await t.run(async (ctx) => {
    await ctx.db.insert('experiments', { key: 'pricingHeadline', variants: ['plans', 'strip'], by: 'user', goal: 'billing.subscription_created', guardrails: [], startedAt: 0 })
    await ctx.db.insert('experimentKinds', { kind: 'billing.subscription_created', experiment: 'pricingHeadline' })
    await ctx.db.insert('experimentExposures', { experiment: 'pricingHeadline', subject: userId, userId, variant: 'strip', at: 1 })
    await ctx.db.insert('auditEvents', { type: 'experiment.exposed', actorId: userId, subjectId: userId, data: { experiment: 'pricingHeadline', variant: 'strip' }, at: 1 })
    await ctx.db.insert('auditEvents', { type: 'app.strip_published', actorId: userId, subjectId: userId, at: 2 })
    await counts.insert(ctx, { namespace: 'experiment:pricingHeadline', key: ['exposed', 'strip', 0], id: 'e1', sumValue: 1 })
    await counts.insert(ctx, { namespace: 'signup', key: ['all', 'all', 0], id: 's1', sumValue: 1 })
  })
}

const user = (name: string) => t.run(ctx => ctx.db.insert('user', { name, email: `${name.toLowerCase()}@example.com`, emailVerified: true, createdAt: 0, updatedAt: 0 })) as Promise<string>
const own = (userId: string) => t.query(api.audit.list, { view: { kind: 'subject', userId }, paginationOpts: { numItems: 20, cursor: null } })
const all = () => t.query(api.audit.list, { view: { kind: 'all', viewerId: 'root' }, paginationOpts: { numItems: 20, cursor: null } })
const sum = (namespace: string) => t.run(ctx => counts.sum(ctx, { namespace, bounds: {} }))

describe('0.6\'s experiments', () => {
  test('are deleted by the 0.7.0 migrations, with their counts, their trail rows and a flag\'s winner', async () => {
    const ada = await user('Ada')
    await leftovers(ada)
    await t.run(ctx => ctx.db.insert('flagOverrides', { key: 'pricingHeadline', override: { enabled: true, users: [ada], winner: 'strip' }, updatedAt: 0 }))

    await t.mutation(internal.migrations.run, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    const left = await t.run(async ctx => ({
      experiments: await ctx.db.query('experiments').collect(),
      kinds: await ctx.db.query('experimentKinds').collect(),
      exposures: await ctx.db.query('experimentExposures').collect(),
      trail: (await ctx.db.query('auditEvents').collect()).map(row => row.type),
      overrides: (await ctx.db.query('flagOverrides').collect()).map(row => row.override),
    }))
    expect(left).toEqual({ experiments: [], kinds: [], exposures: [], trail: ['app.strip_published'], overrides: [{ enabled: true, users: [ada] }] })
    // The experiment's counts go; the funnel's stay.
    expect(await sum('experiment:pricingHeadline')).toBe(0)
    expect(await sum('signup')).toBe(1)
    // The trail's migration walks the exposures only, not the whole trail.
    const migrated = await t.query(internal.migrations.status, {})
    expect(migrated.find(migration => migration.name === 'exposureEvents')).toMatchObject({ state: 'done', processed: 1 })
  })

  test('stay out of the person\'s own activity until then, and in the administrators\' trail', async () => {
    const ada = await user('Ada')
    await leftovers(ada)
    expect((await own(ada))!.page.map(entry => entry.type)).toEqual(['app.strip_published'])
    expect((await all())!.page.map(entry => entry.type)).toEqual(['app.strip_published', 'experiment.exposed'])
  })

  test('are in the account\'s export until then, and its erasure deletes its exposure', async () => {
    const ada = await user('Ada')
    await leftovers(ada)
    expect(await exportedAccount(t, api, ada)).toMatchObject({ experiments: [{ experiment: 'pricingHeadline', variant: 'strip', at: 1 }] })
    await t.run(ctx => forgetFunnel(ctx, ada, 100))
    expect(await t.run(ctx => ctx.db.query('experimentExposures').collect())).toEqual([])
    expect(await sum('experiment:pricingHeadline')).toBe(1)
  })

  test('leave a flag\'s stored winner out of what its reads return', async () => {
    await t.run(ctx => ctx.db.insert('flagOverrides', { key: 'pricingHeadline', override: { enabled: true, winner: 'strip' }, updatedAt: 0 }))
    expect(await t.query(api.flags.get, { key: 'pricingHeadline' })).toMatchObject({ override: { enabled: true } })
    expect((await t.query(api.flags.get, { key: 'pricingHeadline' }))!.override).not.toHaveProperty('winner')
    expect((await t.query(api.flags.list, {})).map(row => row.override)).toEqual([{ enabled: true }])
  })

  test.each(['variants', 'weights', 'goal', 'guardrails', 'discounts'])('are refused in a flag\'s definition: `%s`', (field) => {
    expect(() => defineFlags({ headline: { default: false, description: 'A headline.', [field]: [] } as never })).toThrow(new RegExp(`declares \`${field}\`: A/B experiments were removed in 0\\.7\\.0`))
  })

  test('are refused all at once, with the reads that replace them', () => {
    const experiment = { default: false, description: 'A headline.', variants: ['plans', 'strip'], goal: 'billing.subscription_created', guardrails: [] }
    expect(() => defineFlags({ headline: experiment as never })).toThrow('`headline` declares `variants`, `goal` and `guardrails`: A/B experiments were removed in 0.7.0')
    expect(() => defineFlags({ headline: experiment as never })).toThrow('read the flag with `useFlag(key)` in the app or `flags.isEnabled(ctx, key)` on the server.')
  })
})
