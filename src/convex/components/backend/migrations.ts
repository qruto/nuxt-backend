import { getFunctionName } from 'convex/server'
import { v } from 'convex/values'
import { userWorkspace, type WorkspaceStore } from '../../auth/workspaces.js'
import { Migrations } from '@convex-dev/migrations'
import { CUSTOMER_BY_ADDRESS } from '../../billing/providers/types.js'
import { logBackend } from '../../core/log.js'
import { PACKAGE_MIGRATIONS, type PackageMigrationName, type PackageMigrationStatus } from '../../core/package-migrations.js'
import { components, internal } from './_generated/api.js'
import { datedHolds, releaseReservation } from './billing.js'
import { entityKind } from './pipeline.js'
import type { Doc } from './_generated/dataModel.js'
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from './_generated/server.js'
import { clearExperimentCounts } from './funnel.js'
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

/** The component's own tables as the workspace resolution reads and writes them: the same rows a sign-in makes. */
function tableStore(ctx: MutationCtx): WorkspaceStore {
  return {
    membershipOf: async userId => (await ctx.db.query('member').withIndex('userId', q => q.eq('userId', userId)).first())?.organizationId ?? null,
    workspaceBySlug: async slug => (await ctx.db.query('organization').withIndex('slug', q => q.eq('slug', slug)).first())?._id ?? null,
    hasMember: async organizationId => (await ctx.db.query('member').withIndex('organizationId', q => q.eq('organizationId', organizationId)).first()) !== null,
    createWorkspace: async data => await ctx.db.insert('organization', { ...data, createdAt: Date.now() }),
    addOwner: async (organizationId, userId) => {
      await ctx.db.insert('member', { organizationId, userId, role: 'owner', createdAt: Date.now() })
    },
  }
}

/**
 * 0.2.0: workspaces are always on, and a sign-in gives a user without one
 * their personal workspace. A user of an app that ran without workspaces
 * has none until they sign in again; this gives it now to each one signed
 * in (a live session), the same workspace their sign-in would have made.
 * Anyone else gets it at their next sign-in, which asks the app's
 * `canSignIn` first: the migration cannot ask it (the gate runs in the
 * app, this in the component), so it writes nothing for a user who is not
 * signed in now. A banned user is left too, as the sign-in refuses before
 * it writes.
 */
export const personalWorkspaces = migrations.define({
  table: 'user',
  migrateOne: async (ctx, user) => {
    const now = Date.now()
    if (user.banned && (!user.banExpires || user.banExpires > now)) return
    const signedIn = await ctx.db.query('session').withIndex('userId_expiresAt', q => q.eq('userId', user._id).gt('expiresAt', now)).first()
    if (!signedIn) return
    await userWorkspace(tableStore(ctx), user._id, user.name)
  },
})

/**
 * 0.2.0: a new session activates a workspace, which billing and the
 * workspace pages act in. A session that predates it keeps none until it
 * ends; this activates the user's first workspace on every one still live.
 */
export const activeWorkspaces = migrations.define({
  table: 'session',
  migrateOne: async (ctx, session) => {
    if (session.activeOrganizationId || session.expiresAt <= Date.now()) return
    const organizationId = await tableStore(ctx).membershipOf(session.userId)
    return organizationId ? { activeOrganizationId: organizationId } : undefined
  },
})

/**
 * Link an entity to the customer 0.6 kept for it, in the billing pipeline's
 * records. A link there already is newer (a checkout's or a delivery's) and
 * is kept. Dodo and Creem know a customer by the address, so the
 * workspaces one person paid for share it, and each is linked to it. On
 * Polar and Stripe a customer is one entity's, as a delivery finds it
 * (S15): the entity left without one is logged.
 */
async function linkLegacyCustomer(ctx: MutationCtx, { provider, entityId, customerId, carried }: Pick<Doc<'billingCustomers'>, 'provider' | 'entityId' | 'customerId' | 'carried'>): Promise<void> {
  if (await ctx.db.query('billingCustomers').withIndex('entityId_provider', q => q.eq('entityId', entityId).eq('provider', provider)).first()) return
  if (!CUSTOMER_BY_ADDRESS.has(provider) && await ctx.db.query('billingCustomers').withIndex('provider_customerId', q => q.eq('provider', provider).eq('customerId', customerId)).first()) {
    logBackend('warn', 'billing.customer_link_skipped', `Billing entity ${entityId}'s customer at the provider is linked to another billing entity, so it was not linked to this one: billing resync does not read its plan back.`)
    return
  }
  await ctx.db.insert('billingCustomers', { provider, customerId, entityId, kind: await entityKind(ctx, entityId) ?? 'user', createdAt: Date.now(), ...(carried ? { carried } : {}) })
}

/** The providers 0.6's adapter mode sold through. */
const ADAPTER_PROVIDERS = ['stripe', 'dodo', 'creem'] as const

/**
 * 0.7.0: 0.6's adapter mode on Stripe, Dodo and Creem kept its own customer
 * links, orders and held refunds. The links are carried over into the
 * billing pipeline's records, then deleted: 0.6 put the entity on the
 * subscription and never on the customer, so the provider cannot find the
 * customer by its entity, and `billing resync` reads nothing back without
 * the link. The orders and held refunds are deleted, and the state noted on
 * each subscription is removed: the resync reads the subscriptions and the
 * paid orders back from the provider. The credit grants are the pipeline's
 * own table, kept.
 */
export const adapterCustomers = migrations.define({
  table: 'billingCommerceCustomers',
  migrateOne: async (ctx, row) => {
    const provider = ADAPTER_PROVIDERS.find(name => name === row.provider)
    if (provider) await linkLegacyCustomer(ctx, { provider, entityId: row.entityId, customerId: row.customerId })
    await ctx.db.delete('billingCommerceCustomers', row._id)
  },
})

export const adapterOrders = migrations.define({
  table: 'billingCommerceOrders',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('billingCommerceOrders', row._id)
  },
})

export const adapterReversals = migrations.define({
  table: 'billingCommerceReversals',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('billingCommerceReversals', row._id)
  },
})

export const adapterSubscriptionStates = migrations.define({
  table: 'billingSubscriptionChanges',
  migrateOne: (_ctx, row) => row.state === undefined ? undefined : { state: undefined },
})

/**
 * 0.7.0: A/B experiments are removed. Each experiment's row goes with the
 * counts the funnel kept for it, then the kinds it counted, who saw which
 * variant and the trail's `experiment.exposed` rows that said so; a flag's
 * stored winner is removed from its override.
 */
export const experiments = migrations.define({
  table: 'experiments',
  migrateOne: async (ctx, row) => {
    await clearExperimentCounts(ctx, row.key)
    await ctx.db.delete('experiments', row._id)
  },
})

export const experimentKinds = migrations.define({
  table: 'experimentKinds',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('experimentKinds', row._id)
  },
})

export const experimentExposures = migrations.define({
  table: 'experimentExposures',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('experimentExposures', row._id)
  },
})

export const exposureEvents = migrations.define({
  table: 'auditEvents',
  // Walks the exposures only, not the whole trail.
  customRange: q => q.withIndex('type_entityId', r => r.eq('type', 'experiment.exposed')),
  migrateOne: async (ctx, row) => {
    if (row.type === 'experiment.exposed') await ctx.db.delete('auditEvents', row._id)
  },
})

export const flagWinners = migrations.define({
  table: 'flagOverrides',
  migrateOne: (_ctx, row) => {
    if (row.override.winner === undefined) return undefined
    const { winner: _winner, ...override } = row.override
    return { override }
  },
})

/** Polar's customer ids: UUIDs, where Stripe's and Dodo's start `cus_` and Creem's `cust_`. */
const POLAR_CUSTOMER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 0.7.0: 0.6 kept a Polar entity's customer in the Polar component, which
 * 0.7 no longer mounts, and wrote its id on the entity's cached
 * entitlements. This links each entity to that customer in the records the
 * billing pipeline keeps, as provider `polar`, so its next delivery and
 * `billing resync` find it. An id of another shape (a 0.6 adapter's
 * Stripe, Dodo or Creem customer) is skipped and logged, so an app that
 * moves to Polar later never inherits it. A link already there, or a
 * customer already linked to another entity, is left as it is. Nothing is
 * asked of Polar here: `billing resync` checks each link there.
 */
export const polarCustomers = migrations.define({
  table: 'billingEntitlements',
  migrateOne: async (ctx, row) => {
    const customerId = row.customerId
    if (!customerId) return
    if (!POLAR_CUSTOMER_ID.test(customerId)) {
      logBackend('info', 'billing.customer_link_skipped', `Billing entity ${row.userId}'s cached customer id is not a Polar customer's, so it was not linked as one.`)
      return
    }
    await linkLegacyCustomer(ctx, { provider: 'polar', entityId: row.userId, customerId, carried: true })
  },
})

/**
 * 0.7.0: a 0.6 job that ended owing its charge (`chargeOwed`) kept its
 * credits held while the charge was tried again, and 0.7 tries it no more.
 * A pending one's hold goes back to the balance, uncharged; the owed
 * charge's fields go from every row.
 */
export const jobHolds = migrations.define({
  table: 'jobs',
  // A job may hold a document's whole 1 MiB, and a transaction reads 16.
  batchSize: 10,
  migrateOne: async (ctx, job) => {
    if (job.chargeOwed === undefined && job.chargeAt === undefined && job.chargeMetadata === undefined) return
    if (job.chargeOwed === 'pending' && job.hold?.reserved && !job.charged) await releaseReservation(ctx, job.owner, job.hold.externalId)
    return { chargeOwed: undefined, chargeAt: undefined, chargeMetadata: undefined }
  },
})

/**
 * 0.7.0: the hourly maintenance finds a hold that lapsed by the row's
 * `holdsLapseAt`, which 0.6 wrote on none. A hold that lapsed already goes
 * back to the balance here, and a row still holding credits is dated. The
 * credits 0.6 noted ahead of the provider (`pendingCredits`) are on the
 * balance already, so only the note goes.
 */
export const creditHolds = migrations.define({
  table: 'billingEntitlements',
  migrateOne: (_ctx, row) => {
    const undated = Boolean(row.pendingSpends?.length) && row.holdsLapseAt === undefined
    if (!undated && row.pendingCredits === undefined) return undefined
    return { ...(undated ? datedHolds(row, Date.now()) : {}), pendingCredits: undefined }
  },
})

/**
 * 0.7.0: what a plan gives is read from the catalog in code, so 0.6's copy
 * of each benefit's metadata at the provider is deleted.
 */
export const benefitMetadata = migrations.define({
  table: 'billingBenefitMetadata',
  migrateOne: async (ctx, row) => {
    await ctx.db.delete('billingBenefitMetadata', row._id)
  },
})

/**
 * 0.7.0: storage registered its quota keys in `quotaCounters`; the plan
 * quotas count in `billingQuotaKeys` now, beside them. Each registration
 * moves there, unless the key registered again since, and its row goes.
 */
export const quotaCounters = migrations.define({
  table: 'quotaCounters',
  migrateOne: async (ctx, row) => {
    const registered = await ctx.db.query('billingQuotaKeys').withIndex('userId_key', q => q.eq('userId', undefined).eq('key', row.key)).first()
    if (!registered) await ctx.db.insert('billingQuotaKeys', { key: row.key, source: row.source })
    await ctx.db.delete('quotaCounters', row._id)
  },
})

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
  personalWorkspaces: internal.migrations.personalWorkspaces,
  activeWorkspaces: internal.migrations.activeWorkspaces,
  adapterCustomers: internal.migrations.adapterCustomers,
  adapterOrders: internal.migrations.adapterOrders,
  adapterReversals: internal.migrations.adapterReversals,
  adapterSubscriptionStates: internal.migrations.adapterSubscriptionStates,
  experiments: internal.migrations.experiments,
  experimentKinds: internal.migrations.experimentKinds,
  experimentExposures: internal.migrations.experimentExposures,
  exposureEvents: internal.migrations.exposureEvents,
  flagWinners: internal.migrations.flagWinners,
  polarCustomers: internal.migrations.polarCustomers,
  jobHolds: internal.migrations.jobHolds,
  creditHolds: internal.migrations.creditHolds,
  benefitMetadata: internal.migrations.benefitMetadata,
  quotaCounters: internal.migrations.quotaCounters,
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
