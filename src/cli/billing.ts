/**
 * `nuxt-backend billing sync` — push the code-declared catalog
 * (`backend/billing.catalog.ts`) to the billing provider and write the id map
 * to `backend/billing.generated.ts`.
 *
 * Find-or-create: every managed object is tagged
 * `metadata: { managedBy: 'nuxt-backend', key }` — a plan's products also
 * with their `interval`, one product per price in `prices: { month, year }`
 * — and looked up by that tag on the next run, so re-running is idempotent.
 * Nothing remote is ever deleted, and no price or credit grant a customer
 * holds is rewritten: a changed name, price, units or rollover is reported
 * as drift, like a managed object whose key left the catalog. Five writes
 * go further: a plan's trial follows the catalog (it only decides what a new
 * checkout gets), a plan's product that exists gets the catalog's benefits
 * it lacks attached (adding a grant, never a second credit grant on one
 * meter; a pack's product is left as it is, drift), a
 * plan's quotas follow it on its `<plan>-quotas` benefit, attached to
 * products that exist already too, a `retired` plan's products are archived
 * (subscribers keep them; nobody new buys them), and a pack's private gift
 * twin follows its pack's live price and sheds benefits. A catalog with a
 * plan or pack that has no price in the organization's default currency is
 * refused before anything is created: the provider makes no such product.
 * The catalog's `discounts` (promotions) are the provider's own discounts,
 * kept in line in place: name, code, dates, redemption caps and product
 * scope always, the amount and months while nobody has redeemed one; a
 * `retired` one is ended and its code freed. Granting stays provider-native:
 * plan/pack credits become meter-credit benefits attached to the products,
 * granted by the provider per cycle / at purchase.
 *
 * `--adopt key=<id>` records an existing product/meter/custom field under a
 * catalog key instead of creating a managed twin — benefits of adopted
 * products are left exactly as they are.
 */
import { writeFileSync } from 'node:fs'
import { readTextIfPresent } from '../source-text'
import { join, resolve } from 'node:path'
import { defineCommand } from 'citty'
import { runConvex } from '../convex-cli'
import { billingEnvironment, type BackendEnvironment } from '../convex/core/environment'
import { deployKeyType, deploymentBackendEnvironment, deploymentFlags, executeEnvPush } from '../env-push'
import { readEnvFiles } from '../deployment'
import { resolveFunctionsDir } from '../functions-dir'
import { deploymentLabel, planWebhook, productsRefreshBlocker, readSyncDeployment, type SyncDeployment, type WebhookPlan } from './billing/deployment'
import { loadCatalog } from './billing/doctor'
import { type GeneratedIds, loadGenerated, renderGenerated } from './billing/generated'
import { type LeftoverProducts, loadLeftoverProducts, settleLeftover } from './billing/leftover'
import type { CatalogIds, Environment, SyncLogEntry } from './billing/provider'
import type { BillingProviderName } from '../convex/billing/providers/types'
import { runBillingReset } from './billing/reset'
import { type BillingResyncReport, resyncEntityRefusal, resyncLines, resyncRefused, runBillingResync } from './billing/resync'
import { syncBillingCatalog, type BillingSyncOptions, type BillingSyncResult, type ProvisionedWebhook } from './billing/sync'
import { adapterProviderOf } from './billing/adapter-doctor'
import { syncAdapterCatalog } from './billing/adapter-sync'
import { finish, progress, withContract } from './contract'
import { targetKeyRefusal } from './target'

// The command lives here; the reconciliation (billing/sync.ts), the
// deployment it writes (billing/deployment.ts), doctor's cross-checks
// (billing/doctor.ts) and the generated id map (billing/generated.ts) live
// under billing/. src/doctor.ts and the tests import them through this entry.
export { collectBillingFindings, loadCatalog, readBillingOrganizationState, type BillingOrganizationState } from './billing/doctor'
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
   * its production deployment. `deploy --sandbox` syncs it so.
   */
  production?: boolean
}

/** What `billing sync --json` prints. The webhook secret never appears in it. */
export interface BillingSyncReport {
  environment: Environment
  dryRun: boolean
  /** The deployment written — its client URL, from `convex function-spec` — or null when it could not be read. */
  deployment: string | null
  log: SyncLogEntry[]
  /**
   * The id map written, or `null` when it already held these ids, or on a
   * dry run. A deployment reads the map it was pushed with, so a written one
   * reaches it with the next push.
   */
  generated: string | null
  webhook: {
    /** The endpoint; null when the step was left out before one was known. */
    url: string | null
    /** What the provider side did; `skipped` when the step did not run or created nothing (see `note`). */
    action: 'created' | 'exists' | 'would-create' | 'skipped'
    /**
     * `stored`: put on the deployment by this run; `kept`: the deployment's
     * own was left alone (`--force` replaces it); `not-stored`: it belongs
     * there and could not be put there; `none`: nothing to store.
     */
    secret: 'stored' | 'kept' | 'not-stored' | 'none'
    /** Why the step was skipped, or the secret kept or not stored. */
    note?: string
  }
  /** `syncProducts` on the deployment, so pricing renders before the first product webhook. */
  products: {
    status: 'synced' | 'failed' | 'skipped'
    /** Why it was skipped or failed, and what to run instead. */
    note?: string
  }
}

export interface BillingSyncDeps {
  sync?: typeof syncBillingCatalog
  /** The sync on Stripe, Dodo and Creem (`BILLING_PROVIDER`), through the provider's `catalog`. */
  syncAdapter?: typeof syncAdapterCatalog
  /** Reads the `BACKEND_ENVIRONMENT` of the deployment the Convex CLI will write: `null` when unset or unreadable. */
  readEnvironment?: (rootDir: string) => Promise<BackendEnvironment | null>
  /** Reads the deployment the sync writes, before anything is written. */
  readDeployment?: (rootDir: string, prod: boolean) => Promise<SyncDeployment>
  /** Sets one variable on the deployment, through the `env push` engine. */
  setEnv?: (rootDir: string, name: string, value: string) => Promise<void>
  /** Runs `syncProducts` on the deployment. */
  syncProducts?: (rootDir: string, prod: boolean) => Promise<void>
  print?: (line: string) => void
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
  /** Stripe, Dodo or Creem when `BILLING_PROVIDER` names one; `null` on Polar. */
  provider: ReturnType<typeof adapterProviderOf>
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
 * flags say. Under `--env production`, a dev or preview key would put the
 * secret on that deployment; under sandbox, a production key (a legacy key
 * with no type is one) would replace production's secret, and a project key
 * would write the deployment that key selects rather than the dev one
 * `.env.local` names. The exception is a demo or staging app: a production
 * key for a deployment whose `BACKEND_ENVIRONMENT` is `sandbox` takes a
 * sandbox sync, since the sandbox is what that deployment bills in.
 */
function deployKeyRefusal(type: string | null, prod: boolean, deployed: BackendEnvironment | null): string | null {
  if (type === null) return null
  const reachesProduction = type === 'prod' || type === 'project'
  if (prod && !reachesProduction) {
    return `--env production refused: CONVEX_DEPLOY_KEY is a ${type} deployment key, so the webhook secret would land on that deployment instead of production. Use the production deploy key.`
  }
  if (!prod && reachesProduction && !(type === 'prod' && deployed === 'sandbox')) {
    return type === 'prod'
      ? 'Sandbox sync refused: CONVEX_DEPLOY_KEY is a production deploy key, and the Convex CLI follows it whatever the flags say — the sandbox webhook secret would replace production\'s. Unset it for a sandbox sync, or sync production with --env production. (A demo or staging deployment whose BACKEND_ENVIRONMENT is sandbox takes a sandbox sync with its own production key.)'
      : 'Sandbox sync refused: CONVEX_DEPLOY_KEY is a project deploy key, so the Convex CLI would write the deployment that key selects, not the dev deployment .env.local names. Unset it for a sandbox sync, or sync production with --env production.'
  }
  return null
}

/**
 * Which catalog a sync writes: `--env`, else the environment the deployment
 * bills in, read from its `BACKEND_ENVIRONMENT` (the provider's production
 * only on `production`, its sandbox for every other value), else the
 * sandbox. Production is only ever synced as asked or as the deployment says.
 */
function resolveSyncEnvironment(options: BillingSyncCommandOptions, deployed: BackendEnvironment | null): { environment: Environment } | { refusal: string } {
  const environment = options.environment || billingEnvironment(deployed ?? undefined)
  if (environment === 'sandbox' || environment === 'production') return { environment }
  return { refusal: `Unknown billing environment '${environment}' — use sandbox or production.` }
}

/** What a sync runs against, or why it can't run. */
async function resolveSyncInputs(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps): Promise<SyncInputs | { refusal: string }> {
  const localEnv = readEnvFiles(rootDir)
  // Where the Convex CLI looks for the key: the process env, then
  // .env.local, then .env.
  const keyType = deployKeyType({ ...localEnv, ...process.env })
  // The deployment the CLI will write says what it bills in, when no
  // --env says, and whether a production key may take a sandbox sync.
  const needsDeployment = !options.environment || (options.environment === 'sandbox' && keyType === 'prod')
  const deployed = needsDeployment ? await (deps.readEnvironment ?? (dir => deploymentBackendEnvironment(dir)))(rootDir) : null
  const target = resolveSyncEnvironment(options, deployed)
  if ('refusal' in target) return target
  const { environment } = target
  const prod = environment === 'production' || options.production === true
  const keyRefusal = deployKeyRefusal(keyType, prod, deployed)
  if (keyRefusal) return { refusal: keyRefusal }
  const accessToken = options.accessToken || process.env.BILLING_ACCESS_TOKEN || localEnv.BILLING_ACCESS_TOKEN
  if (!accessToken) {
    return { refusal: 'BILLING_ACCESS_TOKEN is not set (env or .env.local) — create an organization access token in the provider dashboard.' }
  }
  const loaded = await loadCatalog(rootDir)
  if (!loaded) {
    return { refusal: 'No billing.catalog.ts found — run `npx nuxt-backend init` (or create backend/billing.catalog.ts) first.' }
  }
  // Before the provider hears of anything: the id map the run rewrites at
  // the end must load, or it would lose the other environment's ids.
  const unreadable = await loadGenerated(rootDir).then(() => null, (error: Error) => error.message)
  if (unreadable) return { refusal: unreadable }
  const provider = adapterProviderOf({ ...localEnv, ...process.env })
  // On Stripe, Dodo or Creem, 0.6's hand-kept ids are what to adopt: the products it sold, and every subscriber on them, carry over. --adopt wins.
  const leftover = provider ? await loadLeftoverProducts(rootDir).catch((error: Error) => error) : null
  if (leftover instanceof Error) return { refusal: leftover.message }
  const synced = leftover && provider ? (await loadGenerated(rootDir))[environment]?.[provider]?.products : undefined
  const adopt = { ...leftoverToAdopt(leftover?.products[environment], synced), ...parseAdopt(options.adopt) }
  return { environment, prod, accessToken, catalog: loaded.catalog, adopt, leftover, localEnv, provider }
}

/**
 * The catalog pushed to the provider: through its adapter on Stripe, Dodo
 * or Creem, with the ids the last sync wrote for it (an id a subscriber
 * still holds stays in the map), else through Polar's sync.
 */
async function pushCatalog({ rootDir, environment, ...options }: BillingSyncOptions, inputs: SyncInputs, deps: BillingSyncDeps) {
  const { catalog, provider } = inputs
  const syncOptions = { rootDir, environment, ...options }
  if (!provider) return syncOrStopped(() => (deps.sync ?? syncBillingCatalog)(catalog, syncOptions))
  const previous = (await loadGenerated(rootDir))[environment]?.[provider]
  return syncOrStopped(() => (deps.syncAdapter ?? syncAdapterCatalog)(catalog, { ...syncOptions, provider, previous }))
}

/** Write the run's ids into billing.generated.ts, then settle 0.6's billing.products.ts against it; resolves as writeGenerated does. */
async function writeIds(rootDir: string, { environment, provider, leftover }: SyncInputs, ids: CatalogIds, print: Print): Promise<string | null> {
  const path = await writeGenerated(rootDir, environment, provider ?? 'polar', ids, print)
  if (leftover && provider) settleLeftoverFile(leftover, await loadGenerated(rootDir), provider, print)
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
    : `[nuxt-backend] Kept ${leftover.path}: billing.generated.ts has no ${provider} ids for ${settled.pending.join(' or ')} yet. Run \`npx nuxt-backend billing sync${settled.pending.includes('production') ? ' --env production' : ''}\`, and the file is deleted once every environment it names is synced.`)
}

/** Merge this environment's ids for this provider into billing.generated.ts; resolves with its path once written, or null when it held them already. */
async function writeGenerated(rootDir: string, environment: Environment, provider: BillingProviderName, ids: CatalogIds, print: Print): Promise<string | null> {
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
  if (dryRun) return { url: plan.url, action: entry?.action === 'exists' ? 'exists' : 'would-create', secret: 'none' }
  if (!result.webhook) return { url: plan.url, action: 'skipped', secret: 'none', note: 'the provider sync reported no endpoint' }
  return storeEndpointSecret(rootDir, plan, result.webhook, context, deps, print)
}

/**
 * Store an endpoint's secret on the deployment, through the env push engine
 * (on `convex env set`'s stdin). A deployment that already holds one keeps it
 * unless `--force` says otherwise. A secret that cannot be stored is not
 * lost: the provider reports it on every read, so the next run stores it.
 */
async function storeEndpointSecret(rootDir: string, plan: { url: string, secretSet: boolean }, endpoint: ProvisionedWebhook, { force, prod, where }: SecretContext, deps: BillingSyncDeps, print: Print): Promise<BillingSyncReport['webhook']> {
  const { url } = plan
  const action = endpoint.created ? 'created' : 'exists'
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
 * Pricing reads the deployment's product table, which fills from product
 * webhooks: load it now so the catalog renders at once — when the deployment
 * can, that is: it needs its own access token, for the environment synced.
 */
async function refreshProducts(rootDir: string, context: { deployment: SyncDeployment, environment: Environment, prod: boolean, where: string }, deps: BillingSyncDeps, print: Print): Promise<BillingSyncReport['products']> {
  const { deployment, environment, prod, where } = context
  const syncProducts = 'backend:syncProducts'
  const blocker = productsRefreshBlocker(deployment, environment, prod, syncProducts)
  if (blocker) {
    print(`[nuxt-backend] Products not loaded: ${blocker}`)
    return { status: 'skipped', note: blocker }
  }
  try {
    // Longer than a read: the action pages through the provider's products.
    await (deps.syncProducts ?? ((dir, onProd) => runConvex(dir, ['run', ...deploymentFlags({ prod: onProd }), syncProducts], { timeout: 120_000 }).then(() => {})))(rootDir, prod)
    print(`[nuxt-backend] Loaded the products on ${where} (${syncProducts}).`)
    return { status: 'synced' }
  }
  catch (error) {
    const note = `${syncProducts} failed on ${where} (${error instanceof Error ? error.message : String(error)}). Run it again once that is fixed: npx convex run${prod ? ' --prod' : ''} ${syncProducts}`
    print(`[nuxt-backend] ${note}`)
    return { status: 'failed', note }
  }
}

/**
 * What the sync writes, read before anything is written — the inputs, the
 * deployment the Convex CLI acts on and its env, and the webhook plan — or
 * why it cannot run. Under production, `.env.local`'s site URL is dev's.
 */
async function resolveSyncTarget(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps): Promise<{ inputs: SyncInputs, deployment: SyncDeployment, plan: GoingAhead } | { refusal: string }> {
  const inputs = await resolveSyncInputs(rootDir, options, deps)
  if ('refusal' in inputs) return inputs
  const { prod, localEnv } = inputs
  const deployment = await (deps.readDeployment ?? readSyncDeployment)(rootDir, prod)
  const plan = planWebhook(options.webhook, { prod, deployment, env: prod ? process.env : { ...localEnv, ...process.env } })
  return 'refusal' in plan ? plan : { inputs, deployment, plan }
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
  if (error.message.startsWith('[nuxt-backend] billing sync: ')) return error.message.slice('[nuxt-backend] '.length)
  const { statusCode, detail } = error as { statusCode?: unknown, detail?: unknown }
  const reasons = Array.isArray(detail) ? detail.flatMap(entry => typeof (entry as { msg?: unknown }).msg === 'string' ? [(entry as { msg: string }).msg] : []) : []
  return statusCode === 422 && reasons.length > 0 ? `billing sync: the provider refused a request as invalid: ${reasons.join('; ')}` : undefined
}

/** The provider sync's result, or the line that stopped it (see {@link syncStopped}); any other failure throws. */
async function syncOrStopped(run: () => Promise<BillingSyncResult>): Promise<BillingSyncResult | { refusal: string }> {
  try {
    return await run()
  }
  catch (error) {
    const refusal = syncStopped(error)
    if (refusal === undefined) throw error
    return { refusal }
  }
}

/** The deployment's products table, loaded after a sync: none on a dry run, and none on Stripe, Dodo or Creem. */
async function loadProducts(rootDir: string, target: Parameters<typeof refreshProducts>[1] & { dryRun: boolean, provider: string | null }, deps: BillingSyncDeps, print: Print): Promise<BillingSyncReport['products']> {
  const { dryRun, provider, ...where } = target
  if (dryRun) return { status: 'skipped', note: 'dry run' }
  // Stripe, Dodo and Creem keep no products table: the deployment reads the catalog and billing.generated.ts.
  if (provider) return { status: 'skipped', note: `${provider} sells from the catalog and billing.generated.ts: no products table to load` }
  return refreshProducts(rootDir, where, deps, print)
}

/**
 * `billing sync`, as data: read the deployment it writes, push the catalog,
 * store the webhook endpoint's secret on that deployment (never printed),
 * write the id map, and load the deployment's products. `--env production`
 * writes the production deployment; sandbox writes the one the Convex CLI
 * selects — the one `.env.local` names.
 */
export async function runBillingSync(rootDir: string, options: BillingSyncCommandOptions, deps: BillingSyncDeps = {}): Promise<{ exitCode: 0 | 1, report: BillingSyncReport | null, refusal?: string }> {
  const print = deps.print ?? (line => console.log(line))
  const target = await resolveSyncTarget(rootDir, options, deps)
  if ('refusal' in target) {
    console.error(`[nuxt-backend] ${target.refusal}`)
    return { exitCode: 1, report: null, refusal: target.refusal }
  }
  const { inputs, deployment, plan } = target
  const { environment, prod, accessToken, adopt, provider } = inputs
  const dryRun = options.dryRun === true
  const context: SecretContext = { force: options.force === true, prod, where: deploymentLabel(deployment.url, prod) }
  print(`[nuxt-backend] billing sync → ${provider ?? 'polar'} ${environment} (${deployment.url ? context.where : 'deployment not readable'})${dryRun ? ' — dry run' : ''}`)

  const result = await pushCatalog({ rootDir, environment, accessToken, dryRun, adopt, ...webhookSyncOptions(plan, context) }, inputs, deps)
  if ('refusal' in result) {
    console.error(`[nuxt-backend] ${result.refusal}`)
    return { exitCode: 1, report: null, refusal: result.refusal }
  }
  for (const entry of result.log) {
    print(`  ${entry.action.padEnd(12)} ${entry.kind.padEnd(8)} ${entry.key}${entry.id ? ` (${entry.id})` : ''}${entry.note ? ` — ${entry.note}` : ''}`)
  }
  // The secret before the id map: a run that fails after this has stored it.
  const webhook = await settleWebhook(rootDir, plan, { ...context, result, dryRun }, deps, print)
  const generated = dryRun ? null : await writeIds(rootDir, inputs, result.ids, print)
  const products = await loadProducts(rootDir, { deployment, environment, prod, where: context.where, dryRun, provider }, deps, print)
  return {
    exitCode: webhook.secret === 'not-stored' ? 1 : 0,
    report: { environment, dryRun, deployment: deployment.url, log: result.log, generated, webhook, products },
  }
}

export const billingSync = withContract('billing sync', {
  sideEffects: ['writes provider accounts', 'writes project files', 'writes the dev deployment', 'writes production'],
  json: '{ environment, dryRun, deployment, log: [{ action, kind, key, id?, note? }], generated, webhook: { url, action: "created" | "exists" | "would-create" | "skipped", secret: "stored" | "kept" | "not-stored" | "none", note? }, products: { status: "synced" | "failed" | "skipped", note? } }',
  exitCodes: {
    0: 'Synced, or a dry run. A webhook or product step that could not run is reported, not fatal',
    1: 'Refused or failed: unknown environment, no access token or catalog, a catalog plan priced at no interval, an id map (`billing.generated.ts`) that does not load, a deploy key for the other kind of deployment, a production webhook URL that cannot be derived, a webhook URL on a deployment other than the one written, a provider error, or a webhook secret that belongs on the deployment and could not be stored',
  },
}, defineCommand({
  meta: { name: 'sync', description: 'Push backend/billing.catalog.ts to the provider BILLING_PROVIDER names — on Polar meters, custom fields, feature/credit benefits, plans (a product per monthly and yearly price, trials, usage prices, tax behaviour; retired plans archived) and packs; on Stripe, Dodo or Creem a product per paid plan price and pack in the catalog\'s currency, retired plans archived, the products 0.6\'s billing.products.ts names adopted (the file deleted once billing.generated.ts holds its ids) — then store the webhook endpoint\'s secret on the deployment, write billing.generated.ts (find-or-create, never deletes; drift reported) and load the deployment\'s products. Sandbox writes the deployment .env.local names; production writes the production deployment' },
  args: {
    'cwd': { type: 'string', description: 'Project directory', default: '.' },
    'env': { type: 'string', description: 'Target environment: sandbox | production (default: the environment the deployment bills in, read from its BACKEND_ENVIRONMENT, else sandbox)' },
    'dry-run': { type: 'boolean', description: 'Print the plan without creating anything', default: false },
    'webhook': { type: 'string', description: 'Provision the webhook endpoint at this URL (default: <site>/billing/events of the deployment written; pass "off" to skip)' },
    'force': { type: 'boolean', description: 'Store the webhook endpoint\'s secret even over a BILLING_WEBHOOK_SECRET the deployment already holds', default: false },
    'adopt': { type: 'string', description: 'Adopt existing objects (products, meters, custom fields): key=<id>[,key=<id>…] — recorded as-is, benefits untouched' },
    'json': { type: 'boolean', description: 'Print the outcome as one JSON document; progress goes to stderr', default: false },
  },
  async run({ args }) {
    const { exitCode, report } = await runBillingSync(resolve(process.cwd(), args.cwd), {
      ...(args.env ? { environment: args.env } : {}),
      dryRun: args['dry-run'],
      ...(args.webhook ? { webhook: args.webhook } : {}),
      force: args.force,
      ...(args.adopt ? { adopt: args.adopt } : {}),
    }, { print: progress(args.json) })
    finish(args.json, { exitCode, output: report })
  },
}))

export const billingReset = withContract('billing reset', {
  sideEffects: ['writes provider accounts', 'writes project files', 'writes the dev deployment'],
  json: '{ sync: <billing sync --json>, cleared: [{ component, table, status: "cleared" | "failed" | "skipped", note? }], freePlan: { status: "queued" | "skipped" | "failed", note? } }',
  exitCodes: {
    0: 'Reset: the catalog synced, the billing data cleared, and the free plan queued (or the catalog has none)',
    1: 'Refused or failed: a deploy key for any deployment but a dev one, a deployment that bills in production, a refused billing sync (nothing is cleared then), a table that could not be cleared, or a free plan that could not be queued',
  },
}, defineCommand({
  meta: { name: 'reset', description: 'Start the dev deployment\'s billing over in the organization BILLING_ACCESS_TOKEN names, after the token moved to another one (a new sandbox): sync the catalog, clear the billing provider component\'s customers and subscriptions and the entitlement cache, and put every billing entity back on the free plan. Dev deployments only' },
  args: {
    cwd: { type: 'string', description: 'Project directory', default: '.' },
    json: { type: 'boolean', description: 'Print the outcome as one JSON document; progress goes to stderr', default: false },
  },
  async run({ args }) {
    const { exitCode, report } = await runBillingReset(resolve(process.cwd(), args.cwd), { sync: runBillingSync, print: progress(args.json) })
    finish(args.json, { exitCode, output: report })
  },
}))

export const billingResync = withContract('billing resync', {
  sideEffects: ['writes the dev deployment'],
  byFlag: { '--prod': ['writes production'] },
  json: '`{ deployment: "dev" | "production", status: "queued" | "synced" | "custom_entities" | "refused" | "missing" | "failed", queued, more, entities: [{ id, outcome: "synced" | "gone" | "failed" }], note? }`: `queued` counts the billing entities of the first page, and `more` says further pages follow; the deployment logs each entity it gives up on (`billing.resync_failed`) and the tally at the end (`billing.resync_done`); `entities` lists each one `--entity` named that was read',
  exitCodes: {
    0: 'queued: every billing entity\'s entitlements are read again on the deployment, in turn, paced under the provider\'s rate limit; or synced: each entity `--entity` named was read again',
    1: 'refused or not run: a deploy key for another deployment than the flags name, an `--entity` list that is empty or names more than 100, an app that bills entities of its own (`billTo: "user"` with its own `resolveEntity`) resynced without `--entity`, a deployment whose billing.ts does not export resyncEntitlements (scaffolded before it), one that refused the resync, or an entity `--entity` named that the provider kept refusing',
  },
}, defineCommand({
  meta: { name: 'resync', description: 'Read every billing entity\'s entitlements again from the billing provider into the deployment\'s cache (backend:resyncEntitlements), in turn on the deployment, paced under the provider\'s rate limit: after missed webhooks, or a restored deployment. An app that bills entities of its own (billTo: "user" with its own resolveEntity) names them with --entity' },
  args: {
    cwd: { type: 'string', description: 'Project directory', default: '.' },
    prod: { type: 'boolean', description: 'Resync the production deployment', default: false },
    entity: { type: 'string', description: 'Read only these billing entities again, by id, comma-separated (at most 100), and wait for each: the way for an app whose own resolveEntity bills entities of its own' },
    json: { type: 'boolean', description: 'Print the outcome as one JSON document; progress goes to stderr', default: false },
  },
  async run({ args }) {
    const rootDir = resolve(process.cwd(), args.cwd)
    const entities = (args.entity ?? '').split(',').map(id => id.trim()).filter(Boolean)
    const refused = (args.entity === undefined ? null : resyncEntityRefusal(entities)) ?? targetKeyRefusal(rootDir, args.prod)
    const report: BillingResyncReport = refused ? resyncRefused(args.prod, refused) : await runBillingResync(rootDir, { prod: args.prod, entities })
    for (const line of resyncLines(report)) (refused ? console.error : progress(args.json))(line)
    finish(args.json, { exitCode: report.status === 'queued' || report.status === 'synced' ? 0 : 1, output: report })
  },
}))

export const billing = defineCommand({
  meta: { name: 'billing', description: 'Billing catalog helpers' },
  subCommands: { sync: billingSync, reset: billingReset, resync: billingResync },
})
