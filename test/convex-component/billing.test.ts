/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import component from '../../src/convex/test'
import schema from '../../src/convex/components/backend/schema'
import { api } from '../../src/convex/components/backend/_generated/api'
import { PENDING_CREDIT_TTL_MS } from '../../src/convex/constants'

// Run the backend component as the root app: its schema (which owns the
// `billingEntitlements` table) plus its own module glob. `convex-test` strips
// the `./components/backend/` prefix via the `_generated` heuristic, so
// `api.billing.*` resolves to the component functions.
let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

describe('billing entitlement cache (component)', () => {
  test('upsert then getByUser returns the cached row', async () => {
    await t.mutation(api.billing.upsert, {
      userId: 'u1',
      customerId: 'cus_1',
      activeProductIds: ['prod_pro'],
      benefits: [{ id: 'g1', benefitId: 'ben_1', type: 'custom', metadata: { key: 'premium' } }],
      meters: [{ meterId: 'm1', consumedUnits: 1, creditedUnits: 10, balance: 9 }],
    })

    const row = await t.query(api.billing.getByUser, { userId: 'u1' })

    expect(row).toMatchObject({
      customerId: 'cus_1',
      activeProductIds: ['prod_pro'],
      benefits: [{ id: 'g1', benefitId: 'ben_1', type: 'custom', metadata: { key: 'premium' } }],
      meters: [{ meterId: 'm1', consumedUnits: 1, creditedUnits: 10, balance: 9 }],
    })
  })

  test('getByUser returns null for an unknown user', async () => {
    expect(await t.query(api.billing.getByUser, { userId: 'nobody' })).toBeNull()
  })

  test('upsert patches the existing row instead of inserting a duplicate', async () => {
    await t.mutation(api.billing.upsert, { userId: 'u1', activeProductIds: ['p1'], benefits: [], meters: [] })
    await t.mutation(api.billing.upsert, { userId: 'u1', activeProductIds: ['p2'], benefits: [], meters: [] })

    // getByUser uses `.unique()`, which throws if a duplicate row exists — so a
    // successful read of the updated value proves the second upsert patched.
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.activeProductIds).toStrictEqual(['p2'])
  })

  test('userByCustomer resolves the user id, and null when unknown', async () => {
    await t.mutation(api.billing.upsert, {
      userId: 'u1', customerId: 'cus_1', activeProductIds: [], benefits: [], meters: [],
    })

    expect(await t.query(api.billing.userByCustomer, { customerId: 'cus_1' })).toBe('u1')
    expect(await t.query(api.billing.userByCustomer, { customerId: 'cus_x' })).toBeNull()
  })

  test('deleteByUser forgets one entity and leaves the rest', async () => {
    await t.mutation(api.billing.upsert, { userId: 'u1', customerId: 'cus_1', activeProductIds: [], benefits: [], meters: [] })
    await t.mutation(api.billing.upsert, { userId: 'u2', customerId: 'cus_2', activeProductIds: [], benefits: [], meters: [] })

    expect(await t.mutation(api.billing.deleteByUser, { userId: 'u1' })).toBeNull()

    expect(await t.query(api.billing.getByUser, { userId: 'u1' })).toBeNull()
    expect(await t.query(api.billing.userByCustomer, { customerId: 'cus_1' })).toBeNull()
    expect(await t.query(api.billing.getByUser, { userId: 'u2' })).toMatchObject({ customerId: 'cus_2' })
    // Unknown entities are a no-op, not an error.
    expect(await t.mutation(api.billing.deleteByUser, { userId: 'nobody' })).toBeNull()
  })

  test('clear wipes the cache', async () => {
    await t.mutation(api.billing.upsert, { userId: 'u1', activeProductIds: [], benefits: [], meters: [] })
    await t.mutation(api.billing.clear, {})
    expect(await t.query(api.billing.getByUser, { userId: 'u1' })).toBeNull()
  })
})

// A checkout must not answer "valid or not" for one code after another: the
// component counts each code attempt per entity, in a window, before the
// provider is asked, and a checkout gives back the ones it did not refuse.
describe('discount-code attempts (component)', () => {
  const HOUR = 60 * 60 * 1000
  const limits = { max: 3, windowMs: HOUR }
  const reserve = (userId = 'u1') => t.mutation(api.billing.reserveDiscountCode, { userId, ...limits })
  const counted = async () => (await t.run(ctx => ctx.db.query('billingDiscountAttempts').collect())).map(row => [row.userId, row.refused])

  afterEach(() => {
    vi.useRealTimers()
  })

  test('refuses past max in the window with the wait left, then starts over', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 17, 12) })
    const start = Date.now()
    for (let i = 0; i < 3; i++) expect(await reserve()).toEqual({ reserved: true, windowStart: start })

    vi.advanceTimersByTime(10 * 60 * 1000)
    expect(await reserve()).toEqual({ reserved: false, retryAfter: 50 * 60 * 1000 })
    // Per entity: another one is not held back.
    expect(await reserve('u2')).toMatchObject({ reserved: true })

    vi.advanceTimersByTime(HOUR)
    // An attempt after the window counts from one again, on the same row.
    expect(await reserve()).toEqual({ reserved: true, windowStart: Date.now() })
    expect(await counted()).toEqual([['u1', 1], ['u2', 1]])
  })

  test('concurrent reservations never count past max', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => reserve()))
    expect(results.filter(result => result.reserved)).toHaveLength(3)
    expect(await counted()).toEqual([['u1', 3]])
  })

  test('a release gives the attempt back, only in the window it was counted in', async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 9, 17, 12) })
    const first = await reserve()
    if (!first.reserved) throw new Error('expected a reservation')
    await reserve()
    await t.mutation(api.billing.releaseDiscountCode, { userId: 'u1', windowStart: first.windowStart })
    expect(await counted()).toEqual([['u1', 1]])

    vi.advanceTimersByTime(HOUR)
    await reserve()
    // A late release from the old window leaves the new one alone.
    await t.mutation(api.billing.releaseDiscountCode, { userId: 'u1', windowStart: first.windowStart })
    expect(await counted()).toEqual([['u1', 1]])
    // Unknown entities are a no-op.
    expect(await t.mutation(api.billing.releaseDiscountCode, { userId: 'nobody', windowStart: 0 })).toBeNull()
  })

  test('deleteByUser forgets the entity\'s attempts too', async () => {
    await reserve()
    await t.mutation(api.billing.deleteByUser, { userId: 'u1' })
    expect(await t.run(ctx => ctx.db.query('billingDiscountAttempts').collect())).toEqual([])
  })
})

describe('spend reservations (reserve → settle / release)', () => {
  const seed = async (balance = 1) => {
    await t.mutation(api.billing.upsert, {
      userId: 'u1',
      activeProductIds: [],
      benefits: [],
      meters: [{ meterId: 'm1', consumedUnits: 0, creditedUnits: balance, balance }],
    })
  }

  test('two concurrent spends against balance 1 — exactly one wins', async () => {
    await seed(1)
    const [a, b] = await Promise.all([
      t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'a' }),
      t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'b' }),
    ])
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1)
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.meters[0]).toMatchObject({ balance: 0, consumedUnits: 1 })
  })

  test('debit distinguishes cold cache from insufficient balance', async () => {
    expect(await t.mutation(api.billing.debit, { userId: 'nobody', meterId: 'm1', amount: 1, externalId: 'x' }))
      .toMatchObject({ ok: false, reason: 'no-row' })
    await seed(1)
    expect(await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'other', amount: 1, externalId: 'x' }))
      .toMatchObject({ ok: false, reason: 'no-meter' })
    expect(await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 2, externalId: 'x' }))
      .toMatchObject({ ok: false, reason: 'insufficient', balance: 1 })
  })

  test('re-reserving the same externalId is idempotent', async () => {
    await seed(2)
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'same' })
    const again = await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'same' })
    expect(again.ok).toBe(true)
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.meters[0]?.balance).toBe(1) // decremented once, not twice
  })

  test('release re-credits; settle keeps the spend', async () => {
    await seed(2)
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'r1' })
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 's1' })
    await t.mutation(api.billing.release, { userId: 'u1', externalId: 'r1' })
    await t.mutation(api.billing.settle, { userId: 'u1', externalId: 's1' })
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.meters[0]).toMatchObject({ balance: 1, consumedUnits: 1 })
  })

  test('release with keep lets only the rest go: what it kept stays held, so no spend after it can take it', async () => {
    const pending = () => t.run(async ctx => (await ctx.db.query('billingEntitlements').first())?.pendingSpends)
    // A job held 5; its charge of 3 was refused, and is tried again later.
    await seed(5)
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 5, externalId: 'job', hold: 60_000 })
    await t.mutation(api.billing.release, { userId: 'u1', externalId: 'job', keep: 3 })
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.meters[0]).toMatchObject({ balance: 2, consumedUnits: 3 })
    expect(await pending()).toEqual([expect.objectContaining({ externalId: 'job', amount: 3 })])
    // Another spend finds only the 2 that went back.
    expect(await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 3, externalId: 'other' }))
      .toMatchObject({ ok: false, reason: 'insufficient', balance: 2 })
    // Taken again under its id, it is the same hold, not a second one.
    expect(await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 3, externalId: 'job', allowOverage: true }))
      .toMatchObject({ ok: true, balance: 2 })
    // A provider read still counts it, and a keep above what it holds keeps it whole.
    await t.mutation(api.billing.upsert, { userId: 'u1', activeProductIds: [], benefits: [], meters: [{ meterId: 'm1', consumedUnits: 0, creditedUnits: 5, balance: 5 }] })
    await t.mutation(api.billing.release, { userId: 'u1', externalId: 'job', keep: 10 })
    expect((await t.query(api.billing.getByUser, { userId: 'u1' }))?.meters[0]).toMatchObject({ balance: 2 })
    // Once the caller stops trying, a release without keep lets it all go.
    await t.mutation(api.billing.release, { userId: 'u1', externalId: 'job' })
    expect((await t.query(api.billing.getByUser, { userId: 'u1' }))?.meters[0]).toMatchObject({ balance: 5 })
    expect(await pending()).toEqual([])
  })

  test('upsert re-subtracts active reservations from fresh provider state', async () => {
    await seed(5)
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 2, externalId: 'inflight' })
    // A webhook-driven refresh lands mid-spend with pre-spend provider truth.
    await t.mutation(api.billing.upsert, {
      userId: 'u1',
      activeProductIds: [],
      benefits: [],
      meters: [{ meterId: 'm1', consumedUnits: 0, creditedUnits: 5, balance: 5 }],
    })
    const row = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(row?.meters[0]).toMatchObject({ balance: 3, consumedUnits: 2 })
    // After settling, provider truth stands as-is on the next refresh.
    await t.mutation(api.billing.settle, { userId: 'u1', externalId: 'inflight' })
    await t.mutation(api.billing.upsert, {
      userId: 'u1',
      activeProductIds: [],
      benefits: [],
      meters: [{ meterId: 'm1', consumedUnits: 2, creditedUnits: 5, balance: 3 }],
    })
    const settled = await t.query(api.billing.getByUser, { userId: 'u1' })
    expect(settled?.meters[0]).toMatchObject({ balance: 3, consumedUnits: 2 })
  })
})

// `v.number()` admits NaN and the infinities, and a negative debit is a credit.
// The app layer refuses them first; the cache holds the same line on its own,
// so no caller can corrupt a balance — and a balance that is already not a
// number refuses spends rather than waving them all through.
describe('amounts the cache refuses', () => {
  const seed = async (balance = 10) => {
    await t.mutation(api.billing.upsert, {
      userId: 'u1',
      activeProductIds: [],
      benefits: [],
      meters: [{ meterId: 'm1', consumedUnits: 0, creditedUnits: balance, balance }],
    })
  }
  const meter = async () => (await t.query(api.billing.getByUser, { userId: 'u1' }))?.meters[0]

  test.each([
    ['negative', -5],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('debit refuses a %s amount and writes nothing', async (_label, amount) => {
    await seed()

    await expect(t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount, externalId: 'x' }))
      .rejects.toThrow(/billing\.debit: `amount` must be a finite number above zero/)
    expect(await meter()).toMatchObject({ balance: 10, consumedUnits: 0 })
  })

  test.each([
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('release refuses a %s keep and lets nothing go', async (_label, keep) => {
    await seed()
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 4, externalId: 'x' })

    await expect(t.mutation(api.billing.release, { userId: 'u1', externalId: 'x', keep }))
      .rejects.toThrow(/billing\.release: `keep` must be a finite number of zero or more/)
    expect(await meter()).toMatchObject({ balance: 6, consumedUnits: 4 })
  })

  test('debit fails closed on a balance that is not a number', async () => {
    await seed(Number.NaN)

    expect(await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 1, externalId: 'x' }))
      .toMatchObject({ ok: false, reason: 'insufficient' })
  })

  test.each([
    ['negative', -1],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('settle and finalize refuse a %s finalAmount and keep the reservation', async (_label, finalAmount) => {
    await seed()
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 4, externalId: 'held' })

    await expect(t.mutation(api.billing.settle, { userId: 'u1', externalId: 'held', finalAmount }))
      .rejects.toThrow(/billing\.settle: `finalAmount` must be a finite number of zero or more/)
    await expect(t.mutation(api.billing.finalize, { userId: 'u1', externalId: 'held', finalAmount }))
      .rejects.toThrow(/billing\.finalize: `finalAmount` must be a finite number of zero or more/)
    expect(await meter()).toMatchObject({ balance: 6, consumedUnits: 4 })

    // Still releasable: nothing was half-settled.
    await t.mutation(api.billing.release, { userId: 'u1', externalId: 'held' })
    expect(await meter()).toMatchObject({ balance: 10, consumedUnits: 0 })
  })

  test('a finalAmount of zero settles the whole reservation back', async () => {
    await seed()
    await t.mutation(api.billing.debit, { userId: 'u1', meterId: 'm1', amount: 4, externalId: 'free' })

    expect(await t.mutation(api.billing.finalize, { userId: 'u1', externalId: 'free', finalAmount: 0 }))
      .toMatchObject({ settled: true, released: 4, balance: 10 })
  })

  test.each([
    ['negative', -5],
    ['zero', 0],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('credit refuses a %s amount and writes nothing', async (_label, amount) => {
    await seed()

    await expect(t.mutation(api.billing.credit, { userId: 'u1', meterId: 'm1', amount }))
      .rejects.toThrow(/billing\.credit: `amount` must be a finite number above zero/)
    expect(await meter()).toMatchObject({ balance: 10, consumedUnits: 0 })
  })
})

describe('credits ahead of the provider (component)', () => {
  const synced = (meters: Array<{ meterId: string, consumedUnits: number, creditedUnits: number, balance: number }>) =>
    t.mutation(api.billing.upsert, { userId: 'u1', activeProductIds: [], benefits: [], meters })
  const meters = async () => (await t.query(api.billing.getByUser, { userId: 'u1' }))?.meters

  afterEach(() => vi.useRealTimers())

  test('a credit under a key lands once, and adds a meter the cache does not list yet', async () => {
    await synced([])
    await t.mutation(api.billing.credit, { userId: 'u1', meterId: 'm1', amount: 8, externalId: 'welcome:u1' })
    await t.mutation(api.billing.credit, { userId: 'u1', meterId: 'm1', amount: 8, externalId: 'welcome:u1' })
    expect(await meters()).toEqual([{ meterId: 'm1', consumedUnits: 0, creditedUnits: 0, balance: 8 }])
  })

  test('a provider read that does not count it yet takes nothing back, until its window has passed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await synced([{ meterId: 'm1', consumedUnits: 0, creditedUnits: 500, balance: 500 }])
    await t.mutation(api.billing.credit, { userId: 'u1', meterId: 'm1', amount: 8, externalId: 'welcome:u1' })
    // The provider has not applied the event: the read still says 500.
    await synced([{ meterId: 'm1', consumedUnits: 0, creditedUnits: 500, balance: 500 }])
    expect((await meters())![0]).toMatchObject({ balance: 508, consumedUnits: 0 })
    // A read that counts it, and more, wins.
    await synced([{ meterId: 'm1', consumedUnits: -8, creditedUnits: 530, balance: 538 }])
    expect((await meters())![0]).toMatchObject({ balance: 538 })
    // Once the window has passed, the provider's word is the balance again.
    vi.setSystemTime(Date.now() + PENDING_CREDIT_TTL_MS + 1)
    await synced([{ meterId: 'm1', consumedUnits: 0, creditedUnits: 500, balance: 500 }])
    expect((await meters())![0]).toMatchObject({ balance: 500 })
  })

  test('a meter the provider does not list yet stays while its credit is pending', async () => {
    await synced([])
    await t.mutation(api.billing.credit, { userId: 'u1', meterId: 'm1', amount: 8, externalId: 'welcome:u1' })
    await synced([])
    expect(await meters()).toEqual([{ meterId: 'm1', consumedUnits: 0, creditedUnits: 0, balance: 8 }])
  })

  test('a person\'s welcome grant is claimed once: again by the same entity, never by another', async () => {
    expect(await t.mutation(api.billing.claimWelcome, { address: 'hash-ada', entityId: 'ws_1' })).toBe(true)
    expect(await t.mutation(api.billing.claimWelcome, { address: 'hash-ada', entityId: 'ws_1' })).toBe(true)
    expect(await t.mutation(api.billing.claimWelcome, { address: 'hash-ada', entityId: 'ws_2' })).toBe(false)
    expect(await t.mutation(api.billing.claimWelcome, { address: 'hash-grace', entityId: 'ws_2' })).toBe(true)
  })

  test('a welcome grant is never claimed for an entity an erasure is deleting, so nothing names it after the erasure', async () => {
    await t.run(ctx => ctx.db.insert('billingDeletions', { entityId: 'ws_gone', at: Date.now() }))
    expect(await t.mutation(api.billing.claimWelcome, { address: 'hash-ada', entityId: 'ws_gone' })).toBe(false)
    expect(await t.run(ctx => ctx.db.query('billingWelcomes').collect())).toEqual([])
  })
})

describe('benefit metadata snapshots', () => {
  test('upsert + read round trip, patched in place', async () => {
    await t.mutation(api.billing.upsertBenefitMetadata, {
      entries: [{ benefitId: 'ben_1', metadata: { key: 'premium' } }],
    })
    await t.mutation(api.billing.upsertBenefitMetadata, {
      entries: [{ benefitId: 'ben_1', metadata: { key: 'premium-renamed' } }],
    })
    const rows = await t.query(api.billing.getBenefitMetadata, { benefitIds: ['ben_1', 'missing'] })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ benefitId: 'ben_1', metadata: { key: 'premium-renamed' } })
  })
})

describe('entity profile (component)', () => {
  const now = Date.now()

  async function seed() {
    return await t.run(async (ctx) => {
      const user = (email: string, name: string) => ctx.db.insert('user', { name, email, emailVerified: true, createdAt: now, updatedAt: now }) as Promise<string>
      const ada = await user('ada@example.com', 'Ada')
      const bob = await user('bob@example.com', 'Bob')
      const workspace = (slug: string, name: string) => ctx.db.insert('organization', { name, slug, createdAt: now }) as Promise<string>
      const personal = await workspace(`personal-${ada}`, 'Ada\'s workspace')
      const team = await workspace('acme', 'Acme')
      const joined = await workspace(`personal-${bob}`, 'Bob\'s workspace')
      const member = (organizationId: string, userId: string, role: string) => ctx.db.insert('member', { organizationId, userId, role, createdAt: now })
      await member(personal, ada, 'owner')
      await member(team, bob, 'admin')
      await member(team, ada, 'member,owner')
      await member(joined, bob, 'owner')
      await member(joined, ada, 'member')
      return { ada, bob, personal, team, joined }
    })
  }

  test('names a workspace\'s owner and every workspace that owner owns', async () => {
    const { ada, personal, team } = await seed()
    const profile = await t.query(api.billing.entityProfile, { entityId: team })
    expect(profile).toStrictEqual({
      name: 'Acme',
      personal: false,
      owner: { userId: ada, email: 'ada@example.com', name: 'Ada', emailVerified: true },
      ownedEntityIds: [personal, team],
    })
  })

  test('calls a workspace personal only while its owner is its one member', async () => {
    const { personal, joined } = await seed()
    expect((await t.query(api.billing.entityProfile, { entityId: personal }))?.personal).toBe(true)
    // Someone joined Bob's personal workspace: it is shared now, and adopts nothing.
    expect((await t.query(api.billing.entityProfile, { entityId: joined }))?.personal).toBe(false)
  })

  test('is null for an id that is no workspace', async () => {
    const { ada } = await seed()
    expect(await t.query(api.billing.entityProfile, { entityId: ada })).toBeNull()
    expect(await t.query(api.billing.entityProfile, { entityId: 'not-an-id' })).toBeNull()
  })
})

describe('one trial per owner (component)', () => {
  const HOLD = 60 * 60 * 1000

  test('holds the trial for the first workspace, refuses a second one at the same time, and lets the first retry', async () => {
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-a', holdMs: HOLD })).toBe(true)
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-b', holdMs: HOLD })).toBe(false)
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-a', holdMs: HOLD })).toBe(true)
    // Another owner is untouched.
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u2', entityId: 'org-c', holdMs: HOLD })).toBe(true)
  })

  test('lets the hold of an abandoned checkout run out', async () => {
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-a', holdMs: HOLD })).toBe(true)
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-b', holdMs: 0 })).toBe(true)
  })

  test('keeps a used trial by the owner, whatever becomes of the workspace that ran it', async () => {
    await t.mutation(api.billing.markTrialUsed, { ownerUserId: 'u1', entityId: 'org-deleted' })
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-new', holdMs: 0 })).toBe(false)
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-deleted', holdMs: 0 })).toBe(false)
  })

  test('forgets an erased account\'s trial record', async () => {
    await t.mutation(api.billing.markTrialUsed, { ownerUserId: 'u1', entityId: 'org-a' })
    await t.mutation(api.billing.deleteByUser, { userId: 'u1' })
    expect(await t.mutation(api.billing.claimTrial, { ownerUserId: 'u1', entityId: 'org-a', holdMs: 0 })).toBe(true)
  })
})

describe('scheduled subscription changes (component)', () => {
  const change = (modifiedAt: number, productId: string | null, resumesAt: number | null = null) => ({
    subscriptionId: 'sub_1',
    userId: 'org-1',
    pendingChange: productId ? { productId, appliesAt: 2_000 } : null,
    resumesAt,
    modifiedAt,
  })

  const read = (...subscriptionIds: string[]) => t.query(api.billing.subscriptionChanges, { subscriptionIds })

  test('keeps the newest state by the provider\'s modifiedAt, whatever order they land in', async () => {
    await t.mutation(api.billing.recordSubscriptionChange, change(200, 'prod_team'))
    // A late delivery of an older state never overwrites the newer one.
    await t.mutation(api.billing.recordSubscriptionChange, change(100, null, 5_000))
    expect(await read('sub_1')).toStrictEqual([
      { subscriptionId: 'sub_1', pendingChange: { productId: 'prod_team', appliesAt: 2_000 }, resumesAt: null, modifiedAt: 200 },
    ])

    // The same moment again, or a later one, replaces it: the change was cancelled.
    await t.mutation(api.billing.recordSubscriptionChange, change(200, null, 5_000))
    expect(await read('sub_1')).toStrictEqual([
      { subscriptionId: 'sub_1', pendingChange: null, resumesAt: 5_000, modifiedAt: 200 },
    ])
  })

  test('reads the subscriptions asked for, by id, and deleteByUser forgets an entity\'s', async () => {
    await t.mutation(api.billing.recordSubscriptionChange, change(100, 'prod_team'))
    await t.mutation(api.billing.recordSubscriptionChange, { ...change(100, 'prod_pro'), subscriptionId: 'sub_2', userId: 'org-2' })
    expect(await read('sub_2')).toMatchObject([{ subscriptionId: 'sub_2' }])
    expect(await read('sub_unknown')).toStrictEqual([])

    await t.mutation(api.billing.deleteByUser, { userId: 'org-1' })
    expect(await read('sub_1', 'sub_2')).toMatchObject([{ subscriptionId: 'sub_2' }])
  })

  test('judges a subscription\'s next state against the one noted before any delivery saved it', async () => {
    const active = { status: 'active', ending: false, ended: false }
    const note = (subscriptionId: string, state: typeof active | null) => t.mutation(api.billing.noteSubscriptionState, { subscriptionId, userId: 'org-1', state })
    const swap = (subscriptionId: string, state: typeof active) => t.mutation(api.billing.swapSubscriptionState, { subscriptionId, userId: 'org-1', state })
    // The first delivery of a new subscription notes none; one that read the row it saved notes nothing over that, so its start is still news.
    await note('sub_1', null)
    await note('sub_1', active)
    expect(await swap('sub_1', active)).toBeNull()
    expect(await swap('sub_1', { ...active, status: 'past_due' })).toStrictEqual(active)
    // A plan change recorded before states were noted keeps it, and the first note fills the state in.
    await t.mutation(api.billing.recordSubscriptionChange, { ...change(100, 'prod_team'), subscriptionId: 'sub_2' })
    await note('sub_2', active)
    expect(await swap('sub_2', active)).toStrictEqual(active)
    expect(await read('sub_2')).toMatchObject([{ pendingChange: { productId: 'prod_team' }, modifiedAt: 100 }])
  })

  test('finds a subscription past the hundredth one an entity ever held', async () => {
    for (let index = 0; index < 120; index++) {
      await t.mutation(api.billing.recordSubscriptionChange, { ...change(100, null), subscriptionId: `sub_old_${index}` })
    }
    await t.mutation(api.billing.recordSubscriptionChange, { ...change(100, 'prod_team'), subscriptionId: 'sub_live' })
    expect(await read('sub_live')).toMatchObject([{ subscriptionId: 'sub_live', pendingChange: { productId: 'prod_team' } }])
  })
})
