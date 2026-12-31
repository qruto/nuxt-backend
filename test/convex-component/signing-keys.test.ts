/// <reference types="vite/client" />

import { beforeEach, describe, expect, test } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'

// The session signing keys, one for each version of AUTH_SECRET: the
// adapter's `create` stores no second one, and `signingKeys:rotate` and
// `signingKeys:retire`, the keys' half of `nuxt-backend env rotate AUTH_SECRET`,
// take the older secrets' keys only. A second key for a version is one Convex
// has not read, and it refuses every session signed with it.

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

const NEW = 1_798_174_000

/** A key as the auth library stores one: its private half in an envelope naming the secret's version, or bare for a plain secret. */
function key(version: number, name: string, expiresAt?: number) {
  return {
    publicKey: '{"kty":"RSA"}',
    privateKey: JSON.stringify(version === 0 ? name : `$ba$${version}$${name}`),
    alg: 'RS256',
    createdAt: Date.now(),
    ...(expiresAt === undefined ? {} : { expiresAt }),
  }
}

const make = (version: number, name: string) => t.mutation(api.adapter.create, { input: { model: 'jwks', data: key(version, name) } }) as Promise<{ _id: string, privateKey: string }>
const rows = () => t.run(ctx => ctx.db.query('jwks').collect())

describe('making a signing key', () => {
  test('several first sign-ins at once share the first one stored', async () => {
    const made = await Promise.all(['a', 'b', 'c', 'd'].map(name => make(0, name)))
    expect(new Set(made.map(row => row._id)).size).toBe(1)
    const stored = await rows()
    expect(stored).toHaveLength(1)
    // Each caller signs with the row it got back: the stored one, not the one it made.
    expect(new Set(made.map(row => row.privateKey))).toEqual(new Set([stored[0]!.privateKey]))
  })

  test('a new version of the secret gets a key of its own, once', async () => {
    const old = await make(0, 'old')
    const [one, two] = await Promise.all([make(NEW, 'one'), make(NEW, 'two')])
    expect(one._id).toBe(two._id)
    expect(one._id).not.toBe(old._id)
    expect(await rows()).toHaveLength(2)
    // A request that began before the rotation, still holding the old secret, puts no key over the new one.
    expect((await make(0, 'late'))._id).toBe(old._id)
    await t.mutation(internal.signingKeys.rotate, { keyVersion: NEW })
    expect((await make(0, 'later'))._id).toBe(one._id)
  })

  test('an expired key, or one of another algorithm, is no key to sign with', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('jwks', key(0, 'expired', Date.now() - 1))
      await ctx.db.insert('jwks', { ...key(0, 'other'), alg: 'EdDSA' })
    })
    await make(0, 'fresh')
    expect(await rows()).toHaveLength(3)
  })

  test('the other tables are untouched, and an argument the library does not take is refused', async () => {
    const user = { name: 'Ada', email: 'ada@example.com', emailVerified: true, createdAt: 1, updatedAt: 1 }
    expect(await t.mutation(api.adapter.create, { input: { model: 'user', data: user } })).toMatchObject({ email: 'ada@example.com' })
    await expect(t.mutation(api.adapter.create, { input: { model: 'jwks', data: { publicKey: '{}' } } } as never)).rejects.toThrow()
  })
})

describe('signingKeys:rotate', () => {
  test('expires the older secrets\' keys and keeps them all, so their public halves stay published', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('jwks', key(0, 'signing'))
      await ctx.db.insert('jwks', key(0, 'expired', Date.now() - 4000))
    })
    expect(await t.mutation(internal.signingKeys.rotate, { keyVersion: NEW })).toEqual({ expired: 1, kept: 1 })
    const stored = await rows()
    expect(stored).toHaveLength(2)
    for (const row of stored) expect(row.expiresAt).toBeLessThanOrEqual(Date.now())
  })

  test('leaves the key the new secret already has: Convex may have read it', async () => {
    await make(0, 'old')
    const { _id } = await make(NEW, 'new')
    expect(await t.mutation(internal.signingKeys.rotate, { keyVersion: NEW })).toEqual({ expired: 1, kept: 1 })
    expect((await rows()).find(row => row._id === _id)!.expiresAt).toBeUndefined()
  })

  test('refuses to run without the version, so no key rotates apart from its secret', async () => {
    await make(0, 'signing')
    await expect(t.mutation(internal.signingKeys.rotate, {} as never)).rejects.toThrow()
    expect((await rows())[0]!.expiresAt).toBeUndefined()
  })
})

describe('signingKeys:retire', () => {
  test('removes the older secrets\' keys, expired or not, and keeps the one signing now', async () => {
    await t.run(async (ctx) => {
      await ctx.db.insert('jwks', key(0, 'expired', Date.now() - 4000))
      await ctx.db.insert('jwks', key(0, 'never expired'))
      await ctx.db.insert('jwks', key(NEW, 'signing'))
    })
    expect(await t.mutation(internal.signingKeys.retire, { keyVersion: NEW })).toEqual({ removed: 2, signing: 1 })
    expect((await rows()).map(row => row.privateKey)).toEqual([key(NEW, 'signing').privateKey])
  })
})

describe('authenticator apps through a rotation', () => {
  const sealedAs = (version: number, name: string) => (version === 0 ? name : `$ba$${version}$${name}`)
  const app = (userId: string, version: number) => t.run(ctx => ctx.db.insert('twoFactor', { userId, secret: sealedAs(version, 'key'), backupCodes: sealedAs(version, 'codes') }))

  test('lists the ones under an older secret, page by page, and replaces those alone', async () => {
    const ids = [] as string[]
    for (let n = 0; n < 25; n++) ids.push(await app(`u${n}`, 0))
    const fresh = await app('fresh', NEW)
    const first = await t.query(internal.signingKeys.sealed, { keyVersion: NEW, cursor: null })
    const second = await t.query(internal.signingKeys.sealed, { keyVersion: NEW, cursor: first.cursor })
    expect([...first.rows, ...second.rows].map(row => row.id)).toEqual(ids)
    expect(second.cursor).toBeNull()

    const [one, two] = first.rows
    const moved = await t.mutation(internal.signingKeys.reseal, { keyVersion: NEW, rows: [
      { id: one!.id, secret: sealedAs(NEW, 'moved'), backupCodes: sealedAs(NEW, 'moved') },
      // Under no newer secret, or replaced since: neither is written.
      { id: two!.id, secret: 'bare' },
      { id: fresh, secret: sealedAs(NEW, 'late') },
    ] })
    expect(moved).toBe(1)
    const rows = await t.run(ctx => ctx.db.query('twoFactor').collect())
    expect(rows.find(row => row._id === one!.id)).toMatchObject({ secret: sealedAs(NEW, 'moved'), backupCodes: sealedAs(NEW, 'moved') })
    expect(rows.find(row => row._id === two!.id)!.secret).toBe('key')
    expect(rows.find(row => row._id === fresh)!.secret).toBe(sealedAs(NEW, 'key'))
  })
})
