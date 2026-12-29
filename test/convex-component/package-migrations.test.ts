/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { componentsGeneric, type FunctionReference } from 'convex/server'
import migrationsComponent from '@convex-dev/migrations/test'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { balancesLeftQuery } from '../../src/cli/billing/deployment'
import * as definitions from '../../src/convex/components/backend/migrations'
import { PACKAGE_MIGRATIONS } from '../../src/convex/core/package-migrations'

// The package's own data migrations, run the way `nuxt-backend upgrade`
// runs them: `migrations.run` starts the series on the migrations
// component nested in `backend`, the batches it schedules run to the end,
// and `migrations.status` reports each one. The component runs as the root
// app with its children registered at the root, as in maintenance.test.ts.

const DAY = 24 * 60 * 60 * 1000

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
  migrationsComponent.register(t, 'migrations')
})

afterEach(() => {
  vi.useRealTimers()
})

/** Start the series and run every batch it schedules. */
async function runAll() {
  const started = await t.mutation(internal.migrations.run, {})
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
  return started
}

const status = () => t.query(internal.migrations.status, {})

/** A user as an app on 0.1 left it: no workspace. */
function user(name: string, extra: { banned?: boolean, banExpires?: number } = {}) {
  return t.run(ctx => ctx.db.insert('user', { name, email: `${name.toLowerCase()}@example.com`, emailVerified: true, createdAt: 0, updatedAt: 0, ...extra })) as Promise<string>
}

/** A session of a user, live for a day unless `expiresAt` says otherwise. */
function session(userId: string, extra: { expiresAt?: number, activeOrganizationId?: string } = {}) {
  return t.run(ctx => ctx.db.insert('session', { expiresAt: Date.now() + DAY, token: `token-${Math.random()}`, createdAt: 0, updatedAt: 0, userId, ...extra })) as Promise<string>
}

const rows = <T extends 'organization' | 'member' | 'session'>(table: T) => t.run(ctx => ctx.db.query(table).collect())

describe('the package migrations', () => {
  test('are the registry\'s, defined in its order, each a migration of its table', async () => {
    expect(PACKAGE_MIGRATIONS.map(migration => migration.name).filter(name => !(name in definitions))).toEqual([])
    expect((await status()).map(({ name, state, processed }) => ({ name, state, processed })))
      .toEqual(PACKAGE_MIGRATIONS.map(({ name }) => ({ name, state: 'pending', processed: 0 })))
  })

  test('give a signed-in user without a workspace the personal one a sign-in makes, and activate it on their live sessions', async () => {
    const ada = await user('Ada')
    const live = await session(ada)
    const expired = await session(ada, { expiresAt: Date.now() - DAY })
    // Not signed in: their next sign-in asks the app's gate, which a migration cannot.
    const away = await user('Away')
    await session(away, { expiresAt: Date.now() - DAY })
    await user('Never')

    await runAll()

    const organizations = await rows('organization')
    expect(organizations).toEqual([expect.objectContaining({ name: 'Ada\'s workspace', slug: `personal-${ada.toLowerCase()}` })])
    const workspace = organizations[0]!._id
    expect(await rows('member')).toEqual([expect.objectContaining({ organizationId: workspace, userId: ada, role: 'owner' })])
    const sessions = new Map((await rows('session')).map(row => [row._id, row]))
    expect(sessions.get(live as never)?.activeOrganizationId).toBe(workspace)
    // An expired session is the maintenance cron's to delete, not to activate.
    expect(sessions.get(expired as never)?.activeOrganizationId).toBeUndefined()
    expect((await status()).map(({ name, state }) => ({ name, state }))).toEqual(PACKAGE_MIGRATIONS.map(({ name }) => ({ name, state: 'done' })))
  })

  test('leave a user with a workspace, and a session with one active, as they are', async () => {
    const bob = await user('Bob')
    const shared = await t.run(ctx => ctx.db.insert('organization', { name: 'Shared', slug: 'shared', createdAt: 0 }))
    const other = await t.run(ctx => ctx.db.insert('organization', { name: 'Other', slug: 'other', createdAt: 0 }))
    await t.run(ctx => ctx.db.insert('member', { organizationId: shared, userId: bob, role: 'member', createdAt: 0 }))
    const unset = await session(bob)
    const chosen = await session(bob, { activeOrganizationId: other })

    await runAll()

    expect((await rows('organization')).map(row => row.slug).sort()).toEqual(['other', 'shared'])
    const sessions = new Map((await rows('session')).map(row => [row._id, row]))
    expect(sessions.get(unset as never)?.activeOrganizationId).toBe(shared)
    expect(sessions.get(chosen as never)?.activeOrganizationId).toBe(other)
  })

  test('take back an empty personal workspace, and give a fresh slug beside one others hold', async () => {
    const ada = await user('Ada')
    const bob = await user('Bob')
    await session(ada)
    await session(bob)
    const empty = await t.run(ctx => ctx.db.insert('organization', { name: 'Ada\'s workspace', slug: `personal-${ada.toLowerCase()}`, createdAt: 0 }))
    const held = await t.run(ctx => ctx.db.insert('organization', { name: 'Bob\'s workspace', slug: `personal-${bob.toLowerCase()}`, createdAt: 0 }))
    const carol = await user('Carol')
    await t.run(ctx => ctx.db.insert('member', { organizationId: held, userId: carol, role: 'owner', createdAt: 0 }))

    await runAll()

    const members = await rows('member')
    expect(members.find(row => row.userId === ada)?.organizationId).toBe(empty)
    const bobs = members.find(row => row.userId === bob)?.organizationId
    expect(bobs).not.toBe(held)
    const organizations = await rows('organization')
    expect(organizations.find(row => row._id === bobs)?.slug).toMatch(new RegExp(`^personal-${bob.toLowerCase()}-[0-9a-f]{8}$`))
  })

  test('leave a banned user to their first sign-in once the ban ends', async () => {
    await session(await user('Mallory', { banned: true }))
    const lapsed = await user('Eve', { banned: true, banExpires: Date.now() - DAY })
    await session(lapsed)

    await runAll()

    expect((await rows('member')).map(row => row.userId)).toEqual([lapsed])
  })

  test('resume one that was canceled, when run again', async () => {
    // More users than a batch, so the first migration is still going when it is canceled.
    const users = await Promise.all(Array.from({ length: 120 }, (_, index) => user(`User${index}`)))
    await Promise.all(users.map(id => session(id)))
    await t.mutation(internal.migrations.run, {})
    const migrationsLib = (componentsGeneric() as unknown as { migrations: { lib: { cancel: FunctionReference<'mutation', 'internal'> } } }).migrations.lib
    await t.mutation(migrationsLib.cancel, { name: 'migrations:personalWorkspaces' })
    expect((await status())[0]).toMatchObject({ name: 'personalWorkspaces', state: 'failed', error: 'canceled' })

    await runAll()

    expect((await status()).map(({ state }) => state)).toEqual(PACKAGE_MIGRATIONS.map(() => 'done'))
    expect(new Set((await rows('member')).map(row => row.userId))).toEqual(new Set(users))
  })

  test('start again from the first unfinished one, so what they report is that one\'s retry', async () => {
    const users = await Promise.all(Array.from({ length: 120 }, (_, index) => user(`User${index}`)))
    await Promise.all(users.map(id => session(id)))
    await t.mutation(internal.migrations.run, {})
    // Batch by batch, until the first is done and the second is going.
    for (let step = 0; step < 20 && (await status())[1]!.state !== 'running'; step++) {
      vi.runOnlyPendingTimers()
      await t.finishInProgressScheduledFunctions()
    }
    const migrationsLib = (componentsGeneric() as unknown as { migrations: { lib: { cancel: FunctionReference<'mutation', 'internal'> } } }).migrations.lib
    await t.mutation(migrationsLib.cancel, { name: 'migrations:activeWorkspaces' })
    expect((await status()).map(({ state }) => state)).toEqual(['done', 'failed', ...PACKAGE_MIGRATIONS.slice(2).map(() => 'pending')])

    // The retry's batch runs in `run` itself (the 20 sessions left fit one): a series begun at the
    // finished first one would only schedule it, and report it failed still.
    expect((await t.mutation(internal.migrations.run, {})).slice(0, 2).map(({ state }) => state)).toEqual(['done', 'done'])
  })

  test('move each customer link 0.6\'s adapters kept into the records, each workspace of one Dodo or Creem customer its own, and leave a newer link and another entity\'s Stripe customer as they are', async () => {
    const workspace = await t.run(ctx => ctx.db.insert('organization', { name: 'Ada\'s workspace', slug: 'ada', createdAt: 0 })) as string
    const adapter = (entityId: string, provider: string, customerId: string) => t.run(ctx => ctx.db.insert('billingCommerceCustomers', { entityId, provider, customerId }))
    // One entity on two providers: 0.6 kept a link for each.
    await adapter(workspace, 'stripe', 'cus_ada')
    await adapter(workspace, 'dodo', 'cus_ada_dodo')
    // Another workspace of hers, whose checkout Dodo filed under the same customer, as it knows one by the address.
    await adapter('w-second', 'dodo', 'cus_ada_dodo')
    await adapter('w-second', 'creem', 'cust_shared')
    await adapter('w-third', 'creem', 'cust_shared')
    // A Stripe customer is one entity's.
    await adapter('w-third', 'stripe', 'cus_ada')
    // Linked by a delivery 0.7 applied since the upgrade.
    await adapter('w-linked', 'creem', 'cust_old')
    await t.run(ctx => ctx.db.insert('billingCustomers', { provider: 'creem', customerId: 'cust_new', entityId: 'w-linked', kind: 'workspace', createdAt: 1 }))
    // No provider 0.6 had an adapter for.
    await adapter('w-other', 'paddle', 'ctm_1')
    const logged = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await runAll()
    await runAll()

    const rows = await t.run(ctx => ctx.db.query('billingCustomers').collect())
    // Unlike Polar's, none is `carried`: these providers cannot say whether they know a customer.
    expect(rows.map(({ _id, _creationTime, createdAt, ...row }) => row)).toEqual([
      { provider: 'creem', customerId: 'cust_new', entityId: 'w-linked', kind: 'workspace' },
      { provider: 'stripe', customerId: 'cus_ada', entityId: workspace, kind: 'workspace' },
      { provider: 'dodo', customerId: 'cus_ada_dodo', entityId: workspace, kind: 'workspace' },
      { provider: 'dodo', customerId: 'cus_ada_dodo', entityId: 'w-second', kind: 'user' },
      { provider: 'creem', customerId: 'cust_shared', entityId: 'w-second', kind: 'user' },
      { provider: 'creem', customerId: 'cust_shared', entityId: 'w-third', kind: 'user' },
    ])
    expect(await t.run(ctx => ctx.db.query('billingCommerceCustomers').collect())).toEqual([])
    expect(logged.mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.customer_link_skipped'))).toEqual([expect.stringContaining('w-third')])
  })

  test('delete the rows 0.6\'s Stripe, Dodo and Creem adapters kept, and the state they noted on each subscription', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('billingCommerceCustomers', { entityId: 'w1', provider: 'dodo', customerId: 'cus_1' })
      await ctx.db.insert('billingCommerceOrders', { orderId: 'ord_1', provider: 'dodo', entityId: 'w1', amount: 1200, currency: 'usd', status: 'refunded', refundedAmount: 1200, refundIds: ['re_1'], createdAt: 0 })
      await ctx.db.insert('billingCommerceReversals', { orderId: 'ord_2', kind: 'refund', refundId: 're_2', at: 0 })
      await ctx.db.insert('billingSubscriptionChanges', { subscriptionId: 'sub_1', userId: 'w1', pendingChange: null, resumesAt: null, modifiedAt: 0, state: { status: 'active', ending: false, ended: false } })
      await ctx.db.insert('billingSubscriptionChanges', { subscriptionId: 'sub_2', userId: 'w2', pendingChange: null, resumesAt: 5, modifiedAt: 0 })
    })

    await runAll()

    const left = await t.run(async ctx => ({
      customers: await ctx.db.query('billingCommerceCustomers').collect(),
      orders: await ctx.db.query('billingCommerceOrders').collect(),
      reversals: await ctx.db.query('billingCommerceReversals').collect(),
      changes: (await ctx.db.query('billingSubscriptionChanges').collect()).map(({ subscriptionId, resumesAt, state }) => ({ subscriptionId, resumesAt, state })),
    }))
    expect(left).toEqual({ customers: [], orders: [], reversals: [], changes: [{ subscriptionId: 'sub_1', resumesAt: null, state: undefined }, { subscriptionId: 'sub_2', resumesAt: 5, state: undefined }] })
    expect((await status()).map(({ state }) => state)).toEqual(PACKAGE_MIGRATIONS.map(() => 'done'))
  })

  test('link each entity to the Polar customer 0.6 cached for it, and skip an id of another shape', async () => {
    const polar = '0b5f2a3c-7d1e-4f6a-9b8c-2d3e4f5a6b7c'
    const workspace = await t.run(ctx => ctx.db.insert('organization', { name: 'Ada\'s workspace', slug: 'ada', createdAt: 0 })) as string
    const entitlements = (userId: string, customerId?: string) => ({ userId, ...(customerId ? { customerId } : {}), activeProductIds: [], benefits: [], meters: [], updatedAt: 0 })
    await t.run(async (ctx) => {
      await ctx.db.insert('billingEntitlements', entitlements(workspace, polar))
      // A 0.6 Stripe adapter's customer: not a Polar one.
      await ctx.db.insert('billingEntitlements', entitlements('w-stripe', 'cus_Q1w2e3'))
      await ctx.db.insert('billingEntitlements', entitlements('w-none'))
      // Linked already, by a delivery 0.7 applied: left as it is.
      await ctx.db.insert('billingEntitlements', entitlements('w-linked', '1a2b3c4d-1111-4222-8333-444455556666'))
      await ctx.db.insert('billingCustomers', { provider: 'polar', customerId: '9f8e7d6c-1111-4222-8333-444455556666', entityId: 'w-linked', kind: 'workspace', createdAt: 1 })
    })
    const logged = vi.spyOn(console, 'info').mockImplementation(() => {})

    await runAll()

    const links = (await t.run(ctx => ctx.db.query('billingCustomers').collect())).map(({ provider, customerId, entityId, kind }) => ({ provider, customerId, entityId, kind }))
    expect(links).toEqual([
      { provider: 'polar', customerId: '9f8e7d6c-1111-4222-8333-444455556666', entityId: 'w-linked', kind: 'workspace' },
      { provider: 'polar', customerId: polar, entityId: workspace, kind: 'workspace' },
    ])
    expect(logged.mock.calls.map(call => String(call[0])).filter(line => line.includes('billing.customer_link_skipped'))).toEqual([expect.stringContaining('w-stripe')])
  })

  // Seen live: seven workspaces deleted on 0.6 kept their balances, and `billing sync` would have been refused for good.
  test('leave `billing sync` waiting for the balances of the entities that exist alone', async () => {
    const read = new Function('ctx', `return (async () => { ${balancesLeftQuery(['mtr_credits'], null)} })()`) as (ctx: unknown) => Promise<{ left: boolean, own: string[] }>
    const found = () => t.run(ctx => read(ctx))
    const left = async () => (await found()).left
    const balance = (userId: string, meterId: string, units: number) => t.run(ctx => ctx.db.insert('billingEntitlements', { userId, activeProductIds: [], benefits: [], meters: [{ meterId, balance: units, creditedUnits: units, consumedUnits: 0 }], updatedAt: 0 }))
    const workspace = (slug: string) => t.run(ctx => ctx.db.insert('organization', { name: slug, slug, createdAt: 0 }))
    const gone = await workspace('gone')
    await balance(gone, 'mtr_credits', 10)
    await t.run(ctx => ctx.db.delete(gone))
    await balance(await workspace('carried'), 'credits', 10)
    await balance(await workspace('spent'), 'mtr_credits', 0)
    expect(await left()).toBe(false)

    const row = await balance(await workspace('waiting'), 'mtr_credits', 10)
    expect(await left()).toBe(true)
    await t.run(ctx => ctx.db.delete(row))
    // An app that bills its own entities keys the balances by ids of its own tables.
    const studio = await balance('studio_1', 'mtr_credits', 10)
    expect(await found()).toMatchObject({ left: false, own: ['studio_1'] })
    await t.run(ctx => ctx.db.delete(studio))
    await balance(await user('Ada'), 'mtr_credits', 10)
    expect(await left()).toBe(true)
  })

  test('hand back the credits a 0.6 job held for its owed charge, uncharged, and drop the owed charge from every row', async () => {
    const now = Date.now()
    const hold = (externalId: string) => ({ externalId, reserved: true, meter: 'credits', meterId: 'mtr_credits', value: 5 })
    const job = (externalId: string, fields: Record<string, unknown>) => ({ kind: 'strips:render', args: {}, owner: 'w1', status: 'done' as const, rank: 0, score: 0, joinedAt: 0, cost: 5, budgetCounted: 0, charged: false, refunded: false, attempts: 1, retries: 0, hold: hold(externalId), ...fields })
    await t.run(async (ctx) => {
      await ctx.db.insert('billingEntitlements', {
        userId: 'w1', activeProductIds: [], benefits: [], updatedAt: 0,
        meters: [{ meterId: 'mtr_credits', consumedUnits: 10, creditedUnits: 100, balance: 90 }],
        pendingSpends: [{ meterId: 'mtr_credits', amount: 5, externalId: 'owed', at: now, until: now + DAY }, { meterId: 'mtr_credits', amount: 5, externalId: 'running', at: now, until: now + DAY }],
      })
      await ctx.db.insert('jobs', job('owed', { chargeOwed: 'pending', chargeAt: now, chargeMetadata: { kind: 'strips:render' } }))
      await ctx.db.insert('jobs', job('gave-up', { chargeOwed: 'given_up', chargeAt: now }))
      // A job of 0.7's own, holding credits: never touched.
      await ctx.db.insert('jobs', job('running', { status: 'running' }))
    })

    await runAll()

    const [row] = await t.run(ctx => ctx.db.query('billingEntitlements').collect())
    expect(row!.meters[0]).toMatchObject({ balance: 95, consumedUnits: 5 })
    expect(row!.pendingSpends!.map((spend: { externalId: string }) => spend.externalId)).toEqual(['running'])
    const jobs = await t.run(ctx => ctx.db.query('jobs').collect())
    expect(jobs.map(({ chargeOwed, chargeAt, chargeMetadata }) => ({ chargeOwed, chargeAt, chargeMetadata }))).toEqual(jobs.map(() => ({ chargeOwed: undefined, chargeAt: undefined, chargeMetadata: undefined })))
  })

  test('hand back the credits of a 0.6 run that died, and date the holds still running', async () => {
    const now = Date.now()
    const holding = (userId: string, pendingSpends: Array<{ externalId: string, at: number, until?: number }>) => ({
      userId, activeProductIds: [], benefits: [], updatedAt: 0,
      meters: [{ meterId: 'mtr_credits', consumedUnits: 10, creditedUnits: 100, balance: 90 }],
      pendingSpends: pendingSpends.map(hold => ({ meterId: 'mtr_credits', amount: 5, ...hold })),
    })
    await t.run(async (ctx) => {
      await ctx.db.insert('billingEntitlements', holding('w1', [{ externalId: 'crashed', at: now - DAY }, { externalId: 'running', at: now, until: now + DAY }]))
      await ctx.db.insert('billingEntitlements', holding('w2', []))
    })

    await runAll()

    const [first, second] = await t.run(ctx => ctx.db.query('billingEntitlements').collect())
    expect(first).toMatchObject({ meters: [{ balance: 95, consumedUnits: 5 }], pendingSpends: [{ externalId: 'running' }], holdsLapseAt: now + DAY })
    expect(second).toMatchObject({ meters: [{ balance: 90, consumedUnits: 10 }] })
    expect(second!.holdsLapseAt).toBeUndefined()
  })

  test('keep the lower-case form of a slug with capitals for its workspace, and rename none', async () => {
    const make = (slug: string) => t.run(ctx => ctx.db.insert('organization', { name: slug, slug, createdAt: 0 })) as Promise<string>
    const acme = await make('Acme')
    // Two that differ in capitals alone: the one mail already reached keeps it.
    await make('Studio')
    const studio = await make('studio')
    // Neither had the mail, so neither gets it.
    await make('Lab')
    await make('LAB')
    await make('plain')

    await runAll()

    const mailTo = async (slug: string) => (await t.query(api.slugs.resolve, { slug }))?.workspaceId ?? null
    expect([await mailTo('acme'), await mailTo('studio'), await mailTo('lab')]).toEqual([acme, studio, null])
    for (const slug of ['acme', 'studio', 'lab']) expect(await t.query(api.slugs.accept, { slug }), slug).toBeNull()
    expect((await rows('organization')).map(row => row.slug)).toEqual(['Acme', 'Studio', 'studio', 'Lab', 'LAB', 'plain'])
    expect((await t.run(ctx => ctx.db.query('workspaceSlugs').collect())).map(row => row.slug)).toEqual(['acme', 'lab'])
  })

  test('remove the note 0.6 kept of credits added ahead of the provider, and leave the balance they are on', async () => {
    const noted = { meterId: 'mtr_credits', amount: 8, externalId: 'welcome:org_1', at: Date.now() }
    await t.run(async (ctx) => {
      await ctx.db.insert('billingEntitlements', { userId: 'org_1', activeProductIds: [], benefits: [], meters: [{ meterId: 'mtr_credits', consumedUnits: 0, creditedUnits: 0, balance: 8 }], updatedAt: 0, pendingCredits: [noted] })
      await ctx.db.insert('billingEntitlements', { userId: 'org_2', activeProductIds: [], benefits: [], meters: [], updatedAt: 0, pendingCredits: [] })
    })

    await runAll()

    const after = await t.run(ctx => ctx.db.query('billingEntitlements').collect())
    expect(after.map(row => 'pendingCredits' in row)).toEqual([false, false])
    expect(after[0]).toMatchObject({ meters: [{ balance: 8, creditedUnits: 0 }] })
  })

  test('delete 0.6\'s copy of each benefit\'s metadata, which the catalog in code replaced', async () => {
    await t.run(ctx => ctx.db.insert('billingBenefitMetadata', { benefitId: 'ben_1', metadata: { key: 'pro-quotas', quota_projects: 25 }, description: 'Pro limits', updatedAt: 0 }))
    await runAll()
    expect(await t.run(ctx => ctx.db.query('billingBenefitMetadata').collect())).toEqual([])
  })

  test('move the quota keys 0.6 registered for storage into the plan quotas\' table, keeping a newer registration of the same key', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('quotaCounters', { key: 'files', source: 'files' })
      await ctx.db.insert('quotaCounters', { key: 'storage', source: 'bytes' })
      // Registered again by a 0.7 store before the migration ran.
      await ctx.db.insert('billingQuotaKeys', { key: 'storage', source: 'bytes' })
      // An entity's 0.6 claims marker: counts nothing, as 0.6's counts are not carried.
      await ctx.db.insert('billingQuotaKeys', { userId: 'w1', key: 'projects' })
      await ctx.db.insert('fileUsage', { holder: 'w1', files: 3, bytes: 900 })
    })

    await runAll()

    const left = await t.run(async ctx => ({
      registry: await ctx.db.query('quotaCounters').collect(),
      keys: (await ctx.db.query('billingQuotaKeys').collect()).map(({ _id, _creationTime, ...row }) => row),
    }))
    expect(left.registry).toEqual([])
    expect(left.keys).toEqual(expect.arrayContaining([{ key: 'files', source: 'files' }, { key: 'storage', source: 'bytes' }, { userId: 'w1', key: 'projects' }]))
    expect(left.keys).toHaveLength(3)
    expect(await t.query(api.quotas.usage, { userId: 'w1' })).toEqual({ claimed: { projects: 0 }, stored: { files: 3, storage: 900 } })
  })

  test('change nothing when run again', async () => {
    const ada = await user('Ada')
    await session(ada)
    await runAll()
    const before = { organizations: await rows('organization'), members: await rows('member'), sessions: await rows('session') }

    const again = await runAll()

    expect(again.map(({ state }) => state)).toEqual(PACKAGE_MIGRATIONS.map(() => 'done'))
    expect({ organizations: await rows('organization'), members: await rows('member'), sessions: await rows('session') }).toEqual(before)
  })
})

describe('register(t)', () => {
  test('mounts the package migrations beneath the component, at <name>/migrations', async () => {
    // As the app mounts it: the component under its name, both children beneath it.
    const app = convexTest(schema, component.modules)
    component.register(app as never, 'backend')
    const backend = (componentsGeneric() as unknown as { backend: { migrations: { status: FunctionReference<'query', 'internal'> } } }).backend
    expect((await app.query(backend.migrations.status, {})).map(({ name }: { name: string }) => name)).toEqual(PACKAGE_MIGRATIONS.map(({ name }) => name))
  })
})
