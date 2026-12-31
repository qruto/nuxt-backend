/// <reference types="vite/client" />

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { convexTest } from 'convex-test'
import { makeFunctionReference } from 'convex/server'
import resendComponent from '@convex-dev/resend/test'
import component from 'nuxt-backend/test'
import schema from '#hub/component-schema'
import crons from '../../src/convex/components/backend/crons'
import { MANAGED_FILE_TEMPLATES } from '../../src/templates'

// What an app nobody visits spends. Every scheduled run is a billed function
// call, found something to do or not, and every app that installs the
// package pays for these around the clock, out of the free plan's million a
// month. So each thing that runs by itself is listed here, with how often it runs on an idle app:
//
// - CRONS: the component's crons, each with the functions one idle run calls.
// - CHAINS: the functions that schedule themselves again, and the app's
//   functions scheduled by a handle or a reference, which may.
//
// A cron or a chain that is not listed fails the test, and so does a month
// over the budget. Before a new cron: can what it waits for schedule it?

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const MONTH = 30 * 24 * HOUR

/** The most functions an idle app calls in a month. */
const BUDGET = 15_000

/** Each cron: how often it runs, what one run calls with nothing to do, and what it calls besides in production with `MONITORING_DSN`. */
const CRONS: Record<string, { every: number, calls: string[], monitored?: string[] }> = {
  'backend maintenance': { every: HOUR, calls: ['maintenance:run', 'maintenance:sweep', 'resend:cleanupOldEmails', 'resend:cleanupAbandonedEmails'], monitored: ['monitoring:heartbeat'] },
  'job queue sweep': { every: HOUR, calls: ['jobs:sweep'] },
  'lifecycle email': { every: 15 * MINUTE, calls: ['lifecycle:sweep'] },
  'backend alerts': { every: HOUR, calls: ['alerts:check', 'costs:resetSpendLimit'], monitored: ['costs:dailySpend'] },
  'gift sweep': { every: HOUR, calls: ['gifts:sweep'] },
  'referral sweep': { every: HOUR, calls: ['referrals:sweep'] },
  'webhook log prune': { every: HOUR, calls: ['webhooks:trim'] },
  'signed URL clock': { every: 30 * MINUTE, calls: ['storage:tickUrlClock'] },
}

/**
 * What schedules itself again, or may: how often it runs on an idle app,
 * and what ends it. The keys are the component's `module.function`, or the
 * file and the target as written there, where a handle or a reference names
 * a function of the app's.
 */
const CHAINS: Record<string, { idle: 'never' | 'monthly', ends: string }> = {
  // Repeated while there is work, and only then.
  'jobs.sweep': { idle: 'never', ends: 'every minute while a job waits in a line that runs, or runs' },
  'maintenance.sweep': { idle: 'never', ends: 'at once, while a task of the hourly pass has rows left' },
  'apiKeys.dropWorkspace': { idle: 'never', ends: 'when a deleted workspace has no key left' },
  'webhooks.trim': { idle: 'never', ends: 'at once, while a full batch of the log has expired' },
  'lifecycle.sweep': { idle: 'never', ends: 'at once, while a full batch of steps is due' },
  'account.sweep': { idle: 'never', ends: 'when the erasure is done, or stopped after its attempts' },
  'restored.renewThreads': { idle: 'never', ends: 'after a restore: when every chat has its handles again' },
  'restored.renewDocuments': { idle: 'never', ends: 'after a restore: when every document has its handles again' },
  'audit.continueForgetting': { idle: 'never', ends: 'when the account has no trail left' },
  'ai.dropText': { idle: 'never', ends: 'when no piece of a removed stream\'s text is left' },
  'storage.removeMoreFiles': { idle: 'never', ends: 'when every file a removal names was looked at' },
  'storage.removeMoreCopies': { idle: 'never', ends: 'when no copy of a removed file is left' },
  'subscriptions.checkRefund': { idle: 'never', ends: 'when a withdrawal\'s refund has arrived, or fifteen days after the withdrawal' },
  'ai/reports/index.ts closeReportsRef': { idle: 'never', ends: 'when no report the decision covers is open' },
  'email/sequences.ts sweepReference': { idle: 'never', ends: 'a day after nobody is in the email sequence any more: once a day until then' },
  'outgoing.dropDeliveries': { idle: 'never', ends: 'when the log of a removed webhook address is empty' },
  'outgoing.giveUp': { idle: 'never', ends: 'when nothing waits for a webhook address that is off' },
  'outgoing.recover': { idle: 'never', ends: 'when every failed delivery asked for was sent again' },
  'outgoing.resume': { idle: 'never', ends: 'after a restore: when every webhook address has its handle again' },
  'outgoing.wake': { idle: 'never', ends: 'when no delivery waits for a try: ten for each at most' },
  'core/retention.ts next': { idle: 'never', ends: 'when no row is past the rule' },
  'billing/resync.ts reference': { idle: 'never', ends: 'when every entity was read again' },
  'billing/free-plan.ts reference': { idle: 'never', ends: 'the backfill: when every entity was queued' },
  'billing/gift-manage.ts kit.sweepReference': { idle: 'never', ends: 'when no task of a gift is due' },

  // Tried again, so many times.
  'email.deliverSecret': { idle: 'never', ends: 'when the code is sent, or 15 minutes old' },
  'email.checkBatch': { idle: 'never', ends: 'when the email was sent or refused, or after its checks' },
  'email.watchSecret': { idle: 'never', ends: 'when the code is sent, or 15 minutes old' },
  'lifecycle.sendEvent': { idle: 'never', ends: 'after its attempts' },
  'preferences.removeContact': { idle: 'never', ends: 'after its attempts' },
  'preferences.writeContact': { idle: 'never', ends: 'after its attempts' },
  'bucket.check': { idle: 'never', ends: 'when a large upload is checked, or after its attempts' },
  'bucket.remove': { idle: 'never', ends: 'when the bucket deleted a file, or after its attempts' },
  'auth/account/index.ts eraseByName': { idle: 'never', ends: 'when the account is erased, or after its attempts' },
  'email/notifications/index.ts self': { idle: 'never', ends: 'when a push is delivered, or after its attempts' },
  'ai/jobs/run.ts RUN_QUEUE': { idle: 'never', ends: 'a claim at sign-up: after its attempts; a job\'s end: once, with a hook that hears of it' },
  'ai/jobs/queue.ts BILL_JOB': { idle: 'never', ends: 'a refund: when it is made, or after its attempts; a low balance a canceled job left: once' },

  // Runs when something is due: a subscription's own change, an open checkout's expiry, an effect's retry.
  'components/backend/pipeline.ts handle': { idle: 'never', ends: 'when no effect, checkout or subscription waits for a time' },
  // One run a month for each billing entity on a plan whose credits renew, about ten calls: what an idle app with people in it adds.
  'billing/ledger-cycle.ts cycleReference': { idle: 'monthly', ends: 'when the entity is gone, or its plan grants no monthly credits' },

  // Once for what happened: an action of the app's or of the component's that does not schedule itself.
  'access/index.ts emailInvitationsRef': { idle: 'never', ends: 'once, for invitations made' },
  'ai/chat.ts replyRef': { idle: 'never', ends: 'once, for a message' },
  'ai/jobs/queue.ts RUN_QUEUE': { idle: 'never', ends: 'once, for a job that joined, ended or was canceled' },
  'ai/knowledge.ts embedRef': { idle: 'never', ends: 'once, for a document' },
  'ai/metering.ts cache.release': { idle: 'never', ends: 'once, for a reply or a document' },
  'keys/index.ts makeFunctionReference<\'mutation\'>(REMIND_API_KEY_FUNCTION)': { idle: 'never', ends: 'twice for a secret with an end: 14 days and 3 days before it' },
  'auth/entities.ts makeFunctionReference<\'action\'>(START_FREE_PLAN_FUNCTION)': { idle: 'never', ends: 'once, for a billing entity created' },
  'billing/gifts.ts sweepReference': { idle: 'never', ends: 'once, on a gift\'s date' },
  'components/backend/account.ts row.remove': { idle: 'never', ends: 'once, for a thread or a document erased' },
  'components/backend/account.ts row.removeNamespace': { idle: 'never', ends: 'once, for a workspace\'s knowledge erased' },
  'components/backend/ai.ts older.remove': { idle: 'never', ends: 'once, for a document replaced' },
  'components/backend/planStarts.ts start': { idle: 'never', ends: 'once, for an entity\'s free plan, its welcome credits or a workspace\'s change of owner' },
  'components/backend/outgoing.ts endpoint.notice': { idle: 'never', ends: 'once, for a webhook address that went off by itself' },
  'components/backend/trail.ts forward': { idle: 'never', ends: 'once, for an event' },
  'components/backend/email.ts job': { idle: 'never', ends: 'once, for a cleanup asked for' },
  'components/backend/gifts.ts row.wake': { idle: 'never', ends: 'once, by the hourly sweep that found a task due' },
  'components/backend/ledger.ts api.ledger.forgetEntity': { idle: 'never', ends: 'with the last row of an erased billing entity, 500 a run' },
  'components/backend/referrals.ts row.wake': { idle: 'never', ends: 'once, by the hourly sweep that found a reward due' },
  'components/backend/jobs.ts row.wake': { idle: 'never', ends: 'once, by a sweep that found work' },
  'components/backend/jobs.ts wake': { idle: 'never', ends: 'once, for a claim at sign-up' },
  'components/backend/maintenance.ts components.resend.lib.cleanupAbandonedEmails': { idle: 'never', ends: 'once a pass, counted with the cron' },
  'components/backend/maintenance.ts components.resend.lib.cleanupOldEmails': { idle: 'never', ends: 'once a pass, counted with the cron' },
  'components/backend/notifications.ts deliver': { idle: 'never', ends: 'once, for a notification' },
}

const root = fileURLToPath(new URL('../../', import.meta.url))
const SOURCES = join(root, 'src/convex')
const COMPONENT = join(SOURCES, 'components/backend')

let t: ReturnType<typeof convexTest>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
  t = convexTest(schema, component.modules)
  resendComponent.register(t, 'resend')
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

interface Registered { _handler: (...args: unknown[]) => unknown, isAction?: boolean }

/**
 * Note every call of a component function that Convex counts: a scheduled
 * run and a call from an action. A mutation's own `runMutation` is part of
 * its transaction, and counts as none.
 */
async function countedCalls(): Promise<string[]> {
  const calls: string[] = []
  let transactions = 0
  for (const [path, load] of Object.entries(component.modules)) {
    const file = basename(path, '.ts')
    if (path.includes('_generated') || ['convex.config', 'schema', 'crons'].includes(file)) continue
    for (const [name, found] of Object.entries(await load() as Record<string, Partial<Registered> | undefined>)) {
      if (typeof found?._handler !== 'function') continue
      const registered = found as Registered
      const real = registered._handler
      vi.spyOn(registered, '_handler').mockImplementation(async (...args) => {
        if (transactions === 0) calls.push(`${file}:${name}`)
        if (registered.isAction) return await real(...args)
        transactions++
        try {
          return await real(...args)
        }
        finally {
          transactions--
        }
      })
    }
  }
  return calls
}

/** The functions of the email provider's component a run scheduled. */
async function providerCalls(): Promise<string[]> {
  const scheduled = await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())
  return scheduled.filter(job => job.name.includes('cleanup')).map(job => `resend:${job.name.split(':').at(-1)}`)
}

describe('an idle app', () => {
  test.each(Object.keys(CRONS))('runs "%s" as often as listed, and calls what is listed', async (job) => {
    const { every, calls, monitored = [] } = CRONS[job]!
    const cron = crons.crons[job]!
    expect(cron.schedule).toEqual(expect.objectContaining({ type: 'interval' }))
    const { hours = 0, minutes = 0 } = cron.schedule as { hours?: number, minutes?: number }
    expect(hours * HOUR + minutes * MINUTE).toBe(every)
    for (const production of [false, true]) {
      if (production) {
        vi.stubEnv('MONITORING_DSN', 'https://public-key@o7.ingest.monitor.test/42')
        vi.stubEnv('BACKEND_ENVIRONMENT', 'production')
        t = convexTest(schema, component.modules)
        resendComponent.register(t, 'resend')
      }
      const counted = await countedCalls()
      if (cron.name === 'alerts:check') await t.action(makeFunctionReference<'action'>(cron.name), {})
      else await t.mutation(makeFunctionReference<'mutation'>(cron.name), {})
      await t.finishAllScheduledFunctions(() => vi.runAllTimers())
      expect([...counted, ...await providerCalls()].sort(), production ? 'in production' : 'in development').toEqual([...calls, ...production ? monitored : []].sort())
      vi.restoreAllMocks()
    }
  })
})

// ── What schedules itself ───────────────────────────────────────────────

/** Every source file under `dir`, generated code aside. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === '_generated' ? [] : sources(path)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

/** The `module.function` an `internal.module.function` names, else `undefined`. */
function internalFunction(node: ts.Node): string | undefined {
  return /^internal\.(\w+\.\w+)$/.exec(node.getText())?.[1]
}

/** One `scheduler.runAfter` or `runAt`, or a workpool's `enqueueAction`: the declaration it is in, and what it schedules, as written. */
interface Scheduled { file: string, from: string, target: string }

/**
 * Every call of the scheduler or a workpool in `src/convex`, and what each declaration
 * of the component refers to (its own file's, another's it imports, a
 * function by `internal`), as `module.name`.
 */
function readSources(): { scheduled: Scheduled[], refers: Map<string, Set<string>> } {
  const scheduled: Scheduled[] = []
  const refers = new Map<string, Set<string>>()
  for (const path of sources(SOURCES)) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const module = basename(path, '.ts')
    const file = relative(SOURCES, path).replaceAll('\\', '/')
    const own = dirname(path) === COMPONENT
    const names = new Map<string, string>()
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const from = (statement.moduleSpecifier as ts.StringLiteral).text
        const bindings = statement.importClause?.namedBindings
        if (/^\.\/\w+\.js$/.test(from) && bindings && ts.isNamedImports(bindings)) for (const { name, propertyName } of bindings.elements) names.set(name.text, `${basename(from, '.js')}.${(propertyName ?? name).text}`)
      }
      for (const name of declared(statement)) names.set(name, `${module}.${name}`)
    }
    for (const statement of source.statements) {
      const [from = ''] = declared(statement)
      const found = new Set<string>()
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^(?:run(?:After|At)|enqueueAction)$/.test(node.expression.name.text)) {
          let target = node.arguments[1]!
          while (ts.isAsExpression(target)) target = target.expression
          scheduled.push({ file, from: `${module}.${from}`, target: target.getText() })
        }
        const called = ts.isPropertyAccessExpression(node) ? internalFunction(node) : undefined
        if (called) found.add(called)
        else if (ts.isIdentifier(node) && names.has(node.text)) found.add(names.get(node.text)!)
        ts.forEachChild(node, visit)
      }
      visit(statement)
      if (own && from) refers.set(`${module}.${from}`, found)
    }
  }
  return { scheduled, refers }
}

/** The names a top-level statement declares. */
function declared(statement: ts.Statement): string[] {
  if (ts.isFunctionDeclaration(statement) && statement.name) return [statement.name.text]
  return ts.isVariableStatement(statement) ? statement.declarationList.declarations.map(({ name }) => name.getText()) : []
}

/** Whether a run of `name` can come to one of `to`, through what it refers to. */
function reaches(refers: Map<string, Set<string>>, name: string, to: Set<string>): boolean {
  const seen = new Set<string>()
  const queue = [name]
  for (let at = queue.pop(); at; at = queue.pop()) {
    if (to.has(at)) return true
    if (seen.has(at)) continue
    seen.add(at)
    queue.push(...refers.get(at) ?? [])
  }
  return false
}

/** What may schedule itself again: a component function whose run can come to its own scheduling, and every target no source names. */
function chains(): string[] {
  const { scheduled, refers } = readSources()
  return [...new Set(scheduled.flatMap(({ file, target }) => {
    const name = /^internal\.(\w+\.\w+)$/.exec(target)?.[1]
    if (!name) return [`${file} ${target}`]
    const from = new Set(scheduled.filter(other => other.target === target).map(other => other.from))
    return reaches(refers, name, from) ? [name] : []
  }))].sort()
}

/** The component packages a `convex.config` mounts, and the ones those mount in turn, by their directory. */
function mounted(config: string, from: string): string[] {
  return [...config.matchAll(/from ['"](@convex-dev\/[\w-]+)(?:\/[\w-]+)*\/convex\.config(?:\.js)?['"]/g)].flatMap(([, name]) => {
    const dir = [from, root].map(base => join(base, 'node_modules', name!)).find(path => existsSync(path))!
    const component = join(dir, 'dist/component')
    return [component, ...mounted(readFileSync(join(component, 'convex.config.js'), 'utf8'), dir)]
  })
}

describe('what runs by itself', () => {
  test('is listed: a cron or a chain added to the package says here what it costs an idle app', () => {
    expect(Object.keys(crons.crons).sort()).toEqual(Object.keys(CRONS).sort())
    expect(chains()).toEqual(Object.keys(CHAINS).sort())
    // It parses every source of the backend, which takes a loaded CI machine over five seconds.
  }, 30_000)

  test('is all the package brings: no component a new app mounts has a cron of its own', () => {
    const components = [...new Set([...mounted(MANAGED_FILE_TEMPLATES['convex.config.ts'], root), ...mounted(readFileSync(join(COMPONENT, 'convex.config.ts'), 'utf8'), root)])]
    expect(components.length).toBeGreaterThan(6)
    const withCrons = (dirs: string[]) => dirs.filter(dir => existsSync(join(dir, 'crons.js'))).map(dir => relative(join(root, 'node_modules'), dir))
    expect(withCrons(components)).toEqual([])
    // The package's own has one, which the check names.
    expect(withCrons([join(root, 'dist/convex/components/backend')])).toHaveLength(1)
  })

  test(`comes to at most ${BUDGET} function calls a month on an idle app`, () => {
    const month = Object.values(CRONS).reduce((sum, { every, calls, monitored = [] }) => sum + MONTH / every * (calls.length + monitored.length), 0)
    expect(month).toBeLessThanOrEqual(BUDGET)
  })
})
