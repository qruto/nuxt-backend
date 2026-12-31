import { ConvexCliError, runConvex } from '../../convex-cli'
import { deploymentFlags } from '../../env-push'
import { BACKEND_MODULE, keepTheStar } from '../../backend-file'
import { CommandFailure, type Failure, failureOf } from '../failure'

// `billing resync`: every billing entity's entitlements read again from the
// provider into the deployment's cache, through
// `backend:resyncEntitlements`. It starts the sweep and returns: the
// deployment pages its entities and reads them in turn, paced under the
// provider's rate limit, so a large app finishes after the command does;
// each entity it gives up on is logged (`billing.resync_failed`), and the
// last run logs the tally (`billing.resync_done`). It queues nothing when
// the provider knows none of the customers the records link: the
// deployment's key is another account's. With `--entity` it
// reads the entities it names instead, one at a time, and waits for each:
// the way for an app whose own `resolveEntity` bills entities of its own,
// which the deployment cannot page, and for the ones a sweep gave up on.

/** One entity `--entity` named: read again, left alone while an erasure deletes it or because the provider does not know its customer, or given up on after the provider kept refusing it. */
export interface ResyncedEntity { id: string, outcome: 'synced' | 'gone' | 'unknown' | 'failed' | 'planned' }

/** What an answer of the deployment's says of one entity: read again unless it names another end. */
const outcomeOf = (answer: unknown): ResyncedEntity['outcome'] => (['gone', 'unknown', 'failed'] as const).find(outcome => outcome === answer) ?? 'synced'

/** What `billing resync` did, or would do. */
export interface BillingResyncReport {
  /**
   * `queued`: the first page of entities is queued, and with `more` the
   * pages after it follow on the deployment's scheduler; `synced`: the
   * entities `--entity` named were read again (`entities`); `planned`:
   * nothing ran.
   */
  status: 'queued' | 'synced' | 'planned'
  /** Billing entities queued from the first page. */
  queued: number
  /** More pages follow the first, on the deployment's scheduler. */
  more: boolean
  /** The entities `--entity` named, in order, and what became of each; empty for a sweep. */
  entities: ResyncedEntity[]
}

/** How long the sweep's start takes: one page read and handed on. */
const RESYNC_TIMEOUT_MS = 120_000

/**
 * How long one entity's read may take: its tries wait as long as the
 * provider's rate limit asks, within the deployment's five minutes for one
 * entity, which gives up rather than wait past them.
 */
const ENTITY_TIMEOUT_MS = 360_000

/** The most entities `--entity` names in one run: each is a `convex run` of its own. */
const RESYNC_ENTITY_MAX = 100

/** What a deployment without the function is missing. */
function missingNote(rootDir: string): string {
  return `the deployment has no ${BACKEND_MODULE}:resyncEntitlements: ${keepTheStar(rootDir)}, then run billing resync again.`
}

/** What a sweep of an app with entities of its own says to do instead. */
const CUSTOM_NOTE = 'this app bills entities of its own (billTo: \'user\' with its own resolveEntity), which the deployment cannot list, so nothing was queued. Name them with --entity <id>[,<id>…], at most 100 at a time.'

/** `convex run` named a function the deployment does not have. */
function missingFunction(error: unknown): boolean {
  return error instanceof ConvexCliError ? error.missingFunction : /could not find function/i.test(String(error))
}

/** Why the ids `--entity` names may not run, or null. */
export function resyncEntityRefusal(ids: readonly string[]): string | null {
  if (ids.length === 0) return 'name at least one billing entity id: --entity <id>[,<id>…].'
  if (ids.length > RESYNC_ENTITY_MAX) return `at most ${RESYNC_ENTITY_MAX} entities at a time.`
  return null
}

/** The sweep's answer (`{ queued, more }`) as the report's fields. */
function sweepFields(answer: unknown): Pick<BillingResyncReport, 'status' | 'queued' | 'more'> {
  const page = (typeof answer === 'object' && answer !== null ? answer : {}) as { queued?: unknown, more?: unknown }
  return { status: 'queued', queued: typeof page.queued === 'number' ? page.queued : 0, more: page.more === true }
}

/** Why a run stopped: the export missing, or the deployment refusing or not answering. */
function stopped(rootDir: string, error: unknown, prod: boolean): Failure {
  if (missingFunction(error)) return { code: 'backend-outdated', message: missingNote(rootDir) }
  const why = error instanceof Error ? error.message : String(error)
  return failureOf(error, `the ${prod ? 'production' : 'dev'} deployment did not run the resync (${why}). A deployment without BILLING_ACCESS_TOKEN has no provider to read: run npx nuxt-backend env push${prod ? ' --prod --yes' : ''} first.`)
}

/** One call of the deployment's `resyncEntitlements`, its answer parsed. */
type ResyncCall = (args: Record<string, string>) => Promise<unknown>

/** A sweep the deployment would not start: the provider knows none of the customers its records link. */
const anotherAccount = (prod: boolean): Failure => ({
  code: 'another-account',
  message: `the billing provider knows none of the customers the ${prod ? 'production' : 'dev'} deployment's billing records link: BILLING_ACCESS_TOKEN names another account than the one the records came from. Nothing was read, and nothing changed. ${prod
    ? 'Put the key of the account the records came from back on production, then run this again.'
    : 'Put that account\'s key back on the deployment, then run this again. Or start over on the new account with npx nuxt-backend billing reset, which clears the dev deployment\'s billing data.'}`,
  fix: prod ? 'npx convex env set --prod BILLING_ACCESS_TOKEN' : 'npx convex env set BILLING_ACCESS_TOKEN',
  kind: 'refused',
})

/** Queue every billing entity's resync, and say what the first page queued. */
async function sweep(call: ResyncCall, prod: boolean): Promise<BillingResyncReport> {
  const answer = await call({})
  if (answer === 'another_account') throw new CommandFailure(anotherAccount(prod))
  if (answer === 'custom_entities') throw new CommandFailure({ code: 'custom-entities', message: CUSTOM_NOTE, fix: `npx nuxt-backend billing resync${prod ? ' --prod --yes' : ''} --entity <id>`, kind: 'refused' })
  return { ...sweepFields(answer), entities: [] }
}

/** The entities the provider kept refusing, as a failure to run again. */
function unread(read: readonly ResyncedEntity[], prod: boolean): Failure[] {
  const failed = read.filter(entity => entity.outcome === 'failed').map(entity => entity.id)
  if (failed.length === 0) return []
  return [{ code: 'entity-unread', message: `the provider kept refusing ${failed.join(', ')}, so ${failed.length === 1 ? 'its' : 'their'} entitlements were not read again (billing.resync_failed in the deployment's logs). Run it again in a minute.`, fix: `npx nuxt-backend billing resync${prod ? ' --prod --yes' : ''} --entity ${failed.join(',')}`, kind: 'unanswered' }]
}

/** The entities whose customer the provider does not know, as a failure no second run changes. */
function unknownCustomers(read: readonly ResyncedEntity[]): Failure[] {
  const unknown = read.filter(entity => entity.outcome === 'unknown').map(entity => entity.id)
  if (unknown.length === 0) return []
  return [{ code: 'customer-unknown', message: `the billing provider does not know the customer of ${unknown.join(', ')}, so ${unknown.length === 1 ? 'its' : 'their'} records were left as they were: BILLING_ACCESS_TOKEN names another account than the one they came from, or the customer was deleted there.`, fix: 'npx nuxt-backend doctor --only billing' }]
}

/** The entities a stopped run was at or never reached, as a failure to run again. */
function unreached(left: readonly string[], prod: boolean): Failure[] {
  return [{ code: 'entity-unreached', message: `the run stopped before ${left.join(', ')} ${left.length === 1 ? 'was' : 'were'} read again.`, fix: `npx nuxt-backend billing resync${prod ? ' --prod --yes' : ''} --entity ${left.join(',')}`, kind: 'unanswered' }]
}

/**
 * Queue every billing entity's entitlement resync on the deployment
 * (`backend:resyncEntitlements '{}'`), and say what the first page queued;
 * with `entities`, read each of those again instead, one at a time. The
 * entities read before a refusal stay in the report, and the errors name
 * those the provider refused and those the run never read.
 */
export async function runBillingResync(rootDir: string, { prod, entities = [], dryRun = false }: { prod: boolean, entities?: readonly string[], dryRun?: boolean }, run: typeof runConvex = runConvex): Promise<{ data: BillingResyncReport, errors: Failure[] }> {
  if (dryRun) return { data: { status: 'planned', queued: 0, more: false, entities: entities.map(id => ({ id, outcome: 'planned' })) }, errors: [] }
  const call: ResyncCall = async args =>
    JSON.parse((await run(rootDir, ['run', ...deploymentFlags({ prod }), 'backend:resyncEntitlements', JSON.stringify(args)], { timeout: args.entityId ? ENTITY_TIMEOUT_MS : RESYNC_TIMEOUT_MS })).stdout)
  const read: ResyncedEntity[] = []
  const data: BillingResyncReport = { status: 'synced', queued: 0, more: false, entities: read }
  try {
    if (entities.length === 0) return { data: await sweep(call, prod), errors: [] }
    for (const id of entities) {
      const answer = await call({ entityId: id })
      read.push({ id, outcome: outcomeOf(answer) })
    }
  }
  catch (error) {
    const failure = error instanceof CommandFailure ? error.failure : stopped(rootDir, error, prod)
    if (read.length === 0) throw new CommandFailure(failure)
    return { data, errors: [failure, ...unknownCustomers(read), ...unread(read, prod), ...unreached(entities.slice(read.length), prod)] }
  }
  return { data, errors: [...unknownCustomers(read), ...unread(read, prod)] }
}

/** `count` billing entities, as a person reads it. */
function entitiesOf(count: number): string {
  return `${count} billing ${count === 1 ? 'entity' : 'entities'}`
}

/** The report as the lines a person reads. */
export function resyncLines({ status, queued, more, entities }: BillingResyncReport, prod: boolean): string[] {
  const deployment = `the ${prod ? 'production' : 'dev'} deployment`
  if (status === 'planned') return [`[nuxt-backend] billing resync: would read the entitlements of ${entities.length ? entities.map(entity => entity.id).join(', ') : 'every billing entity'} again on ${deployment}.`]
  if (status === 'queued' && queued === 0 && !more) return [`[nuxt-backend] billing resync: ${deployment} has no billing entity yet, so there is nothing to read.`]
  if (status === 'queued') {
    return [
      `[nuxt-backend] billing resync: started on ${deployment}, ${entitiesOf(queued)} on its first page${more ? ', and more pages after it' : ''}. It reads them in turn, at most one a second, waiting as long as the provider's rate limit asks.`,
      `[nuxt-backend] billing resync: the deployment logs each entity it gives up on (billing.resync_failed) and, at the end, how many were read (billing.resync_done): npx convex logs${prod ? ' --prod' : ''} --history 100. Wait for that last line before running it again: a second sweep runs beside the first, and doubles the requests.`,
    ]
  }
  if (entities.length === 0) return []
  const synced = entities.filter(entity => entity.outcome === 'synced').length
  const gone = entities.filter(entity => entity.outcome === 'gone').map(entity => entity.id)
  return [
    `[nuxt-backend] billing resync: read the entitlements of ${entitiesOf(synced)} again on ${deployment}.`,
    ...gone.length ? [`[nuxt-backend] billing resync: left ${gone.join(', ')} alone: an erasure is deleting ${gone.length === 1 ? 'it' : 'them'}.`] : [],
  ]
}
