import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { billingSync, runBillingSync, type BillingSyncDeps } from '../../src/cli/billing'
import { balancesLeft, type SyncDeployment } from '../../src/cli/billing/deployment'
import { ConvexCliError } from '#hub/convex-cli'
import type { Stage } from '../../src/convex/core/environment'
import type { BillingSyncOptions, BillingSyncResult } from '#hub/billing-sync'
import { syncAdapterCatalog } from '../../src/cli/billing/adapter-sync'
import { polarProvider } from '../../src/cli/billing/provider'
import type { BillingProvider, ProviderProduct } from '../../src/convex/billing/providers/provider'
import { COMMAND_CONTRACTS } from '../../src/cli/contract'
import { refusal } from '../../src/cli/failure'
import { ended } from '../helpers/cli-outcome'
import { signingSecret } from '../helpers/secrets'

// `billing sync` around the provider reconciliation: which deployment it
// writes and the webhook URL that goes with it, where the endpoint's secret
// goes (that deployment, never the screen), when an existing secret is kept,
// and the id map the deployment sells from. The reconciliation itself
// is billing-sync.test.ts's; here it is a stub, and so is the deployment read.

const SECRET = signingSecret()
const DEV_URL = 'https://demo-slug-1.convex.cloud'
const DEV_WEBHOOK = 'https://demo-slug-1.convex.site/billing/events'

let rootDir: string
let lines: string[]

// Everything billing sync reads from the process env: start from none, so a
// value set on the runner cannot stand in for the one under test.
const ENV_VARS = ['BACKEND_ENVIRONMENT', 'BILLING_PROVIDER', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'NUXT_PUBLIC_BACKEND_SITE_URL', 'NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_CONVEX_URL']

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'billing-sync-command-'))
  mkdirSync(join(rootDir, 'backend'))
  writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default { plans: {} }\n')
  lines = []
  deployedEnvironment = null
  for (const name of ENV_VARS) vi.stubEnv(name, undefined)
  vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_test')
  vi.spyOn(console, 'error').mockImplementation(line => lines.push(String(line)))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(rootDir, { recursive: true, force: true })
})

/** A deployment that can take the secret. */
function deploymentState(overrides: Partial<SyncDeployment> = {}): SyncDeployment {
  return { url: DEV_URL, envNames: ['AUTH_SECRET', 'SITE_URL', 'BILLING_ACCESS_TOKEN'], billingEnvironment: 'sandbox', billingProvider: 'unset', ...overrides }
}

/** The provider side: creates the endpoint it is given, unless creating is blocked. */
function providerSync(endpoint: 'create' | 'exists' = 'create') {
  return vi.fn(async (_catalog: unknown, options: BillingSyncOptions): Promise<BillingSyncResult> => {
    const url = options.webhookUrl
    if (!url) return { log: [], ids: { products: {}, meters: {} } }
    if (endpoint === 'exists') {
      return { log: [{ action: 'exists', kind: 'webhook', key: url, id: 'wh_1' }], ids: { products: {}, meters: {} }, webhook: { id: 'wh_1', secret: SECRET, created: false } }
    }
    if (options.webhookBlocked) {
      return { log: [{ action: 'warn', kind: 'webhook', key: url, note: options.webhookBlocked }], ids: { products: {}, meters: {} } }
    }
    return { log: [{ action: 'created', kind: 'webhook', key: url, id: 'wh_1' }], ids: { products: {}, meters: {} }, webhook: { id: 'wh_1', secret: SECRET, created: true } }
  })
}

/** What the deployment the Convex CLI will write holds as its BACKEND_ENVIRONMENT: nothing, unless a test says. */
let deployedEnvironment: Stage | null = null

function deps(overrides: Partial<BillingSyncDeps> & { deployment?: Partial<SyncDeployment> } = {}) {
  const { deployment, ...rest } = overrides
  const setEnv = vi.fn(async () => {})
  const readDeployment = vi.fn(async () => deploymentState(deployment))
  const readEnvironment = vi.fn(async () => deployedEnvironment)
  return { setEnv, readDeployment, readEnvironment, sync: providerSync(), print: (line: string) => lines.push(line), ...rest }
}

const output = () => lines.join('\n')

/** The sync as the command ends it, its failures among the lines a person reads. */
async function sync(...args: Parameters<typeof runBillingSync>) {
  const run = await ended(runBillingSync(...args))
  lines.push(...run.errors.map(error => error.message))
  return run
}

describe('billing sync — credit balances 0.6 left on Polar\'s meters', () => {
  beforeEach(() => writeFileSync(join(rootDir, 'backend/billing.generated.ts'), 'export const products = { sandbox: { polar: { products: {}, meters: { credits: { meterId: \'meter_1\', eventName: \'credits\' } } } } }\n'))

  it('refuses before Polar hears anything while one is not carried over: detaching a credit benefit takes its credits back', async () => {
    const steps = deps({ balancesLeft: vi.fn(async () => ({ left: true, own: [] })) })
    const { exitCode, errors } = await sync(rootDir, {}, steps)
    expect(exitCode).toBe(2)
    expect(errors).toEqual([expect.objectContaining({ code: 'credits-not-carried', fix: 'npx nuxt-backend billing resync' })])
    expect(steps.balancesLeft).toHaveBeenCalledWith(rootDir, false, ['meter_1'])
    expect(steps.sync).not.toHaveBeenCalled()
  })

  it('refuses a dry run as it would the sync, and syncs once none is left', async () => {
    const steps = deps({ balancesLeft: async () => ({ left: true, own: [] }) })
    expect((await sync(rootDir, { dryRun: true }, steps)).errors).toEqual([expect.objectContaining({ code: 'credits-not-carried' })])
    expect(steps.sync).not.toHaveBeenCalled()
    expect((await sync(rootDir, {}, deps({ balancesLeft: async () => null }))).exitCode).toBe(0)
  })

  /** How `convex run` ended: its error, with the component paths it lists for one the deployment lacks. */
  const refused = (components: string[] | null) => new ConvexCliError('convex run exited with code 1: not logged in', { code: 1, signal: null, timedOut: false, stderrTail: 'not logged in', components })
  const answers = (...pages: Array<{ left: boolean, own: string[], next: string | null } | Error>) => vi.fn(async (_rootDir: string, _args: string[]) => {
    const page = pages.shift()!
    if (page instanceof Error) throw page
    return { stdout: `${JSON.stringify(page)}\n`, stderr: '' }
  })

  it('reads every page of the balances, and stops at the first one left', async () => {
    const all = answers({ left: false, own: [], next: 'c1' }, { left: false, own: [], next: null })
    expect(await balancesLeft(rootDir, true, ['meter_1'], all)).toBeNull()
    expect(all.mock.calls.map(([, args]) => args.slice(0, 4))).toEqual(Array.from({ length: 2 }, () => ['run', '--prod', '--component', 'backend']))
    expect(all.mock.calls[1]![1].at(-1)).toContain('cursor: "c1"')
    expect(await balancesLeft(rootDir, false, ['meter_1'], answers({ left: false, own: [], next: 'c1' }, { left: true, own: [], next: null }))).toEqual({ left: true, own: [] })
  })

  it('names the app\'s own entities whose credits are not carried over, which the sweep of a resync does not visit', async () => {
    const steps = deps({ balancesLeft: (...args) => balancesLeft(args[0], args[1], args[2], answers({ left: false, own: ['studio_1', 'studio_2'], next: null })) })
    expect((await sync(rootDir, {}, steps)).errors).toEqual([expect.objectContaining({ code: 'credits-not-carried', fix: 'npx nuxt-backend billing resync --entity studio_1,studio_2' })])
    expect(steps.sync).not.toHaveBeenCalled()
  })

  it('syncs nothing when the deployment cannot be read: a guess could empty a balance', async () => {
    const steps = deps({ balancesLeft: (...args) => balancesLeft(args[0], args[1], args[2], answers(refused(null))) })
    const { exitCode, errors } = await sync(rootDir, {}, steps)
    expect(exitCode).toBe(4)
    expect(errors).toEqual([expect.objectContaining({ code: 'credits-unread', message: expect.stringContaining('not logged in') })])
    expect(steps.sync).not.toHaveBeenCalled()
    // A dry run empties nothing, so it still shows the catalog's changes.
    expect((await sync(rootDir, { dryRun: true }, deps({ balancesLeft: async () => Promise.reject(new Error('offline')) }))).exitCode).toBe(0)
  })

  it('finds none on a deployment the backend was never pushed to', async () => {
    expect(await balancesLeft(rootDir, false, ['meter_1'], answers(refused([])))).toBeNull()
  })
})

describe('billing sync — the webhook secret', () => {
  it('provisions the endpoint of the deployment it writes, stores its secret there, and never prints it', async () => {
    const steps = deps()
    const { exitCode, data: report } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(0)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ webhookUrl: DEV_WEBHOOK }))
    expect(steps.setEnv).toHaveBeenCalledWith(rootDir, 'BILLING_WEBHOOK_SECRET', SECRET)
    expect(report).toMatchObject({ webhook: { url: DEV_WEBHOOK, action: 'created', secret: 'stored' } })
    expect(output()).toContain('deployment demo-slug-1')
    expect(output()).not.toContain(SECRET)
    expect(JSON.stringify(report)).not.toContain(SECRET)
  })

  it('fails when the secret can\'t be stored, and points at a command that asks for it rather than one that carries it', async () => {
    const steps = deps({ setEnv: vi.fn(() => Promise.reject(new Error('convex env set exited with code 1: no deployment'))) })
    const { exitCode, data: report } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(1)
    expect(report?.webhook).toMatchObject({ action: 'created', secret: 'not-stored' })
    expect(output()).toContain('convex env set exited with code 1: no deployment')
    expect(output()).toContain('`npx convex env set BILLING_WEBHOOK_SECRET` asks for it')
    expect(output()).toContain('Run billing sync again')
    expect(output()).not.toMatch(/BILLING_WEBHOOK_SECRET <secret>/)
    expect(output()).not.toContain(SECRET)
  })

  it('stores an existing endpoint\'s secret on a deployment that lacks it', async () => {
    const steps = deps({ sync: providerSync('exists') })
    const { exitCode, data: report } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(0)
    expect(steps.setEnv).toHaveBeenCalledWith(rootDir, 'BILLING_WEBHOOK_SECRET', SECRET)
    expect(report?.webhook).toMatchObject({ action: 'exists', secret: 'stored' })
  })

  it('keeps a secret the deployment already holds unless --force', async () => {
    const holding = { envNames: ['AUTH_SECRET', 'SITE_URL', 'BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET'] }
    const kept = deps({ sync: providerSync('exists'), deployment: holding })
    const { data: report } = await sync(rootDir, {}, kept)
    expect(kept.setEnv).not.toHaveBeenCalled()
    expect(report?.webhook).toMatchObject({ action: 'exists', secret: 'kept', note: expect.stringContaining('--force') })

    const forced = deps({ sync: providerSync('exists'), deployment: holding })
    const { data: replaced } = await sync(rootDir, { force: true }, forced)
    expect(forced.setEnv).toHaveBeenCalledWith(rootDir, 'BILLING_WEBHOOK_SECRET', SECRET)
    expect(replaced?.webhook).toMatchObject({ action: 'exists', secret: 'stored' })
  })

  it('creates no endpoint whose secret would replace the deployment\'s own, unless --force', async () => {
    const holding = { envNames: ['BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET'] }
    const blocked = deps({ deployment: holding })
    const { exitCode, data: report } = await sync(rootDir, {}, blocked)
    expect(exitCode).toBe(0)
    expect(blocked.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ webhookBlocked: expect.stringContaining('--force') }))
    expect(blocked.setEnv).not.toHaveBeenCalled()
    expect(report?.webhook).toMatchObject({ url: DEV_WEBHOOK, action: 'skipped', secret: 'kept' })
    expect(output()).toContain('not created')

    const forced = deps({ deployment: holding })
    const { data: created } = await sync(rootDir, { force: true }, forced)
    expect(forced.sync).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ webhookBlocked: expect.anything() }))
    expect(created?.webhook).toMatchObject({ action: 'created', secret: 'stored' })
  })

  it('stores the secret before it writes the id map', async () => {
    const order: string[] = []
    const steps = deps({ setEnv: vi.fn(async () => {
      order.push(existsSync(join(rootDir, 'backend/billing.generated.ts')) ? 'after the id map' : 'before the id map')
    }) })
    await sync(rootDir, {}, steps)
    expect(order).toEqual(['before the id map'])
  })
})

describe('billing sync on Stripe, Dodo or Creem', () => {
  it('pushes the catalog through the adapter BILLING_PROVIDER names, and writes its ids', async () => {
    vi.stubEnv('BILLING_PROVIDER', 'dodo')
    const syncAdapter = vi.fn(async () => ({ log: [{ action: 'created' as const, kind: 'product' as const, key: 'pro', id: 'pdt_1' }], ids: { products: { pro: 'pdt_1' }, meters: {} } }))
    const steps = deps({ syncAdapter })
    const result = await sync(rootDir, {}, steps)
    expect(result.exitCode).toBe(0)
    expect(syncAdapter).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'dodo', environment: 'sandbox' }))
    expect(steps.sync).not.toHaveBeenCalled()
    expect(output()).toContain('billing sync → dodo sandbox')
    expect(readFileSync(join(rootDir, 'backend/billing.generated.ts'), 'utf8')).toContain('pdt_1')
  })
})

describe('billing sync — a run the provider stops', () => {
  it('ends with the sync\'s own refusal as its one error, writes nothing, and exits 1', async () => {
    const refusal = '[nuxt-backend] billing sync: the organization\'s default currency is eur, and plans.pro has no price in it: the provider makes no product without one.'
    const steps = deps({ sync: vi.fn(() => Promise.reject(new Error(refusal))) })
    const result = await sync(rootDir, {}, steps)

    expect(result).toEqual({ exitCode: 1, data: null, errors: [{ code: 'billing-refused', message: refusal.slice('[nuxt-backend] billing sync: '.length) }] })
    expect(output()).not.toContain('    at ')
    expect(steps.setEnv).not.toHaveBeenCalled()
    expect(existsSync(join(rootDir, 'backend/billing.generated.ts'))).toBe(false)
  })

  it('prints a request the provider refused as one line, with its reason', async () => {
    const refused = Object.assign(new Error('API error occurred: {"detail":[...]}\n    at somewhere'), { statusCode: 422, detail: [{ msg: 'The organization\'s default presentment currency must be present in the prices.' }] })
    const result = await sync(rootDir, {}, deps({ sync: vi.fn(() => Promise.reject(refused)) }))

    expect(result.exitCode).toBe(1)
    expect(lines).toContain('the provider refused a request as invalid: The organization\'s default presentment currency must be present in the prices.')
  })

  it('reads those reasons from the provider client\'s own refusal, as the provider wrote them', async () => {
    const reason = 'The organization\'s default presentment currency must be present in the prices.'
    vi.stubGlobal('fetch', async () => Response.json({ detail: [{ loc: ['body', 'prices'], msg: reason, type: 'value_error' }] }, { status: 422 }))
    const refused = await polarProvider({ provider: 'polar', accessToken: 'polar_oat_test', environment: 'sandbox' }).catalog.upsert({ key: 'pro', name: 'Pro', interval: 'month', prices: [] }).catch((error: unknown) => error)
    const result = await sync(rootDir, {}, deps({ sync: vi.fn(() => Promise.reject(refused)) }))

    expect(result.exitCode).toBe(1)
    expect(lines).toContain(`the provider refused a request as invalid: ${reason}`)
  })

  it('keeps any other refusal of the provider as it was: its body may echo the token', async () => {
    const refused = Object.assign(new Error('API error occurred: Status 401 {"detail":"The access token polar_oat_test is invalid."}'), { statusCode: 401, detail: 'The access token polar_oat_test is invalid.' })
    await expect(runBillingSync(rootDir, {}, deps({ sync: vi.fn(() => Promise.reject(refused)) }))).rejects.toBe(refused)
    expect(output()).not.toContain('polar_oat_test')
  })

  it('lets any other failure through, with its stack', async () => {
    await expect(runBillingSync(rootDir, {}, deps({ sync: vi.fn(() => Promise.reject(new TypeError('boom'))) }))).rejects.toThrow('boom')
  })
})

describe('billing sync — the webhook URL', () => {
  it('says why it leaves the webhook alone with --webhook off', async () => {
    const steps = deps()
    const { data: report } = await sync(rootDir, { webhook: 'off' }, steps)

    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ webhookUrl: expect.anything() }))
    expect(report?.webhook).toMatchObject({ url: null, action: 'skipped', secret: 'none' })
    expect(output()).toContain('--webhook off')
  })

  it('leaves the webhook of a deployment on this machine alone, and says so', async () => {
    const steps = deps({ deployment: { url: 'http://127.0.0.1:3210' } })
    const { exitCode, data: report } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(0)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ webhookUrl: expect.anything() }))
    expect(report?.webhook).toMatchObject({ action: 'skipped', note: expect.stringContaining('this machine') })
    expect(output()).toContain('Webhook skipped')
  })

  it('leaves it alone when the deployment cannot be read, in a sandbox sync', async () => {
    const steps = deps({ deployment: { url: null, envNames: null, billingEnvironment: null } })
    const { exitCode, data: report } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(0)
    expect(report).toMatchObject({ webhook: { action: 'skipped' } })
    expect(output()).toContain('deployment not readable')
  })

  it('refuses an endpoint on another deployment than the one its secret would go to', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'NUXT_PUBLIC_BACKEND_SITE_URL=https://happy-otter-123.convex.site\n')
    const steps = deps()
    const { exitCode } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(2)
    expect(steps.sync).not.toHaveBeenCalled()
    expect(output()).toMatch(/happy-otter-123's, but its secret would be stored on demo-slug-1/)
  })

  it('takes --webhook as given, and still refuses it on another deployment', async () => {
    const custom = deps()
    await sync(rootDir, { webhook: 'https://api.example.com/billing/events' }, custom)
    expect(custom.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ webhookUrl: 'https://api.example.com/billing/events' }))

    const elsewhere = deps()
    const { exitCode } = await sync(rootDir, { webhook: 'https://other-slug-9.convex.site/billing/events' }, elsewhere)
    expect(exitCode).toBe(2)
    expect(elsewhere.sync).not.toHaveBeenCalled()
  })
})

describe('billing sync --prod', () => {
  beforeEach(() => {
    // .env.local names the dev deployment, and its site URL is dev's.
    writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nNUXT_PUBLIC_BACKEND_SITE_URL=https://happy-otter-123.convex.site\n')
  })

  const production = (deployment: Partial<SyncDeployment> = {}) => deps({ deployment: { url: 'https://prod-slug-42.convex.cloud', billingEnvironment: 'production', envNames: ['BILLING_ACCESS_TOKEN', 'BACKEND_ENVIRONMENT'], ...deployment } })

  it('reads production, and provisions production\'s endpoint — never the dev site URL .env.local names', async () => {
    const steps = production()
    const { exitCode } = await sync(rootDir, { environment: 'production' }, steps)

    expect(exitCode).toBe(0)
    expect(steps.readDeployment).toHaveBeenCalledWith(rootDir, true)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ environment: 'production', webhookUrl: 'https://prod-slug-42.convex.site/billing/events' }))
    expect(output()).toContain('production deployment prod-slug-42')
  })

  it('takes a custom domain from the process env over the derived site', async () => {
    vi.stubEnv('NUXT_PUBLIC_BACKEND_SITE_URL', 'https://api.example.com/')
    const steps = production()
    await sync(rootDir, { environment: 'production' }, steps)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ webhookUrl: 'https://api.example.com/billing/events' }))
  })

  it('refuses when production cannot be read and no --webhook says where its endpoint goes', async () => {
    const steps = production({ url: null, envNames: null, billingEnvironment: null })
    const { exitCode } = await sync(rootDir, { environment: 'production' }, steps)

    expect(exitCode).toBe(2)
    expect(steps.sync).not.toHaveBeenCalled()
    expect(output()).toContain('the deployment could not be read')
    expect(output()).toContain('--webhook')
  })

  it('never takes the key in .env.local, which is development\'s: it stops before anything is written', async () => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', undefined)
    writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nBILLING_PROVIDER=stripe\nBILLING_ACCESS_TOKEN=key_of_development\n')
    const steps = production()
    const { exitCode } = await sync(rootDir, { environment: 'production' }, steps)

    expect(exitCode).toBe(3)
    expect(steps.sync).not.toHaveBeenCalled()
    expect(output()).toContain('BILLING_ACCESS_TOKEN is not set in this shell (the one in .env.local is development\'s')
    expect(output()).not.toContain('key_of_development')
    // The sandbox still reads it there.
    const syncAdapter = providerSync()
    expect((await sync(rootDir, { environment: 'sandbox' }, deps({ syncAdapter, deployment: { billingProvider: 'stripe' } }))).exitCode).toBe(0)
    expect(syncAdapter).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ accessToken: 'key_of_development', provider: 'stripe' }))
  })

  it('refuses a dev or preview deploy key, which would put the secret on that deployment', async () => {
    for (const key of ['dev:brave-fox-123|secret', 'preview:team:app|secret']) {
      vi.stubEnv('CONVEX_DEPLOY_KEY', key)
      const steps = production()
      const { exitCode } = await sync(rootDir, { environment: 'production' }, steps)
      expect(exitCode).toBe(2)
      expect(steps.readDeployment).not.toHaveBeenCalled()
      expect(steps.sync).not.toHaveBeenCalled()
    }
    expect(output()).toContain('CONVEX_DEPLOY_KEY is a dev deployment key')
  })
})

describe('billing sync — the deployment written', () => {
  it('syncs the test catalog for a demo\'s production deployment, as `--prod --env sandbox` asks', async () => {
    const steps = deps({ confirm: vi.fn(async () => {}) })
    expect((await sync(rootDir, { environment: 'sandbox', production: true }, steps)).exitCode).toBe(0)
    expect(steps.readDeployment).toHaveBeenCalledWith(rootDir, true)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ environment: 'sandbox' }))
    expect(steps.confirm).toHaveBeenCalledOnce()
  })

  it('asks before any write of production, `--env production` among them, and before no dry run', async () => {
    const confirm = vi.fn(async () => {
      throw refusal('not confirmed')
    })
    const steps = deps({ confirm })
    expect((await sync(rootDir, { environment: 'production' }, steps)).exitCode).toBe(2)
    expect(steps.sync).not.toHaveBeenCalled()
    expect((await sync(rootDir, { environment: 'production', dryRun: true }, deps({ confirm }))).exitCode).toBe(0)
    expect(confirm).toHaveBeenCalledOnce()
  })

  it('takes --prod for production\'s catalog and deployment, confirmed with --yes', async () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => {})
    const run = async (...flags: string[]) => {
      print.mockClear()
      await runCommand(billingSync, { rawArgs: ['--cwd', rootDir, '--json', ...flags] })
      process.exitCode = undefined
      return JSON.parse(String(print.mock.calls[0]![0])) as { deployment: unknown, errors: Array<{ code: string, message: string }> }
    }
    expect((await run('--prod')).errors).toEqual([expect.objectContaining({ code: 'unconfirmed' })])
    // A dev key cannot write production: refused before anything is read, so the flags' meaning shows without a deployment.
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:brave-fox-123|secret')
    for (const flags of [['--prod', '--yes'], ['--prod', '--env', 'sandbox', '--yes']]) {
      const { deployment, errors } = await run(...flags)
      expect(deployment, flags.join(' ')).toEqual({ kind: 'production' })
      expect(errors[0]!.message, flags.join(' ')).toContain('instead of production')
    }
  })
})

describe('billing sync — the environment', () => {
  it('repeats an unknown --env back', async () => {
    const typed = deps()
    expect((await sync(rootDir, { environment: 'staging' }, typed)).exitCode).toBe(2)
    expect(output()).toContain('unknown billing environment \'staging\'')
    expect(typed.sync).not.toHaveBeenCalled()
  })

  it('bills in the environment the deployment says when no --env does: production only on production', async () => {
    for (const [deployed, bills] of [[null, 'sandbox'], ['development', 'sandbox'], ['preview', 'sandbox'], ['sandbox', 'sandbox'], ['production', 'production']] as const) {
      deployedEnvironment = deployed
      // The deploy key names production, the only deployment a production sync may write.
      if (bills === 'production') vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:prod-slug-42|secret')
      else vi.unstubAllEnvs()
      vi.stubEnv('BILLING_ACCESS_TOKEN', 'polar_oat_test')
      const steps = deps({ deployment: { url: 'https://prod-slug-42.convex.cloud', billingEnvironment: bills } })
      const { exitCode } = await sync(rootDir, {}, steps)
      expect(exitCode, String(deployed)).toBe(0)
      expect(steps.sync, String(deployed)).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ environment: bills }))
    }
  })

  it('lets --env decide, and asks the deployment nothing for a production sync', async () => {
    deployedEnvironment = 'production'
    const steps = deps()
    await sync(rootDir, { environment: 'sandbox' }, steps)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ environment: 'sandbox' }))
    expect(steps.readEnvironment).not.toHaveBeenCalled()
    const production = deps({ deployment: { url: 'https://prod-slug-42.convex.cloud' } })
    await sync(rootDir, { environment: 'production' }, production)
    expect(production.readEnvironment).not.toHaveBeenCalled()
  })
})

describe('billing sync — a sandbox sync and the deploy key', () => {
  // The Convex CLI follows the key whatever the flags say: a production key
  // would get the sandbox secret, a project key would pick a deployment of
  // its own.
  it.each([
    ['a production key', 'prod:prod-slug-42|secret'],
    ['a legacy key, which is a production one', 'legacy-admin-key-without-type'],
    ['a project key', 'project:team:app|secret'],
  ])('refuses %s', async (_label, key) => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', key)
    const steps = deps()
    const { exitCode } = await sync(rootDir, {}, steps)

    expect(exitCode).toBe(2)
    expect(steps.readDeployment).not.toHaveBeenCalled()
    expect(steps.sync).not.toHaveBeenCalled()
    expect(output()).toContain('Unset it for a sandbox sync')
  })

  it('lets a demo or staging deployment take a sandbox sync with its own production key', async () => {
    // The deployment's BACKEND_ENVIRONMENT is sandbox: the sandbox is what it bills in.
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:prod-slug-42|secret')
    deployedEnvironment = 'sandbox'
    const steps = deps({ deployment: { url: 'https://prod-slug-42.convex.cloud' } })
    const { exitCode } = await sync(rootDir, { environment: 'sandbox' }, steps)
    expect(exitCode).toBe(0)
    expect(steps.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ environment: 'sandbox' }))
    // Any other value on that deployment keeps the refusal, and so does a project key.
    for (const [environment, key] of [['production', 'prod:prod-slug-42|secret'], [null, 'prod:prod-slug-42|secret'], ['sandbox', 'project:team:app|secret']] as const) {
      deployedEnvironment = environment
      vi.stubEnv('CONVEX_DEPLOY_KEY', key)
      const refused = deps()
      expect((await sync(rootDir, { environment: 'sandbox' }, refused)).exitCode, `${environment} ${key}`).toBe(2)
      expect(refused.sync).not.toHaveBeenCalled()
    }
  })

  it('refuses a production key kept in .env.local too', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOY_KEY=prod:prod-slug-42|secret\n')
    const { exitCode } = await sync(rootDir, {}, deps())
    expect(exitCode).toBe(2)
  })

  it('goes ahead with a dev key, writing the deployment it names', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:demo-slug-1|secret')
    const steps = deps()
    const { exitCode } = await sync(rootDir, {}, steps)
    expect(exitCode).toBe(0)
    expect(steps.setEnv).toHaveBeenCalled()
  })
})

describe('billing sync — the id map', () => {
  it('writes the id map the deployment sells from, and runs nothing on the deployment for products', async () => {
    const steps = deps()
    const { data: report } = await sync(rootDir, { webhook: 'off' }, steps)

    expect(report).not.toHaveProperty('products')
    expect(existsSync(join(rootDir, 'backend/billing.generated.ts'))).toBe(true)
    expect(readFileSync(report!.generated!, 'utf8')).toContain('sandbox')
  })

  // Which products are this app's, beside another's on the same organization.
  it('hands the sync the ids the last one wrote for the environment', async () => {
    const ids = { products: { pro: 'prod_ours' }, meters: {} }
    await sync(rootDir, { webhook: 'off' }, deps({ sync: vi.fn(async () => ({ log: [], ids })) }))
    const next = deps()
    await sync(rootDir, { webhook: 'off' }, next)
    expect(next.sync).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ provider: 'polar', previous: ids }))
  })

  // `deploy` pushes the backend again only when the map changed: a deployment reads the one it was pushed with.
  it('reports the id map as written only when its ids changed', async () => {
    expect((await sync(rootDir, { webhook: 'off' }, deps())).data?.generated).toMatch(/billing\.generated\.ts$/)
    expect((await sync(rootDir, { webhook: 'off' }, deps())).data?.generated).toBeNull()
    expect(output()).toContain('holds these ids already')
  })

  it('writes nothing on a dry run', async () => {
    const steps = deps({ sync: vi.fn(async () => ({ log: [], ids: { products: {}, meters: {} } })) })
    const { data: report } = await sync(rootDir, { dryRun: true }, steps)

    expect(report).toMatchObject({ generated: null })
    expect(steps.setEnv).not.toHaveBeenCalled()
    expect(existsSync(join(rootDir, 'backend/billing.generated.ts'))).toBe(false)
  })

  it('keeps the other environment\'s ids when it rewrites the id map', async () => {
    writeFileSync(join(rootDir, 'backend/billing.generated.ts'), 'export const catalog = { production: { products: { pro: \'prod_live\' }, meters: {} } }\n')
    const { data: report } = await sync(rootDir, { webhook: 'off' }, deps())

    const written = readFileSync(report!.generated!, 'utf8')
    expect(written).toContain('sandbox')
    expect(written).toContain('prod_live')
  })

  it('reads a 0.6 id map as Polar\'s, and keeps every other provider\'s ids when one provider\'s sync rewrites it (review of A3b1)', async () => {
    writeFileSync(join(rootDir, 'backend/billing.generated.ts'), 'export const catalog = { sandbox: { products: { pro: \'polar_sandbox\' }, meters: {} } }\n')
    vi.stubEnv('BILLING_PROVIDER', 'dodo')
    const syncAdapter = vi.fn(async () => ({ log: [], ids: { products: { pro: 'pdt_1' }, meters: {} } }))
    const result = await sync(rootDir, { webhook: 'off' }, deps({ syncAdapter }))
    expect(result.errors).toEqual([])
    const { loadGenerated } = await import('../../src/cli/billing/generated')
    expect(await loadGenerated(rootDir)).toEqual({ sandbox: { polar: { products: { pro: 'polar_sandbox' }, meters: {} }, dodo: { products: { pro: 'pdt_1' }, meters: {} } } })
  })

  // Two branches that each ran `billing sync` leave conflict markers behind.
  it('refuses an id map that does not load, before the provider hears of anything, and leaves it as it was', async () => {
    const broken = 'export const catalog = {\n<<<<<<< HEAD\n  sandbox: { products: {}, meters: {} },\n=======\n  production: { products: { pro: \'prod_live\' }, meters: {} },\n>>>>>>> other\n}\n'
    writeFileSync(join(rootDir, 'backend/billing.generated.ts'), broken)
    const steps = deps()
    const { exitCode, data: report } = await sync(rootDir, { webhook: 'off' }, steps)

    expect(exitCode).toBe(2)
    expect(report).toBeNull()
    expect(steps.sync).not.toHaveBeenCalled()
    expect(steps.setEnv).not.toHaveBeenCalled()
    expect(readFileSync(join(rootDir, 'backend/billing.generated.ts'), 'utf8')).toBe(broken)
    expect(output()).toContain('billing.generated.ts does not load')
    expect(output()).toContain('delete it to start over')
  })
})

describe('its contract', () => {
  it('declares what it may change, what --json prints and its exit codes', () => {
    const contract = COMMAND_CONTRACTS.get('billing sync')!
    expect(contract.sideEffects).toEqual(['writes provider accounts', 'writes project files', 'writes the dev deployment'])
    expect(contract.byFlag).toEqual({ '--prod --yes': ['writes provider accounts', 'writes project files', 'writes production'] })
    expect(Object.keys(contract.exitCodes!)).toEqual(['0', '1', '2', '3', '4'])
    expect(billingSync.args).toHaveProperty('json')
    expect(billingSync.args).toHaveProperty('force')
  })

  it('is stated on the CLI page: side effects, every exit code and every flag', () => {
    const page = readFileSync(new URL('../../website/content/docs/10.reference/09.cli/index.md', import.meta.url), 'utf8')
    const section = page.slice(page.indexOf('## `billing sync`'))
    expect(section).toContain('**Side effects:**')
    for (const code of Object.keys(COMMAND_CONTRACTS.get('billing sync')!.exitCodes!)) expect(section).toContain(`\`${code}\``)
    for (const flag of Object.keys(billingSync.args as Record<string, unknown>).filter(flag => !['cwd', 'json', 'yes', 'dry-run'].includes(flag))) expect(section).toContain(`| \`--${flag}`)
  })
})

describe('billing sync on an app upgraded from 0.6 (review of A3b1)', () => {
  // What 0.6 sold on Stripe, Dodo and Creem: products made in the provider's dashboard, their ids kept by hand.
  const SIXTH = {
    stripe: { studio: 'price_studio06', credits100: 'price_pack06' },
    dodo: { studio: 'pdt_studio06', credits100: 'pdt_pack06' },
    creem: { studio: 'prod_studio06', credits100: 'prod_pack06' },
  } as const
  const CATALOG = `export default {
  currency: 'usd',
  meters: { credits: {} },
  plans: { studio: { name: 'Studio', prices: { month: 1200 } } },
  packs: { credits100: { name: '100 credits', price: 500, credits: { meter: 'credits', units: 100 } } },
}
`

  /** The provider's catalog as 0.6 left it: the dashboard's products, none with a catalog key; each write recorded and applied. */
  function dashboard(provider: keyof typeof SIXTH) {
    const ids = SIXTH[provider]
    const held: ProviderProduct[] = [
      { id: ids.studio, key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1200 }], trialDays: null },
      { id: ids.credits100, key: null, name: '100 credits', archived: false, interval: null, prices: [{ currency: 'usd', amount: 500 }], trialDays: null },
    ]
    const writes: string[] = []
    const client = {
      catalog: {
        list: async () => held.map(product => ({ ...product })),
        upsert: async (product: ProviderProduct) => {
          writes.push(`upsert ${product.key} ${product.id ?? 'new'}`)
          const id = product.id ?? `made_${product.key}`
          const written = { ...product, id, archived: false }
          held.splice(held.findIndex(each => each.id === id) >>> 0, 1, written)
          return written
        },
        archive: async () => {},
      },
    } as unknown as BillingProvider
    return { client, writes }
  }

  function sixthApp(products: string) {
    writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), CATALOG)
    writeFileSync(join(rootDir, 'backend/billing.products.ts'), `import type { CommerceConfig } from 'nuxt-backend/billing'\n\nexport const products: CommerceConfig['products'] = ${products}\n`)
  }

  for (const provider of ['stripe', 'dodo', 'creem'] as const) {
    it(`${provider}: adopts the products billing.products.ts names, gives them the catalog key, and deletes the file once its ids are in billing.generated.ts`, async () => {
      sixthApp(JSON.stringify({ sandbox: SIXTH[provider], production: {} }))
      vi.stubEnv('BILLING_PROVIDER', provider)
      const { client, writes } = dashboard(provider)
      const syncAdapter = vi.fn((catalog: Parameters<typeof syncAdapterCatalog>[0], options: Parameters<typeof syncAdapterCatalog>[1]) => syncAdapterCatalog(catalog, options, client))
      const result = await sync(rootDir, { webhook: 'off' }, deps({ syncAdapter }))
      expect(result.exitCode).toBe(0)
      // The same products, never a second of each: every subscriber on them carries over.
      expect(writes).toEqual([`upsert studio ${SIXTH[provider].studio}`, `upsert credits100 ${SIXTH[provider].credits100}`])
      const { loadGenerated } = await import('../../src/cli/billing/generated')
      expect((await loadGenerated(rootDir)).sandbox?.[provider]?.products).toEqual(SIXTH[provider])
      expect(existsSync(join(rootDir, 'backend/billing.products.ts'))).toBe(false)
      expect(output()).toContain('Deleted')
      // The next run finds them by the key they now carry, with no file to adopt from.
      writes.length = 0
      await sync(rootDir, { webhook: 'off' }, deps({ syncAdapter }))
      expect(writes).toEqual([])
      expect((await loadGenerated(rootDir)).sandbox?.[provider]?.products).toEqual(SIXTH[provider])
    })
  }

  it('keeps billing.products.ts while an environment it holds ids for is not synced, and says which', async () => {
    sixthApp(JSON.stringify({ sandbox: SIXTH.dodo, production: { studio: 'pdt_live06' } }))
    vi.stubEnv('BILLING_PROVIDER', 'dodo')
    const { client } = dashboard('dodo')
    await sync(rootDir, { webhook: 'off' }, deps({ syncAdapter: (catalog, options) => syncAdapterCatalog(catalog, options, client) }))
    expect(existsSync(join(rootDir, 'backend/billing.products.ts'))).toBe(true)
    expect(output()).toContain('no dodo ids for production yet. Run `npx nuxt-backend billing sync --prod --yes`')
  })

  it('on Stripe, adopts a repriced 0.6 price once: the next run, the file still there for production, finds the new price by its key and writes nothing (re-review of A3b1)', async () => {
    // Stripe as it is: a price cannot change, so a new one takes the lookup key over (transfer_lookup_key) and the old one is archived.
    const held: ProviderProduct[] = [{ id: 'price_studio06', key: null, name: 'Studio', archived: false, interval: 'month', prices: [{ currency: 'usd', amount: 1000 }], trialDays: null }]
    const writes: string[] = []
    let made = 0
    const client = {
      catalog: {
        list: async () => held.map(product => ({ ...product })),
        upsert: async ({ id, ...product }: ProviderProduct) => {
          writes.push(`upsert ${product.key} ${id ?? 'new'}`)
          const was = held.find(each => each.id === id)
          const same = was && !was.archived && was.prices[0]?.amount === product.prices[0]?.amount && was.interval === product.interval
          for (const each of held) if (each.key === product.key && each.id !== id) each.key = null
          if (same) return Object.assign(was, { key: product.key, name: product.name })
          if (was) was.archived = true
          const written = { ...product, id: `price_new${++made}`, archived: false }
          held.push(written)
          return written
        },
        archive: async (id: string) => {
          writes.push(`archive ${id}`)
          held.find(each => each.id === id)!.archived = true
        },
      },
    } as unknown as BillingProvider
    sixthApp(JSON.stringify({ sandbox: { studio: 'price_studio06' }, production: { studio: 'price_live06' } }))
    vi.stubEnv('BILLING_PROVIDER', 'stripe')
    const run = () => sync(rootDir, { webhook: 'off' }, deps({ syncAdapter: (catalog, options) => syncAdapterCatalog(catalog, options, client) }))
    await run()
    expect(writes.filter(write => write.startsWith('upsert studio'))).toEqual(['upsert studio price_studio06'])
    const { loadGenerated } = await import('../../src/cli/billing/generated')
    expect((await loadGenerated(rootDir)).sandbox?.stripe).toMatchObject({ products: { studio: 'price_new1' }, superseded: { price_studio06: 'studio' } })
    expect(existsSync(join(rootDir, 'backend/billing.products.ts'))).toBe(true)
    writes.length = 0
    await run()
    expect(writes).toEqual([])
    expect(held.filter(each => each.key === 'studio').map(each => each.id)).toEqual(['price_new1'])
    expect((await loadGenerated(rootDir)).sandbox?.stripe?.products.studio).toBe('price_new1')
  })

  it('names a key of the file the catalog no longer sells, which keeps it, and how to finish (re-review of A3b1)', async () => {
    sixthApp(JSON.stringify({ sandbox: { ...SIXTH.dodo, legacy: 'pdt_legacy06' } }))
    vi.stubEnv('BILLING_PROVIDER', 'dodo')
    const { client } = dashboard('dodo')
    await sync(rootDir, { webhook: 'off' }, deps({ syncAdapter: (catalog, options) => syncAdapterCatalog(catalog, options, client) }))
    expect(existsSync(join(rootDir, 'backend/billing.products.ts'))).toBe(true)
    expect(output()).toContain('sandbox legacy (pdt_legacy06) names nothing billing.catalog.ts sells')
    expect(output()).toContain('remove that key from the file, or delete the file')
    expect(output()).not.toContain('Run `npx nuxt-backend billing sync')
  })

  it('refuses a billing.products.ts that does not load, before the provider hears of anything', async () => {
    sixthApp('{ sandbox: <<<<<<< HEAD }')
    vi.stubEnv('BILLING_PROVIDER', 'creem')
    const syncAdapter = vi.fn()
    const result = await sync(rootDir, {}, deps({ syncAdapter }))
    expect(result.exitCode).toBe(2)
    expect(result.errors).toMatchObject([{ message: expect.stringContaining('billing.products.ts does not load') }])
    expect(syncAdapter).not.toHaveBeenCalled()
  })

  it('takes --adopt over the file, and on a dry run deletes nothing', async () => {
    sixthApp(JSON.stringify({ sandbox: SIXTH.dodo }))
    vi.stubEnv('BILLING_PROVIDER', 'dodo')
    const options = vi.fn(async (_catalog: unknown, given: Parameters<typeof syncAdapterCatalog>[1]) => ({ log: [], ids: { products: {}, meters: {} }, given }))
    await sync(rootDir, { dryRun: true, adopt: 'studio=pdt_other' }, deps({ syncAdapter: options }))
    expect(options.mock.calls[0]![1].adopt).toEqual({ studio: 'pdt_other', credits100: 'pdt_pack06' })
    expect(existsSync(join(rootDir, 'backend/billing.products.ts'))).toBe(true)
  })
})
