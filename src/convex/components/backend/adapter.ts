import type { BetterAuthOptions } from 'better-auth/minimal'
import { createApi } from '@convex-dev/better-auth'
import { mutationGeneric, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { internal } from './_generated/api.js'
import type { Doc } from './_generated/dataModel.js'
import type { MutationCtx } from './_generated/server.js'
import { noteAddress } from './addresses.js'
import { signingKey } from './signingKeys.js'
import { dropSessionDevices } from './push.js'
import { authSchema as schema } from './schema.js'
import { assertSlugFree, reserveSlug } from './slugs.js'

/**
 * What the component adapter asks of the auth library's schema: the tables,
 * and which field no two rows may share. The library's own tables come with
 * the options; of the packaged plugins only the workspaces add a unique
 * field, a workspace's slug. The plugins themselves stay out: they bring
 * their routes, and the passkey one a certificate parser, into a module
 * every signed-in request loads. test/unit/adapter-plugins.test.ts holds
 * the unique fields to the ones of the plugins `buildAuthOptions` builds.
 */
const options: BetterAuthOptions = {
  rateLimit: { storage: 'database' },
  plugins: [{ id: 'organization', schema: { organization: { fields: { slug: { type: 'string', required: true, unique: true } } } } }],
}

type Write = RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
type Wrapped = Write & { _handler: (ctx: unknown, args: unknown) => Promise<unknown>, exportArgs: () => string }

const api = createApi(schema, () => options)
const insert = api.create as unknown as Wrapped
const update = api.updateOne as unknown as Wrapped
const find = api.findOne as unknown as Wrapped
const remove = api.deleteOne as unknown as Wrapped
const removeMany = api.deleteMany as unknown as Wrapped

/** A workspace as its slug's record needs it. */
type Workspace = Pick<Doc<'organization'>, '_id' | 'slug'>

/**
 * The library's `create`, with its own argument validator, except for a
 * session signing key made while another one signs already: that one is
 * returned and nothing is stored (signingKeys.ts says why). In one transaction, so
 * of several keys made at once a single one is ever stored. A workspace
 * under another's slug is refused (slugs.ts).
 */
export const create = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, data: { privateKey: string, alg?: string | null, slug?: string } } }) => {
  const { model, data } = args.input
  if (model === 'organization' && data.slug) await assertSlugFree(ctx as unknown as MutationCtx, data.slug)
  const signing = model === 'jwks' ? await signingKey(ctx as unknown as MutationCtx, data) : null
  return signing ?? await insert._handler(ctx, args)
}), { exportArgs: insert.exportArgs }) as unknown as Write

/** A workspace's new slug: refused when it is another's, and the one it gives up stays its own. */
async function changeSlug(ctx: MutationCtx, args: { input: { model: string, where?: unknown[], update: { slug?: string } } }): Promise<unknown> {
  const { model, where, update: { slug } } = args.input
  const before = await find._handler(ctx, { model, where }) as Workspace | null
  if (before && slug && before.slug !== slug) {
    await assertSlugFree(ctx, slug, before._id)
    await reserveSlug(ctx, before.slug, before._id)
  }
  return await update._handler(ctx, args)
}

/** What is read of an account around its update. */
interface Holder { _id: string, email: string, emailVerified: boolean }

/**
 * The library's `updateOne`, with its own argument validator. An account
 * that moves to another address has the one it leaves noted in the same
 * transaction (addresses.ts), whichever route moved it; one it never
 * confirmed was never its own. A workspace's slug changes as
 * {@link changeSlug} says.
 */
export const updateOne = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, where?: unknown[], update: { email?: string, slug?: string } } }) => {
  const { model, where, update: { email } } = args.input
  if (model === 'organization') return await changeSlug(ctx as unknown as MutationCtx, args)
  if (model !== 'user' || !email) return await update._handler(ctx, args)
  const before = await find._handler(ctx, { model, where }) as Holder | null
  const after = await update._handler(ctx, args)
  if (before?.emailVerified && before.email !== email) await noteAddress(ctx as unknown as MutationCtx, before._id, before.email, email)
  return after
}), { exportArgs: update.exportArgs }) as unknown as Write

/**
 * The library's `deleteOne`, with its own argument validator. A session
 * takes the push devices subscribed in it with it, whichever route ended it,
 * and a deleted workspace's slug goes to nobody else (slugs.ts), and its API
 * keys go (apiKeys.ts).
 */
export const deleteOne = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, where?: unknown[] } }) => {
  const { model, where } = args.input
  const workspace = model === 'organization' ? await find._handler(ctx, { model, where }) as Workspace | null : null
  if (workspace) {
    await reserveSlug(ctx as unknown as MutationCtx, workspace.slug)
    // Its API keys stopped with it: a call reads the workspace too. Their rows go in batches of their own.
    await ctx.scheduler.runAfter(0, internal.apiKeys.dropWorkspace, { workspaceId: workspace._id })
  }
  const row = await remove._handler(ctx, args) as { _id: string } | undefined
  if (row && model === 'session') await dropSessionDevices(ctx as unknown as MutationCtx, row._id)
  return row
}), { exportArgs: remove.exportArgs }) as unknown as Write

/** The library's `deleteMany`: sessions take their push devices with them, as in {@link deleteOne}. */
export const deleteMany = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string } }) => {
  const deleted = await removeMany._handler(ctx, args) as { ids: string[] }
  if (args.input.model === 'session') for (const id of deleted.ids) await dropSessionDevices(ctx as unknown as MutationCtx, id)
  return deleted
}), { exportArgs: removeMany.exportArgs }) as unknown as Write

export const {
  findOne,
  findMany,
  updateMany,
  consumeOne,
  incrementOne,
} = api as unknown as {
  findOne: RegisteredQuery<'public', Record<string, unknown>, Promise<unknown>>
  findMany: RegisteredQuery<'public', Record<string, unknown>, Promise<unknown>>
  updateMany: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  consumeOne: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  incrementOne: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
}
