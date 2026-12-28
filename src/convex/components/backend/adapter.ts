import { passkey } from '@better-auth/passkey'
import type { BetterAuthOptions } from 'better-auth/minimal'
import { admin, emailOTP, lastLoginMethod, organization, twoFactor } from 'better-auth/plugins'
import { createApi } from '@convex-dev/better-auth'
import { convex } from '@convex-dev/better-auth/plugins'
import { mutationGeneric, type RegisteredMutation, type RegisteredQuery } from 'convex/server'
import { ACCOUNT_FIELDS, PASSKEY_ONLY_PLUGIN, SESSION_FIELDS } from '../../auth/plugins.js'
import { CLIENT_ADDRESS_PLUGIN_ID } from '../../auth/client-address.js'
import { SECRET_ROTATION_PLUGIN_ID } from '../../auth/secret-rotation.js'
import { REAUTHENTICATION_PLUGIN_ID, TWO_FACTOR_STEP_PLUGIN_ID } from '../../auth/two-factor.js'
import type { Doc } from './_generated/dataModel.js'
import type { MutationCtx } from './_generated/server.js'
import { noteAddress } from './addresses.js'
import { signingKey } from './keys.js'
import { dropSessionDevices } from './push.js'
import { authSchema as schema } from './schema.js'
import { assertSlugFree, reserveSlug } from './slugs.js'

/**
 * Options used solely to derive the auth schema (via `getAuthTables`) for the
 * component adapter. Mirrors upstream @convex-dev/better-auth component/adapter
 * pattern (see their auth-options.ts + adapter.ts) but limited to plugins we
 * enable by default (convex + emailOTP + passkey + lastLoginMethod + admin +
 * organization + two-factor + passkey-only + the secret rotation + the client address) for minimal surface. ⚠ Keep this
 * plugin set aligned with the default set `buildAuthOptions` builds
 * (src/convex/auth/better-auth-options.ts) —
 * a plugin enabled there but missing here leaves its tables out of the
 * adapter's derived schema.
 */
const options: BetterAuthOptions = {
  rateLimit: { storage: 'database' },
  // The account fields the package adds (`user.locale`).
  user: { additionalFields: ACCOUNT_FIELDS },
  // The session fields the package adds (`session.signInMethod`).
  session: { additionalFields: SESSION_FIELDS },
  plugins: [
    convex({
      authConfig: { providers: [{ applicationID: 'convex', domain: '' }] },
    }),
    emailOTP({ sendVerificationOTP: async () => {} }),
    passkey(),
    // The account's `lastLoginMethod` field.
    lastLoginMethod({ storeInDatabase: true }),
    admin(),
    organization(),
    // The authenticator app: the account's switch, its secret and backup codes.
    twoFactor(),
    // Its second step after a sign-in code: no tables.
    { id: TWO_FACTOR_STEP_PLUGIN_ID },
    // The same step when it confirms a session: no tables.
    { id: REAUTHENTICATION_PLUGIN_ID },
    // Passkey-only accounts: the account's switch and recovery code, the recovery session's mark.
    { id: PASSKEY_ONLY_PLUGIN.id, schema: PASSKEY_ONLY_PLUGIN.schema },
    // The AUTH_SECRET rotation's cookie re-signing: no tables.
    { id: SECRET_ROTATION_PLUGIN_ID },
    // The client's address behind the app's auth proxy: no tables.
    { id: CLIENT_ADDRESS_PLUGIN_ID },
  ],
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
 * returned and nothing is stored (keys.ts says why). In one transaction, so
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
 * and a deleted workspace's slug goes to nobody else (slugs.ts).
 */
export const deleteOne = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, where?: unknown[] } }) => {
  const { model, where } = args.input
  const workspace = model === 'organization' ? await find._handler(ctx, { model, where }) as Workspace | null : null
  if (workspace) await reserveSlug(ctx as unknown as MutationCtx, workspace.slug)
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
