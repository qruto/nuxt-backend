/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { componentsGeneric, type FunctionReference } from 'convex/server'
import migrationsComponent from '@convex-dev/migrations/test'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import * as definitions from '../../src/convex/components/backend/migrations'
import { PACKAGE_MIGRATIONS } from '../../src/convex/core/package-migrations'

// The package's own data migrations, run the way `nuxt-backend upgrade`
// runs them: `migrations.run` starts the series on the migrations
// component nested in `backend`, the batches it schedules run to the end,
// and `migrations.status` reports each one. The component runs as the root
// app with its children registered at the root, as in maintenance.test.ts.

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

const workspace = (slug: string) => t.run(ctx => ctx.db.insert('organization', { name: slug, slug, createdAt: 0 })) as Promise<string>
const slugs = () => t.run(async ctx => (await ctx.db.query('workspaceSlugs').collect()).map(row => row.slug))

describe('the package migrations', () => {
  test('are the registry\'s, defined in its order, each a migration of its table', async () => {
    expect(PACKAGE_MIGRATIONS.map(migration => migration.name).filter(name => !(name in definitions))).toEqual([])
    expect((await status()).map(({ name, state, processed }) => ({ name, state, processed })))
      .toEqual(PACKAGE_MIGRATIONS.map(({ name }) => ({ name, state: 'pending', processed: 0 })))
  })

  test('keep the lower-case form of a slug with capitals for its workspace, and rename none', async () => {
    const acme = await workspace('Acme')
    // Two that differ in capitals alone: the one mail already reached keeps it.
    await workspace('Studio')
    const studio = await workspace('studio')
    // Neither had the mail, so neither gets it.
    await workspace('Lab')
    await workspace('LAB')
    await workspace('plain')

    await runAll()

    const mailTo = async (slug: string) => (await t.query(api.slugs.resolve, { slug }))?.workspaceId ?? null
    expect([await mailTo('acme'), await mailTo('studio'), await mailTo('lab')]).toEqual([acme, studio, null])
    for (const slug of ['acme', 'studio', 'lab']) expect(await t.query(api.slugs.accept, { slug }), slug).toBeNull()
    expect(await t.run(async ctx => (await ctx.db.query('organization').collect()).map(row => row.slug))).toEqual(['Acme', 'Studio', 'studio', 'Lab', 'LAB', 'plain'])
    expect(await slugs()).toEqual(['acme', 'lab'])
  })

  test('resume one that was canceled, when run again', async () => {
    // More workspaces than a batch, so the migration is still going when it is canceled.
    const names = Array.from({ length: 120 }, (_, index) => `Team${index}`)
    for (const name of names) await workspace(name)
    await t.mutation(internal.migrations.run, {})
    const migrationsLib = (componentsGeneric() as unknown as { migrations: { lib: { cancel: FunctionReference<'mutation', 'internal'> } } }).migrations.lib
    await t.mutation(migrationsLib.cancel, { name: 'migrations:workspaceSlugs' })
    expect(await status()).toMatchObject([{ name: 'workspaceSlugs', state: 'failed', error: 'canceled' }])

    await runAll()

    expect((await status()).map(({ state }) => state)).toEqual(['done'])
    expect((await slugs()).sort()).toEqual(names.map(name => name.toLowerCase()).sort())
  })

  test('change nothing when run again', async () => {
    await workspace('Acme')
    await runAll()
    const again = await runAll()
    expect(again.map(({ state }) => state)).toEqual(['done'])
    expect(await slugs()).toEqual(['acme'])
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
