/// <reference types="vite/client" />

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { componentsGeneric, defineSchema, type FunctionReference } from 'convex/server'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import schema from '#hub/component-schema'
import { api, components, internal } from '#hub/component-api'
import { MAINTENANCE_BATCH, MAINTENANCE_TASKS } from '../../src/convex/components/backend/maintenance'
import { LIFECYCLE_RUN_RETENTION_MS } from '../../src/convex/components/backend/lifecycle'
import { NOTIFICATION_READ_RETENTION_MS, NOTIFICATION_UNREAD_RETENTION_MS } from '../../src/convex/email/notifications/rules'

// The backend component's own housekeeping, run the way its cron runs it:
// `maintenance.run` starts a pass, each task deletes a batch and schedules
// the next until it is done. The clock is faked so rows can be aged past
// their windows; the component runs as the root app with its email provider
// child registered, as in email.test.ts.

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Start a pass and run it to the end, every batch it schedules included. */
async function runPass() {
  await t.mutation(internal.maintenance.run, {})
  await t.finishAllScheduledFunctions(() => vi.runAllTimers())
}

/** Every row of a table. */
function rows(table: 'session' | 'verification' | 'rateLimit' | 'aiRequests' | 'aiStreams' | 'aiStreamText' | 'invitation' | 'secretOutbox') {
  return t.run(ctx => ctx.db.query(table).collect())
}

/** A session row expiring at `expiresAt`. */
function session(expiresAt: number, token: string) {
  return t.run(ctx => ctx.db.insert('session', { expiresAt, token, createdAt: 0, updatedAt: 0, userId: 'u1' }))
}

describe('maintenance', () => {
  test('deletes a read notification 90 days after it was read and an unread one 365 days after it was recorded', async () => {
    const now = Date.now()
    const add = (eventId: string, fields: { at: number, readAt?: number }) => t.run(ctx => ctx.db.insert('notifications', { userId: 'u1', type: 'billing.credits_low', eventId, channels: ['app'], ...fields }))
    await add('read-long-ago', { at: now - 2 * NOTIFICATION_READ_RETENTION_MS, readAt: now - NOTIFICATION_READ_RETENTION_MS - 1000 })
    await add('read-recently', { at: now - 2 * NOTIFICATION_READ_RETENTION_MS, readAt: now - DAY })
    await add('unread-old', { at: now - NOTIFICATION_UNREAD_RETENTION_MS - 1000 })
    await add('unread-recent', { at: now - NOTIFICATION_READ_RETENTION_MS - DAY })
    await runPass()
    expect((await t.run(ctx => ctx.db.query('notifications').collect())).map(row => row.eventId).sort()).toEqual(['read-recently', 'unread-recent'])
  })

  test('deletes a known device a year after it was last seen, and a lifted suppression a week after the lift', async () => {
    const now = Date.now()
    const device = (fingerprint: string, lastSeenAt: number) => t.run(ctx => ctx.db.insert('knownDevices', { userId: 'u1', fingerprint, device: 'kind', firstSeenAt: lastSeenAt, lastSeenAt }))
    await device('old', now - 365 * DAY - 1000)
    await device('recent', now - 364 * DAY)
    const suppression = (email: string, liftedAt?: number) => t.run(ctx => ctx.db.insert('suppressions', { email, origin: 'bounce', suppressedAt: now - 30 * DAY, changedAt: liftedAt ?? now - 30 * DAY, ...(liftedAt === undefined ? {} : { liftedAt }) }))
    await suppression('standing@example.com')
    await suppression('lifted-long-ago@example.com', now - 7 * DAY - 1000)
    await suppression('lifted-lately@example.com', now - DAY)
    await runPass()
    expect((await t.run(ctx => ctx.db.query('knownDevices').collect())).map(row => row.fingerprint)).toEqual(['recent'])
    expect((await t.run(ctx => ctx.db.query('suppressions').collect())).map(row => row.email).sort()).toEqual(['lifted-lately@example.com', 'standing@example.com'])
  })

  test('remembers that an account signed in before once its last device is pruned, so its next sign-in is news', async () => {
    const lastSeenAt = Date.now() - 366 * DAY
    for (const fingerprint of ['laptop', 'phone']) {
      await t.run(ctx => ctx.db.insert('knownDevices', { userId: 'u1', fingerprint, device: 'kind', browser: 'Firefox', os: 'Linux', firstSeenAt: lastSeenAt, lastSeenAt, alertedAt: lastSeenAt, sessionId: 's' }))
    }
    await runPass()
    await runPass()
    // One row, with nothing left of either device.
    const rows = await t.run(ctx => ctx.db.query('knownDevices').collect())
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toMatch(/laptop|phone|kind|Firefox|Linux/)
    expect(await t.query(api.devices.alerts, { userId: 'u1' })).toEqual([])
    expect(await t.mutation(api.devices.see, { userId: 'u1', fingerprint: 'stranger', device: 'other' })).toEqual({ alert: true, email: true })
    // An account that never signed in still has a first device.
    expect(await t.mutation(api.devices.see, { userId: 'u2', fingerprint: 'laptop', device: 'kind' })).toEqual({ alert: false, email: false })
  })

  test('deletes sessions a day past their expiry and keeps the rest', async () => {
    const now = Date.now()
    await session(now - DAY - 1, 'long-expired')
    await session(now - HOUR, 'just-expired')
    await session(now + DAY, 'live')
    await runPass()
    expect((await rows('session')).map(row => row.token).sort()).toEqual(['just-expired', 'live'])
  })

  test('deletes verifications an hour past their expiry, so a late code still reads as expired', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      await ctx.db.insert('verification', { identifier: 'old', value: 'x', expiresAt: now - HOUR - 1, createdAt: 0, updatedAt: 0 })
      await ctx.db.insert('verification', { identifier: 'late', value: 'x', expiresAt: now - 10 * 60 * 1000, createdAt: 0, updatedAt: 0 })
      await ctx.db.insert('verification', { identifier: 'live', value: 'x', expiresAt: now + 5 * 60 * 1000, createdAt: 0, updatedAt: 0 })
    })
    await runPass()
    expect((await rows('verification')).map(row => row.identifier).sort()).toEqual(['late', 'live'])
  })

  test('deletes rate-limit counters idle for a day', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      await ctx.db.insert('rateLimit', { key: 'idle', count: 3, lastRequest: now - DAY - 1 })
      await ctx.db.insert('rateLimit', { key: 'active', count: 1, lastRequest: now - 60_000 })
    })
    await runPass()
    expect((await rows('rateLimit')).map(row => row.key)).toEqual(['active'])
  })

  test('deletes a finished AI stream after 30 days, its text with it, and one stuck in reserved after a week', async () => {
    const now = Date.now()
    const request = (streamId: string, status: 'reserved' | 'settled' | 'released', createdAt: number) => ({
      streamId, name: 'echo', entityId: 'e', userId: 'u', args: '{}', cost: 1, externalId: streamId, status, createdAt, deleteAt: createdAt + 30 * DAY,
    })
    /** A stream with its text, and the request that made it. */
    const stream = (status: 'reserved' | 'settled', createdAt: number, text: string) => t.run(async (ctx) => {
      const streamId = await ctx.db.insert('aiStreams', { status: status === 'settled' ? 'done' : 'pending' })
      await ctx.db.insert('aiStreamText', { streamId, order: 0, text })
      await ctx.db.insert('aiRequests', request(streamId, status, createdAt))
      return streamId as string
    })
    await stream('settled', now - 31 * DAY, 'old')
    await stream('reserved', now - 8 * DAY, 'stuck')
    const kept = [await stream('reserved', now - 2 * DAY, 'waiting'), await stream('settled', now - 29 * DAY, 'new')]
    // One from before 0.8, whose text is not here.
    await t.run(ctx => ctx.db.insert('aiRequests', request('released-old', 'released', now - 31 * DAY)))
    await runPass()
    expect((await rows('aiRequests')).map(row => row.streamId)).toEqual(kept)
    expect((await rows('aiStreams')).map(row => row._id)).toEqual(kept)
    expect((await rows('aiStreamText')).map(row => row.text)).toEqual(['waiting', 'new'])
  })

  test('keeps an invitation for 30 days past its expiry, answered or not', async () => {
    const now = Date.now()
    const invitation = (email: string, status: string, expiresAt: number) => ({ organizationId: 'o', email, status, expiresAt, createdAt: 0, inviterId: 'u' })
    await t.run(async (ctx) => {
      await ctx.db.insert('invitation', invitation('gone@example.com', 'pending', now - 31 * DAY))
      await ctx.db.insert('invitation', invitation('expired@example.com', 'pending', now - 29 * DAY))
      for (const status of ['accepted', 'rejected', 'canceled']) {
        await ctx.db.insert('invitation', invitation(`${status}@example.com`, status, now - 60 * DAY))
        await ctx.db.insert('invitation', invitation(`${status}-lately@example.com`, status, now - DAY))
      }
    })
    await runPass()
    expect((await rows('invitation')).map(row => row.email).sort()).toEqual(['accepted-lately@example.com', 'canceled-lately@example.com', 'expired@example.com', 'rejected-lately@example.com'])
  })

  test('keeps a workspace\'s invite link for 30 days past its end', async () => {
    const now = Date.now()
    const link = (tokenHash: string, expiresAt: number) => ({ workspaceId: tokenHash, tokenHash, createdBy: 'u', createdAt: 0, expiresAt, maxUses: 5, uses: 5 })
    await t.run(async (ctx) => {
      await ctx.db.insert('workspaceInviteLinks', link('gone', now - 31 * DAY))
      await ctx.db.insert('workspaceInviteLinks', link('ended', now - 29 * DAY))
      await ctx.db.insert('workspaceInviteLinks', link('working', now + DAY))
    })
    await runPass()
    expect((await t.run(ctx => ctx.db.query('workspaceInviteLinks').collect())).map(row => row.tokenHash)).toEqual(['ended', 'working'])
  })

  test('forgets whose address got welcome credits after a year', async () => {
    const now = Date.now()
    await t.run(async (ctx) => {
      await ctx.db.insert('billingWelcomes', { address: 'old', entityId: 'ws_1', at: now - 366 * DAY })
      await ctx.db.insert('billingWelcomes', { address: 'recent', entityId: 'ws_2', at: now - 364 * DAY })
    })
    await runPass()
    expect((await t.run(ctx => ctx.db.query('billingWelcomes').collect())).map(row => row.address)).toEqual(['recent'])
  })

  test('removes a member ticket 30 days after it ended, and never an administrator\'s code or link', async () => {
    const now = Date.now()
    const row = (label: string, expiresAt: number, holder?: string) => ({ kind: 'link' as const, tokenHash: label, label, maxUses: 3, uses: 0, expiresAt, createdAt: 0, ...(holder ? { holder, heldUntil: expiresAt } : {}) })
    await t.run(async (ctx) => {
      await ctx.db.insert('accessInvites', row('member:gone', now - 31 * DAY, 'gone'))
      await ctx.db.insert('accessInvites', row('member:ended', now - 29 * DAY, 'ended'))
      await ctx.db.insert('accessInvites', row('member:live', now + DAY, 'live'))
      await ctx.db.insert('accessInvites', row('cohort', now - 90 * DAY))
    })
    await runPass()
    expect((await t.run(ctx => ctx.db.query('accessInvites').collect())).map(invite => invite.label).sort()).toEqual(['cohort', 'member:ended', 'member:live'])
  })

  test('works through a backlog in batches of at most MAINTENANCE_BATCH rows, rescheduling itself until done', async () => {
    const now = Date.now()
    const total = MAINTENANCE_BATCH * 2 + 17
    await t.run(async (ctx) => {
      for (let index = 0; index < total; index++) {
        await ctx.db.insert('session', { expiresAt: now - 2 * DAY, token: `s${index}`, createdAt: 0, updatedAt: 0, userId: 'u1' })
      }
    })
    await t.mutation(internal.maintenance.run, {})
    // A sweep deletes at most a batch of a task, then hands the rest to a fresh one.
    await t.mutation(internal.maintenance.sweep, { tasks: ['sessions'], startedAt: now, pruned: 0 })
    expect(await rows('session')).toHaveLength(total - MAINTENANCE_BATCH)
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())
    expect(await rows('session')).toEqual([])
  })

  test('reports each task\'s last pass and rows pruned, for DevTools', async () => {
    const now = Date.now()
    await session(now - 2 * DAY, 'old-1')
    await session(now - 2 * DAY, 'old-2')
    await runPass()
    const status = await t.query(api.maintenance.status, {})
    // The deployment's clock runs a tick ahead of a frozen test clock per commit.
    expect(status.find(task => task.task === 'sessions')).toMatchObject({ pruned: 2, totalPruned: 2, startedAt: expect.closeTo(now, -2) })
    expect(status.find(task => task.task === 'verifications')).toMatchObject({ pruned: 0, totalPruned: 0 })
    // The provider component prunes email records itself and does not count them.
    const emails = status.find(task => task.task === 'emailRecords')
    expect(emails?.finishedAt).toBeGreaterThanOrEqual(now)
    expect(emails).not.toHaveProperty('pruned')

    vi.setSystemTime(now + HOUR)
    await session(now - 2 * DAY, 'old-3')
    await runPass()
    expect((await t.query(api.maintenance.status, {})).find(task => task.task === 'sessions')).toMatchObject({ pruned: 1, totalPruned: 3 })
  })

  test('does not start a task again while its pass is still running', async () => {
    await t.mutation(internal.maintenance.run, {})
    const jobs = async () => (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect()))
      .filter(job => job.name.includes('sweep') && job.state.kind === 'pending')
    const pending = (await jobs()).length
    // The whole pass is one chain, so its sweeps never write `maintenanceTasks` at once.
    expect(pending).toBe(1)
    await t.mutation(internal.maintenance.run, {})
    expect((await jobs()).length).toBe(pending)
  })

  test('prunes old and abandoned email records through the provider component', async () => {
    const finalized = await t.mutation(components.resend.lib.createManualEmail, { from: 'a@b.c', to: 'delivered@resend.dev', subject: 'Old' })
    await t.mutation(components.resend.lib.updateManualEmail, { emailId: finalized, status: 'failed', errorMessage: 'x' })
    const abandoned = await t.mutation(components.resend.lib.createManualEmail, { from: 'a@b.c', to: 'delivered@resend.dev', subject: 'Never finished' })
    vi.setSystemTime(Date.now() + 8 * DAY)
    const recent = await t.mutation(components.resend.lib.createManualEmail, { from: 'a@b.c', to: 'delivered@resend.dev', subject: 'Recent' })
    await runPass()
    expect(await t.query(api.email.get, { emailId: finalized })).toBeNull()
    expect(await t.query(api.email.get, { emailId: abandoned })).not.toBeNull()
    vi.setSystemTime(Date.now() + 23 * DAY)
    await runPass()
    expect(await t.query(api.email.get, { emailId: abandoned })).toBeNull()
    expect(await t.query(api.email.get, { emailId: recent })).not.toBeNull()
  })

  test('prunes email records by the retention the app\'s sends carried, a longer one included', async () => {
    const finalized = await t.mutation(components.resend.lib.createManualEmail, { from: 'a@b.c', to: 'delivered@resend.dev', subject: 'Old' })
    await t.mutation(components.resend.lib.updateManualEmail, { emailId: finalized, status: 'failed', errorMessage: 'x' })
    await t.run(ctx => ctx.db.insert('emailSettings', { finalizedMs: 90 * DAY }))
    vi.setSystemTime(Date.now() + 8 * DAY)
    await runPass()
    expect(await t.query(api.email.get, { emailId: finalized })).not.toBeNull()
  })

  test('deletes a secret email still waiting past its time, and logs it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await t.run(ctx => ctx.db.insert('secretOutbox', { message: { to: 'delivered@resend.dev', subject: 'Code', text: '123456' }, attempts: 3, nextAttemptAt: 0, generation: 3, expiresAt: Date.now() + 15 * 60 * 1000 }))
    vi.setSystemTime(Date.now() + 16 * 60 * 1000)
    await runPass()
    expect(await rows('secretOutbox')).toEqual([])
    expect(warn.mock.calls.flat().join('\n')).toContain('email.secret_failed')
  })

  test('a task that throws ends its own pass, is recorded, and does not stop the others or the next pass', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const now = Date.now()
    await session(now - 2 * DAY, 'old')
    await t.run(ctx => ctx.db.insert('rateLimit', { key: 'idle', count: 1, lastRequest: now - 2 * DAY }))
    const sessions = vi.spyOn(MAINTENANCE_TASKS, 'sessions').mockRejectedValueOnce(new Error('poison row'))
    await runPass()
    const status = await t.query(api.maintenance.status, {})
    expect(status.find(task => task.task === 'sessions')).toMatchObject({ error: 'poison row' })
    expect(status.find(task => task.task === 'sessions')!.finishedAt).toBeGreaterThanOrEqual(now)
    expect(await rows('rateLimit')).toEqual([])
    expect(error.mock.calls.flat().join('\n')).toContain('maintenance.task_failed')
    // The lock was released: the next pass runs the task again, and clears the error.
    sessions.mockRestore()
    vi.setSystemTime(now + HOUR)
    await runPass()
    expect(await rows('session')).toEqual([])
    expect((await t.query(api.maintenance.status, {})).find(task => task.task === 'sessions')).not.toHaveProperty('error')
  })

  test('starts a task again once its pass has run for six hours without finishing', async () => {
    const now = Date.now()
    await session(now - 2 * DAY, 'old')
    await t.run(ctx => ctx.db.insert('maintenanceTasks', { task: 'sessions', startedAt: now - HOUR, totalPruned: 0 }))
    await runPass()
    expect(await rows('session')).toHaveLength(1)
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('maintenanceTasks').collect()).find(task => task.task === 'sessions')
      await ctx.db.patch('maintenanceTasks', row!._id, { startedAt: now - 7 * HOUR, finishedAt: undefined })
    })
    await runPass()
    expect(await rows('session')).toEqual([])
  })

  test('a lifecycle batch filled across states asks for the next one, so no state waits for a later pass', async () => {
    const old = Date.now() - LIFECYCLE_RUN_RETENTION_MS - DAY
    await t.run(async (ctx) => {
      const run = (state: 'sent' | 'skipped', index: number) => ctx.db.insert('lifecycleRuns', { userId: `u${index}`, email: `u${index}@example.com`, flow: 'winBack', step: 0, dueAt: old, state, once: false })
      for (let index = 0; index < MAINTENANCE_BATCH - 50; index++) await run('sent', index)
      for (let index = 0; index < 100; index++) await run('skipped', index)
    })
    const first = await t.mutation(internal.maintenance.batch, { task: 'lifecycleRuns', startedAt: Date.now() })
    expect(first).toEqual({ pruned: MAINTENANCE_BATCH, done: false })
    const second = await t.mutation(internal.maintenance.batch, { task: 'lifecycleRuns', startedAt: Date.now() })
    expect(second).toEqual({ pruned: 50, done: true })
  })

  test('a batch of large rows stops short of the transaction budget and the rest follows in later batches', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = 'x'.repeat(700 * 1024)
    await t.run(async (ctx) => {
      for (let index = 0; index < 30; index++) await ctx.db.insert('secretOutbox', { message: { to: 'delivered@resend.dev', from: 'a@b.c', subject: `m${index}`, html }, attempts: 0, generation: 0, nextAttemptAt: 0, expiresAt: 0 })
    })
    vi.setSystemTime(Date.now() + 2 * HOUR)
    const now = Date.now()
    const first = await t.mutation(internal.maintenance.batch, { task: 'secretOutbox', startedAt: now })
    expect(first.done).toBe(false)
    expect(first.pruned).toBeLessThan(30)
    await runPass()
    expect(await rows('secretOutbox')).toEqual([])
    expect((await t.query(api.maintenance.status, {})).find(task => task.task === 'secretOutbox')).not.toHaveProperty('error')
  })
})

// The suite above runs the component as the root app, as email.test.ts does.
// A deployment mounts it as a component, where the platform refuses some of
// what the root app may do (`paginate()`, for one): here every task runs
// through a pass of a component mounted as an app mounts it.
describe('maintenance in a mounted component', () => {
  const mounted = componentsGeneric() as unknown as {
    backend: ComponentApi<'backend'> & { maintenance: { run: FunctionReference<'mutation', 'internal'> } }
  }
  const { backend } = mounted

  /** An app with nothing but the component, mounted under its name. */
  function app() {
    const t = convexTest(defineSchema({}), { './_generated/api.js': () => Promise.resolve({}) })
    component.register(t)
    return t
  }

  test('runs every task to the end, a task with more rows than a batch across batches', async () => {
    const t = app()
    const now = Date.now()
    const create = (model: string, data: Record<string, unknown>) => t.mutation(backend.adapter.create, { input: { model, data } } as never)
    // More expired sessions than a batch deletes, and one still alive.
    const old = MAINTENANCE_BATCH + 5
    for (let index = 0; index < old; index++) await create('session', { userId: 'u1', token: `old-${index}`, createdAt: 0, updatedAt: 0, expiresAt: now - 2 * DAY })
    await create('session', { userId: 'u1', token: 'recent', createdAt: now, updatedAt: now, expiresAt: now + DAY })

    await t.mutation(backend.maintenance.run, {})
    await t.finishAllScheduledFunctions(() => vi.runAllTimers())

    const status = await t.query(backend.maintenance.status, {})
    expect(status.map(task => task.task).sort()).toEqual([...Object.keys(MAINTENANCE_TASKS), 'emailRecords'].sort())
    expect(status.filter(task => task.error !== undefined)).toEqual([])
    expect(status.find(task => task.task === 'sessions')).toMatchObject({ pruned: old })
    const sessions = await t.query(backend.adapter.findMany, { model: 'session', paginationOpts: { numItems: 400, cursor: null } } as never) as { page: Array<{ token: string }> }
    expect(sessions.page.map(row => row.token)).toEqual(['recent'])
  })
})
