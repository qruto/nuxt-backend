/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import type { FunctionArgs } from 'convex/server'
import { Webhook } from 'standardwebhooks'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import { record as recordFunction } from '../../src/convex/components/backend/webhooks'
import { api, internal } from '#hub/component-api'

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  t = convexTest(schema, component.modules)
})

afterEach(() => {
  delete process.env.EMAIL_WEBHOOK_SECRET
})

describe('webhook delivery log (component)', () => {
  // The documented numbers: verified deliveries kept 30 days, pruned by the
  // component's hourly cron, a batch of 500 rows per transaction.
  const HOUR = 60 * 60 * 1000
  const DAY = 24 * HOUR

  type RecordArgs = FunctionArgs<typeof api.webhooks.record>

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-10-01T00:00:00Z') })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  /** Record one outcome, a millisecond after the last, so the order is the clock's. */
  async function record(args: RecordArgs): Promise<void> {
    await t.mutation(api.webhooks.record, args)
    vi.advanceTimersByTime(1)
  }

  const rowCount = () => t.run(async ctx => (await ctx.db.query('webhookDeliveries').collect()).length)

  const pendingTrims = () => t.run(async ctx => (await ctx.db.system.query('_scheduled_functions').collect())
    .filter(job => job.name === 'webhooks:trim' && job.state.kind === 'pending').length)

  /** What the log holds for a delivery: its claim (its `ok` row), else its newest row. */
  const held = (service: string, deliveryId: string) => t.run(async (ctx) => {
    const rows = (await ctx.db.query('webhookDeliveries').collect()).filter(row => row.service === service && row.deliveryId === deliveryId.slice(0, 128))
    const row = rows.find(each => each.outcome === 'ok') ?? rows.at(-1)
    return row ? { outcome: row.outcome, receivedAt: row.receivedAt } : null
  })

  /** Insert log rows directly, at fixed times. */
  const seedRing = (count: number, at: (index: number) => number) => t.run(async (ctx) => {
    for (let index = 0; index < count; index++) {
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: `r_${index}`, outcome: 'ok', receivedAt: at(index) })
    }
  })

  /** Run `record` on a ctx whose database reports every table it reads. */
  async function tablesReadBy(args: RecordArgs): Promise<string[]> {
    const read: string[] = []
    await t.run(async (ctx) => {
      const db = new Proxy(ctx.db, {
        get(target, key) {
          const value = Reflect.get(target, key) as unknown
          if (typeof value !== 'function') return value
          const method = value.bind(target) as (...args: unknown[]) => unknown
          if (key === 'query' || key === 'get') {
            return (...args: unknown[]) => {
              read.push(key === 'get' ? `get:${String(args[0])}` : String(args[0]))
              return method(...args)
            }
          }
          return method
        },
      })
      const run = (recordFunction as unknown as { _handler: (ctx: unknown, args: RecordArgs) => Promise<null> })._handler
      await run({ ...ctx, db }, args)
    })
    return read
  }

  test('record: only a fully-successful delivery holds a claim', async () => {
    await record({ service: 'billing', deliveryId: 'wh_1', type: 'order.paid', outcome: 'handler_error' })
    expect(await held('billing', 'wh_1')).toMatchObject({ outcome: 'handler_error' })

    await record({ service: 'billing', deliveryId: 'wh_1', type: 'order.paid', outcome: 'ok' })
    expect(await held('billing', 'wh_1')).toMatchObject({ outcome: 'ok' })
    // An `ok` row wins over anything recorded for the id after it.
    await record({ service: 'billing', deliveryId: 'wh_1', type: 'order.paid', outcome: 'handler_error' })
    await record({ service: 'billing', deliveryId: 'wh_1', outcome: 'duplicate' })
    expect(await held('billing', 'wh_1')).toMatchObject({ outcome: 'ok' })
    // A different service's id space is independent.
    expect(await held('email', 'wh_1')).toBeNull()
  })

  test('a verified delivery is an insert that reads nothing: concurrent deliveries never contend', async () => {
    for (let i = 0; i < 20; i++) await record({ service: 'billing', deliveryId: `d_${i}`, outcome: 'ok' })

    expect(await tablesReadBy({ service: 'billing', deliveryId: 'd_new', type: 'order.paid', outcome: 'ok' })).toEqual([])
    expect(await tablesReadBy({ service: 'email', deliveryId: 'd_bad', type: 'email.bounced', outcome: 'handler_error', note: 'handler_threw' })).toEqual([])
    // A refused request touches only its own tally.
    expect(await tablesReadBy({ service: 'billing', deliveryId: 'junk', outcome: 'invalid_signature' })).toEqual(['webhookTallies'])
    expect(await rowCount()).toBe(22)
    // Recording schedules nothing: the cron prunes.
    expect(await pendingTrims()).toBe(0)
  })

  test('an email claim is kept 30 days, however many deliveries come after it: the 0.6 ring of 200 no longer pushes it out', async () => {
    await record({ service: 'email', deliveryId: 'wh_first', type: 'email.delivered', outcome: 'ok' })
    // Just past the 0.6 ring's 200 rows.
    for (let i = 0; i < 250; i++) await record({ service: 'email', deliveryId: `d_${i}`, outcome: 'ok' })
    await t.mutation(internal.webhooks.trim, {})
    expect(await rowCount()).toBe(251)
    expect(await held('email', 'wh_first')).toMatchObject({ outcome: 'ok' })
    // A day short of 30, still claimed.
    vi.advanceTimersByTime(29 * DAY)
    await t.mutation(internal.webhooks.trim, {})
    expect(await held('email', 'wh_first')).toMatchObject({ outcome: 'ok' })
    // Past 30 days, the prune takes it and everything as old.
    vi.advanceTimersByTime(DAY + 1)
    await t.mutation(internal.webhooks.trim, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await held('email', 'wh_first')).toBeNull()
    expect(await rowCount()).toBe(0)
  })

  test('the prune deletes a row written before 0.7, with no expiry, only past 30 days, oldest first, a batch per transaction', async () => {
    const cut = Date.now() - 30 * DAY
    // 1300 rows the last 1300 ms before the cut, and two the prune keeps: one at the cut, one a minute after it.
    await seedRing(1300, index => cut - 1300 + index)
    await t.run(async (ctx) => {
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: 'at_cut', outcome: 'ok', receivedAt: cut })
      await ctx.db.insert('webhookDeliveries', { service: 'billing', deliveryId: 'after_cut', outcome: 'ok', receivedAt: cut + 60_000 })
      await ctx.db.insert('webhookTrims', { dueAt: 0 })
    })

    await t.mutation(internal.webhooks.trim, {})
    // One batch in this transaction, the oldest, and the rest handed on.
    expect(await rowCount()).toBe(802)
    expect(await held('billing', 'r_499')).toBeNull()
    expect(await held('billing', 'r_500')).not.toBeNull()
    expect(await held('billing', 'at_cut')).not.toBeNull()
    expect(await pendingTrims()).toBe(1)
    await t.finishAllScheduledFunctions(vi.runAllTimers)

    // Every row before the cut went, the newest of them too; the one after it stays.
    expect(await held('billing', 'r_1299')).toBeNull()
    expect(await t.run(async ctx => (await ctx.db.query('webhookDeliveries').collect()).map(row => row.deliveryId).filter(id => id !== 'at_cut'))).toEqual(['after_cut'])
    expect(await t.run(async ctx => (await ctx.db.query('webhookTrims').collect()).length)).toBe(0)
  })

  // S8: by age, per provider, never by a count.
  test('a burst of deliveries pushes no claim out: each is kept for its provider\'s redelivery horizon', async () => {
    const claim = async (deliveryId: string) => (await t.mutation(internal.webhooks.claim, { service: 'email', deliveryId, sender: 'resend' })).status
    const { logDelivery } = await import('../../src/convex/components/backend/webhooks')
    await t.run(async (ctx) => {
      // The billing pipeline's own claims, in the transaction that applies them.
      await logDelivery(ctx as never, { service: 'billing', sender: 'polar', deliveryId: 'wh_polar', outcome: 'ok' }, Date.now())
      await logDelivery(ctx as never, { service: 'billing', sender: 'stripe', deliveryId: 'evt_stripe', outcome: 'ok' }, Date.now())
    })
    const first = await t.mutation(internal.webhooks.claim, { service: 'email', deliveryId: 'msg_first', sender: 'resend' })
    if (first.status !== 'claimed') throw new Error('msg_first was not claimed')
    await t.mutation(api.webhooks.settle, { service: 'email', deliveryId: 'msg_first', lease: first.lease, outcome: 'ok' })
    // The burst: 1500 settled email claims within the minute after, the rows
    // a claim leaves once it settles, written in one transaction.
    await t.run(async (ctx) => {
      for (let i = 0; i < 1500; i++) await logDelivery(ctx as never, { service: 'email', sender: 'resend', deliveryId: `msg_${i}`, outcome: 'ok' }, Date.now())
    })
    await t.mutation(internal.webhooks.trim, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await rowCount()).toBe(1503)
    expect(await claim('msg_first')).toBe('duplicate')

    // Past 30 days, the email and Stripe claims go; Polar's redelivers for 90.
    vi.advanceTimersByTime(30 * DAY + HOUR)
    await t.mutation(internal.webhooks.trim, {})
    await t.finishAllScheduledFunctions(vi.runAllTimers)
    expect(await held('email', 'msg_first')).toBeNull()
    expect(await held('billing', 'evt_stripe')).toBeNull()
    expect(await held('billing', 'wh_polar')).toMatchObject({ outcome: 'ok' })
    expect(await rowCount()).toBe(1)
    vi.advanceTimersByTime(60 * DAY)
    await t.mutation(internal.webhooks.trim, {})
    expect(await rowCount()).toBe(0)
  })

  // S7: a claim is taken in one transaction, before anything of the delivery runs.
  test('claim: the first delivery of an id runs; another is in flight while it runs, a duplicate once it settled ok, and runs again once it failed', async () => {
    const claim = (deliveryId: string) => t.mutation(internal.webhooks.claim, { service: 'email', deliveryId, type: 'email.delivered', sender: 'resend' })
    const settle = (deliveryId: string, lease: number, outcome: 'ok' | 'handler_error') => t.mutation(api.webhooks.settle, {
      service: 'email', deliveryId, lease, outcome, ...(outcome === 'ok' ? { type: 'email.delivered' } : { note: 'handler_threw' as const }),
    })
    const a = await claim('msg_a')
    expect(a).toEqual({ status: 'claimed', lease: Date.now() + 15 * 60 * 1000 })
    expect(await claim('msg_a')).toEqual({ status: 'in_flight' })
    await settle('msg_a', (a as { lease: number }).lease, 'ok')
    expect(await claim('msg_a')).toEqual({ status: 'duplicate' })
    expect(await held('email', 'msg_a')).toMatchObject({ outcome: 'ok' })

    const b = await claim('msg_b') as { lease: number }
    await settle('msg_b', b.lease, 'handler_error')
    expect((await t.query(api.webhooks.listRecent, {})).find(row => row.deliveryId === 'msg_b')).toMatchObject({ outcome: 'handler_error', note: 'handler_threw' })
    expect(await claim('msg_b')).toMatchObject({ status: 'claimed' })

    // A run that died leaves its lease, which lapses: the next delivery takes it over.
    const stalled = await claim('msg_c') as { lease: number }
    vi.advanceTimersByTime(14 * 60 * 1000)
    expect(await claim('msg_c')).toEqual({ status: 'in_flight' })
    vi.advanceTimersByTime(60 * 1000 + 1)
    const taker = await claim('msg_c') as { lease: number }
    expect(taker).toMatchObject({ status: 'claimed' })
    // The run that outlived its lease settles nothing: the claim is its taker's now.
    await settle('msg_c', stalled.lease, 'handler_error')
    expect(await claim('msg_c')).toEqual({ status: 'in_flight' })
    await settle('msg_c', taker.lease, 'ok')
    expect(await claim('msg_c')).toEqual({ status: 'duplicate' })
    // Settling an id no lease holds changes nothing.
    await settle('msg_a', (a as { lease: number }).lease, 'handler_error')
    expect(await claim('msg_a')).toEqual({ status: 'duplicate' })
  })

  test('the component\'s cron runs the prune', async () => {
    const crons = (await import('../../src/convex/components/backend/crons')).default as unknown as { crons: Record<string, { name: string }> }
    expect(crons.crons['webhook log prune']?.name).toBe('webhooks:trim')
  })

  test('caller-supplied strings are truncated, and a long id is matched the way it was stored', async () => {
    const longId = `msg_${'x'.repeat(5000)}`
    await record({ service: 'billing', deliveryId: longId, type: `t.${'y'.repeat(1000)}`, outcome: 'ok' })
    await record({ service: 'billing', deliveryId: longId, outcome: 'invalid_signature' })

    const [tally, row] = await t.query(api.webhooks.listRecent, {})
    expect(row).toMatchObject({ deliveryId: longId.slice(0, 128), type: `t.${'y'.repeat(126)}` })
    expect(tally).toMatchObject({ outcome: 'invalid_signature', deliveryId: longId.slice(0, 128) })
    expect(await held('billing', longId)).toMatchObject({ outcome: 'ok' })
  })

  // S9: a note is a code from the list, never free text such as an error's message.
  test('a note that is not one of the codes is refused', async () => {
    await expect(t.mutation(api.webhooks.record, { service: 'billing', deliveryId: 'd1', outcome: 'handler_error', note: 'boom at db.users' as never })).rejects.toThrow()
    await expect(t.mutation(api.webhooks.settle, { service: 'email', deliveryId: 'd1', lease: 1, outcome: 'handler_error', note: 'boom' as never })).rejects.toThrow()
    expect(await rowCount()).toBe(0)
  })

  test('truncation never splits a surrogate pair', async () => {
    await record({ service: 'billing', deliveryId: 'wh_emoji', type: `${'a'.repeat(127)}😀`, outcome: 'ok' })

    const [row] = await t.query(api.webhooks.listRecent, {})
    expect(row?.type).toBe('a'.repeat(127))
  })

  test('a flood of requests answered before verification is tallied: the log keeps only verified rows, and dedupe holds', async () => {
    await record({ service: 'billing', deliveryId: 'wh_paid', type: 'order.paid', outcome: 'ok' })
    for (let i = 0; i < 300; i++) await record({ service: 'billing', deliveryId: `junk_${i}`, outcome: 'invalid_signature' })
    await record({ service: 'email', deliveryId: 'none:1', outcome: 'missing_secret' })
    await record({ service: 'email', deliveryId: 'msg_big', outcome: 'oversized' })
    // The provider redelivers the processed id: answered 200, tallied too.
    await record({ service: 'billing', deliveryId: 'wh_paid', outcome: 'duplicate' })

    expect(await rowCount()).toBe(1)
    expect(await held('billing', 'wh_paid')).toMatchObject({ outcome: 'ok' })
    expect((await t.query(api.webhooks.listRecent, {})).map(row => [row.service, row.outcome, row.deliveryId, row.count])).toEqual([
      ['billing', 'duplicate', 'wh_paid', 1],
      ['email', 'oversized', 'msg_big', 1],
      ['email', 'missing_secret', 'none:1', 1],
      ['billing', 'invalid_signature', 'junk_299', 300],
      ['billing', 'ok', 'wh_paid', undefined],
    ])

    // Even past a prune, the flood has pushed nothing out.
    await t.mutation(internal.webhooks.trim, {})
    expect(await held('billing', 'wh_paid')).toMatchObject({ outcome: 'ok' })
  })

  test('a tally counts afresh after a day without one', async () => {
    for (let i = 0; i < 3; i++) await record({ service: 'billing', deliveryId: `bad_${i}`, outcome: 'invalid_signature', note: 'outside_window' })
    vi.advanceTimersByTime(DAY + 1)
    await record({ service: 'billing', deliveryId: 'bad_3', outcome: 'invalid_signature' })

    const [tally] = await t.query(api.webhooks.listRecent, {})
    expect(tally).toMatchObject({ deliveryId: 'bad_3', count: 1, receivedAt: Date.now() - 1 })
    // The latest request's details replace the last one's.
    expect(tally).not.toHaveProperty('note')
  })

  test('listRecent: newest first across rows and tallies, a tally first on a tie, and a sane size', async () => {
    // A duplicate answered in the same millisecond as the delivery it repeats.
    await t.mutation(api.webhooks.record, { service: 'email', deliveryId: 'msg_1', type: 'email.delivered', outcome: 'ok' })
    await t.mutation(api.webhooks.record, { service: 'email', deliveryId: 'msg_1', outcome: 'duplicate' })
    expect((await t.query(api.webhooks.listRecent, {})).map(row => row.outcome)).toEqual(['duplicate', 'ok'])

    for (let i = 0; i < 260; i++) await record({ service: 'billing', deliveryId: `d_${i}`, outcome: 'ok' })
    expect(await t.query(api.webhooks.listRecent, {})).toHaveLength(50)
    expect(await t.query(api.webhooks.listRecent, { limit: 1000 })).toHaveLength(200)
    expect(await t.query(api.webhooks.listRecent, { limit: 2.7 })).toHaveLength(2)
    expect(await t.query(api.webhooks.listRecent, { limit: -5 })).toEqual([])
    expect(await t.query(api.webhooks.listRecent, { limit: Number.NaN })).toHaveLength(50)
  })
})

describe('gift notification stamp (component)', () => {
  test('markNotified wins exactly once per gift', async () => {
    const giftId = await t.mutation(api.gifts.create, {
      recipientEmail: 'r@example.com',
      purchaserUserId: 'u1',
      productIds: ['p1'],
    })
    expect(await t.mutation(api.gifts.markNotified, { giftId })).toBe(true)
    expect(await t.mutation(api.gifts.markNotified, { giftId })).toBe(false)
    expect(await t.mutation(api.gifts.markNotified, { giftId: 'missing' })).toBe(false)
  })
})

describe('email webhook verification (component, the one verifier, Svix headers)', () => {
  // A non-status-tracked type: exercises verification without the nested
  // provider component (which convex-test does not model).
  const payload = JSON.stringify({ type: 'contact.created', data: { id: 'c_1' } })

  function sign(secret: string, body: string, at = new Date()): Record<string, string> {
    const id = 'msg_test_1'
    const signature = new Webhook(secret).sign(id, at, body)
    return {
      'svix-id': id,
      'svix-timestamp': String(Math.floor(at.getTime() / 1000)),
      'svix-signature': signature,
    }
  }

  test('fails closed with 503 while the secret is unset', async () => {
    const result = await t.action(api.email.handleWebhook, { body: payload, headers: {} })
    expect(result.status).toBe(503)
  })

  test('verifies a correctly signed delivery (202 with the parsed type)', async () => {
    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_' + Buffer.from('a'.repeat(24)).toString('base64')
    const headers = sign(process.env.EMAIL_WEBHOOK_SECRET, payload)
    const result = await t.action(api.email.handleWebhook, { body: payload, headers })
    expect(result).toMatchObject({ status: 202, type: 'contact.created', deliveryId: 'msg_test_1' })
  })

  test('rejects a tampered body with 403', async () => {
    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_' + Buffer.from('a'.repeat(24)).toString('base64')
    const headers = sign(process.env.EMAIL_WEBHOOK_SECRET, payload)
    const result = await t.action(api.email.handleWebhook, { body: payload.replace('c_1', 'evil'), headers })
    expect(result.status).toBe(403)
  })

  test('rejects a stale timestamp (replay outside the ±5 minute tolerance)', async () => {
    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_' + Buffer.from('a'.repeat(24)).toString('base64')
    const headers = sign(process.env.EMAIL_WEBHOOK_SECRET, payload, new Date(Date.now() - 10 * 60 * 1000))
    const result = await t.action(api.email.handleWebhook, { body: payload, headers })
    expect(result.status).toBe(403)
  })

  // S7: the claim is the action's own, under the id the signature covers.
  test('claims a verified delivery under its signed id: again while it runs is 409, once settled 200', async () => {
    process.env.EMAIL_WEBHOOK_SECRET = 'whsec_' + Buffer.from('a'.repeat(24)).toString('base64')
    const headers = sign(process.env.EMAIL_WEBHOOK_SECRET, payload)
    const claimed = await t.action(api.email.handleWebhook, { body: payload, headers })
    expect(claimed).toMatchObject({ status: 202, deliveryId: 'msg_test_1', lease: expect.any(Number) })
    expect(await t.action(api.email.handleWebhook, { body: payload, headers })).toMatchObject({ status: 409, deliveryId: 'msg_test_1' })
    await t.mutation(api.webhooks.settle, { service: 'email', deliveryId: 'msg_test_1', lease: claimed.lease!, outcome: 'ok', type: 'contact.created' })
    expect(await t.action(api.email.handleWebhook, { body: payload, headers })).toMatchObject({ status: 200, deliveryId: 'msg_test_1' })
    // A tampered copy naming the same id is refused before any claim is read.
    expect(await t.action(api.email.handleWebhook, { body: payload.replace('c_1', 'evil'), headers })).toEqual({ status: 403, body: 'Invalid signature' })
  })

  test('accepts a delivery signed with the second secret of a rotation list', async () => {
    const oldSecret = 'whsec_' + Buffer.from('o'.repeat(24)).toString('base64')
    const newSecret = 'whsec_' + Buffer.from('n'.repeat(24)).toString('base64')
    process.env.EMAIL_WEBHOOK_SECRET = `${newSecret},${oldSecret}`
    const headers = sign(oldSecret, payload)
    const result = await t.action(api.email.handleWebhook, { body: payload, headers })
    expect(result.status).toBe(202)
  })
})
