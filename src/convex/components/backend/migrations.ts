import { getFunctionName } from 'convex/server'
import { v } from 'convex/values'
import { Migrations } from '@convex-dev/migrations'
import { PACKAGE_MIGRATIONS, type PackageMigrationName, type PackageMigrationStatus } from '../../core/package-migrations.js'
import { components, internal } from './_generated/api.js'
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from './_generated/server.js'
import schema from './schema.js'
import { reserveSlug } from './slugs.js'

/**
 * The package's own data migrations (`PACKAGE_MIGRATIONS` lists them), on
 * the migrations component nested in this one: its record of how far each
 * got lives beside the tables it migrates, apart from the app's own
 * migrations. `nuxt-backend upgrade` reads `status` and calls `run` with
 * `convex run --component backend`; neither is part of the component's API.
 */
const migrations = new Migrations(components.migrations, { schema })

/**
 * 0.8.0: 0.7 stored a slug as it was sent, and mail is routed by its
 * lower-case form. This keeps that form for the workspace, which reads its
 * mail from then on, and no other can take it. The slug itself stays as it
 * is. A workspace whose slug already is that form keeps it, and one that two
 * others share leads to neither.
 */
export const workspaceSlugs = migrations.define({
  table: 'organization',
  migrateOne: async (ctx, workspace) => {
    const slug = workspace.slug.toLowerCase()
    if (slug === workspace.slug) return
    const holder = await ctx.db.query('organization').withIndex('slug', q => q.eq('slug', slug)).first()
    if (!holder) await reserveSlug(ctx, slug, workspace._id)
  },
})

/** Each package migration's definition, by its registry name. */
const DEFINED = {
  workspaceSlugs: internal.migrations.workspaceSlugs,
} satisfies Record<PackageMigrationName, unknown>

const ORDER = PACKAGE_MIGRATIONS.map(migration => DEFINED[migration.name])

const vPackageMigration = v.object({
  name: v.string(),
  since: v.string(),
  does: v.string(),
  state: v.union(v.literal('pending'), v.literal('running'), v.literal('done'), v.literal('failed')),
  processed: v.number(),
  error: v.optional(v.string()),
})

/** Where this deployment is with each package migration, in the registry's order. */
async function statuses(ctx: QueryCtx | MutationCtx): Promise<PackageMigrationStatus[]> {
  const reported = new Map((await migrations.getStatus(ctx, { migrations: ORDER })).map(status => [status.name, status]))
  return PACKAGE_MIGRATIONS.map(({ name, since, does }) => {
    const status = reported.get(getFunctionName(DEFINED[name]))
    // `unknown` is a migration never started, or one a series has yet to reach.
    const state = !status || status.state === 'unknown' ? 'pending' : status.state === 'success' ? 'done' : status.state === 'inProgress' ? 'running' : 'failed'
    const error = status?.error ?? (status?.state === 'canceled' ? 'canceled' : undefined)
    return { name, since, does, state, processed: status?.processed ?? 0, ...(error && state === 'failed' ? { error } : {}) }
  })
}

/** Every package migration and where this deployment is with it: what `nuxt-backend upgrade` reads. */
export const status = internalQuery({
  args: {},
  returns: v.array(vPackageMigration),
  handler: ctx => statuses(ctx),
})

/**
 * Start the package migrations this deployment has not finished, in the
 * registry's order, one after another, from the first unfinished one: one
 * that failed or was canceled resumes where it stopped, and a failure stops
 * the series until the next run. Returns where each stands once that one's
 * first batch ran — a retry that failed again reads as failed, one that got
 * past its error as running — and the rest continue on the scheduler.
 */
export const run = internalMutation({
  args: {},
  returns: v.array(vPackageMigration),
  handler: async (ctx) => {
    const first = (await statuses(ctx)).findIndex(migration => migration.state !== 'done')
    if (first >= 0) await migrations.runSerially(ctx, ORDER.slice(first))
    return statuses(ctx)
  },
})
