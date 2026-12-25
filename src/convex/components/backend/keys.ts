import { v } from 'convex/values'
import type { Doc } from './_generated/dataModel.js'
import { internalMutation, type MutationCtx } from './_generated/server.js'
import { keySecretVersion } from '../../core/secrets.js'

/**
 * The session signing keys. Convex checks a session token against the key
 * set it last read, and keeps one for up to ten minutes: a token signed with
 * a key made after that read is refused until then. So a key comes with its
 * secret. Each version of `AUTH_SECRET` has one key, encrypted with it, and
 * the key set's URL names the versions the deployment holds (auth.config.ts):
 * another version is another URL, which Convex reads afresh, and the route
 * makes the version's key before it answers (auth/secret-rotation.ts).
 *
 * `rotate` and `retire` are the keys' half of `nuxt-backend env rotate
 * AUTH_SECRET`. Internal: only the Convex CLI calls them (`convex run
 * --component backend keys:rotate`), with the deployment's admin key. Both
 * take the version of the secret that signs now and leave its key alone: a
 * second key for the same version is what Convex would refuse, so keys never
 * rotate without the secret.
 */

/** The most keys a deployment holds: one signing, a few rotated out. A bound for the reads below. */
const MAX_KEYS = 100

/** Whether a key still signs. */
function isLive(key: { expiresAt?: number | null }, now: number): boolean {
  return typeof key.expiresAt !== 'number' || key.expiresAt > now
}

/**
 * The key that signs already, when the auth library is about to store
 * another beside it: one of the same algorithm, whose secret is as new.
 * Several first sign-ins at once each make a key; the first one stored is
 * everyone's, so Convex never meets a second it has not read.
 */
export async function signingKey(ctx: Pick<MutationCtx, 'db'>, made: { privateKey: string, alg?: string | null }): Promise<Doc<'jwks'> | null> {
  const now = Date.now()
  const version = keySecretVersion(made.privateKey)
  const keys = await ctx.db.query('jwks').take(MAX_KEYS)
  return keys.find(key => isLive(key, now) && key.alg === made.alg && keySecretVersion(key.privateKey) >= version) ?? null
}

/**
 * Expire the keys of the secrets before `keyVersion`: the next token is
 * signed with that version's key. Their public halves stay published for the
 * auth library's grace period (30 days), so a token signed a moment before
 * stays valid until it expires.
 */
export const rotate = internalMutation({
  args: { keyVersion: v.number() },
  returns: v.object({ expired: v.number(), kept: v.number() }),
  handler: async (ctx, { keyVersion }) => {
    const now = Date.now()
    const keys = await ctx.db.query('jwks').take(MAX_KEYS)
    const older = keys.filter(key => isLive(key, now) && keySecretVersion(key.privateKey) < keyVersion)
    for (const key of older) await ctx.db.patch('jwks', key._id, { expiresAt: now })
    return { expired: older.length, kept: keys.length - older.length }
  },
})

/** Remove the keys of the secrets before `keyVersion`, signing or not: nothing can decrypt them once those secrets go. */
export const retire = internalMutation({
  args: { keyVersion: v.number() },
  returns: v.object({ removed: v.number(), signing: v.number() }),
  handler: async (ctx, { keyVersion }) => {
    const keys = await ctx.db.query('jwks').take(MAX_KEYS)
    const older = keys.filter(key => keySecretVersion(key.privateKey) < keyVersion)
    for (const key of older) await ctx.db.delete('jwks', key._id)
    return { removed: older.length, signing: keys.length - older.length }
  },
})
