import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deployKeyOf } from '../../src/cli/deploy'
import { buildCmd, runBuild } from '../../src/cli/deploy/build'
import { EMAIL_WEBHOOK_EVENTS, ensureEmailWebhook, type EmailWebhookClient } from '../../src/cli/deploy/email-webhook'
import { buildCommandAdvice, deployHost, vercelEnvNames, vercelListsDeployment, type DeployHost } from '../../src/cli/deploy/host'
import { packageManagerOf, type PackageManager } from '../../src/cli/deploy/package-manager'
import { migrationsOutcome, productionOrigin, runDeploy, type DeployDeps, type DeployReport } from '../../src/cli/deploy/run'
import { ensureUsageWarnings, type UsageLimitsClient } from '../../src/cli/deploy/usage-warnings'
import type { DeploymentMigrations } from '../../src/cli/upgrade/data'
import { PACKAGE_MIGRATIONS, type PackageMigrationStatus } from '../../src/convex/core/package-migrations'
import { EMAIL_EVENTS } from 'nuxt-backend/email'
import type { Stage } from '../../src/convex/core/environment'
import { finding } from '../../src/diagnostics/findings'
import { type DeploymentUsageLimit, type UsageWarning, usageWarnings } from '../../src/monitoring'
import { ended } from '../helpers/cli-outcome'

// `nuxt-backend deploy` against stand-ins for Convex, Vercel and the two
// providers: what each step writes, what a second run leaves alone, and that
// no value it handles is ever printed.

const PROD_URL = 'https://happy-otter-123.convex.cloud'
const BILLING_TOKEN = 'polar_oat_secret-token'
const EMAIL_KEY = 're_secret-key'
const WEBHOOK_SECRET = 'whsec_secret'
const DEPLOY_KEY = 'prod:happy-otter-123|secret-deploy-key'

/** No account deletion lost its call. */
const NONE_LOST: DeploymentMigrations['erasures'] = { state: 'none', deletions: 0, due: 0, retries: 0, sweeps: [] }

/** Production's migrations, each in `state` (a failed one with its error). */
function migrated(state: PackageMigrationStatus['state'] = 'done', erasures = NONE_LOST): DeploymentMigrations {
  const overall = state === 'done' ? 'done' : state === 'failed' ? 'failed' : state
  return {
    data: { deployment: 'production', state: overall, migrations: PACKAGE_MIGRATIONS.map(({ name, since, does }) => ({ name, since, does, state, processed: 0, ...(state === 'failed' ? { error: 'a row did not parse' } : {}) })) },
    erasures,
  }
}

/** What the migrations report when production did not answer `migrations:status`: failed under --prod, with none of them read. */
function unanswered(): DeploymentMigrations {
  return {
    data: { deployment: 'production', state: 'failed', reason: 'the production deployment did not answer: convex run timed out', migrations: PACKAGE_MIGRATIONS.map(({ name, since, does }) => ({ name, since, does, state: 'pending', processed: 0 })) },
    erasures: { ...NONE_LOST, state: 'failed', reason: 'the production deployment\'s account deletions could not be read' },
  }
}

/** A production deployment in memory: its env, and every call the run made. */
function fakeProduction({ exists = true, names = [] as string[], environment = undefined as Stage | null | undefined } = {}) {
  const env = new Map<string, string>(names.map(name => [name, 'kept']))
  if (environment !== undefined) env.set('BACKEND_ENVIRONMENT', environment ?? 'unreadable')
  let created = exists
  const calls = { create: 0, push: 0, keys: 0, set: [] as string[] }
  return {
    env,
    calls,
    backend: {
      envNames: async () => created ? [...env.keys()] : null,
      environment: async () => {
        const value = env.get('BACKEND_ENVIRONMENT')
        return value === 'unreadable' ? null : (value as Stage)
      },
      create: async () => {
        calls.create++
        created = true
      },
      setEnv: async (name: string, value: string) => {
        calls.set.push(name)
        env.set(name, value)
      },
      push: async () => {
        calls.push++
        return null
      },
      url: async () => created ? PROD_URL : null,
      createDeployKey: async () => {
        calls.keys++
        return DEPLOY_KEY
      },
    },
  }
}

function fakeHost(kind: DeployHost['kind'] = 'vercel', names: string[] = [], live: boolean | null = false) {
  const added = new Map<string, string>()
  const host: DeployHost = {
    kind,
    envNames: async () => kind === 'vercel' ? [...names, ...added.keys()] : null,
    isLive: async () => live,
    addEnv: async (name, value) => {
      added.set(name, value)
    },
  }
  return { host, added }
}

function deps(production: ReturnType<typeof fakeProduction>, overrides: Partial<DeployDeps> = {}) {
  const printed: string[] = []
  const billingSync = vi.fn<DeployDeps['billingSync']>(async options => ({
    errors: [],
    data: {
      environment: options.environment as 'sandbox' | 'production',
      log: [],
      generated: null,
      webhook: { url: 'https://happy-otter-123.convex.site/billing/events', action: 'created', secret: 'stored' },
    },
  }))
  const emailWebhook = vi.fn<DeployDeps['emailWebhook']>(async (_key, _url, { dryRun }) => dryRun ? { action: 'would-create' } : { action: 'created', secret: WEBHOOK_SECRET })
  const doctor = vi.fn<DeployDeps['doctor']>(async () => [finding('site-https', 'pass', 'HTTPS.'), finding('bot-protection', 'warn', 'No bot check is live.', 'Set the proof secret.')])
  const emailSync = vi.fn<NonNullable<DeployDeps['emailSync']>>(async () => ({
    dryRun: false,
    key: 'full',
    topics: 1,
    log: [{ kind: 'topic', key: 'productNews', action: 'created' }],
    webhook: { url: null, action: 'skipped', missingEvents: [] },
    senders: [],
    region: { expected: null, actual: null },
    postalAddress: true,
  }) as never)
  const migrate = vi.fn<NonNullable<DeployDeps['migrate']>>(async () => migrated())
  const value: DeployDeps = {
    backend: production.backend,
    host: fakeHost().host,
    env: { SITE_URL: 'https://app.example.com', BILLING_ACCESS_TOKEN: BILLING_TOKEN, EMAIL_API_KEY: EMAIL_KEY },
    billingSync,
    emailWebhook,
    emailSync,
    migrate,
    doctor,
    buildAdvice: null,
    botCheck: true,
    print: line => printed.push(line),
    ...overrides,
  }
  return { deps: value, printed, billingSync, emailWebhook, emailSync, migrate, doctor }
}

/** A person at a terminal, answering the question whether to create production. */
const createAnswer = (answer: string) => vi.fn(async (question: string) => question.includes('Create the project\'s production deployment') ? answer : '')

/** A run as the command ends it. */
async function deployed(...args: Parameters<typeof runDeploy>) {
  const { data, ...end } = await ended(runDeploy(...args))
  return { ...end, report: data! }
}

const outcomes = (report: DeployReport) => Object.fromEntries(report.steps.map(step => [step.id, step.outcome]))

describe('nuxt-backend deploy', () => {
  it('takes a project with no production deployment to a passing doctor --prod', async () => {
    const production = fakeProduction({ exists: false })
    const { host, added } = fakeHost()
    const run = deps(production, { host, ask: createAnswer('y') })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)

    expect(exitCode).toBe(0)
    expect(production.calls.create).toBe(1)
    expect(outcomes(report)).toEqual({
      'deployment': 'done',
      'environment': 'done',
      'auth-secret': 'done',
      'site-url': 'done',
      'billing-token': 'done',
      'email-key': 'done',
      'protection-secret': 'done',
      'backend': 'done',
      'billing-catalog': 'done',
      'data-migrations': 'done',
      'email-webhook': 'done',
      'email-sync': 'done',
      'app-env': 'done',
      'gate': 'done',
    })
    // Production's own email sync made the declared topic, after the backend that declares it went up.
    expect(run.emailSync).toHaveBeenCalledWith({ dryRun: false })
    expect(report.steps.find(step => step.id === 'email-sync')!.detail).toBe('made topic productNews')
    expect(production.env.get('BACKEND_ENVIRONMENT')).toBe('production')
    expect(production.env.get('SITE_URL')).toBe('https://app.example.com')
    expect(production.env.get('AUTH_SECRET')).toMatch(/^[\w+/]{43}=$/)
    expect(production.env.get('EMAIL_WEBHOOK_SECRET')).toBe(WEBHOOK_SECRET)
    // The backend goes up before the steps that call it.
    expect(production.calls.push).toBe(1)
    expect(run.billingSync).toHaveBeenCalledWith({ environment: 'production', production: true, accessToken: BILLING_TOKEN, dryRun: false })
    expect(run.emailWebhook).toHaveBeenCalledWith(EMAIL_KEY, 'https://happy-otter-123.convex.site/email/events', { dryRun: false })
    // The app's half: the backend URL, a deploy key for its build, and the same proof secret as production's.
    expect([...added.keys()]).toEqual(['PROTECTION_PROOF_SECRET', 'NUXT_PUBLIC_BACKEND_URL', 'CONVEX_DEPLOY_KEY'])
    expect(added.get('NUXT_PUBLIC_BACKEND_URL')).toBe(PROD_URL)
    expect(added.get('CONVEX_DEPLOY_KEY')).toBe(DEPLOY_KEY)
    expect(added.get('PROTECTION_PROOF_SECRET')).toBe(production.env.get('PROTECTION_PROOF_SECRET'))
    // What the gate names: production's gaps in protection.
    expect(run.printed.join('\n')).toContain('⚠ Bot protection: No bot check is live.')
    expect(report.doctor).toEqual({ pass: 1, warn: 1, fail: 0, failing: [] })
  })

  it('names what is left to do for a sender\'s domain that is not verified: the link to open, or the command that prints the records', async () => {
    const detail = async (sender: object, log: object[] = []) => {
      const run = deps(fakeProduction({ exists: true }))
      const plain = await run.emailSync({ dryRun: false })
      run.emailSync.mockResolvedValue({ ...plain, log, senders: [{ variable: 'EMAIL_FROM', domain: 'mail.panels.example', region: 'eu-west-1', dmarc: null, ...sender }] } as never)
      const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
      return report.steps.find(step => step.id === 'email-sync')
    }
    const made = [{ kind: 'domain', key: 'mail.panels.example', action: 'created' }]
    expect(await detail({ status: 'pending', dns: { host: 'Cloudflare', links: ['https://dns.example/apply'] } }, made)).toMatchObject({
      outcome: 'done',
      detail: 'made domain mail.panels.example. mail.panels.example is not verified yet: open this link and approve its DNS records at Cloudflare: https://dns.example/apply',
    })
    expect(await detail({ status: 'pending', dns: { records: [] } })).toMatchObject({
      outcome: 'unchanged',
      detail: '1 topic, every one in place. mail.panels.example is not verified yet: npx nuxt-backend email sync --prod --yes prints the DNS records to add',
    })
    // A domain the provider refused was not made.
    expect(await detail({ status: 'absent' }, [{ kind: 'domain', key: 'mail.panels.example', action: 'drift', note: 'not added: Your plan includes 1 domain.' }])).toMatchObject({
      outcome: 'unchanged',
      detail: '1 topic, every one in place. domain mail.panels.example: not added: Your plan includes 1 domain.',
    })
    expect((await detail({ status: 'verified' }))!.detail).toBe('1 topic, every one in place')
  })

  it('prints no value it handles', async () => {
    const production = fakeProduction({ exists: false })
    const run = deps(production, { ask: createAnswer('yes') })
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    const output = `${run.printed.join('\n')}\n${JSON.stringify(report)}`
    for (const secret of [BILLING_TOKEN, EMAIL_KEY, WEBHOOK_SECRET, DEPLOY_KEY, production.env.get('AUTH_SECRET')!, production.env.get('PROTECTION_PROOF_SECRET')!]) {
      expect(output).not.toContain(secret)
    }
  })

  it('changes nothing that is already right on a second run', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL', 'BILLING_ACCESS_TOKEN', 'EMAIL_API_KEY', 'EMAIL_WEBHOOK_SECRET', 'PROTECTION_PROOF_SECRET'], environment: 'production' })
    const { host, added } = fakeHost('vercel', ['NUXT_PUBLIC_BACKEND_URL', 'CONVEX_DEPLOY_KEY', 'PROTECTION_PROOF_SECRET'])
    const run = deps(production, { host, emailWebhook: async () => ({ action: 'exists', secret: WEBHOOK_SECRET }) })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)

    expect(exitCode).toBe(0)
    expect(production.calls.set).toEqual([])
    expect(added.size).toBe(0)
    expect(production.calls.keys).toBe(0)
    for (const id of ['deployment', 'environment', 'auth-secret', 'site-url', 'billing-token', 'email-key', 'protection-secret', 'email-webhook', 'app-env'] as const) {
      expect(report.steps.find(step => step.id === id)?.outcome, id).toBe('unchanged')
    }
  })

  // A production deployment that does not answer may exist: a second one made the default would split the project.
  it('creates no production deployment unless a person says the project has none', async () => {
    for (const ask of [undefined, createAnswer(''), createAnswer('n')]) {
      const production = fakeProduction({ exists: false })
      const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, deps(production, ask ? { ask } : {}).deps)
      expect(exitCode).toBe(3)
      expect(production.calls.create).toBe(0)
      expect(report.steps.map(step => step.id)).toEqual(['deployment'])
      expect(report.steps[0]!.detail).toContain('npx convex deployment create --type prod --default')
    }
  })

  it('keeps a sandbox: deploy never makes a demo live on its own', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'sandbox' })
    const run = deps(production)
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(production.env.get('BACKEND_ENVIRONMENT')).toBe('sandbox')
    expect(report.environment).toBe('sandbox')
    expect(run.billingSync).toHaveBeenCalledWith(expect.objectContaining({ environment: 'sandbox', production: true }))
  })

  it('sets sandbox on purpose with --sandbox, and syncs to the test modes', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(production)
    const { report } = await deployed({ dryRun: false, sandbox: true }, run.deps)
    expect(production.env.get('BACKEND_ENVIRONMENT')).toBe('sandbox')
    expect(run.billingSync).toHaveBeenCalledWith(expect.objectContaining({ environment: 'sandbox' }))
    // The demo's visitors read their sign-in codes off the page: the dev inbox opts in.
    expect(production.env.get('EMAIL_DEV_INBOX')).toBe('1')
    expect(outcomes(report)['dev-inbox']).toBe('done')
  })

  it('publishes the dev inbox on a sandbox alone, and leaves one already set', async () => {
    const live = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const { report } = await deployed({ dryRun: false, sandbox: false }, deps(live).deps)
    expect(live.env.has('EMAIL_DEV_INBOX')).toBe(false)
    expect(outcomes(report)).not.toHaveProperty('dev-inbox')

    const demo = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL', 'EMAIL_DEV_INBOX'], environment: 'sandbox' })
    const again = await deployed({ dryRun: false, sandbox: true }, deps(demo).deps)
    expect(outcomes(again.report)['dev-inbox']).toBe('unchanged')
    expect(demo.calls.set).not.toContain('EMAIL_DEV_INBOX')
  })

  it('never guesses at a BACKEND_ENVIRONMENT it cannot read: it stops', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET'], environment: null })
    const run = deps(production)
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(1)
    expect(report.steps.map(step => step.id)).toEqual(['deployment', 'environment'])
    expect(production.calls.set).toEqual([])
  })

  it('changes nothing on a dry run, and says every step it would take', async () => {
    const production = fakeProduction({ exists: false })
    const { host, added } = fakeHost()
    const run = deps(production, { host })
    const { exitCode, report } = await deployed({ dryRun: true, sandbox: false }, run.deps)
    expect(exitCode).toBe(0)
    expect(production.calls).toEqual({ create: 0, push: 0, keys: 0, set: [] })
    expect(added.size).toBe(0)
    expect(run.doctor).not.toHaveBeenCalled()
    expect(run.billingSync).toHaveBeenCalledWith(expect.objectContaining({ dryRun: true }))
    expect(report.steps.every(step => step.outcome === 'planned' || step.outcome === 'skipped'), JSON.stringify(outcomes(report))).toBe(true)
  })

  it('never sets a provider\'s test key on a production that bills live, and takes it for a demo', async () => {
    const live = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(live, { env: { BILLING_ACCESS_TOKEN: 'sk_test_made_up' } })
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(outcomes(report)).toMatchObject({ 'billing-token': 'failed', 'billing-catalog': 'skipped' })
    expect(live.calls.set).not.toContain('BILLING_ACCESS_TOKEN')
    const demo = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'sandbox' })
    await deployed({ dryRun: false, sandbox: true }, deps(demo, { env: { BILLING_ACCESS_TOKEN: 'sk_test_made_up' } }).deps)
    expect(demo.calls.set).toContain('BILLING_ACCESS_TOKEN')
  })

  it('names a step that waits on a key only you hold, and skips it, without a terminal', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(production, { env: {} })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(0)
    expect(outcomes(report)).toMatchObject({ 'billing-token': 'skipped', 'email-key': 'skipped', 'billing-catalog': 'skipped', 'email-webhook': 'skipped' })
    expect(report.steps.find(step => step.id === 'billing-token')?.detail).toContain('BILLING_ACCESS_TOKEN')
    expect(run.billingSync).not.toHaveBeenCalled()
  })

  it('asks at a terminal for what the shell does not hold, a key without echo', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET'], environment: 'production' })
    const ask = vi.fn(async (question: string) => question.includes('SITE_URL') ? 'https://demo.example.com/' : question.includes('billing') ? BILLING_TOKEN : '')
    const run = deps(production, { env: {}, ask })
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(production.env.get('SITE_URL')).toBe('https://demo.example.com')
    expect(production.env.get('BILLING_ACCESS_TOKEN')).toBe(BILLING_TOKEN)
    expect(ask).toHaveBeenCalledWith(expect.stringContaining('production billing access token'), { secret: true })
    expect(outcomes(report)['email-key']).toBe('skipped')
  })

  it('refuses a SITE_URL production cannot take', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET'], environment: 'production' })
    const run = deps(production, { env: { SITE_URL: 'http://localhost:3000' } })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(1)
    expect(outcomes(report)).toMatchObject({ 'site-url': 'failed', 'backend': 'skipped' })
  })

  // Production refuses every code without a proof once it holds the secret.
  it('turns the bot check on only for an app that signs proofs: botid installed, not live yet, and its own half set first', async () => {
    const without = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const skipped = await deployed({ dryRun: false, sandbox: false }, deps(without, { botCheck: false }).deps)
    expect(skipped.report.steps.find(step => step.id === 'protection-secret')).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('npm install botid') })
    expect(without.env.has('PROTECTION_PROOF_SECRET')).toBe(false)

    const live = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const running = fakeHost('vercel', ['NUXT_PUBLIC_BACKEND_URL', 'CONVEX_DEPLOY_KEY'])
    const kept = await deployed({ dryRun: false, sandbox: false }, deps(live, { host: running.host }).deps)
    expect(kept.report.steps.find(step => step.id === 'protection-secret')).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('the app is live') })
    expect([live.env.has('PROTECTION_PROOF_SECRET'), running.added.has('PROTECTION_PROOF_SECRET')]).toEqual([false, false])
    // Half way through the steps for a live app: its own half is there, and removing it would undo them.
    const halfway = fakeHost('vercel', ['NUXT_PUBLIC_BACKEND_URL', 'CONVEX_DEPLOY_KEY', 'PROTECTION_PROOF_SECRET'])
    const waiting = await deployed({ dryRun: false, sandbox: false }, deps(live, { host: halfway.host }).deps)
    expect(waiting.report.steps.find(step => step.id === 'protection-secret')).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('set the same value on production') })
    expect(live.env.has('PROTECTION_PROOF_SECRET')).toBe(false)

    const refusing = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const host: DeployHost = { ...fakeHost().host, addEnv: () => Promise.reject(new Error('vercel env add: not logged in')) }
    const failed = await deployed({ dryRun: false, sandbox: false }, deps(refusing, { host }).deps)
    expect(outcomes(failed.report)['protection-secret']).toBe('failed')
    expect(refusing.env.has('PROTECTION_PROOF_SECRET')).toBe(false)
  })

  // A build with `deploy --build` leaves no backend URL in the host's env.
  it('reads whether the app is live from its deployments, and takes one it cannot read for live', async () => {
    for (const [live, said] of [[true, 'the app is live'], [null, 'could not be read']] as const) {
      const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
      const { host, added } = fakeHost('vercel', ['CONVEX_DEPLOY_KEY'], live)
      const { report } = await deployed({ dryRun: false, sandbox: false }, deps(production, { host }).deps)
      expect(report.steps.find(step => step.id === 'protection-secret')).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining(said) })
      expect([production.env.has('PROTECTION_PROOF_SECRET'), added.has('PROTECTION_PROOF_SECRET')]).toEqual([false, false])
    }
  })

  // A shell that loaded .env.local holds development's site URL.
  it.each([
    ['another deployment', 'https://lazy-lion-456.convex.site', 'lazy-lion-456'],
    ['this machine', 'http://127.0.0.1:3211', 'on this machine'],
  ])('registers no email webhook at a site URL of %s, and stores no secret', async (_case, site, said) => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL', 'EMAIL_WEBHOOK_SECRET'], environment: 'production' })
    const run = deps(production, { env: { SITE_URL: 'https://app.example.com', EMAIL_API_KEY: EMAIL_KEY, NUXT_PUBLIC_BACKEND_SITE_URL: site } })
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(report.steps.find(step => step.id === 'email-webhook')).toMatchObject({ outcome: 'failed', detail: expect.stringContaining(said) })
    expect(run.emailWebhook).not.toHaveBeenCalled()
    expect(production.env.get('EMAIL_WEBHOOK_SECRET')).toBe('kept')
  })

  it('names what to set on a host other than Vercel', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(production, { host: fakeHost('other').host })
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    const appEnv = report.steps.find(step => step.id === 'app-env')!
    expect(appEnv.outcome).toBe('skipped')
    expect(appEnv.detail).toContain(`NUXT_PUBLIC_BACKEND_URL=${PROD_URL}`)
    expect(appEnv.detail).toContain('CONVEX_DEPLOY_KEY')
    expect(outcomes(report)['protection-secret']).toBe('skipped')
    expect(production.calls.keys).toBe(0)
  })

  // The first push bundled the id map before the sync wrote production's ids
  // into it: without a second one, production prices nothing and starts no free plan.
  it('pushes the backend again when billing sync writes new ids, and says to commit them', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const generated = '/app/backend/billing.generated.ts'
    const run = deps(production)
    run.billingSync.mockImplementationOnce(async () => ({ errors: [], data: { environment: 'production', log: [], generated, webhook: { url: null, action: 'exists', secret: 'kept' } } }))
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(0)
    expect(production.calls.push).toBe(2)
    const ids = report.steps.find(step => step.id === 'billing-ids')!
    expect(ids.outcome).toBe('done')
    expect(ids.detail).toContain(`Commit ${generated}`)
    expect(report.steps.map(step => step.id).indexOf('billing-ids')).toBe(report.steps.map(step => step.id).indexOf('billing-catalog') + 1)
  })

  it('pushes once when the id map already held the ids, and leaves the push to the next run when the first could not go', async () => {
    const unchanged = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const first = await deployed({ dryRun: false, sandbox: false }, deps(unchanged).deps)
    expect(unchanged.calls.push).toBe(1)
    expect(first.report.steps.some(step => step.id === 'billing-ids')).toBe(false)

    const waiting = fakeProduction({ names: ['AUTH_SECRET'], environment: 'production' })
    const run = deps(waiting, { env: { BILLING_ACCESS_TOKEN: BILLING_TOKEN } })
    run.billingSync.mockImplementationOnce(async () => ({ errors: [], data: { environment: 'production', log: [], generated: '/app/backend/billing.generated.ts', webhook: { url: null, action: 'exists', secret: 'kept' } } }))
    const { report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(waiting.calls.push).toBe(0)
    expect(outcomes(report)).toMatchObject({ 'backend': 'skipped', 'billing-ids': 'skipped' })
  })

  it('fails when doctor --prod fails', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(production, { doctor: async () => [finding('site-https', 'fail', 'No HTTPS.', 'Serve the site over HTTPS.')] })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(1)
    expect(report.doctor).toEqual({ pass: 0, warn: 0, fail: 1, failing: ['site-https'] })
    expect(run.printed.join('\n')).toContain('✗ HTTPS and HSTS: No HTTPS.')
  })
})

describe('the data migrations on deploy', () => {
  it('run on production after the last push, and say what they did', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const run = deps(production)
    let pushedBefore = -1
    run.migrate.mockImplementationOnce(async () => {
      pushedBefore = production.calls.push
      return migrated()
    })
    const { exitCode, report } = await deployed({ dryRun: false, sandbox: false }, run.deps)
    expect(exitCode).toBe(0)
    expect(run.migrate).toHaveBeenCalledWith({ dryRun: false })
    expect(pushedBefore).toBe(1)
    const step = report.steps.find(entry => entry.id === 'data-migrations')!
    expect(step).toMatchObject({ capability: 'data', outcome: 'done', detail: 'every data migration done; every account deletion has its call' })
  })

  it('read where they stand on a dry run, and wait for a push that did not go', async () => {
    const production = fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' })
    const dry = deps(production)
    dry.migrate.mockImplementationOnce(async () => migrated('pending'))
    const planned = await deployed({ dryRun: true, sandbox: false }, dry.deps)
    expect(dry.migrate).toHaveBeenCalledWith({ dryRun: true })
    expect(planned.report.steps.find(step => step.id === 'data-migrations')).toMatchObject({ outcome: 'planned', detail: expect.stringContaining(`would run ${PACKAGE_MIGRATIONS[0]!.name}`) })

    const waiting = deps(fakeProduction({ names: ['AUTH_SECRET'], environment: 'production' }), { env: {} })
    const skipped = await deployed({ dryRun: false, sandbox: false }, waiting.deps)
    expect(outcomes(skipped.report)).toMatchObject({ 'backend': 'skipped', 'data-migrations': 'skipped' })
    expect(waiting.migrate).not.toHaveBeenCalled()
  })

  it('fail the deploy when one fails, naming it, and leave the rest running', async () => {
    const failing = deps(fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' }))
    failing.migrate.mockImplementationOnce(async () => migrated('failed'))
    const failed = await deployed({ dryRun: false, sandbox: false }, failing.deps)
    expect(failed.exitCode).toBe(1)
    expect(failed.report.steps.find(step => step.id === 'data-migrations')).toMatchObject({ outcome: 'failed', detail: expect.stringMatching(new RegExp(`^${PACKAGE_MIGRATIONS[0]!.name} failed \\(a row did not parse\\).*: fix it, then run npx nuxt-backend upgrade --prod --yes$`)) })
    // The gate still runs: the rest of the deploy is not held back.
    expect(failing.doctor).toHaveBeenCalled()
    expect(migrationsOutcome(migrated('running'), false)).toMatchObject({ outcome: 'done', detail: expect.stringContaining('still running on production\'s scheduler') })
  })

  it('say which account deletions were scheduled again, plan them on a dry run, and skip the step when production refuses', () => {
    const lost = { ...NONE_LOST, deletions: 2, due: 1, retries: 1 }
    const outcome = (erasures: DeploymentMigrations['erasures'], dryRun = false) => migrationsOutcome(migrated('done', erasures), dryRun)
    expect(outcome({ ...lost, state: 'rescheduled' })).toMatchObject({ outcome: 'done', detail: expect.stringContaining('; 2 account deletions and 1 erasure retry scheduled again') })
    expect(outcome({ ...lost, state: 'pending' }, true)).toMatchObject({ outcome: 'planned', detail: expect.stringContaining('1 account whose deletion date has passed is erased for good now; 1 account is erased on its deletion date') })
    expect(outcome({ ...NONE_LOST, state: 'needs-push', reason: 'older' }, true).detail).toContain('once the backend is pushed, the account deletions')
    expect(outcome({ ...lost, state: 'failed', reason: 'offline' })).toMatchObject({ outcome: 'skipped', detail: expect.stringMatching(/not all scheduled again \(offline\): .*upgrade --prod --yes/) })
  })

  it('skip the step, and fail nothing, when production does not answer them', async () => {
    const quiet = deps(fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' }))
    quiet.migrate.mockImplementationOnce(async () => unanswered())
    const run = await deployed({ dryRun: false, sandbox: false }, quiet.deps)
    expect(run.exitCode).toBe(0)
    expect(run.report.steps.find(step => step.id === 'data-migrations')).toMatchObject({ outcome: 'skipped', detail: 'the production deployment did not answer: convex run timed out: the deploy goes on; run npx nuxt-backend upgrade --prod --yes to finish them' })

    const throwing = deps(fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'], environment: 'production' }))
    throwing.migrate.mockRejectedValueOnce(new Error('convex run exited with code 1'))
    expect((await deployed({ dryRun: false, sandbox: false }, throwing.deps)).report.steps.find(step => step.id === 'data-migrations')).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('convex run exited with code 1') })

    expect(migrationsOutcome({ ...migrated(), data: { deployment: 'production', state: 'needs-push', reason: 'production runs an older backend', migrations: [] } }, false).outcome).toBe('skipped')
  })
})

describe('deploy --build', () => {
  const build = (env: Record<string, string>, names: string[] = [], packageManager: PackageManager = 'npm') => {
    const production = fakeProduction({ names })
    const convexDeploy = vi.fn(async () => 0)
    const migrate = vi.fn(async () => migrated())
    const printed: string[] = []
    return { production, convexDeploy, migrate, printed, run: () => runBuild({ backend: production.backend, convexDeploy, env, packageManager, migrate, print: line => printed.push(line) }) }
  }

  it('puts the env the first push needs on production, then ships both halves', async () => {
    const { production, convexDeploy, run } = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY, VERCEL_PROJECT_PRODUCTION_URL: 'panels.vercel.app' })
    expect(await run()).toBe(0)
    expect(production.calls.set).toEqual(['AUTH_SECRET', 'SITE_URL'])
    expect(production.env.get('SITE_URL')).toBe('https://panels.vercel.app')
    // BACKEND_ENVIRONMENT stays unset: every provider in its test mode until deploy makes the app live.
    expect(production.env.has('BACKEND_ENVIRONMENT')).toBe(false)
    expect(convexDeploy).toHaveBeenCalledWith(['deploy', '--cmd', 'npm run build', '--cmd-url-env-var-name', 'NUXT_PUBLIC_BACKEND_URL'])
  })

  it('leaves what production holds', async () => {
    const { production, run } = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    expect(await run()).toBe(0)
    expect(production.calls.set).toEqual([])
  })

  it('fills a preview\'s env inside the push, where the preview exists', async () => {
    const { production, convexDeploy, run } = build({ CONVEX_DEPLOY_KEY: 'preview:team:app|secret', VERCEL_BRANCH_URL: 'app-git-x.vercel.app' })
    expect(await run()).toBe(0)
    expect(production.calls.set).toEqual([])
    expect(convexDeploy).toHaveBeenCalledWith(['deploy', '--cmd', 'npx nuxt-backend env push --preview --site-url "https://$VERCEL_BRANCH_URL" && npm run build', '--cmd-url-env-var-name', 'NUXT_PUBLIC_BACKEND_URL'])
    expect(buildCmd(true, {})).toBe('npx nuxt-backend env push --preview && npm run build')
  })

  it('names a deployment made outside Git by its own URL', () => {
    expect(buildCmd(true, { VERCEL_URL: 'app-abc123.vercel.app' })).toBe('npx nuxt-backend env push --preview --site-url "https://$VERCEL_URL" && npm run build')
    expect(buildCmd(true, { VERCEL_URL: 'app-abc123.vercel.app', VERCEL_BRANCH_URL: 'app-git-x.vercel.app' })).toContain('"https://$VERCEL_BRANCH_URL"')
  })

  it('runs nothing after a preview\'s push for its products: it sells from the catalog and billing.generated.ts it carries', async () => {
    const { convexDeploy, printed, run } = build({ CONVEX_DEPLOY_KEY: 'preview:team:app|secret', BILLING_ACCESS_TOKEN: 'polar_oat_sandbox' })
    expect(await run()).toBe(0)
    expect(convexDeploy).toHaveBeenCalledWith(['deploy', '--cmd', 'npx nuxt-backend env push --preview && npm run build', '--cmd-url-env-var-name', 'NUXT_PUBLIC_BACKEND_URL'])
    expect(printed).toEqual([])
  })

  it.each([
    ['npm', 'npm run build', 'npx nuxt-backend env push --preview && npm run build'],
    ['pnpm', 'pnpm run build', 'pnpm exec nuxt-backend env push --preview && pnpm run build'],
    ['yarn', 'yarn run build', 'yarn nuxt-backend env push --preview && yarn run build'],
    ['bun', 'bun run build', 'bunx nuxt-backend env push --preview && bun run build'],
  ] as const)('builds a %s project with %s', async (manager, production, preview) => {
    const prod = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'], manager)
    expect(await prod.run()).toBe(0)
    expect(prod.convexDeploy).toHaveBeenCalledWith(['deploy', '--cmd', production, '--cmd-url-env-var-name', 'NUXT_PUBLIC_BACKEND_URL'])
    expect(buildCmd(true, {}, manager)).toBe(preview)
  })

  it('runs production\'s data migrations once the push is up, and fails the build only when one fails', async () => {
    const prod = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    expect(await prod.run()).toBe(0)
    expect(prod.migrate).toHaveBeenCalledTimes(1)
    expect(prod.migrate.mock.invocationCallOrder[0]).toBeGreaterThan(prod.convexDeploy.mock.invocationCallOrder[0]!)
    expect(prod.printed).toEqual(['[nuxt-backend] deploy --build: the data migrations: every data migration done; every account deletion has its call'])

    const failing = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    failing.migrate.mockImplementationOnce(async () => migrated('failed'))
    expect(await failing.run()).toBe(1)

    // The backend is up already: a production that did not answer warns, and
    // the app built against it ships.
    const quiet = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    quiet.migrate.mockImplementationOnce(async () => unanswered())
    expect(await quiet.run()).toBe(0)
    expect(quiet.printed).toEqual(['[nuxt-backend] deploy --build: the data migrations (warning): the production deployment did not answer: convex run timed out: the deploy goes on; run npx nuxt-backend upgrade --prod --yes to finish them'])
    const throwing = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    throwing.migrate.mockRejectedValueOnce(new Error('convex run exited with code 1'))
    expect(await throwing.run()).toBe(0)

    const unpushed = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET', 'SITE_URL'])
    unpushed.convexDeploy.mockResolvedValueOnce(2)
    expect(await unpushed.run()).toBe(2)
    expect(unpushed.migrate).not.toHaveBeenCalled()

    // A preview starts from its own data: nothing to migrate there.
    const preview = build({ CONVEX_DEPLOY_KEY: 'preview:team:app|secret', BILLING_ACCESS_TOKEN: 'polar_oat_sandbox' })
    expect(await preview.run()).toBe(0)
    expect(preview.migrate).not.toHaveBeenCalled()
  })

  it('sets the usage warnings on production alone, once the push is up, quiet when they are there, and never fails the build for them', async () => {
    const usage = (outcome: 'done' | 'unchanged' | 'skipped', env: Record<string, string> = { CONVEX_DEPLOY_KEY: DEPLOY_KEY }, code = 0) => {
      const printed: string[] = []
      const usageWarnings = vi.fn(async () => ({ outcome, detail: 'said' }))
      const run = () => runBuild({ backend: fakeProduction({ names: ['AUTH_SECRET', 'SITE_URL'] }).backend, convexDeploy: async () => code, env, packageManager: 'npm', usageWarnings, print: line => printed.push(line) })
      return { printed, usageWarnings, run }
    }
    const first = usage('done')
    expect(await first.run()).toBe(0)
    expect(first.printed).toEqual(['[nuxt-backend] deploy --build: the usage warnings: said'])
    const later = usage('unchanged')
    expect(await later.run()).toBe(0)
    expect(later.printed).toEqual([])
    const unread = usage('skipped')
    expect(await unread.run()).toBe(0)
    expect(unread.printed).toEqual(['[nuxt-backend] deploy --build: the usage warnings (warning): said'])
    for (const none of [usage('done', { CONVEX_DEPLOY_KEY: 'preview:team:app|secret' }), usage('done', undefined, 2)]) {
      await none.run()
      expect(none.usageWarnings).not.toHaveBeenCalled()
    }
  })

  it('refuses a build with no deploy key, or a dev one', async () => {
    for (const env of [{}, { CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' }] as Record<string, string>[]) {
      const { convexDeploy, run } = build(env)
      await expect(run()).rejects.toMatchObject({ failure: { kind: 'refused', message: expect.stringContaining('a production or preview CONVEX_DEPLOY_KEY') } })
      expect(convexDeploy).not.toHaveBeenCalled()
    }
  })

  it('goes by VERCEL_ENV where the Convex CLI gets its key from Vercel, whatever CONVEX_DEPLOY_KEY holds', async () => {
    const minted = { CONVEX_DEPLOY_CONFIG: 'config', VERCEL_OIDC_TOKEN: 'token', VERCEL_PROJECT_PRODUCTION_URL: 'panels.vercel.app', VERCEL_BRANCH_URL: 'app-git-x.vercel.app' }
    for (const key of [{}, { CONVEX_DEPLOY_KEY: '<ignore_deploy_key>' }, { CONVEX_DEPLOY_KEY: '<missing_deploy_key:update the Convex CLI>' }] as Record<string, string>[]) {
      const production = build({ ...minted, ...key, VERCEL_ENV: 'production' })
      expect(await production.run()).toBe(0)
      expect(production.production.calls.set).toEqual(['AUTH_SECRET', 'SITE_URL'])
      expect(production.migrate).toHaveBeenCalledTimes(1)

      const preview = build({ ...minted, ...key, VERCEL_ENV: 'preview' })
      expect(await preview.run()).toBe(0)
      expect(preview.production.calls.set).toEqual([])
      expect(preview.convexDeploy).toHaveBeenCalledWith(expect.arrayContaining([expect.stringContaining('env push --preview --site-url')]))
      expect(preview.migrate).not.toHaveBeenCalled()
    }
    for (const env of [minted, { ...minted, VERCEL_ENV: 'development' }] as Record<string, string>[]) {
      const { convexDeploy, run } = build(env)
      await expect(run()).rejects.toMatchObject({ failure: { kind: 'refused', message: expect.stringContaining('VERCEL_ENV is') } })
      expect(convexDeploy).not.toHaveBeenCalled()
    }
  })

  it('passes on what a placeholder key says is missing', async () => {
    const { convexDeploy, production, run } = build({ CONVEX_DEPLOY_KEY: '<missing_deploy_key:Set a preview deploy key: see the docs>', VERCEL_ENV: 'preview' })
    await expect(run()).rejects.toMatchObject({ failure: { kind: 'refused', message: 'This build has no deploy key: Set a preview deploy key: see the docs' } })
    expect(production.calls.set).toEqual([])
    expect(convexDeploy).not.toHaveBeenCalled()
  })

  it('stops when no origin names the first SITE_URL', async () => {
    const { convexDeploy, run } = build({ CONVEX_DEPLOY_KEY: DEPLOY_KEY }, ['AUTH_SECRET'])
    await expect(run()).rejects.toThrow('no SITE_URL')
    expect(convexDeploy).not.toHaveBeenCalled()
  })
})

describe('the usage warnings', () => {
  const limit = (metric: string, fields: Partial<DeploymentUsageLimit> = {}): DeploymentUsageLimit => ({ metric, window: 'day', limitType: 'warning', limit: 5, enabled: true, ...fields })
  const production = (limits: DeploymentUsageLimit[] | null) => {
    const warned: UsageWarning[] = []
    const client: UsageLimitsClient = {
      list: async () => limits && [...limits, ...warned.map(({ metric, limit: amount }) => limit(metric, { limit: amount }))],
      warn: async warning => void warned.push(warning),
    }
    return { client, warned }
  }
  const live = { dryRun: false, convexGateway: false }

  it('are set where production has none, and a second deploy changes nothing', async () => {
    const { client, warned } = production([])
    expect(await ensureUsageWarnings(client, live)).toMatchObject({ outcome: 'done', detail: expect.stringContaining('more than 1,000,000 function calls, 2 GB of database I/O, 2 GB of data egress') })
    expect(warned.map(({ metric, limit }) => [metric, limit])).toEqual([['functionCalls', 1_000_000], ['databaseIoGb', 2], ['dataEgressGb', 2]])
    expect(await ensureUsageWarnings(client, live)).toMatchObject({ outcome: 'unchanged' })
    expect(warned).toHaveLength(3)
  })

  it('leave a warning of the developer\'s own as it is: another number, by the month, or switched off', async () => {
    const { client, warned } = production([limit('functionCalls', { window: 'month' }), limit('databaseIoGb', { limit: 40 }), limit('dataEgressGb', { enabled: false })])
    expect(await ensureUsageWarnings(client, live)).toMatchObject({ outcome: 'unchanged' })
    expect(warned).toEqual([])
  })

  it('come beside a limit that stops the app, which warns nobody first, and never set one', async () => {
    const { client, warned } = production([limit('functionCalls', { limitType: 'disable' })])
    await ensureUsageWarnings(client, live)
    expect(warned.map(({ metric }) => metric)).toContain('functionCalls')
  })

  it('count AI in dollars only for an app whose models go through Convex\'s gateway', async () => {
    const { client, warned } = production([])
    await ensureUsageWarnings(client, { dryRun: false, convexGateway: true })
    expect(warned.at(-1)).toMatchObject({ metric: 'aiGatewayCostDollars', limit: 20 })
  })

  it('set nothing on a dry run', async () => {
    const { client, warned } = production([])
    expect(await ensureUsageWarnings(client, { dryRun: true, convexGateway: false })).toMatchObject({ outcome: 'planned', detail: expect.stringContaining('would have Convex email your team') })
    expect(warned).toEqual([])
  })

  it('skip the step, and fail nothing, when the limits cannot be read or set', async () => {
    expect(await ensureUsageWarnings(production(null).client, live)).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('could not be read') })
    const { client } = production([])
    client.warn = async () => {
      throw new Error('convex deployment exited with code 1')
    }
    expect(await ensureUsageWarnings(client, live)).toMatchObject({ outcome: 'skipped', detail: expect.stringContaining('convex deployment exited with code 1') })
  })

  it('are whole numbers of the metric\'s unit: Convex takes nothing below 1', () => {
    for (const { limit: amount } of usageWarnings({ convexGateway: true })) expect(Number.isInteger(amount) && amount >= 1).toBe(true)
  })

  it('are a step of deploy, on a sandbox too, that a failed push does not hold back', async () => {
    const usageWarningsStep = vi.fn(async () => ({ outcome: 'done' as const, detail: 'set' }))
    const run = deps(fakeProduction(), { usageWarnings: usageWarningsStep })
    const { data } = await runDeploy({ dryRun: false, sandbox: true }, { ...run.deps, backend: { ...run.deps.backend, push: async () => 'the push failed' } })
    expect(usageWarningsStep).toHaveBeenCalledWith({ dryRun: false })
    expect(data.steps.find(step => step.id === 'usage-warnings')).toMatchObject({ capability: 'monitoring', outcome: 'done' })
  })
})

describe('the project\'s package manager', () => {
  let root: string | undefined
  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true })
    root = undefined
  })

  /** A project with these files, under a repository root; the app in `app/` when `nested`. */
  function project(files: Record<string, string>, { nested = false } = {}): string {
    root = mkdtempSync(join(tmpdir(), 'nuxt-backend-pm-'))
    mkdirSync(join(root, '.git'))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
    if (!nested) return root
    mkdirSync(join(root, 'app'))
    writeFileSync(join(root, 'app', 'package.json'), '{ "name": "app" }')
    return join(root, 'app')
  }

  it.each([
    ['package-lock.json', 'npm'],
    ['npm-shrinkwrap.json', 'npm'],
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
  ] as const)('reads %s as %s', (lockfile, manager) => {
    expect(packageManagerOf(project({ 'package.json': '{}', [lockfile]: '' }))).toBe(manager)
  })

  it('takes the package manager package.json pins over a lockfile', () => {
    expect(packageManagerOf(project({ 'package.json': JSON.stringify({ packageManager: 'pnpm@11.26.0+sha512.abc' }), 'package-lock.json': '' }))).toBe('pnpm')
    expect(packageManagerOf(project({ 'package.json': JSON.stringify({ packageManager: 'yarn@4.9.1' }) }))).toBe('yarn')
  })

  it('finds a workspace\'s lockfile at its root, and never looks above the repository', () => {
    expect(packageManagerOf(project({ 'package.json': '{}', 'pnpm-lock.yaml': '' }, { nested: true }))).toBe('pnpm')
    expect(packageManagerOf(project({ 'package.json': '{}' }, { nested: true }))).toBe('npm')
  })
})

describe('the email webhook', () => {
  const client = (endpoints: string[]) => {
    const create = vi.fn(async () => ({ data: { object: 'webhook' as const, id: 'new', signing_secret: 'whsec_new' }, error: null, headers: null }))
    const webhooks = {
      list: async () => ({ data: { object: 'list' as const, has_more: false, data: endpoints.map((endpoint, index) => ({ id: `wh_${index}`, endpoint, created_at: '', status: 'enabled' as const, events: null })) }, error: null, headers: null }),
      get: async (id: string) => ({ data: { object: 'webhook' as const, id, created_at: '', status: 'enabled' as const, endpoint: '', events: null, signing_secret: 'whsec_existing' }, error: null, headers: null }),
      create,
    } as unknown as EmailWebhookClient
    return { webhooks, create }
  }
  const url = 'https://happy-otter-123.convex.site/email/events'

  it('subscribes to the catalog the backend route accepts', () => {
    expect([...EMAIL_WEBHOOK_EVENTS]).toEqual([...EMAIL_EVENTS])
  })

  it('finds the endpoint before it creates one', async () => {
    const { webhooks, create } = client([`${url}/`])
    expect(await ensureEmailWebhook('re_key', url, { client: webhooks })).toEqual({ action: 'exists', secret: 'whsec_existing' })
    expect(create).not.toHaveBeenCalled()
  })

  it('creates a missing endpoint subscribed to every event, but not on a dry run', async () => {
    const { webhooks, create } = client(['https://elsewhere.example.com/hook'])
    expect(await ensureEmailWebhook('re_key', url, { client: webhooks, dryRun: true })).toEqual({ action: 'would-create' })
    expect(create).not.toHaveBeenCalled()
    expect(await ensureEmailWebhook('re_key', url, { client: webhooks })).toEqual({ action: 'created', secret: 'whsec_new' })
    expect(create).toHaveBeenCalledWith({ endpoint: url, events: [...EMAIL_WEBHOOK_EVENTS] })
  })
})

describe('the host', () => {
  let rootDir: string | undefined
  afterEach(() => {
    if (rootDir) rmSync(rootDir, { recursive: true, force: true })
    rootDir = undefined
  })

  it('reads the names of a vercel env ls table, never its values', () => {
    const listing = [
      'Vercel CLI 48.0.0',
      '> Environment Variables found for acme/panels [120ms]',
      '',
      ' name                       value               environments        created',
      ' CONVEX_DEPLOY_KEY          Encrypted           Production          2d ago',
      ' NUXT_PUBLIC_BACKEND_URL    Encrypted           Production          2d ago',
    ].join('\n')
    expect(vercelEnvNames(listing)).toEqual(['CONVEX_DEPLOY_KEY', 'NUXT_PUBLIC_BACKEND_URL'])
  })

  it('reads from a vercel ls listing whether a deployment is up, and says when it cannot', () => {
    expect(vercelListsDeployment('Vercel CLI 65.15.0\n{ "deployments": [{ "url": "panels.vercel.app", "state": "READY" }], "pagination": { "next": null } }\n')).toBe(true)
    expect(vercelListsDeployment('{ "deployments": [], "pagination": {} }')).toBe(false)
    expect(vercelListsDeployment('Error: unknown or unexpected option: --json')).toBeNull()
    expect(vercelListsDeployment('{}')).toBeNull()
  })

  it('is Vercel once the folder is linked, and asks for a build command that ships the backend', () => {
    rootDir = mkdtempSync(join(tmpdir(), 'deploy-host-'))
    expect(deployHost(rootDir).kind).toBe('other')
    mkdirSync(join(rootDir, '.vercel'))
    writeFileSync(join(rootDir, '.vercel', 'project.json'), '{}')
    expect(deployHost(rootDir).kind).toBe('vercel')
    // The package's own command: a plain `convex deploy` runs no data migrations.
    expect(buildCommandAdvice(rootDir)).toContain('ships the backend first: npx nuxt-backend deploy --build (')
    writeFileSync(join(rootDir, 'vercel.json'), JSON.stringify({ buildCommand: 'npx nuxt-backend deploy --build' }))
    expect(buildCommandAdvice(rootDir)).toBeNull()
  })

  it('takes the deploy key from the CLI\'s output, and production\'s origin as https only', () => {
    expect(deployKeyOf(`Created a deploy key.\n${DEPLOY_KEY}\n`)).toBe(DEPLOY_KEY)
    expect(() => deployKeyOf('nothing here')).toThrow()
    expect(productionOrigin('https://app.example.com/path')).toBe('https://app.example.com')
    expect(productionOrigin('http://app.example.com')).toBeNull()
    expect(productionOrigin('https://localhost:3000')).toBeNull()
  })
})
