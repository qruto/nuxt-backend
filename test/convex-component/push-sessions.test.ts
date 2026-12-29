/// <reference types="vite/client" />

import { beforeEach, describe, expect, test } from 'vitest'
import { convexTest } from 'convex-test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { api, internal } from '#hub/component-api'
import { PUSH_DEVICES_MAX } from '../../src/convex/components/backend/push'

// A push device and the session it was subscribed in, on the component run
// as the root app: the device gets push for as long as the session stands,
// whichever way it ends.

const DAY = 24 * 60 * 60 * 1000

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

let opened = 0

/** A session of an account, for a day unless `expiresAt` says otherwise. Its id. */
const openSession = (userId = 'ada', expiresAt = Date.now() + DAY): Promise<string> =>
  t.run(ctx => ctx.db.insert('session', { userId, expiresAt, token: `token-${++opened}`, createdAt: Date.now(), updatedAt: Date.now() }))

const subscribe = (sessionId: string, name: string, userId = 'ada') =>
  t.mutation(api.push.subscribe, { userId, sessionId, endpoint: `https://push.example/${name}`, p256dh: 'BKey', auth: 'secret' })

/** The names of the devices an account's push goes to. */
const reached = async (userId = 'ada') => (await t.query(api.push.devices, { userId })).map(device => device.endpoint.split('/').at(-1))

/** Every device kept, reached or not. */
const kept = () => t.run(async ctx => (await ctx.db.query('pushSubscriptions').collect()).map(row => row.endpoint.split('/').at(-1)))

const byId = (sessionId: string) => [{ field: '_id', value: sessionId }]

describe('a push device and its session', () => {
  test('a device goes with the one session that ends, and the others stay', async () => {
    const [laptop, phone] = [await openSession(), await openSession()]
    await subscribe(laptop, 'laptop')
    await subscribe(phone, 'phone')
    await t.mutation(api.adapter.deleteOne, { input: { model: 'session', where: byId(laptop) } } as never)
    expect(await reached()).toEqual(['phone'])
    expect(await kept()).toEqual(['phone'])
  })

  test('every device goes when all of an account\'s sessions end, and nobody else\'s', async () => {
    await subscribe(await openSession(), 'laptop')
    await subscribe(await openSession(), 'phone')
    await subscribe(await openSession('grace'), 'grace', 'grace')
    await t.mutation(api.adapter.deleteMany, { input: { model: 'session', where: [{ field: 'userId', value: 'ada' }] }, paginationOpts: { numItems: 100, cursor: null } } as never)
    expect(await reached()).toEqual([])
    expect(await kept()).toEqual(['grace'])
  })

  test('an expired session\'s device gets nothing, and goes with the session\'s row', async () => {
    const session = await openSession()
    await subscribe(session, 'laptop')
    await t.run(ctx => ctx.db.patch(session as never, { expiresAt: Date.now() - 2 * DAY } as never))
    expect(await reached()).toEqual([])
    await t.mutation(internal.maintenance.sweep, { tasks: ['sessions'], startedAt: Date.now(), pruned: 0 })
    expect(await kept()).toEqual([])
  })

  test('a renewed session keeps its device', async () => {
    const session = await openSession()
    await subscribe(session, 'laptop')
    await t.mutation(api.adapter.updateOne, { input: { model: 'session', where: byId(session), update: { expiresAt: Date.now() + 7 * DAY } } } as never)
    expect(await reached()).toEqual(['laptop'])
  })

  test('a session that is over, or is another account\'s, takes no device', async () => {
    const over = await openSession()
    await t.run(ctx => ctx.db.delete(over as never))
    expect(await subscribe(over, 'late')).toBe(false)
    expect(await subscribe(await openSession('ada', Date.now() - 1), 'expired')).toBe(false)
    expect(await subscribe(await openSession('grace'), 'borrowed')).toBe(false)
    expect(await kept()).toEqual([])
  })

  test('the same browser signed in again gets push again, on one row', async () => {
    const first = await openSession()
    await subscribe(first, 'laptop')
    await t.mutation(api.adapter.deleteOne, { input: { model: 'session', where: byId(first) } } as never)
    expect(await subscribe(await openSession(), 'laptop')).toBe(true)
    expect(await reached()).toEqual(['laptop'])
    expect(await kept()).toEqual(['laptop'])
  })

  test('a device kept without a session gets nothing until its browser subscribes it again', async () => {
    await t.run(ctx => ctx.db.insert('pushSubscriptions', { userId: 'ada', endpoint: 'https://push.example/laptop', p256dh: 'BKey', auth: 'secret', at: 1 }))
    expect(await reached()).toEqual([])
    await subscribe(await openSession(), 'laptop')
    expect(await reached()).toEqual(['laptop'])
  })

  test('the devices of ended sessions leave room before a live one goes', async () => {
    const session = await openSession()
    for (let device = 1; device < PUSH_DEVICES_MAX; device++) await subscribe(session, `d${device}`)
    await t.run(ctx => ctx.db.insert('pushSubscriptions', { userId: 'ada', endpoint: 'https://push.example/ended', p256dh: 'BKey', auth: 'secret', at: Date.now() + DAY }))
    await subscribe(session, 'newest')
    expect(await kept()).toHaveLength(PUSH_DEVICES_MAX)
    expect(await reached()).toEqual(expect.arrayContaining(['d1', 'newest']))
  })
})
