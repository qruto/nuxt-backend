#!/usr/bin/env node
// What the package costs an app, and how much it carries: templates/panels
// built for production, on a real Convex deployment of this machine.
//
// Three things are measured, from the deployment's own record of every
// function it ran:
//
// - a visit: the function calls and the database traffic of each page, which
//   is what a Convex plan is billed by;
// - a call: the same for the package's own functions, beside a plain function
//   of Convex's, on an app with few accounts and with many;
// - a rush: many calls at once, by one workspace and by many, with what was
//   refused and what had to run again because two of them met.
//
// The calls and the bytes are the same on any machine. The times are this
// machine's: read them beside the plain functions' of the same run.
//
//   node scripts/measure-load.mjs [visits|calls|rushes] [--accounts 500]
//
// The report is .tmp/load/report-<part>.md, and .json beside it. It needs
// `pnpm dev:prepare:lib` and, for the visits, Chromium. No account and no key.
import { execFileSync, spawn } from 'node:child_process'
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { ConvexHttpClient } from 'convex/browser'
import { makeFunctionReference } from 'convex/server'
import { root } from './lib/dev-deployment.mjs'
import { localConvex, localEnv } from './lib/local-convex.mjs'
import { local } from './lib/local-fetch.mjs'

const { values: options, positionals: [part = 'visits'] } = parseArgs({ allowPositionals: true, options: { accounts: { type: 'string', default: '500' } } })

const app = join(root, '.tmp/load/app')
const origin = 'http://localhost:3000'
const out = join(root, '.tmp/load', `report-${part}`)

/** No new record of a function for this long, in ms: what a step started has ended. */
const QUIET_MS = 2_000
/** The longest a step's scheduled work is waited for, in ms. */
const SETTLE_MS = 20_000

// --- the app -----------------------------------------------------------------

/** What an app's folder holds that is not its own. */
const LEFT_OUT = new Set(['node_modules', '.nuxt', '.output', '_generated', '.convex', '.env.local'])

function prepareApp() {
  rmSync(app, { recursive: true, force: true })
  cpSync(join(root, 'templates/panels'), app, { recursive: true, filter: source => !LEFT_OUT.has(basename(source)) })
  cpSync(join(root, 'test/fixtures/load/load.ts'), join(app, 'backend/load.ts'))
  mkdirSync(join(app, 'node_modules'), { recursive: true })
  symlinkSync(root, join(app, 'node_modules/nuxt-backend'), 'junction')
}

/** Build the app against the deployment and serve it, as a Node host does. */
async function serveApp({ url, siteUrl }) {
  const env = { ...localEnv, NUXT_PUBLIC_BACKEND_URL: url, NUXT_PUBLIC_BACKEND_SITE_URL: siteUrl, SITE_URL: origin, NUXT_TELEMETRY_DISABLED: '1' }
  execFileSync(process.execPath, [join(root, 'node_modules/nuxt/bin/nuxt.mjs'), 'build', app], { cwd: app, env, stdio: ['ignore', 'ignore', 'inherit'] })
  const server = spawn(process.execPath, [join(app, '.output/server/index.mjs')], { cwd: app, env: { ...env, PORT: '3000', HOST: 'localhost' }, stdio: ['ignore', 'inherit', 'inherit'] })
  for (let tries = 0; tries < 60; tries++) {
    if (await local(`${origin}/login`).then(({ ok }) => ok, () => false)) return server
    await sleep(500)
  }
  server.kill()
  throw new Error('the built app did not answer')
}

// --- the record of what ran --------------------------------------------------

/**
 * Every function the deployment ran, as it reports them: what each read and
 * wrote, who called it, and whether it had to run again.
 */
function watchFunctions({ url, adminKey }) {
  const entries = []
  /** Every line logged: an HTTP action's come before its own record. */
  const lines = []
  let last = Date.now()
  let stopped = false
  const poll = async () => {
    let cursor = 0
    while (!stopped) {
      try {
        const response = await local(`${url}/api/stream_function_logs?cursor=${cursor}`, { headers: { Authorization: `Convex ${adminKey}` } })
        const answer = await response.json()
        cursor = answer.newCursor
        lines.push(...answer.entries.flatMap(entry => entry.logLines ?? []).map(line => JSON.stringify(line)))
        const done = answer.entries.filter(entry => entry.kind === 'Completion' && !entry.identifier.startsWith('_system'))
        if (done.some(entry => entry.caller !== 'Cron')) last = Date.now()
        entries.push(...done)
      }
      catch {
        await sleep(200)
      }
    }
  }
  void poll()
  const settle = async () => {
    const deadline = Date.now() + SETTLE_MS
    last = Math.max(last, Date.now())
    while (Date.now() - last < QUIET_MS && Date.now() < deadline) await sleep(100)
  }
  return {
    entries,
    lines,
    settle,
    /** Run a step and take what ran for it, the work it scheduled included. The component's crons are left out. */
    async during(step) {
      const from = entries.length
      const result = await step()
      await settle()
      return { result, ran: entries.slice(from).filter(entry => entry.caller !== 'Cron') }
    },
    stop() {
      stopped = true
    },
  }
}

const sum = (ran, of) => ran.reduce((total, entry) => total + of(entry), 0)
const nameOf = entry => entry.componentPath ? `${entry.componentPath}/${entry.identifier}` : entry.identifier

/** What some functions cost: the calls a plan counts, the ones made inside an action, and the database's bytes and rows. */
function costOf(ran) {
  const names = new Map()
  for (const entry of ran) names.set(nameOf(entry), (names.get(nameOf(entry)) ?? 0) + 1)
  return {
    calls: ran.filter(entry => !entry.parentExecutionId).length,
    inner: ran.filter(entry => entry.parentExecutionId).length,
    readBytes: sum(ran, entry => entry.usageStats?.databaseIoReadBytes ?? entry.usageStats?.databaseReadBytes ?? 0),
    writeBytes: sum(ran, entry => entry.usageStats?.databaseIoWriteBytes ?? entry.usageStats?.databaseWriteBytes ?? 0),
    readRows: sum(ran, entry => entry.usageStats?.databaseReadDocuments ?? 0),
    actionMs: Math.round(sum(ran.filter(entry => ['Action', 'HttpAction'].includes(entry.udfType)), entry => entry.executionTime * 1000)),
    failed: ran.filter(entry => entry.error).length,
    again: ran.filter(entry => entry.occInfo).length,
    names: Object.fromEntries([...names].sort(([, a], [, b]) => b - a)),
  }
}

// --- calls -------------------------------------------------------------------

/** A client that acts as a person, with the claims their token carries. */
function clientOf({ url, siteUrl, adminKey }, person, claims = {}) {
  const client = new ConvexHttpClient(url, { logger: false })
  client.setAdminAuth(adminKey, person && {
    subject: person.userId,
    issuer: siteUrl,
    tokenIdentifier: `${siteUrl}|${person.userId}`,
    sessionId: person.sessionId,
    name: person.name,
    email: person.email,
    emailVerified: true,
    activeOrganizationId: person.workspaceId,
    authTime: Date.now(),
    signInMethod: 'email-otp',
    ...claims,
  })
  return client
}

const call = (client, kind, name, args = {}) => client[kind](makeFunctionReference(name), args)

const percentile = (sorted, share) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0)
/** Why a call failed, without the id of its request: a refusal's code, the limit that was spent, or the error's own words. */
function reasonOf(error) {
  const { code, kind, name } = error?.data ?? {}
  if (code ?? kind) return [code ?? kind, name].filter(Boolean).join(' ')
  return String(error?.message ?? error).replace(/\[Request ID: \w+\] /g, '').replace(/^Server Error\s*/, '').split('\n')[0].slice(0, 160) || 'Server Error'
}

/** Make `total` calls, `atOnce` at a time: how long each took, how many a second, and why any failed. */
async function rush({ total, atOnce, run }) {
  const times = []
  const failures = {}
  let next = 0
  const startedAt = performance.now()
  await Promise.all(Array.from({ length: atOnce }, async () => {
    while (next < total) {
      const index = next++
      const from = performance.now()
      try {
        await run(index)
        times.push(performance.now() - from)
      }
      catch (error) {
        failures[reasonOf(error)] = (failures[reasonOf(error)] ?? 0) + 1
      }
    }
  }))
  const seconds = (performance.now() - startedAt) / 1000
  times.sort((a, b) => a - b)
  return { total, atOnce, done: times.length, failures, perSecond: Math.round(times.length / seconds * 10) / 10, p50: percentile(times, 0.5), p95: percentile(times, 0.95), max: percentile(times, 1) }
}

/** Accounts to act as, a few at a time: one mutation may take a second of its own code. */
async function addPeople(client, { from, count, each }) {
  const people = []
  for (let next = from; next < from + count; next += 16) {
    const made = await call(client, 'mutation', 'load:people', { from: next, count: Math.min(16, from + count - next) })
    await Promise.all(made.map(person => each?.(person)))
    people.push(...made)
  }
  return people
}

/** The package's reads a signed-in page makes, and what an administrator's console reads. */
const READS = ['getBilling', 'getCredits', 'getFeatures', 'getPricing', 'getFlags', 'getUnreadCount', 'getOnboarding', 'getConsents', 'getActivation', 'getAccountDeletion', 'getAccessPhase']
const PAGE = { paginationOpts: { numItems: 25, cursor: null } }
const ADMIN_READS = { listAdminUsers: PAGE, listAdminWorkspaces: PAGE, listAdminActivity: PAGE, getAdminFunnel: { weeks: 8 }, getAdminBilling: {}, getAdminCosts: { since: Date.now() - 30 * 24 * 60 * 60_000 }, getAdminReports: {}, getAdminWaitlist: {}, getAdminReferrals: {} }

/** What one call of each function costs, over `TIMES` calls after a first one: an account's first event counts it as active, once. */
const TIMES = 5
async function costOfCalls(record, calls) {
  const rows = []
  for (const { run } of calls) await run(TIMES).catch(() => {})
  await record.settle()
  for (const { name, run } of calls) {
    let failure
    const { ran } = await record.during(async () => {
      try {
        for (let time = 0; time < TIMES; time++) await run(time)
      }
      catch (error) {
        failure = reasonOf(error)
      }
    })
    const cost = costOf(ran)
    const each = value => Math.round(value / TIMES * 10) / 10
    rows.push({ name, ...(failure ? { failure } : {}), calls: each(cost.calls), inner: each(cost.inner), readBytes: each(cost.readBytes), writeBytes: each(cost.writeBytes), readRows: each(cost.readRows), ms: each(sum(ran.filter(entry => !entry.parentExecutionId), entry => entry.executionTime * 1000)), names: cost.names })
  }
  return rows
}

/** The calls one person and one administrator make, on the app as it stands. */
function singleCalls(address, person, admin) {
  const asPerson = clientOf(address, person)
  const asAdmin = clientOf(address, admin, { role: 'admin', administrator: true })
  const service = clientOf(address)
  const own = { userId: person.userId, workspaceId: person.workspaceId }
  return [
    { name: 'plain read', run: () => call(service, 'query', 'load:plainRead', own) },
    { name: 'plain write', run: () => call(service, 'mutation', 'load:plainWrite', own) },
    { name: 'plain action, two writes', run: () => call(service, 'action', 'load:plainAction', own) },
    { name: 'one rate-limit check', run: () => call(service, 'mutation', 'load:limited', { through: 0 }) },
    { name: 'the same, and ten component calls', run: () => call(service, 'mutation', 'load:limited', { through: 10 }) },
    { name: 'metered action, one credit', run: time => call(asPerson, 'action', 'backend:transform', { prompt: `call ${time}` }) },
    { name: 'event with a notification', run: () => call(service, 'mutation', 'load:notify', own) },
    { name: 'app list (strips:list)', run: () => call(asPerson, 'query', 'strips:list') },
    ...READS.map(name => ({ name, run: () => call(asPerson, 'query', `backend:${name}`) })),
    ...Object.entries(ADMIN_READS).map(([name, args]) => ({ name, run: () => call(asAdmin, 'query', `backend:${name}`, args) })),
  ]
}

/** Ask for a sign-in code as the app's server does, for a person after the last one: an address may ask for five a minute. */
function codeRequests({ siteUrl }, people) {
  let next = 0
  return async () => {
    const response = await local(`${siteUrl}/api/auth/email-otp/send-verification-otp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ email: people[next++ % people.length].email, type: 'sign-in' }),
    })
    if (!response.ok) throw new Error(`${response.status} ${(await response.json().catch(() => ({}))).code ?? ''}`)
  }
}

/** Calls made in all by a rush of so many at once: enough for a rate, and under the 300 codes an hour in all. */
const RUSHES = [[1, 10], [16, 80], [64, 192]]

/** Many calls at once, by one workspace and by many, beside plain functions of the same shape. */
async function rushes(record, address, people) {
  const clients = people.map(person => clientOf(address, person))
  const service = clientOf(address)
  const own = index => ({ userId: people[index % people.length].userId, workspaceId: people[index % people.length].workspaceId })
  const kinds = [
    { name: 'plain write', run: index => call(service, 'mutation', 'load:plainWrite', own(index)) },
    { name: 'plain action, two writes', run: index => call(service, 'action', 'load:plainAction', own(index)) },
    { name: 'metered action, a workspace each', run: index => call(clients[index % clients.length], 'action', 'backend:transform', { prompt: 'rush' }) },
    { name: 'metered action, all in one workspace', run: () => call(clients[0], 'action', 'backend:transform', { prompt: 'rush' }) },
    { name: 'notification, a person each', run: index => call(service, 'mutation', 'load:notify', own(index)) },
    { name: 'notification, all to one person', run: () => call(service, 'mutation', 'load:notify', own(0)) },
    { name: 'sign-in code, a person each', run: codeRequests(address, people) },
    { name: 'credits read, a person each', run: index => call(clients[index % clients.length], 'query', 'backend:getCredits') },
  ]
  const rows = []
  for (const { name, run } of kinds) {
    for (const [atOnce, total] of RUSHES) {
      const { result, ran } = await record.during(() => rush({ total, atOnce, run }))
      const { calls, again, failed } = costOf(ran)
      rows.push({ name, ...result, calls, again, failed })
      console.log(`  ${name}, ${atOnce} at once: ${result.perSecond}/s, p95 ${result.p95} ms, run again ${again}, refused ${JSON.stringify(result.failures)}`)
    }
  }
  return rows
}

// --- visits ------------------------------------------------------------------

/** The sign-in code the deployment logged for an address: with no email key, that is where a development code goes. */
async function codeFor(record, email, from) {
  for (let tries = 0; tries < 60; tries++) {
    const code = record.lines.slice(from).map(line => line.split(`for ${email}: `)[1]?.match(/^\d{6}/)?.[0]).find(Boolean)
    if (code) return code
    await sleep(250)
  }
  throw new Error(`no code was logged for ${email}`)
}

async function signIn(record, page, email) {
  const from = record.lines.length
  await page.getByRole('button', { name: 'Continue with email code' }).click()
  await page.getByLabel('Email').fill(email)
  await page.getByRole('button', { name: 'Email me a code' }).click()
  const code = await codeFor(record, email, from)
  await page.getByLabel('Verification code').fill(code)
  await page.getByRole('button', { name: 'Verify' }).click({ timeout: 3_000 }).catch(() => {})
  await page.getByRole('button', { name: 'Skip for now' }).click({ timeout: 10_000 }).catch(() => {})
  await page.waitForURL(url => !url.pathname.startsWith('/login'), { timeout: 30_000 })
}

/** Who opens what: someone new, and two of the template's sample people. */
const VISITORS = [
  ['new account', 'delivered+visit@resend.dev', ['/']],
  ['owner', 'delivered+owner@resend.dev', ['/', '/strips', '/pricing', '/settings', '/profile', '/security', '/notifications']],
  ['administrator', 'delivered+admin@resend.dev', ['/admin']],
]

/** Open pages as a person does, in a browser, and take what each cost the deployment. */
async function visits(record) {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch()
  const rows = []
  const step = async (name, run) => {
    let failure
    const { ran } = await record.during(() => run().catch((error) => {
      failure = reasonOf(error)
    }))
    const cost = costOf(ran)
    rows.push({ name, ...(failure ? { failure } : {}), ...cost })
    console.log(`  ${name}: ${cost.calls} calls, ${cost.readBytes} B read, ${cost.writeBytes} B written${failure ? ` (${failure})` : ''}`)
  }
  try {
    const guest = await (await browser.newContext()).newPage()
    for (const path of ['/', '/pricing', '/login']) await step(`signed out: ${path}`, () => guest.goto(`${origin}${path}`, { waitUntil: 'load' }))
    for (const [who, email, paths] of VISITORS) {
      const context = await browser.newContext()
      const page = await context.newPage()
      await page.goto(`${origin}/login`, { waitUntil: 'load' })
      await step(`${who}: signs in with a code`, () => signIn(record, page, email))
      for (const path of paths) await step(`${who}: opens ${path}`, () => page.goto(`${origin}${path}`, { waitUntil: 'load' }))
      if (who === 'owner') await step(`${who}: a tab left open for a minute`, () => page.goto(`${origin}/strips`, { waitUntil: 'load' }).then(() => sleep(60_000)))
      await context.close()
    }
  }
  finally {
    await browser.close()
  }
  return rows
}

// --- the report --------------------------------------------------------------

const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map(row => `| ${row.join(' | ')} |`), ''].join('\n')
const kb = bytes => (bytes / 1024).toFixed(1)

const visitsReport = visited => [
  '## Visits, one of each', '',
  table(['Step', 'Calls', 'Inside actions', 'Read, KB', 'Written, KB', 'Rows read', 'Failed'], visited.map(row => [row.name + (row.failure ? ` (${row.failure})` : ''), row.calls, row.inner, kb(row.readBytes), kb(row.writeBytes), row.readRows, row.failed])),
  ...visited.map(row => `- ${row.name}: ${Object.entries(row.names).map(([name, count]) => `${name} × ${count}`).join(', ')}`),
].join('\n')

const rushesReport = rushed => [
  '## Rushes', '',
  table(['Call', 'At once', 'Done', 'A second', 'p50, ms', 'p95, ms', 'Longest, ms', 'Billed calls', 'Ran again', 'Refused'], rushed.map(row => [
    row.name, row.atOnce, `${row.done} of ${row.total}`, row.perSecond, row.p50, row.p95, row.max, row.calls, row.again,
    Object.entries(row.failures).map(([why, count]) => `${count} × ${why}`).join(', '),
  ])),
].join('\n')

function callsReport({ accounts, few, many }) {
  const later = new Map(many.map(row => [row.name, row]))
  const side = (row, of) => [of(row), of(later.get(row.name))]
  return [
    `## Calls, each on its own: few accounts, then ${accounts}`, '',
    table(['Function', 'Calls', 'Inside', 'Read, KB', `with ${accounts}`, 'Rows', `with ${accounts}`, 'Written, KB', 'ms', `with ${accounts}`], few.map(row => [
      row.name + (row.failure ? ` (${row.failure})` : ''), row.calls, row.inner,
      ...side(row, each => kb(each.readBytes)), ...side(row, each => each.readRows), kb(row.writeBytes), ...side(row, each => each.ms),
    ])),
  ].join('\n')
}

// --- the run -----------------------------------------------------------------

const deployment = localConvex(app)
let server
let record

/** Open the built app's pages. */
async function measureVisits(address) {
  server = await serveApp(address)
  await record.settle()
  const visited = await visits(record)
  return { report: { visited }, markdown: visitsReport(visited) }
}

/** Where a run's time goes. */
const startedAt = Date.now()
const since = what => console.log(`[${Math.round((Date.now() - startedAt) / 1000)} s] ${what}`)

/** The administrator and the people a run acts as. */
async function someone(service) {
  const [admin] = await call(service, 'mutation', 'load:people', { from: 0, count: 1, role: 'admin' })
  const people = await addPeople(service, { from: 1, count: 64 })
  await record.settle()
  since('64 people made')
  return { admin, people }
}

/** Call the package's functions on their own, on a new app and on one that has grown. */
async function measureCalls(address) {
  const service = clientOf(address)
  const accounts = Number(options.accounts)
  const { admin, people } = await someone(service)
  const few = await costOfCalls(record, singleCalls(address, people[0], admin))
  since('each call made on its own')
  await addPeople(service, { from: 100, count: accounts, each: ({ userId, workspaceId }) => call(service, 'mutation', 'load:notify', { userId, workspaceId }) })
  await record.settle()
  since(`${accounts} more people made`)
  const report = { accounts, few, many: await costOfCalls(record, singleCalls(address, people[1], admin)) }
  return { report, markdown: callsReport(report) }
}

/** Call them many at once. */
async function measureRushes(address) {
  const { people } = await someone(clientOf(address))
  const rushed = await rushes(record, address, people)
  since('the rushes ended')
  return { report: { rushed }, markdown: rushesReport(rushed) }
}

const parts = { visits: measureVisits, calls: measureCalls, rushes: measureRushes }
try {
  if (!parts[part]) throw new Error(`name a part to measure: ${Object.keys(parts).join(' or ')}`)
  prepareApp()
  deployment.create({ BACKEND_ENVIRONMENT: 'development' })
  await deployment.start()
  const address = deployment.address()
  record = watchFunctions(address)
  await call(clientOf(address), 'action', 'sample:load')
  since('the deployment is up')
  const { report, markdown } = await parts[part](address)
  writeFileSync(`${out}.json`, `${JSON.stringify(report, null, 2)}\n`)
  writeFileSync(`${out}.md`, `${markdown}\n`)
  console.log(`\n${markdown}`)
}
catch (error) {
  console.error(`\nmeasure-load: ${error instanceof Error ? error.stack : error}`)
  process.exitCode = 1
}
finally {
  record?.stop()
  server?.kill()
  await deployment.stop()
}
// The record's last request waits for a deployment that is gone.
process.exit()
