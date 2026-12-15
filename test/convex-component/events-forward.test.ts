/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, defineSchema, defineTable, internalActionGeneric, internalMutationGeneric, makeFunctionReference, mutationGeneric, queryGeneric } from 'convex/server'
import { v } from 'convex/values'
import { asUser, defineBackendTestApp } from 'nuxt-backend/test'
import { vBackendEvent } from 'nuxt-backend/events'
import type { OnBackendEvent } from 'nuxt-backend/server'
import { setupAccount } from '#hub/account'
import { setupAudit } from '#hub/audit'
import { createAiContext } from '../../src/convex/ai/context'
import { defineSetUserRole } from '../../src/convex/core/authorization'
import { packagedBuilders } from '../../src/convex/core/packaged'
import { ERASURE_PARTICIPANTS } from '../../src/convex/components/backend/account'
import { writeEvent } from '../../src/convex/components/backend/trail'

// `events.onEvent` hears of every event on the trail, the ones the component
// records by itself included: a reached AI spend limit, an account's
// activation, an erasure that stopped, and the role `setUserRole` changes.
// None of them passes the app's `recordBackendEvent`, so each is handed the
// action's handle. The other writers share the app's one trail:
// test/unit/define-backend.test.ts holds `defineBackend` to that.

const components = componentsGeneric() as never

/** An app with `onEvent`, and what makes the component record, over the mounted component. */
function trailApp() {
  const trail = setupAudit(components, { activation: 'app.note_saved', onEvent: makeFunctionReference<'action'>('trail:onEvent') as unknown as OnBackendEvent })
  const email = { forgetContact: () => Promise.reject(new Error('provider down')), sendTemplate: async () => null }
  const account = setupAccount(components, { audit: trail, email })
  const ai = createAiContext(components, { billing: {} as never, audit: trail, spendLimit: { usdPerDay: 1 } })
  return defineBackendTestApp(defineSchema({ heard: defineTable({ type: v.string() }) }), {
    './_generated/api.js': () => Promise.resolve({}),
    './trail.js': () => Promise.resolve({
      onEvent: internalActionGeneric({
        args: { event: vBackendEvent },
        handler: async (ctx, { event }) => { await ctx.runMutation(makeFunctionReference<'mutation'>('trail:hear'), { type: event.data?.source ? `${event.type} ${String(event.data.source)}` : event.type }) },
      }),
      hear: internalMutationGeneric({ args: { type: v.string() }, handler: async (ctx, row) => { await ctx.db.insert('heard', row) } }),
      heard: queryGeneric({ args: {}, handler: async ctx => (await ctx.db.query('heard').collect()).map(row => row.type as string).sort() }),
      saveNote: mutationGeneric({ args: {}, handler: async (ctx) => { await trail.recordBackendEvent(ctx, { type: 'app.note_saved' }) } }),
      spend: mutationGeneric({
        args: {},
        handler: async ctx => ai.recordCost(ctx as never, { userId: 'u1', owner: 'w1' }, [{ state: 'finished', model: 'openai/gpt-5-mini', usd: 2, usage: { input: 10, output: 5 } }] as never),
      }),
      forget: mutationGeneric({ args: { userId: v.string() }, handler: async (ctx, target) => { await account.forget(ctx, target) } }),
    }),
    './account.js': () => Promise.resolve(account.api),
    './backend.js': () => Promise.resolve({ ...account.api, setUserRole: defineSetUserRole(components, packagedBuilders({ components }), trail.forward) }),
  })()
}

const call = (name: string) => makeFunctionReference<'mutation'>(`trail:${name}`)

/** Every source once. Answers the kinds of event `onEvent` heard of. */
async function everySource() {
  const t = trailApp()
  const ada = await asUser(t, { email: 'ada@example.com' })
  const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())
  await ada.mutation(call('saveNote'), {})
  await t.mutation(makeFunctionReference<'mutation'>('backend:setUserRole'), { email: 'ada@example.com', role: 'admin' })
  await t.mutation(call('spend'), {})
  await settle()
  // The component's part of the erasure stops at `flags`, and the app's part at the provider's contact.
  await t.mutation(call('forget'), { userId: ada.userId })
  await settle()
  return [...new Set(await t.query(makeFunctionReference<'query'>('trail:heard'), {}) as string[])]
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  vi.stubEnv('SITE_URL', 'http://localhost:3000')
  vi.stubEnv('AUTH_SECRET', 'test-secret-for-the-events-forward-0123456789')
  for (const level of ['info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  vi.spyOn(ERASURE_PARTICIPANTS, 'flags').mockRejectedValue(new Error('poison row'))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('events.onEvent', () => {
  test('hears of the events the component records by itself, and of a role `setUserRole` changes', async () => {
    const heard = await everySource()
    expect(heard).toEqual([
      'account.activated',
      'account.erasure_failed emailContact',
      'account.erasure_failed flags',
      'admin.role_changed',
      'ai.spend_limit_reached',
      'app.note_saved',
    ])
  })

  test('costs an app without one no call: there is no handle, and nothing is scheduled', async () => {
    expect(await setupAudit(components, {}).forward!()).toBeUndefined()
    const ctx = { db: { insert: vi.fn(async () => 'event-1') }, scheduler: { runAfter: vi.fn(async () => null) } }
    expect(await writeEvent(ctx as never, { type: 'app.note_saved' }, undefined)).toMatchObject({ type: 'app.note_saved', id: 'event-1' })
    expect(ctx.db.insert).toHaveBeenCalledOnce()
    expect(ctx.scheduler.runAfter).not.toHaveBeenCalled()
  })

  test('never fails an event: an action that cannot be scheduled is logged, and the row stands', async () => {
    const ctx = { db: { insert: vi.fn(async () => 'event-1') }, scheduler: { runAfter: vi.fn(() => Promise.reject(new Error('no such function'))) } }
    expect(await writeEvent(ctx as never, { type: 'app.note_saved' }, 'function://gone')).toMatchObject({ id: 'event-1' })
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('audit.forward_failed'), expect.any(Error))
  })

  test('misses no row: the component writes the trail in one place', () => {
    const sources = import.meta.glob('../../src/convex/components/backend/**/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    const writers = Object.entries(sources).filter(([, text]) => text.includes('insert(\'auditEvents\'')).map(([file]) => file.split('/').at(-1))
    expect(writers).toEqual(['trail.ts'])
  })
})
