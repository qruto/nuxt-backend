/**
 * `nuxt-backend billing sync` — push the code-declared catalog
 * (`backend/billing.catalog.ts`) to the billing provider and write the id map
 * to `backend/billing.generated.ts`.
 *
 * Find-or-create: every managed object is tagged
 * `metadata: { managedBy: 'nuxt-backend', key }` — a plan's products also
 * with their `interval`, one product per price in `prices: { month, year }`
 * — and looked up by that tag on the next run, so re-running is idempotent.
 * Nothing remote is ever deleted, and no price a customer holds is
 * rewritten: a changed name or price is reported as drift, like a managed
 * object whose key left the catalog. Six writes go further: a plan's trial
 * follows the catalog (it only decides what a new checkout gets), a plan's
 * product that exists gets the catalog's features it lacks attached, a
 * plan's quotas follow it on its `<plan>-quotas` feature, attached to
 * products that exist already too, a `retired` plan's products are archived
 * (subscribers keep them; nobody new buys them), a pack's private gift twin
 * follows its pack's live price and sheds benefits, and the credit benefits
 * the package attached to its products before are detached (each listed, a
 * dry run's too; never a benefit of the merchant's own). A catalog with a
 * plan or pack that has no price in the organization's default currency is
 * refused before anything is created: the provider makes no such product.
 * The catalog's `discounts` (promotions) are the provider's own discounts,
 * kept in line in place: name, code, dates, redemption caps and product
 * scope always, the amount and months while nobody has redeemed one; a
 * `retired` one is ended and its code freed. Credits are no benefit: the
 * credit ledger in the deployment grants a plan's every cycle and a pack's
 * on its paid order, and each spend is mirrored one way to the provider's
 * meter, which its usage reports and usage-based prices read.
 *
 * `--adopt key=<id>` records an existing product/meter/custom field under a
 * catalog key instead of creating a managed twin — benefits of adopted
 * products are left exactly as they are.
 */
import { writeFileSync } from 'node:fs'
import { readTextIfPresent } from '../source-text'
import { join } from 'node:path'
import { billingEnvironment, type Stage } from '../convex/core/environment'
import { deployKeyType, deploymentBackendEnvironment, executeEnvPush } from '../env-push'
import { readEnvFiles } from '../deployment'
import { resolveFunctionsDir } from '../functions-dir'
import { balancesLeft, deploymentLabel, planWebhook, readSyncDeployment, type SyncDeployment, type WebhookPlan } from './billing/deployment'
import { loadCatalog } from './billing/doctor'
import { type GeneratedIds, loadGenerated, renderGenerated } from './billing/generated'
import { type LeftoverProducts, loadLeftoverProducts, settleLeftover } from './billing/leftover'
import type { ProviderIds, Environment, SyncLogEntry } from './billing/provider'
import type { BillingProviderName } from '../convex/billing/providers/types'
import { keyOwner } from './billing/target'
import { type BillingResetReport, runBillingReset } from './billing/reset'
import { type BillingResyncReport, resyncEntityRefusal, resyncLines, runBillingResync } from './billing/resync'
import { syncBillingCatalog, type BillingSyncOptions, type BillingSyncResult, type ProvisionedWebhook } from './billing/sync'
import { syncAdapterCatalog } from './billing/adapter-sync'
import { confirmProduction, deploymentOf, type Outcome, withContract } from './contract'
import { CommandFailure, type Failure, refusal } from './failure'
import { targetKeyRefusal } from './target'

// The command lives here; the reconciliation (billing/sync.ts), the
// deployment it writes (billing/deployment.ts), doctor's cross-checks
// (billing/doctor.ts) and the generated id map (billing/generated.ts) live
// under billing/. src/diagnostics/engine.ts and the tests import them through this entry.
export { collectBillingFindings, loadCatalog, readBillingOrganizationState, readMeterUsage, type BillingOrganizationState } from './billing/doctor'
export { syncBillingCatalog } from './billing/sync'

export interface BillingSyncCommandOptions {
  environment?: string
  dryRun?: boolean
  /** The webhook endpoint URL; `'off'` skips it; unset derives `<site>/billing/events` of the deployment written. */
  webhook?: string
  /** Store the endpoint's secret even over a BILLING_WEBHOOK_SECRET the deployment already holds. */
  force?: boolean
  /** `key=<id>[,key=<id>…]`. */
  adopt?: string
  /** The access token to sync with, over the env's: `deploy` holds the one it asked for. */
  accessToken?: string
  /**
   * Write the production deployment whatever the environment synced: a demo
   * or staging app (`BACKEND_ENVIRONMENT=sandbox`) bills in the sandbox from
   * its production deployment. `--prod --env sandbox` and `deploy --sandbox`
   * sync it so.
   */
  production?: boolean
}

/** What `billing sync` did, or would do. The webhook secret never appears in it. */
export interface BillingSyncReport {
  /** The billing environment written. */
  environment: Environment
  /** Each object of the catalog, and what became of it at the provider. */
  log: SyncLogEntry[]
  /**
   * The id map written, or `null` when it already held these ids, or on a
   * dry run. A deployment reads the map it was pushed with, so a written one
   * reaches it with the next push.
   */
  generated: string | null
  /** The webhook endpoint. */
  webhook: {
    /** The endpoint; null when the step was left out before one was known. */
    url: string | null
    /** What the provider side did: `updated` turned it back on or subscribed it to the events it missed; `skipped` when the step did not run or created nothing (see `note`). */
    action: 'created' | 'exists' | 'updated' | 'would-create' | 'would-update' | 'skipped'
    /**
     * `stored`: put on the deployment by this run; `kept`: the deployment's
     * own was left alone (`--force` replaces it); `not-stored`: it belongs
     * there and could not be put there; `none`: nothing to store.
     */
    secret: 'stored' | 'kept' | 'not-stored' | 'none'
    /** Why the step was skipped, or the secret kept or not stored. */
    note?: string
  }
}

export interface BillingSyncDeps {
  sync?: typeof syncBillingCatalog
  /** The sync on Stripe, Dodo and Creem (`BILLING_PROVIDER`), through the provider's `catalog`. */
  syncAdapter?: typeof syncAdapterCatalog
  /** Reads the `BACKEND_ENVIRONMENT` of the deployment the Convex CLI will write: `null` when unset or unreadable. */
  readEnvironment?: (rootDir: string) => Promise<Stage | null>
  /** Reads the deployment the sync writes, before anything is written. */
  readDeployment?: (rootDir: string, prod: boolean) => Promise<SyncDeployment>
  /** Whether the deployment still keeps credit balances under Polar's meter ids, as 0.6 did. */
  balancesLeft?: typeof balancesLeft
  /** Sets one variable on the deployment, through the `env push` engine. */
  setEnv?: (rootDir: string, name: string, value: string) => Promise<void>
  /** Asked before a sync that writes production: for one that `--prod`, which the contract confirms, does not name. */
  confirm?: () => Promise<void>
  print?: (line: string) => void
}

/** What a `billing sync` ends with: refused or stopped, it throws. */
export interface BillingSyncRun {
  data: BillingSyncReport
  errors: Failure[]
}

type Print = (line: string) => void

interface SyncInputs {
  environment: Environment
  prod: boolean
  accessToken: string
  catalog: NonNullable<Awaited<ReturnType<typeof loadCatalog>>>['catalog']
  adopt: Record<string, string>
  /** 0.6's `backend/billing.products.ts` on Stripe, Dodo or Creem: what to adopt, deleted once its ids are synced. */
  leftover: LeftoverProducts | null
  /** `.env` + `.env.local`, under the process env wherever both are read. */
  localEnv: Record<string, string>
  /** Whose key `accessToken` is: the provider the catalog is pushed to. */
  provider: BillingProviderName
}

/** `key=<id>[,key=<id>…]` → catalog key → provider id. */
function parseAdopt(raw: string | undefined): Record<string, string> {
  const adopt: Record<string, string> = {}
  for (const pair of (raw ?? '').split(',').filter(Boolean)) {
    const [key, id] = pair.split('=')
    if (key && id) adopt[key.trim()] = id.trim()
  }
  return adopt
}

/**
 * A deploy key decides which deployment the Convex CLI writes, whatever the
 * flags say. Under `--prod`, a dev or preview key would put the
 * secret on that deployment; under sandbox, a production key (a legacy key
 * with no type is one) would replace production's secret, and a project key
 * would write the deployment that key selects rather than the dev one
 * `.env.local` names. The exception is a demo or staging app: a production
 * key for a deployment whose `BACKEND_ENVIRONMENT` is `sandbox` takes a
 * sandbox sync, since the sandbox is what that deployment bills in.
 */
function deployKeyRefusal(type: string | null, prod: boolean, deployed: Stage | null): string | null {
  if (type === null) return null
  const reachesProduction = type === 'prod' || type === 'project'
  if (prod && !reachesProduction) {
    return `CONVEX_DEPLOY_KEY is a ${type} deployment key, so the webhook secret would land on that deployment instead of production. Use the production deploy key.`
  }
  if (!prod && reachesProduction && !(type === 'prod' && deployed === 'sandbox')) {
    return type === 'prod'
      ? 'CONVEX_DEPLOY_KEY is a production deploy key, and the Convex CLI follows it whatever the flags say — the sandbox webhook secret would replace production\'s. Unset it for a sandbox sync, or sync production with --prod --yes. (A demo or staging deployment whose BACKEND_ENVIRONMENT is sandbox takes a sandbox sync with its own production key.)'
      : 'CONVEX_DEPLOY_KEY is a project deploy key, so the Convex CLI would write the deployment that key selects, not the dev deployment .env.local names. Unset it for a sandbox sync, or sync production with --prod --yes.'
  }
  return null
}

/**
 * Which catalog a sync writes: `--env`, else the environment the deployment
 * bills in, read from its `BACKEND_ENVIRONMENT` (the provider's production
 * only on `production`, its sandbox for every other value), else the
 * sandbox. Production is only ever synced as asked or as the deployment says.
 */
function resolveSyncEnvironment(options: BillingSyncCommandOptions, deployed: Stage | null): Environment {
  const environment = options.environment || billingEnvironment(deployed ?? undefined)
  if (environment === 'sandbox' || environment === 'production') return environment
  throw refusal(`unknown billing environment '${environment}' — use sandbox or production.`)
}

/** Refuse over a file of the app's that does not load, with what is wrong in it. */
const refuse = (error: Error): never => {
  throw refusal(error.message)
}

/**
 * On Stripe, Dodo or Creem, 0.6's hand-kept ids and which of them to adopt:
 * the products it sold, and every subscriber on them, carry over.
 */
async function readLeftover(rootDir: string, environment: Environment, provider: BillingProviderName): Promise<Pick<SyncInputs, 'adopt' | 'leftover'>> {
  const leftover = provider !== 'polar' ? await loadLeftoverProducts(rootDir).catch(refuse) : null
  if (!leftover) return { adopt: {}, leftover }
  const synced = (await loadGenerated(rootDir))[environment]?.[provider]?.products
  return { adopt: leftoverToAdopt(leftover.products[environment], synced), leftover }
}

/**
 * The key a sync finds in the env files, where the shell has none; refused
 * without one. Production's is never read there: `.env.local` holds
 * development's (billingProviderTarget), which Stripe takes on the same
 * host, so the sync would write test ids as production's.
 */
function syncKeyOf(local: string | undefined, environment: Environment, prod: boolean): string {
  if (local && environment !== 'production') return local
  const message = environment !== 'production'
    ? 'BILLING_ACCESS_TOKEN is not set (env or .env.local): create an organization access token in the provider dashboard.'
    : `BILLING_ACCESS_TOKEN is not set in this shell${local ? ' (the one in .env.local is development\'s, and is not used for production)' : ''}: create a live access token in the provider dashboard.`
  throw new CommandFailure({ code: 'billing-access', message, fix: `npx nuxt-backend open billing${prod ? ' --prod' : ''}`, kind: 'person' })
}

/** What a sync runs against; refused when it can't run. */
async function resolveSyncInputs(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps, readDeployment: (prod: boolean) => Promise<SyncDeployment>): Promise<SyncInputs> {
  const localEnv = readEnvFiles(rootDir)
  // Where the Convex CLI looks for the key: the process env, then
  // .env.local, then .env.
  const keyType = deployKeyType({ ...localEnv, ...process.env })
  // The deployment the CLI will write says what it bills in, when no
  // --env says, and whether a production key may take a sandbox sync.
  const needsDeployment = !options.environment || (options.environment === 'sandbox' && keyType === 'prod')
  const deployed = needsDeployment ? await (deps.readEnvironment ?? (dir => deploymentBackendEnvironment(dir)))(rootDir) : null
  const environment = resolveSyncEnvironment(options, deployed)
  const prod = environment === 'production' || options.production === true
  const keyRefusal = deployKeyRefusal(keyType, prod, deployed)
  if (keyRefusal) throw refusal(keyRefusal)
  const shellToken = options.accessToken || process.env.BILLING_ACCESS_TOKEN
  const accessToken = shellToken || syncKeyOf(localEnv.BILLING_ACCESS_TOKEN, environment, prod)
  const loaded = await loadCatalog(rootDir)
  if (!loaded) {
    throw refusal('no billing.catalog.ts found.', { code: 'no-catalog', fix: 'npx nuxt-backend add billing' })
  }
  // Before the provider hears of anything: the id map the run rewrites at
  // the end must load, or it would lose the other environment's ids.
  await loadGenerated(rootDir).catch(refuse)
  const owner = await keyOwner({ env: { ...localEnv, ...process.env }, production: prod && Boolean(shellToken), deployed: async () => (await readDeployment(prod)).billingProvider })
  if ('unsettled' in owner) throw refusal(owner.unsettled)
  const { provider } = owner
  const held = await readLeftover(rootDir, environment, provider)
  // --adopt wins over the ids 0.6 kept.
  const adopt = { ...held.adopt, ...parseAdopt(options.adopt) }
  return { environment, prod, accessToken, catalog: loaded.catalog, adopt, leftover: held.leftover, localEnv, provider }
}

/**
 * The catalog pushed to the provider: through its adapter on Stripe, Dodo
 * or Creem, else through Polar's sync. Both take the ids the last sync
 * wrote: which products are this app's, and, on the three, the ids a
 * subscriber still holds, which stay in the map.
 */
async function pushCatalog(options: BillingSyncOptions, { catalog }: SyncInputs, deps: BillingSyncDeps) {
  const { rootDir, environment, provider } = options
  const previous = (await loadGenerated(rootDir))[environment]?.[provider]
  if (provider === 'polar') return syncOrStopped(() => (deps.sync ?? syncBillingCatalog)(catalog, { ...options, provider, previous }))
  return syncOrStopped(() => (deps.syncAdapter ?? syncAdapterCatalog)(catalog, { ...options, provider, previous }))
}

/** Write the run's ids into billing.generated.ts, then settle 0.6's billing.products.ts against it; resolves as writeGenerated does. */
async function writeIds(rootDir: string, { environment, provider, leftover }: SyncInputs, ids: ProviderIds, print: Print): Promise<string | null> {
  const path = await writeGenerated(rootDir, environment, provider, ids, print)
  if (leftover) settleLeftoverFile(leftover, await loadGenerated(rootDir), provider, print)
  return path
}

/**
 * The ids of 0.6's file to adopt: for the keys the last sync wrote no id
 * for alone. Once a key has one, the product found by the key wins: on
 * Stripe a price change archived the file's id, and adopting it again would
 * make a new price on every run.
 */
function leftoverToAdopt(ids: Record<string, string> | undefined, synced: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(ids ?? {}).filter(([key]) => !synced?.[key]))
}

/** Delete 0.6's billing.products.ts once billing.generated.ts holds each of its ids, and say so; else say what it still holds. */
function settleLeftoverFile(leftover: LeftoverProducts, generated: GeneratedIds, provider: BillingProviderName, print: Print): void {
  const settled = settleLeftover(leftover, generated, provider)
  if (!settled.deleted && settled.stuck.length > 0) {
    print(`[nuxt-backend] Kept ${leftover.path}: ${settled.stuck.join(', ')} ${settled.stuck.length === 1 ? 'names' : 'name'} nothing billing.catalog.ts sells, so no sync takes ${settled.stuck.length === 1 ? 'it' : 'them'} over. Once no subscriber is on ${settled.stuck.length === 1 ? 'it' : 'them'}, remove ${settled.stuck.length === 1 ? 'that key' : 'those keys'} from the file, or delete the file.`)
  }
  if (!settled.deleted && settled.pending.length === 0) return
  print(settled.deleted
    ? `[nuxt-backend] Deleted ${leftover.path}: each of its ids is in billing.generated.ts now. Import \`products\` from './billing.generated' in backend.ts.`
    : `[nuxt-backend] Kept ${leftover.path}: billing.generated.ts has no ${provider} ids for ${settled.pending.join(' or ')} yet. Run \`npx nuxt-backend billing sync${settled.pending.includes('production') ? ' --prod --yes' : ''}\`, and the file is deleted once every environment it names is synced.`)
}

/** Merge this environment's ids for this provider into billing.generated.ts; resolves with its path once written, or null when it held them already. */
async function writeGenerated(rootDir: string, environment: Environment, provider: BillingProviderName, ids: ProviderIds, print: Print): Promise<string | null> {
  const generated = await loadGenerated(rootDir)
  generated[environment] = { ...generated[environment], [provider]: ids }
  const path = join(rootDir, resolveFunctionsDir(rootDir), 'billing.generated.ts')
  const text = renderGenerated(generated)
  if (readTextIfPresent(path) === text) {
    print(`[nuxt-backend] ${path} holds these ids already.`)
    return null
  }
  writeFileSync(path, text)
  print(`[nuxt-backend] Wrote ${path}: commit it, and push the backend for the deployment to read it.`)
  return path
}

/** A webhook plan that went ahead: an endpoint to provision, or a step left out. */
type GoingAhead = Exclude<WebhookPlan, { refusal: string }>

interface SecretContext {
  force: boolean
  prod: boolean
  /** The deployment written, as output names it. */
  where: string
}

/**
 * What the provider sync is told about the webhook: the endpoint's URL, and
 * why a missing one must not be created — a new endpoint's secret replaces
 * the deployment's own only when `--force` asks for it.
 */
function webhookSyncOptions(plan: GoingAhead, { force, where }: SecretContext): Pick<BillingSyncOptions, 'webhookUrl' | 'webhookBlocked'> {
  if (!('url' in plan)) return {}
  if (!plan.secretSet || force) return { webhookUrl: plan.url }
  return {
    webhookUrl: plan.url,
    webhookBlocked: `not created: ${where} already holds a BILLING_WEBHOOK_SECRET, which a new endpoint's secret would replace — run again with --force to create it and store its secret`,
  }
}

/**
 * Put the endpoint's secret where its deliveries are verified: on the
 * deployment, never on screen. What the provider sync did decides it: a step
 * left out, an endpoint not created, a dry run, or an endpoint whose secret
 * may now be stored.
 */
async function settleWebhook(rootDir: string, plan: GoingAhead, { result, dryRun, ...context }: SecretContext & { result: BillingSyncResult, dryRun: boolean }, deps: BillingSyncDeps, print: Print): Promise<BillingSyncReport['webhook']> {
  if ('skip' in plan) {
    print(`[nuxt-backend] ${plan.skip}`)
    return { url: null, action: 'skipped', secret: 'none', note: plan.skip }
  }
  const entry = result.log.find(item => item.kind === 'webhook')
  // Not created (see webhookSyncOptions): the deployment keeps its own.
  if (entry?.action === 'warn') return { url: plan.url, action: 'skipped', secret: 'kept', note: entry.note ?? '' }
  if (dryRun) return { url: plan.url, action: entry?.action === 'exists' || entry?.action === 'would-update' ? entry.action : 'would-create', secret: 'none' }
  if (!result.webhook) return { url: plan.url, action: 'skipped', secret: 'none', note: 'the provider sync reported no endpoint' }
  return storeEndpointSecret(rootDir, plan, result.webhook, { ...context, updated: entry?.action === 'updated' }, deps, print)
}

/**
 * Store an endpoint's secret on the deployment, through the env push engine
 * (on `convex env set`'s stdin). A deployment that already holds one keeps it
 * unless `--force` says otherwise. A secret that cannot be stored is not
 * lost: the provider reports it on every read, so the next run stores it.
 */
async function storeEndpointSecret(rootDir: string, plan: { url: string, secretSet: boolean }, endpoint: ProvisionedWebhook, { force, prod, where, updated }: SecretContext & { updated: boolean }, deps: BillingSyncDeps, print: Print): Promise<BillingSyncReport['webhook']> {
  const { url } = plan
  const action = endpoint.created ? 'created' : updated ? 'updated' : 'exists'
  if (!endpoint.created && plan.secretSet && !force) {
    const note = `kept the BILLING_WEBHOOK_SECRET already on ${where} (--force replaces it with this endpoint's)`
    print(`[nuxt-backend] Webhook endpoint exists; ${note}.`)
    return { url, action, secret: 'kept', note }
  }
  const error = endpoint.secret ? await setWebhookSecret(rootDir, endpoint.secret, prod, deps) : 'the provider did not report it'
  if (error === null) {
    print(`[nuxt-backend] ${storedLine(endpoint.created, plan.secretSet, where)}`)
    return { url, action, secret: 'stored' }
  }
  const setByHand = `\`npx convex env set${prod ? ' --prod' : ''} BILLING_WEBHOOK_SECRET\` asks for it — copy it from the provider dashboard (Webhooks → the endpoint)`
  const note = `its secret could not be stored on ${where} (${error}). Run billing sync again once that is fixed — it finds the endpoint and stores the secret — or set it yourself: ${setByHand}`
  print(`[nuxt-backend] Webhook endpoint ${endpoint.created ? 'created' : 'found'}, but ${note}.`)
  return { url, action, secret: 'not-stored', note }
}

/** The line that says which secret a run stored, and where. */
function storedLine(created: boolean, replaced: boolean, where: string): string {
  if (created) return `Stored the new endpoint's secret on ${where} as BILLING_WEBHOOK_SECRET.`
  return replaced
    ? `Replaced BILLING_WEBHOOK_SECRET on ${where} with the endpoint's secret (--force).`
    : `Stored the existing endpoint's secret on ${where} as BILLING_WEBHOOK_SECRET, which it lacked.`
}

/** Set BILLING_WEBHOOK_SECRET through the env push engine; resolves with why it failed, or null. */
async function setWebhookSecret(rootDir: string, secret: string, prod: boolean, { setEnv }: BillingSyncDeps): Promise<string | null> {
  const [outcome] = await executeEnvPush(rootDir, [{ name: 'BILLING_WEBHOOK_SECRET', action: 'update', detail: 'the webhook endpoint billing sync provisioned', value: secret }], { prod, ...(setEnv ? { setEnv } : {}) })
  return outcome?.outcome === 'set' ? null : outcome?.error ?? 'unknown error'
}

/**
 * What the sync writes, read before anything is written — the inputs, the
 * deployment the Convex CLI acts on and its env, and the webhook plan.
 * It throws why the sync cannot run. Under production, `.env.local`'s site URL is dev's.
 */
async function resolveSyncTarget(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps): Promise<{ inputs: SyncInputs, deployment: SyncDeployment, plan: GoingAhead }> {
  let read: Promise<SyncDeployment> | undefined
  const readDeployment = (prod: boolean) => read ??= (deps.readDeployment ?? readSyncDeployment)(rootDir, prod)
  const inputs = await resolveSyncInputs(rootDir, options, deps, readDeployment)
  const { prod, localEnv } = inputs
  const deployment = await readDeployment(prod)
  const plan = planWebhook(options.webhook, { prod, deployment, env: prod ? process.env : { ...localEnv, ...process.env } })
  if ('refusal' in plan) throw refusal(plan.refusal)
  return { inputs, deployment, plan }
}

/**
 * What stopped a sync, as one line: a refusal of the sync's own (a catalog
 * the provider would not take, refused before anything is created), or a
 * request the provider found invalid, with the reasons it gave for each
 * field. `undefined` for anything else, which keeps its stack: a body the
 * provider sends back may echo the request, the token among it, so it is
 * never printed here.
 */
function syncStopped(error: unknown): string | undefined {
  if (!(error instanceof Error)) return undefined
  if (error.message.startsWith('[nuxt-backend] billing sync: ')) return error.message.slice('[nuxt-backend] billing sync: '.length)
  const { statusCode, detail } = error as { statusCode?: unknown, detail?: unknown }
  const reasons = Array.isArray(detail) ? detail.flatMap(entry => typeof (entry as { msg?: unknown }).msg === 'string' ? [(entry as { msg: string }).msg] : []) : []
  return statusCode === 422 && reasons.length > 0 ? `the provider refused a request as invalid: ${reasons.join('; ')}` : undefined
}

/** The provider sync's result; one stopped for a reason a person can read (see {@link syncStopped}) fails with it. */
async function syncOrStopped(run: () => Promise<BillingSyncResult>): Promise<BillingSyncResult> {
  return run().catch((error: unknown) => {
    const message = syncStopped(error)
    throw message === undefined ? error : new CommandFailure({ code: 'billing-refused', message })
  })
}

/**
 * Refuse a sync that would empty credit balances: it detaches the credit
 * benefits 0.6 made at Polar, and Polar takes a benefit's credits back at
 * once, so a balance 0.6 cached has to be the ledger's own first. A dry run
 * is refused as the sync would be, and goes on where nothing can be read.
 */
async function refuseBeforeResync(rootDir: string, { environment, prod, provider }: SyncInputs, dryRun: boolean, deps: BillingSyncDeps): Promise<void> {
  if (provider !== 'polar') return
  const meters = Object.values((await loadGenerated(rootDir))[environment]?.polar?.meters ?? {}).flatMap(({ meterId }) => meterId ? [meterId] : [])
  if (meters.length === 0) return
  const left = await (deps.balancesLeft ?? balancesLeft)(rootDir, prod, meters).catch((error: unknown) => {
    if (dryRun) return null
    throw error
  })
  if (!left) return
  const entities = left.left ? '' : ` --entity ${left.own.join(',')}`
  throw refusal('the deployment still keeps credit balances as 0.6 cached them from Polar, and this sync takes them back there. Push the backend and run `upgrade`, then `billing resync`; sync once the deployment\'s log says `billing.resync_done`. The app\'s own entities are resynced by their ids.', { code: 'credits-not-carried', fix: `npx nuxt-backend billing resync${entities}${prod ? ' --prod --yes' : ''}` })
}

/**
 * `billing sync`, as data: read the deployment it writes, push the catalog,
 * store the webhook endpoint's secret on that deployment (never printed),
 * and write the id map, which the deployment sells from. Production's
 * catalog goes with the production deployment, and so does any sync under
 * `production`; else it writes the one the Convex CLI selects, which
 * `.env.local` names.
 */
export async function runBillingSync(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps = {}): Promise<BillingSyncRun> {
  const print = deps.print ?? (line => console.log(line))
  const { inputs, deployment, plan } = await resolveSyncTarget(rootDir, options, deps)
  const { environment, prod, accessToken, adopt, provider } = inputs
  const dryRun = options.dryRun === true
  if (prod && !dryRun) await deps.confirm?.()
  await refuseBeforeResync(rootDir, inputs, dryRun, deps)
  const context: SecretContext = { force: options.force === true, prod, where: deploymentLabel(deployment.url, prod) }
  print(`[nuxt-backend] billing sync → ${provider} ${environment} (${deployment.url ? context.where : 'deployment not readable'})${dryRun ? ' — dry run' : ''}`)

  const result = await pushCatalog({ rootDir, provider, environment, accessToken, dryRun, adopt, ...webhookSyncOptions(plan, context) }, inputs, deps)
  for (const entry of result.log) {
    print(`  ${entry.action.padEnd(12)} ${entry.kind.padEnd(8)} ${entry.key}${entry.id ? ` (${entry.id})` : ''}${entry.note ? ` — ${entry.note}` : ''}`)
  }
  // The secret before the id map: a run that fails after this has stored it.
  const webhook = await settleWebhook(rootDir, plan, { ...context, result, dryRun }, deps, print)
  const generated = dryRun ? null : await writeIds(rootDir, inputs, result.ids, print)
  return {
    data: { environment, log: result.log, generated, webhook },
    errors: webhook.secret === 'not-stored' ? [{ code: 'billing-webhook-secret', message: `the webhook endpoint's ${webhook.note}.`, fix: `npx convex env set${prod ? ' --prod' : ''} BILLING_WEBHOOK_SECRET` }] : [],
  }
}

export const billingSync = withContract('billing sync', {
  sideEffects: ['writes provider accounts', 'writes project files', 'writes the dev deployment'],
  byFlag: { '--prod --yes': ['writes provider accounts', 'writes project files', 'writes production'] },
  data: '`{ environment, log: [{ action, kind, key, id?, note? }], generated, webhook: { url, action, secret, note? } }`: `webhook.action` is `created`, `exists`, `updated`, `would-create`, `would-update` or `skipped`, and `webhook.secret` `stored`, `kept`, `not-stored` or `none`, never the value',
  exitCodes: {
    0: 'synced, or nothing to do; a webhook endpoint it skipped is reported, not fatal',
    1: 'a product was refused, or the webhook\'s secret could not be stored',
    2: 'on Polar, the deployment still keeps credit balances as 0.6 cached them, which this sync would empty: run `billing resync` first',
    3: 'no `BILLING_ACCESS_TOKEN` here',
    4: 'the provider did not answer, or, on Polar, the deployment whose credit balances are checked first',
  },
}, {
  meta: { name: 'sync', description: 'Push backend/billing.catalog.ts to the provider BILLING_PROVIDER names — on Polar meters, custom fields, feature benefits (the package\'s credit benefits detached: the credit ledger grants credits), plans (a product per monthly and yearly price, trials, usage prices, tax behaviour; retired plans archived) and packs; on Stripe, Dodo or Creem a product per paid plan price and pack in the catalog\'s currency, retired plans archived, the products 0.6\'s billing.products.ts names adopted (the file deleted once billing.generated.ts holds its ids) — then store the webhook endpoint\'s secret on the deployment, and write billing.generated.ts (find-or-create, never deletes; drift reported), which the deployment sells from. Without --prod it writes the deployment .env.local names' },
  args: {
    prod: { type: 'boolean', description: 'Sync the live catalog to the provider\'s production, and write the production deployment', default: false },
    env: { type: 'string', description: 'The billing environment to sync, where it is not the target\'s own: `--prod --env sandbox` syncs the test catalog for a demo app\'s production deployment (sandbox | production; default: production with --prod, else the one the deployment bills in, read from its BACKEND_ENVIRONMENT, else sandbox)' },
    webhook: { type: 'string', description: 'Provision the webhook endpoint at this URL (default: <site>/billing/events of the deployment written; pass "off" to skip)' },
    force: { type: 'boolean', description: 'Store the webhook endpoint\'s secret even over a BILLING_WEBHOOK_SECRET the deployment already holds', default: false },
    adopt: { type: 'string', description: 'Adopt existing objects (products, meters, custom fields): key=<id>[,key=<id>…] — recorded as-is, benefits untouched' },
  },
  async run({ args, rootDir, json, dryRun, print }): Promise<Outcome<BillingSyncReport>> {
    const run = await runBillingSync(rootDir, {
      ...(args.env || args.prod ? { environment: args.env || 'production' } : {}),
      production: args.prod,
      dryRun,
      ...(args.webhook ? { webhook: args.webhook } : {}),
      force: args.force,
      ...(args.adopt ? { adopt: args.adopt } : {}),
    }, {
      print,
      // Under --prod the contract asked. A deployment that bills in production is one only once it is read.
      ...(args.prod ? {} : { confirm: () => confirmProduction({ yes: args.yes, json, command: 'npx nuxt-backend billing sync --prod --yes' }) }),
    })
    return { ...run, deployment: deploymentOf(rootDir, args.prod || run.data.environment === 'production') }
  },
})

export const billingReset = withContract('billing reset', {
  sideEffects: ['writes provider accounts', 'writes project files', 'writes the dev deployment'],
  data: '`{ sync, cleared: [{ component, table, status, note? }], freePlan: { status, note? } }`: `sync` is the `data` of `billing sync`, a table\'s `status` is `cleared`, `planned`, `failed` or `skipped`, and the free plan\'s `queued`, `planned`, `skipped` or `failed`',
  exitCodes: {
    1: 'a table could not be cleared, or the free plan could not be queued',
    2: '`--prod`, a deploy key for any deployment but a dev one, or a deployment that bills in production',
  },
}, {
  meta: { name: 'reset', description: 'Start the dev deployment\'s billing over in the organization BILLING_ACCESS_TOKEN names, after the token moved to another one (a new sandbox): sync the catalog, clear the customer links, the subscriptions and the entitlement cache, and put every billing entity back on the free plan. Dev deployments only' },
  args: {
    prod: { type: 'boolean', description: 'Refused: it clears a dev deployment only', default: false },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<BillingResetReport>> {
    if (args.prod) throw refusal('it clears the billing data of a dev deployment only: --prod is refused.')
    return runBillingReset(rootDir, { sync: runBillingSync, print, dryRun })
  },
})

export const billingResync = withContract('billing resync', {
  sideEffects: ['writes the dev deployment'],
  byFlag: { '--prod --yes': ['writes production'] },
  data: '`{ status, queued, more, entities: [{ id, outcome }] }`: `status` is `queued` (every billing entity, the first page counted in `queued`, with `more` after it), `synced` (each one `--entity` names) or `planned`, and an entity\'s `outcome` `synced`, `gone`, `failed` or `planned`; the deployment logs each entity a sweep gives up on (`billing.resync_failed`) and the tally at the end (`billing.resync_done`)',
  exitCodes: {
    0: 'the entitlements are read again: queued on the deployment, or done for each entity `--entity` names',
    4: 'the deployment did not answer, or the provider kept refusing an entity `--entity` names',
  },
}, {
  meta: { name: 'resync', description: 'Read every billing entity\'s entitlements again from the billing provider into the deployment\'s cache (backend:resyncEntitlements), in turn on the deployment, paced under the provider\'s rate limit: after missed webhooks, or a restored deployment. An app that bills entities of its own (billTo: "user" with its own resolveEntity) names them with --entity' },
  args: {
    prod: { type: 'boolean', description: 'Resync the production deployment', default: false },
    entity: { type: 'string', description: 'Read only these billing entities again, by id, comma-separated (at most 100), and wait for each: the way for an app whose own resolveEntity bills entities of its own' },
  },
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<BillingResyncReport>> {
    const entities = (args.entity ?? '').split(',').map(id => id.trim()).filter(Boolean)
    const refused = (args.entity === undefined ? null : resyncEntityRefusal(entities)) ?? targetKeyRefusal(rootDir, args.prod)
    if (refused) throw refusal(refused)
    const run = await runBillingResync(rootDir, { prod: args.prod, entities, dryRun })
    for (const line of resyncLines(run.data, args.prod)) print(line)
    return run
  },
})
