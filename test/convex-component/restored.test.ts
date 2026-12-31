/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { componentsGeneric, type FunctionReference, type GenericDataModel, type GenericMutationCtx, makeFunctionReference } from 'convex/server'
import type { Value } from 'convex/values'
import type { ComponentApi } from 'nuxt-backend/_generated/component'
import { backendTest } from 'nuxt-backend/test'
import presenceTest from '@convex-dev/presence/test'
import schema from '../../templates/panels/backend/schema'
import { signingSecret } from '../helpers/secrets'

// A backup put back into another deployment, on templates/panels: every
// function handle its rows hold was made where the backup was, and leads
// nowhere here. `backend:resumeAfterRestore`, which `backup restore` runs,
// gives them this deployment's. What the queues need on top is in
// backup-queues.test.ts.

const PANELS = '../../templates/panels/backend/'
const modules = import.meta.glob(['../../templates/panels/backend/*.ts', '!**/convex.config.ts', '!**/auth.config.ts', '!**/*.test.ts'])
const testApp = backendTest(schema, {
  ...modules,
  // convex-test finds the functions' root by its `_generated` directory.
  [`${PANELS}_generated/api.js`]: () => Promise.resolve({}),
}, { mounts: { presence: presenceTest } })

const MINUTE = 60_000
/** A handle of the deployment the backup was made on: here, no component has it. */
const STALE = 'function://of/another/deployment;lib:gone'
const { backend } = componentsGeneric() as unknown as { backend: ComponentApi<'backend'> }
const resumeAfterRestore = makeFunctionReference<'mutation'>('backend:resumeAfterRestore') as unknown as FunctionReference<'mutation', 'internal', { workflows?: string[] }, { workflows: Array<string | null> }>

type Rows = Array<Record<string, unknown> & { _id: string }>
let t: ReturnType<typeof testApp>
/** Reads and writes the component's own tables, as an import does. */
const inComponent = <Result>(run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<Result>) => (t as unknown as { runInComponent: (path: string, run: (ctx: GenericMutationCtx<GenericDataModel>) => Promise<Result>) => Promise<Result> }).runInComponent('backend', run)
const rows = (table: string) => inComponent(async ctx => await ctx.db.query(table).collect() as unknown as Rows)
const put = (table: string, ...docs: Array<Record<string, Value>>) => inComponent(async (ctx) => {
  const ids: string[] = []
  for (const doc of docs) ids.push(await ctx.db.insert(table, doc))
  return ids
})
const settle = () => t.finishAllScheduledFunctions(() => vi.runAllTimers())

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'], now: Date.UTC(2026, 11, 31, 12) })
  vi.stubEnv('AUTH_SECRET', 'a-test-secret-that-is-long-enough-1234')
  vi.stubEnv('SITE_URL', 'http://localhost:3000')
  vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_fake')
  vi.stubEnv('BILLING_WEBHOOK_SECRET', signingSecret())
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  t = testApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const chat = (userId: string, threadId: string) => ({ threadId, chat: 'helper', owner: 'workspace-1', userId, title: 'Ideas', updatedAt: Date.now(), remove: STALE, read: STALE })
const document = (addedBy: string, owner: string) => ({ store: 'docs', owner, addedBy, title: 'Handbook', status: 'ready', characters: 5, createdAt: Date.now(), remove: STALE, read: STALE, namespaces: STALE, removeNamespace: STALE })

describe('an account whose data came from another deployment\'s backup', () => {
  test('can be erased with its chats, its documents and the messages in them', async () => {
    const { agent } = componentsGeneric() as unknown as { agent: { threads: { createThread: FunctionReference<'mutation', 'internal'>, getThread: FunctionReference<'query', 'internal'> } } }
    const { _id: threadId } = await t.run(ctx => ctx.runMutation(agent.threads.createThread, { userId: 'ada', title: 'Ideas' })) as { _id: string }
    await put('aiThreads', chat('ada', threadId))
    await put('aiDocuments', document('ada', 'ada'))
    await t.mutation(resumeAfterRestore, {})
    await settle()

    await t.run(ctx => ctx.runMutation(backend.account.forget, { userId: 'ada' }))
    await settle()
    expect(await rows('accountErasures')).toEqual([])
    expect([await rows('aiThreads'), await rows('aiDocuments')]).toEqual([[], []])
    expect(await t.run(ctx => ctx.runQuery(agent.threads.getThread, { threadId }))).toBeNull()
    // The first call loads the whole app, which takes a loaded CI machine longer than the default allows.
  }, 30_000)

  test('whose erasure was under way when the backup was made is erased', async () => {
    await put('aiThreads', chat('ada', 'thread-1'))
    await put('accountErasures', { userId: 'ada', alias: 'someone', deleted: [], left: [], step: 'aiThreads', attempts: 0, forward: STALE, startedAt: Date.now() })
    await t.mutation(resumeAfterRestore, {})
    await settle()
    expect([await rows('accountErasures'), await rows('aiThreads')]).toEqual([[], []])
  })
})

describe('the job queue', () => {
  const job = (owner: string, status: string, leaseUntil?: number) => ({ kind: 'strips:draw', args: {}, owner, status, tier: 'standard', rank: 1, score: Date.now(), joinedAt: Date.now(), cost: 0, budgetCounted: 0, charged: false, refunded: false, attempts: 0, retries: 0, ...(leaseUntil === undefined ? {} : { startedAt: leaseUntil - 5 * MINUTE, leaseUntil }) })

  /** Let what is due by then run: the sweep, then the pick it wakes. */
  const pass = async (ms: number) => {
    for (const step of [ms, 1, 1]) {
      await vi.advanceTimersByTimeAsync(step)
      await t.finishInProgressScheduledFunctions()
    }
  }

  test('starts the job that waits, and fails the one that was running once its time is up', async () => {
    // Copied while its sweep was due in half a minute, and one job had two minutes left.
    await put('jobQueue', { paused: false, tiers: {}, wake: STALE, sweepAt: Date.now() + MINUTE / 2 })
    const [over, running, waiting] = await put('jobs', job('workspace-1', 'running', Date.now() - MINUTE), job('workspace-2', 'running', Date.now() + 2 * MINUTE), job('workspace-3', 'queued'))
    await t.mutation(resumeAfterRestore, {})
    await pass(1)
    const status = async () => Object.fromEntries((await rows('jobs')).map(row => [row._id, [row.status, (row.error as { reason?: string } | undefined)?.reason]]))
    expect(await status()).toMatchObject({ [over!]: ['failed', 'stalled'], [running!]: ['running', undefined] })
    expect((await status())[waiting!]![0]).not.toBe('queued')
    expect(await rows('jobQueue')).toMatchObject([{ wake: expect.stringMatching(/;jobs:runQueue$/) }])
    for (let minute = 0; minute < 3; minute++) await pass(MINUTE)
    expect(await status()).toMatchObject({ [running!]: ['failed', 'stalled'] })
  })
})

test('the sweeps wake this deployment, and an app that has none gets no row', async () => {
  await t.mutation(resumeAfterRestore, {})
  await settle()
  for (const table of ['billingGiftSweep', 'referralSweep', 'billingEffectRunners', 'jobQueue']) expect(await rows(table), table).toEqual([])

  await put('billingGiftSweep', { wake: STALE, updatedAt: 1 })
  await put('referralSweep', { wake: STALE, updatedAt: 1 })
  await t.mutation(resumeAfterRestore, {})
  expect(await rows('billingGiftSweep')).toMatchObject([{ wake: expect.stringMatching(/;backend:runGiftSweep$/) }])
  expect(await rows('referralSweep')).toMatchObject([{ wake: expect.stringMatching(/;backend:runReferralSweep$/) }])
})

test('a webhook address tells this deployment when it goes off, and what waited for it is looked at', async () => {
  const [endpointId] = await put('outgoingEndpoints', { workspaceId: 'workspace-1', url: 'https://acme.com/in', events: [], secret: signingSecret(), notice: STALE })
  // Copied while the next try was due in an hour: that look is in no copy.
  await put('outgoingLines', { endpointId: endpointId!, taken: [], failures: 1, wakeAt: Date.now() + 60 * MINUTE })
  await t.mutation(resumeAfterRestore, {})
  await settle()
  expect(await rows('outgoingEndpoints')).toMatchObject([{ notice: expect.stringMatching(/;backend:recordWebhookOff$/) }])
  expect(await rows('outgoingLines')).toEqual([expect.not.objectContaining({ wakeAt: expect.anything() })])
})

test('it answers the handle each workflow named has here', async () => {
  // The harness makes a handle for any name, so the `null` of a function that is gone shows only on a deployment.
  const { workflows } = await t.mutation(resumeAfterRestore, { workflows: ['strips:draw'] })
  expect(workflows).toEqual([expect.stringMatching(/;strips:draw$/)])
})
