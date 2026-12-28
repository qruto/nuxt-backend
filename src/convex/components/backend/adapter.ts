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
import type { MutationCtx } from './_generated/server.js'
import { noteAddress } from './addresses.js'
import { signingKey } from './keys.js'
import { authSchema as schema } from './schema.js'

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

/**
 * The library's `create`, with its own argument validator, except for a
 * session signing key made while another one signs already: that one is
 * returned and nothing is stored (keys.ts says why). In one transaction, so
 * of several keys made at once a single one is ever stored.
 */
export const create = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, data: { privateKey: string, alg?: string | null } } }) => {
  const signing = args.input.model === 'jwks' ? await signingKey(ctx as unknown as MutationCtx, args.input.data) : null
  return signing ?? await insert._handler(ctx, args)
}), { exportArgs: insert.exportArgs }) as unknown as Write

/** What is read of an account around its update. */
interface Holder { _id: string, email: string, emailVerified: boolean }

/**
 * The library's `updateOne`, with its own argument validator. An account
 * that moves to another address has the one it leaves noted in the same
 * transaction (addresses.ts), whichever route moved it; one it never
 * confirmed was never its own.
 */
export const updateOne = Object.assign(mutationGeneric(async (ctx, args: { input: { model: string, where?: unknown[], update: { email?: string } } }) => {
  const { model, where, update: { email } } = args.input
  if (model !== 'user' || !email) return await update._handler(ctx, args)
  const before = await find._handler(ctx, { model, where }) as Holder | null
  const after = await update._handler(ctx, args)
  if (before?.emailVerified && before.email !== email) await noteAddress(ctx as unknown as MutationCtx, before._id, before.email, email)
  return after
}), { exportArgs: update.exportArgs }) as unknown as Write

export const {
  findOne,
  findMany,
  updateMany,
  deleteOne,
  deleteMany,
  consumeOne,
  incrementOne,
} = api as unknown as {
  findOne: RegisteredQuery<'public', Record<string, unknown>, Promise<unknown>>
  findMany: RegisteredQuery<'public', Record<string, unknown>, Promise<unknown>>
  updateMany: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  deleteOne: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  deleteMany: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  consumeOne: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
  incrementOne: RegisteredMutation<'public', Record<string, unknown>, Promise<unknown>>
}
