/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, makeFunctionReference, mutationGeneric } from 'convex/server'
import { v } from 'convex/values'
import { convexTest } from 'convex-test'
import component, { asUser, backendTest, drain } from 'nuxt-backend/test'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import schema from '#hub/component-schema'
import { getBackendError } from '#hub/errors'
import type { AdminReports } from 'nuxt-backend/ai'
import { setupAdmin } from '#hub/admin'
import { api } from '#hub/component-api'
import { CLOSE_BATCH } from '../../src/convex/components/backend/reports'

// Hundreds of reports, each as long as the form lets it be: anyone can send
// notices, so no number of them may keep the Reports tab from opening, a
// removal request from being read, or a decision from being made. The
// content is hidden by the decision itself; the reports close after it.

const components = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }

type Subject = { table: string, id: string }

/** A notice as long as the form takes one: 4,000 characters of three bytes each. */
const longest = { url: `https://app.example.com/${'a'.repeat(2000)}`, reason: 'illegal' as const, details: '長'.repeat(4000), notifier: { name: '長'.repeat(200), email: 'grace@example.com' } }

describe('the component under a flood', () => {
  const limited = () => convexTest({ schema, modules: component.modules, transactionLimits: true })
  const flood = async (t: ReturnType<typeof limited>, subject: Subject, count: number) => {
    for (let index = 0; index < count; index++) await t.mutation(api.reports.fileNotice, { ...longest, subject })
  }

  test('the Reports tab opens, every flooded thing on it, its removal request first', async () => {
    const t = limited()
    const subjects = Array.from({ length: 8 }, (_, index) => ({ table: 'strips', id: `strip-${index}` }))
    for (const subject of subjects) {
      await t.mutation(api.reports.fileReport, { subject, reporterId: 'ada', reason: 'spam' })
      await t.mutation(api.reports.fileNotice, { ...longest, subject, reason: 'intimate', signature: 'Grace Hopper' })
      await flood(t, subject, 170)
    }
    const { subjects: listed } = await t.query(api.reports.reportsConsole, {})
    expect(listed.map(entry => entry.id).sort()).toEqual(subjects.map(subject => subject.id))
    for (const entry of listed) {
      expect(entry).toMatchObject({ open: 172, more: true })
      expect(entry.notices[0]).toMatchObject({ reason: 'intimate', signature: 'Grace Hopper' })
      expect(entry.notices.length).toBeGreaterThan(20)
    }
  }, 60_000)

  test('a decision over more notices than one transaction reads closes them in batches, and knows of a signed request beyond the first', async () => {
    const t = limited()
    const subject = { table: 'strips', id: 'strip' }
    await t.mutation(api.reports.fileReport, { subject, reporterId: 'ada', reason: 'spam' })
    await flood(t, subject, 1200)
    await t.mutation(api.reports.fileNotice, { ...longest, subject, reason: 'intimate', signature: 'Grace Hopper' })
    const decided = await t.mutation(api.reports.decide, { subject, action: 'hidden', reason: 'It is hers.', ground: 'illegal', by: 'root' })
    expect(decided).toMatchObject({ reports: 1202, removal: true, notice: true, more: true })
    let closed = CLOSE_BATCH
    for (let more = true; more;) {
      const batch = (await t.mutation(api.reports.closeDecided, { decision: decided!.decisionId }))!
      closed += batch.closed
      more = batch.more
    }
    expect(closed).toBe(1202)
    expect(await t.run(ctx => ctx.db.query('reports').withIndex('status_closedAt', q => q.eq('status', 'open')).first())).toBeNull()
  }, 60_000)

  test('a decision knows of a signed request among the notices that only name the thing', async () => {
    const t = limited()
    const subject = { table: 'strips', id: 'strip' }
    await flood(t, subject, CLOSE_BATCH + 10)
    await t.mutation(api.reports.fileNotice, { ...longest, subject, reason: 'intimate', signature: 'Grace Hopper' })
    expect(await t.mutation(api.reports.decide, { subject, hinted: true, action: 'hidden', reason: 'It is hers.', ground: 'illegal', by: 'root' })).toMatchObject({ removal: true, more: true })
  })
})

describe('the app under a flood', () => {
  const sent: Array<{ name: string, data: Record<string, unknown> }> = []
  const email = {
    sendTemplate: vi.fn(async (_ctx: unknown, name: string, data: Record<string, unknown>) => {
      sent.push({ name, data })
      return null
    }),
  }
  const admin = setupAdmin(components as never, {
    email: email as never,
    reports: {
      describe: async (ctx, { table, id }) => {
        const strip = table === 'strips' ? await ctx.db.get(id) as { idea: string, authorId: string } | null : null
        return strip && { title: strip.idea, url: `/strips/${id}`, authorId: strip.authorId }
      },
      hide: async (ctx, { id }) => ctx.db.patch(id, { hidden: true }),
    },
  })
  const createStrip = mutationGeneric({
    args: { idea: v.string() },
    handler: async (ctx, { idea }) => ctx.db.insert('strips', { idea, authorId: (await ctx.auth.getUserIdentity())!.subject }),
  })
  const testApp = backendTest(defineSchema({ strips: defineTable({ idea: v.string(), authorId: v.string(), hidden: v.optional(v.boolean()) }) }), {
    './_generated/api.js': () => Promise.resolve({}),
    './admin.js': () => Promise.resolve(admin.api),
    './strips.js': () => Promise.resolve({ createStrip }),
  })
  const ref = {
    reportContent: makeFunctionReference<'mutation', { subject: Subject, reason: string }, null>('admin:reportContent'),
    sendNotice: makeFunctionReference<'action', Record<string, unknown>, null>('admin:sendNotice'),
    getAdminReports: makeFunctionReference<'query', Record<string, never>, AdminReports>('admin:getAdminReports'),
    decideReport: makeFunctionReference<'mutation', { subject: Subject, action: 'hide' | 'dismiss', reason: string }, null>('admin:decideReport'),
    createStrip: makeFunctionReference<'mutation', { idea: string }, string>('strips:createStrip'),
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    vi.spyOn(console, 'info').mockImplementation(() => {})
    sent.length = 0
    vi.stubEnv('SITE_URL', 'https://app.example.com')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  test('hides the content at once, then tells every notifier, and leaves open what comes after the decision', async () => {
    const t = testApp()
    const author = await asUser(t)
    const ada = await asUser(t)
    const root = await asUser(t, { role: 'admin' })
    const id = await author.mutation(ref.createStrip, { idea: 'A fox' })
    const subject = { table: 'strips', id }
    const hidden = async () => (await t.run(ctx => ctx.db.get(id as never)) as { hidden?: boolean }).hidden
    const file = (index: number) => t.run(ctx => ctx.runMutation(components.backend.reports.fileNotice, { subject, url: `https://app.example.com/strips/${id}`, reason: 'illegal', details: 'It is mine.', notifier: { email: `n${index}@example.com` } }))
    // Half of them name a thing nobody reported yet, half join its reports.
    for (let index = 0; index < 90; index++) await file(index)
    await ada.mutation(ref.reportContent, { subject, reason: 'spam' })
    for (let index = 90; index < 180; index++) await file(index)

    await root.mutation(ref.decideReport, { subject, action: 'hide', reason: 'It is theirs.' })
    expect(await hidden()).toBe(true)
    expect(sent.filter(mail => mail.name === 'contentRestricted')).toHaveLength(1)
    expect(sent.filter(mail => mail.name === 'noticeDecided').length).toBeLessThan(180)
    // Reported again by the same person, before the rest has closed: a report of its own.
    await ada.mutation(ref.reportContent, { subject, reason: 'abuse' })

    await drain(t, vi)
    expect(await hidden()).toBe(true)
    const told = sent.filter(mail => mail.name === 'noticeDecided')
    expect(new Set(told.map(mail => mail.data.email)).size).toBe(180)
    expect(told).toHaveLength(180)
    expect(told.every(mail => mail.data.outcome === 'removed' && mail.data.reason === 'It is theirs.')).toBe(true)
    const { subjects, notices } = await root.query(ref.getAdminReports, {})
    expect(subjects).toEqual([expect.objectContaining({ subject, open: 1, reasons: { abuse: 1 }, more: false })])
    expect(notices).toEqual([])
  })

  test('refuses a link that is longer than 2,048 characters once encoded', async () => {
    const t = testApp()
    const call = t.action(ref.sendNotice, { url: `https://app.example.com/${'長'.repeat(1000)}`, reason: 'illegal', details: 'It is mine.', name: 'Grace Hopper', email: 'grace@example.com', goodFaith: true })
    expect(getBackendError(await call.then(() => null, (error: unknown) => error))).toMatchObject({ code: 'invalid_input', data: { field: 'url', reason: 'too_long' } })
  })
})
