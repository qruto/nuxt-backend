/**
 * `doctor`'s checks of the functions directory, on local files only:
 *
 * - `backend-file`: `backend.ts` calls `defineBackend` and exports the
 *   packaged functions.
 * - `managed-files`: the three managed files (src/managed-files.ts).
 * - `stream-imports`: an `http.ts` of the app's own loads each file that
 *   defines an `ai.stream`.
 * - `api-lock`: the installed package deploys what `api.lock.json` lists.
 * - `api-overrides`: what `backend.ts` exports under a packaged function's
 *   name, and the names two whole re-exports share.
 * - `api-exports`: the whole re-exports that rule could not read, and
 *   `overrides` entries that replace nothing.
 *
 * And one that reads the deployment, `billing-sweep-handle`: a sweep the
 * backend component still wakes after the app dropped its domain.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { type ApiLock, deployedFunctions, lockDifference, lockLocation, lockOf, type PackagedFunction, packagedFunctions, readLock, sameLock } from './api-lock'
import { BACKEND_MODULE, type BackendFile, backendFileName, PACKAGED_API, readBackendFile, setsOption } from './backend-file'
import { loadedFiles, streamFiles } from './backend-sources'
import { runConvex } from './convex-cli'
import { ACCESS_INVITATION_FUNCTION, CLOSE_REPORTS_FUNCTION, ERASE_ACCOUNT_FUNCTION, HAND_OVER_CUSTOMER_FUNCTION, NOTIFICATION_DELIVERY_FUNCTION, RESYNC_ENTITLEMENTS_FUNCTION, RUN_GIFT_SWEEP_FUNCTION, RUN_HOOKS_FUNCTION, RUN_REFERRAL_SWEEP_FUNCTION, SEND_SEQUENCE_EMAIL_FUNCTION, START_FREE_PLAN_FUNCTION, SWEEP_SEQUENCE_FUNCTION } from './convex/core/function-names'
import { deploymentFlags } from './env-push'
import { finding, type PreflightFinding } from './diagnostics/findings'
import type { MeterIngested } from './cli/billing/doctor'
import { resolveFunctionsDir } from './functions-dir'
import { managedFiles, managedFilesFinding } from './managed-files'
import { managedTemplates } from './templates'

/** What a packaged function the package calls by name does, by its name: an export of the app's under that name runs in its place. */
const CALLED_BY_NAME: ReadonlyMap<string, string> = new Map([
  [START_FREE_PLAN_FUNCTION, 'the queue that starts the free plan for each billing entity runs it'],
  [RESYNC_ENTITLEMENTS_FUNCTION, '`billing resync` runs it, and it queues itself page by page'],
  [RUN_GIFT_SWEEP_FUNCTION, 'the component\'s hourly sweep wakes it to deliver gifts'],
  [HAND_OVER_CUSTOMER_FUNCTION, 'a workspace\'s transfer queues it to put the new owner on the provider\'s customer'],
  [RUN_HOOKS_FUNCTION, 'the trail schedules it to run the app\'s `event:recorded` hook'],
  [RUN_REFERRAL_SWEEP_FUNCTION, 'the component\'s hourly sweep wakes it to pay referral rewards'],
  [ERASE_ACCOUNT_FUNCTION, 'an account erasure starts it'],
  [SEND_SEQUENCE_EMAIL_FUNCTION, 'a sequence sends its emails through it'],
  [SWEEP_SEQUENCE_FUNCTION, 'a sequence schedules it to remove its finished runs'],
  [ACCESS_INVITATION_FUNCTION, 'an admission schedules it to email the invitations'],
  [CLOSE_REPORTS_FUNCTION, 'a decision over many reports schedules it to close them and tell who sent them'],
  [NOTIFICATION_DELIVERY_FUNCTION, 'the component schedules it for every email and push notification'],
].map(([path, does]) => [path!.slice(path!.indexOf(':') + 1), does!]))

/** `names` as a sentence lists them, each in backticks. */
function listed(names: readonly string[]): string {
  return names.map(name => `\`${name}\``).join(', ')
}

/**
 * `backend-file`: the file is there, calls `defineBackend`, and exports
 * the packaged functions. Nothing before there is a functions directory.
 */
function backendFileFinding(rootDir: string, file: Awaited<ReturnType<typeof readBackendFile>>): PreflightFinding[] {
  const functionsDir = resolveFunctionsDir(rootDir)
  if (!existsSync(join(rootDir, functionsDir))) return []
  const name = backendFileName(rootDir)
  if (!file) return [finding('backend-file', 'fail', `${name} is missing: it calls defineBackend and exports every packaged function, so without it the deployment has none of them.`, 'Run: npx nuxt-backend init')]
  if ('unreadable' in file) return [finding('backend-file', 'warn', `Could not read ${name}: ${file.unreadable}.`, 'Fix the syntax error, then run doctor again.')]
  if (!file.defines) return [finding('backend-file', 'fail', `${name} does not call defineBackend: every packaged function refuses with \`unavailable\`, reason \`unconfigured\`.`, 'Export `const backend = defineBackend(config)` from it, as `npx nuxt-backend init` writes it in a new app.')]
  if (!file.star && file.listed.length === 0) return [finding('backend-file', 'fail', `${name} exports no packaged function, so the pages and the CLI find none on the deployment.`, `Add \`export * from '${PACKAGED_API}'\` to it.`)]
  return [finding('backend-file', 'pass', `${name} calls defineBackend and exports ${file.star ? 'every packaged function' : `${file.listed.length} packaged functions by name`}.`)]
}

/** The lock the installed package would write for this app's `backend.ts`. */
function wantedLock(file: BackendFile | null, overrides: readonly string[]): ApiLock {
  return lockOf(packagedFunctions(), { exports: file, overrides })
}

/**
 * `api-lock`: the public functions the installed package deploys through
 * `backend.ts` are the ones the committed lock lists. It fails otherwise,
 * so a version that changes the app's public API cannot pass unreviewed;
 * `upgrade` rewrites the lock, `--fix` writes it only when it is missing.
 */
function apiLockFinding(rootDir: string, file: BackendFile | null): PreflightFinding[] {
  if (!file) return []
  const { name } = lockLocation(rootDir)
  const held = readLock(rootDir)
  if (!held) return [finding('api-lock', 'fail', `${name} is missing: it lists the public functions the star of ${file.name} deploys, so a version that adds one shows as a diff.`, 'Run: npx nuxt-backend doctor --fix (it writes the lock only when it is missing), and commit it.')]
  if ('unreadable' in held) return [finding('api-lock', 'fail', `Could not read ${name}: ${held.unreadable}.`, 'Run: npx nuxt-backend upgrade (it rewrites the lock), and commit it.')]
  const wanted = wantedLock(file, held.overrides)
  const difference = lockDifference(held, wanted)
  if (sameLock(difference)) return [finding('api-lock', 'pass', `${name} lists the ${Object.keys(wanted.functions).length} public functions this version deploys.`)]
  const parts = [
    ...difference.added.length > 0 ? [`it adds ${listed(difference.added)}`] : [],
    ...difference.removed.length > 0 ? [`it no longer has ${listed(difference.removed)}`] : [],
    ...difference.changed.length > 0 ? [`the arguments or the return of ${listed(difference.changed)} changed`] : [],
  ]
  return [finding('api-lock', 'fail', `The installed nuxt-backend deploys other public functions than ${name} lists: ${parts.join('; ')}.`, 'Review them, then run: npx nuxt-backend upgrade (it rewrites the lock), and commit it. `doctor --fix` writes the lock only when it is missing.')]
}

/** What `backend.ts` exports under packaged names, and the names its whole re-exports share. */
interface Overrides {
  /** Its own exports named as a function the package calls by name. */
  called: string[]
  /** Its own exports named as another internal packaged function. */
  internal: string[]
  /** Its own exports named as a public packaged function the lock's `overrides` lists. */
  accepted: string[]
  /** Its own exports named as a public packaged function the lock does not list. */
  unlisted: string[]
  /** Names a whole re-export of the app's shares with the packaged functions or with another whole re-export: `<name> (<sources>)`. */
  clashes: string[]
  /** Whole re-exports that could not be read. */
  unread: string[]
  /** Names the lock's `overrides` lists that `backend.ts` does not export. */
  stale: string[]
}

/** The overrides of one `backend.ts`, against the package's functions and the lock's `overrides`. */
function overridesOf(file: BackendFile, functions: readonly PackagedFunction[], accepted: readonly string[]): Overrides {
  const deployed = deployedFunctions(functions, file)
  const own = new Set(file.exports)
  // A name the file lists from the package is exported by name too: it wins over every star.
  const explicit = new Set(file.listed.map(entry => entry.name))
  const overridden = [...own].filter(name => deployed.has(name))
  const internal = overridden.filter(name => deployed.get(name)!.visibility === 'internal')
  const from = new Map<string, string[]>()
  for (const name of deployed.keys()) from.set(name, [PACKAGED_API])
  for (const star of file.stars) {
    for (const name of new Set(star.names ?? [])) from.set(name, [...from.get(name) ?? [], star.source])
  }
  return {
    called: internal.filter(name => CALLED_BY_NAME.has(name)),
    internal: internal.filter(name => !CALLED_BY_NAME.has(name)),
    accepted: overridden.filter(name => !internal.includes(name) && accepted.includes(name)),
    unlisted: overridden.filter(name => !internal.includes(name) && !accepted.includes(name)),
    // A name the file exports itself wins over every star, so it is no clash.
    clashes: [...from].filter(([name, sources]) => sources.length > 1 && !own.has(name) && !explicit.has(name)).map(([name, sources]) => `${name} (${sources.join(', ')})`),
    unread: file.stars.filter(star => star.names === null).map(star => star.source),
    stale: accepted.filter(name => !overridden.includes(name)),
  }
}

/**
 * `api-overrides`: the rule for an export of `backend.ts` that carries a
 * packaged function's name, which wins over the star without a word.
 *
 * - An internal one fails: the package calls its own internal functions,
 *   by reference or by name, and would now run the app's.
 * - A public one warns, and fails under `--prod`, until the lock's
 *   `overrides` lists it: replacing a packaged function is a decision,
 *   and the lock is where the app records it. This is the finding's only
 *   warning, so production posture escalates nothing else.
 * - A name two whole re-exports share fails: Convex deploys neither, and
 *   only the type checker says so (TS2308).
 */
function apiOverridesFinding(file: BackendFile, found: Overrides, lockName: string): PreflightFinding[] {
  const failures = [
    ...found.called.map(name => `${file.name} exports its own \`${name}\`, a function the package calls by name (\`${BACKEND_MODULE}:${name}\`: ${CALLED_BY_NAME.get(name)}), so yours runs in its place`),
    ...found.internal.length > 0 ? [`${file.name} exports its own ${listed(found.internal)}, internal functions the package and its CLI call, so yours run in their place`] : [],
    ...found.clashes.length > 0 ? [`two whole re-exports of ${file.name} share ${found.clashes.join(', ')}, and Convex deploys a shared name from neither`] : [],
  ]
  if (failures.length > 0) return [finding('api-overrides', 'fail', `${failures.join('; ')}.`, 'Rename your function, or export it by name instead of through `export *`. To change what a packaged function does, use its domain\'s options or a hook.')]
  if (found.unlisted.length > 0) {
    return [finding('api-overrides', 'warn', `${file.name} replaces the packaged ${listed(found.unlisted)} with its own, and ${lockName} does not say so.`, `To keep the replacement, add ${found.unlisted.map(name => `"${name}"`).join(', ')} to \`overrides\` in ${lockName}: the pages and the CLI then call yours, with the arguments the package's takes.`)]
  }
  return [finding('api-overrides', 'pass', found.accepted.length > 0
    ? `${file.name} replaces ${listed(found.accepted)}, as ${lockName} lists under \`overrides\`.`
    : `${file.name} replaces no packaged function.`)]
}

/**
 * `api-exports`: what the override rule could not check, and an
 * `overrides` entry that no longer names a replacement. Warnings only,
 * never escalated: a star of a module doctor cannot read (another
 * package's, say) is no replacement of a packaged function.
 */
function apiExportsFinding(file: BackendFile, found: Overrides, lockName: string): PreflightFinding[] {
  const warnings = [
    ...found.unread.map(source => `the names of \`export * from '${source}'\` in ${file.name} could not be read, so they are not checked against the packaged functions`),
    ...found.stale.length > 0 ? [`${lockName} lists ${listed(found.stale)} under \`overrides\`, which ${file.name} no longer replaces`] : [],
  ]
  if (warnings.length === 0) return [finding('api-exports', 'pass', `Every export of ${file.name} was checked against the packaged functions.`)]
  return [finding('api-exports', 'warn', `${warnings.join('; ')}.`, [
    ...found.unread.length > 0 ? ['Re-export a module whose source doctor can read (a relative file), or export its functions by name, so a clash with a packaged name shows.'] : [],
    ...found.stale.length > 0 ? [`Delete ${found.stale.map(name => `"${name}"`).join(', ')} from \`overrides\`.`] : [],
  ].join(' '))]
}

/** `api-overrides` and `api-exports`, from one read of what `backend.ts` exports. */
export function overrideFindings(file: BackendFile, lockName: string, accepted: readonly string[]): PreflightFinding[] {
  const found = overridesOf(file, packagedFunctions(), accepted)
  return [...apiOverridesFinding(file, found, lockName), ...apiExportsFinding(file, found, lockName)]
}

/**
 * `stream-imports`: whether an `http.ts` the app owns, or edited, loads
 * each file that defines an `ai.stream`. The managed one imports them all.
 */
async function streamImportsFinding(rootDir: string): Promise<PreflightFinding[]> {
  const http = managedFiles(rootDir, managedTemplates(rootDir)).find(({ file }) => file === 'http.ts')!
  const streams = streamFiles(rootDir)
  if (streams.length === 0 || (http.state !== 'own' && http.state !== 'edited')) return []
  const loaded = await loadedFiles(http.path)
  const missing = streams.filter(({ path }) => !loaded.has(path)).map(({ specifier }) => `import '${specifier}'`)
  if (missing.length === 0) return [finding('stream-imports', 'pass', `${http.name} loads each file that defines an ai.stream.`)]
  return [finding('stream-imports', 'warn', `${http.name} ${missing.length === streams.length ? 'loads no' : 'does not load every'} file that defines an ai.stream, so /ai/stream answers "Unknown stream handler" for the streams it misses.`, `Add to ${http.name}: ${missing.join('; ')}`)]
}

/** Every check of the functions directory that reads local files only. */
export async function backendLayoutFindings(rootDir: string): Promise<PreflightFinding[]> {
  const read = await readBackendFile(rootDir)
  const file = read && !('unreadable' in read) ? read : null
  const held = readLock(rootDir)
  return [
    ...backendFileFinding(rootDir, read),
    ...managedFilesFinding(rootDir, managedTemplates(rootDir)),
    ...await streamImportsFinding(rootDir),
    ...apiLockFinding(rootDir, file),
    ...file ? overrideFindings(file, lockLocation(rootDir).name, held && !('unreadable' in held) ? held.overrides : []) : [],
  ]
}

/** What the doctor reads of billing on the deployment: the sweep handles, and the meter mirror's lag and totals. */
export async function billingDeploymentFindings(rootDir: string, { prod, readIngested }: { prod: boolean, readIngested?: ReadIngested }): Promise<PreflightFinding[]> {
  const [handles, mirror] = await Promise.all([sweepHandleFindings(rootDir, { prod }), meterMirrorFindings(rootDir, { prod, ...(readIngested ? { readIngested } : {}) })])
  return [...handles, ...mirror]
}

/** How long a spend may wait for the provider's meter before the doctor says the mirror lags: its runner retries every ten minutes. */
const MIRROR_LAG_MS = 60 * 60 * 1000

/** The provider's meter totals from each meter's `since` to `until`, UTC midnights, by the ledger's name for it (`readMeterUsage`); `null` when the provider cannot be read. */
export type ReadIngested = (since: Record<string, number>, until: number) => Promise<Record<string, MeterIngested> | null>

const DAY_MS = 24 * 60 * 60 * 1000

/** What the ledger mirrored to each meter, by UTC day (its number since 1970): the units of the spends sent of that day, and how many there are. */
type Mirrored = Record<string, Record<string, { units: number, count: number }>>

/** How many pages of sent spends the doctor totals before it gives up on the totals: 400,000 spends. */
const MIRRORED_PAGES = 100

/**
 * One page of the spends the mirror sent, totalled per meter and day, any
 * before the day `oldest` under that one. An inline query: the doctor reads
 * the component's usage records as they are, a page at a time.
 */
const mirroredPage = (cursor: string | null, oldest: number) => `const read = await ctx.db.query("billingUsage").withIndex("mirror_at", q => q.eq("mirror", "sent")).paginate({ numItems: 4000, cursor: ${JSON.stringify(cursor)} })
const meters = {}
for (const row of read.page) {
  const days = meters[row.meterId] ??= {}
  const day = days[Math.max(${oldest}, Math.floor(row.at / ${DAY_MS}))] ??= { units: 0, count: 0 }
  day.units += row.overage ?? row.amount
  day.count += 1
}
return { meters, isDone: read.isDone, cursor: read.continueCursor }`

/** The overage of every spend the mirror sent, totalled per meter and day (a row from before it sent overage alone counts whole); `null` when the deployment cannot be read, or holds too many to total. */
async function mirroredTotals(rootDir: string, prod: boolean, oldest: number): Promise<Mirrored | null> {
  const totals: Mirrored = {}
  let cursor: string | null = null
  for (let page = 0; page < MIRRORED_PAGES; page++) {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', '--inline-query', mirroredPage(cursor, oldest)])
    const read = JSON.parse(stdout) as { meters?: Mirrored, isDone?: boolean, cursor?: string }
    if (!read?.meters || typeof read.isDone !== 'boolean') return null
    for (const [meterId, days] of Object.entries(read.meters)) {
      for (const [day, { units, count }] of Object.entries(days)) {
        const total = (totals[meterId] ??= {})[day] ??= { units: 0, count: 0 }
        total.units += units
        total.count += count
      }
    }
    if (read.isDone) return totals
    cursor = read.cursor ?? null
  }
  return null
}

/**
 * Where the provider's meter took more or less than the ledger sent it:
 * each such meter, with both figures. Compared over whole UTC days, all the
 * provider counts in: from the midnight after the first spend the ledger
 * sent there (that day may hold usage from before it), a year back at most,
 * to today's, as the mirror still sends today's spends. A meter that counts
 * events compares the number of spends, one that sums a property their
 * units. Nothing when either side cannot be read, or no such day has passed.
 */
async function meterTotalProblems(rootDir: string, prod: boolean, now: number, readIngested: ReadIngested): Promise<string[]> {
  const today = Math.floor(now / DAY_MS)
  let mirrored: Mirrored | null
  try {
    mirrored = await mirroredTotals(rootDir, prod, today - 366)
  }
  catch {
    return []
  }
  const meters = Object.entries(mirrored ?? {})
    .map(([meterId, days]) => ({ meterId, days, from: Math.min(...Object.keys(days).map(Number)) + 1 }))
    .filter(({ from }) => from < today)
  if (meters.length === 0) return []
  const ingested = await readIngested(Object.fromEntries(meters.map(({ meterId, from }) => [meterId, from * DAY_MS])), today * DAY_MS)
  if (!ingested) return []
  return meters.flatMap(({ meterId, days, from }) => {
    const taken = ingested[meterId]
    if (!taken) return [`the provider no longer has the meter ${meterId} the ledger sent spends to`]
    const sent = Object.entries(days)
      .filter(([day]) => Number(day) >= from && Number(day) < today)
      .reduce((sum, [, { units, count }]) => sum + (taken.counts ? count : units), 0)
    // Units may be fractions: a sum the provider rounds differently is no drift.
    return Math.abs(taken.total - sent) > 1e-6 * Math.max(1, Math.abs(sent))
      ? [`meter ${meterId} ingested ${taken.total} ${taken.counts ? 'events' : 'units'}, the ledger sent ${sent}`]
      : []
  })
}

/**
 * `billing-meter-mirror`: the spends the credit ledger recorded whose
 * overage the provider's meter has not taken after an hour (`usage.ingest`,
 * retried every ten minutes), and with `readIngested` (Polar, with its token
 * here) whether the meter's ingested usage totals the ledger's overage: the
 * units its credits could not cover, all the mirror sends. The
 * ledger grants and keeps the balance either way, so no balance is
 * compared: the provider's meter, its usage reports and its usage-based
 * prices follow the ledger's consumption. Nothing when the deployment
 * cannot be read.
 */
export async function meterMirrorFindings(rootDir: string, { prod, now = Date.now(), readIngested }: { prod: boolean, now?: number, readIngested?: ReadIngested }): Promise<PreflightFinding[]> {
  let drift: { pending: number, oldestAt: number | null, mirrored?: boolean }
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', 'records:mirrorDrift', JSON.stringify({ before: now - MIRROR_LAG_MS })])
    drift = JSON.parse(stdout) as typeof drift
    if (typeof drift?.pending !== 'number') return []
  }
  catch {
    return []
  }
  if (drift.mirrored === false) return [finding('billing-meter-mirror', 'pass', 'Not applicable: no spend here goes to a provider meter (Stripe, Dodo and Creem keep none, and nothing was spent on one yet), so the credit ledger is the only usage record.')]
  const flag = prod ? ' --prod' : ''
  if (drift.pending > 0) {
    const since = drift.oldestAt === null ? '' : ` (the oldest from ${new Date(drift.oldestAt).toISOString()})`
    return [finding(
      'billing-meter-mirror',
      'warn',
      `${drift.pending >= 1000 ? '1,000 or more' : drift.pending} ${drift.pending === 1 ? 'spend' : 'spends'} the credit ledger recorded over an hour ago ${drift.pending === 1 ? 'has' : 'have'} not reached the provider's meter${since}. Balances stay right (the ledger keeps them); the provider's usage reports and any usage-based price lag behind.`,
      `Read the \`billing.meter_mirror_failed\` lines in the deployment's logs (npx convex logs${flag}) for the provider's answer: a revoked token or a deleted meter stops the mirror until it is fixed, then it catches up on its own. With no BILLING_ACCESS_TOKEN at all it waits, and the first billing delivery or overage after you set one sends it.`,
    )]
  }
  const totals = readIngested ? await meterTotalProblems(rootDir, prod, now, readIngested) : []
  if (totals.length === 0) return [finding('billing-meter-mirror', 'pass', 'The provider\'s meter has every spend the credit ledger recorded over an hour ago.')]
  return [finding(
    'billing-meter-mirror',
    'warn',
    `The provider's meters total other usage than the credit ledger sent them, over the whole days since its first spend there (UTC, a year at most): ${totals.join('; ')}. Balances stay right (the ledger grants and keeps them); the provider's usage reports and any usage-based price count the provider's figure.`,
    'Look for events your own code ingests under the meter\'s event name, outside the ledger: the meter counts them too. An erased account\'s spends stay at the provider and leave the ledger, so a small surplus there is expected.',
  )]
}

/** The sweeps the backend component wakes the app by, each with the key of `defineBackend` that builds the function it wakes. */
const SWEEPS = [
  { table: 'billingGiftSweep', wakes: RUN_GIFT_SWEEP_FUNCTION, needs: 'billing', what: 'gift' },
  { table: 'referralSweep', wakes: RUN_REFERRAL_SWEEP_FUNCTION, needs: 'referrals', what: 'referral' },
] as const

/** Which of the component's sweep tables hold a handle, read with one query; `null` when the deployment cannot be read. */
async function heldSweeps(rootDir: string, prod: boolean): Promise<string[] | null> {
  const query = `const held = []\n${SWEEPS.map(sweep => `if (await ctx.db.query("${sweep.table}").first()) held.push("${sweep.table}")`).join('\n')}\nreturn held`
  try {
    const { stdout } = await runConvex(rootDir, ['run', ...deploymentFlags({ prod }), '--component', 'backend', '--inline-query', query])
    const held = JSON.parse(stdout) as unknown
    return Array.isArray(held) ? held.filter((table): table is string => typeof table === 'string') : null
  }
  catch {
    return null
  }
}

/** One of the component's sweeps, by what it delivers. */
export type SweepName = typeof SWEEPS[number]['what']

/**
 * The sweeps whose handle the component holds, each with the app's function
 * it wakes: what `upgrade` registers again, since the handle kept may name
 * a function an earlier release deployed. One whose domain `backend.ts`
 * leaves out is `billing-sweep-handle`'s to report, and not among them.
 */
export async function liveSweeps(rootDir: string, prod: boolean): Promise<Array<{ name: SweepName, fn: string }>> {
  const held = await heldSweeps(rootDir, prod) ?? []
  if (held.length === 0) return []
  const read = await readBackendFile(rootDir)
  const file = read && !('unreadable' in read) ? read : null
  return SWEEPS.filter(sweep => held.includes(sweep.table) && setsOption(file, sweep.needs) !== false)
    .map(sweep => ({ name: sweep.what, fn: `${BACKEND_MODULE}:${sweep.wakes.slice(sweep.wakes.indexOf(':') + 1)}` }))
}

/**
 * `billing-sweep-handle`: the backend component keeps the handle of the
 * gift sweep and of the referral sweep once the app registers one, and
 * wakes it every hour there is work. An app that then drops its `billing`
 * or `referrals` key still deploys the function, which now refuses: the
 * sweep fails every hour until the key is back or the handle is gone.
 * Nothing cleans a handle up, since the rows it would deliver are the
 * app's to decide about. Nothing when `backend.ts` cannot say which keys
 * are set, or the deployment cannot be read.
 */
export async function sweepHandleFindings(rootDir: string, { prod }: { prod: boolean }): Promise<PreflightFinding[]> {
  const read = await readBackendFile(rootDir)
  const file = read && !('unreadable' in read) ? read : null
  // Keys backend.ts does not spell out may be set: nothing is said then.
  if (!file?.options) return []
  const dropped = SWEEPS.filter(sweep => setsOption(file, sweep.needs) === false)
  if (dropped.length === 0) return [finding('billing-sweep-handle', 'pass', 'Every sweep the backend component wakes belongs to a domain backend.ts configures.')]
  const held = await heldSweeps(rootDir, prod)
  if (!held) return []
  const left = dropped.filter(sweep => held.includes(sweep.table))
  if (left.length === 0) return [finding('billing-sweep-handle', 'pass', 'The backend component holds no sweep handle of a domain backend.ts leaves out.')]
  const flag = prod ? ' --prod' : ''
  return [finding(
    'billing-sweep-handle',
    'warn',
    `${left.map(sweep => `The backend component still holds the ${sweep.what} sweep's handle (table \`${sweep.table}\`), and ${file.name} has no \`${sweep.needs}\` key: every hour it has work, the sweep wakes \`${BACKEND_MODULE}:${sweep.wakes.slice(sweep.wakes.indexOf(':') + 1)}\`, which refuses with \`unavailable\`.`).join(' ')}`,
    `Put the ${left.map(sweep => `\`${sweep.needs}\``).join(' and ')} key back in defineBackend, or, to drop the domain for good, delete the one row of ${left.map(sweep => `\`${sweep.table}\``).join(' and ')} in the backend component's data (the Convex dashboard: npx convex dashboard${flag}). Nothing removes it for you.`,
  )]
}
