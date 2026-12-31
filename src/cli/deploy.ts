import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { botIdInstalled } from '../botid'
import { runConvex, spawnConvex } from '../convex-cli'
import { usesConvexGateway } from '../diagnostics/checks/ai'
import { runDoctorChecks } from '../diagnostics/engine'
import { deploymentBackendEnvironment, deploymentEnvNames, deploymentFunctionSpec, setDeploymentEnv } from '../env-push'
import { resolveFunctionsDir } from '../functions-dir'
import { keepManagedFiles } from '../scaffold'
import { runBillingSync } from './billing'
import { runEmailSync } from './email'
import { canPrompt, type Outcome, progress, withContract } from './contract'
import { refusal } from './failure'
import { askOnTerminal } from './ask'
import { runBuild } from './deploy/build'
import { packageManagerOf } from './deploy/package-manager'
import { ensureEmailWebhook } from './deploy/email-webhook'
import { convexUsageLimits, ensureUsageWarnings } from './deploy/usage-warnings'
import { buildCommandAdvice, deployHost } from './deploy/host'
import { runDeploy, type DeployBackend, type DeployReport } from './deploy/run'

/** The name of the deploy key `deploy` creates for the app's host. */
const HOST_KEY_NAME = 'nuxt-backend-host'

/**
 * The push where nobody can answer a question. `--yes` answers one alone,
 * whether to push to production, which running `deploy` has said already.
 * What Convex asks before it deletes or fills a large index, or drops a
 * staged validator, has flags of its own, never given here: it stops the push.
 */
const PUSH_UNASKED = ['deploy', '--yes']

/** A deploy key in `deployment token create`'s output: the line that holds one (`<type>:<name>|<secret>`). */
export function deployKeyOf(output: string): string {
  const key = output.split('\n').map(line => line.trim()).reverse().find(line => /^[\w-]+:[\w:-]+\|\S+$/.test(line))
  if (!key) throw new Error('npx convex deployment token create printed no deploy key')
  return key
}

/** The functions folder's codegen, when this checkout has none. */
function missingCodegen(rootDir: string): string | null {
  const generated = `${resolveFunctionsDir(rootDir)}/_generated`
  return existsSync(join(rootDir, generated)) ? null : generated
}

/** The production deployment through the project's Convex CLI: the developer's login, or the production deploy key in the shell. */
function convexBackend(rootDir: string, { json }: { json: boolean }): DeployBackend {
  const prod = { prod: true }
  return {
    envNames: () => deploymentEnvNames(rootDir, prod),
    environment: () => deploymentBackendEnvironment(rootDir, prod),
    create: async () => {
      await runConvex(rootDir, ['deployment', 'create', '--type', 'prod', '--default'], { timeout: 120_000 })
    },
    setEnv: (name, value) => setDeploymentEnv(rootDir, name, value, prod),
    // The push prints as it goes; under --json its output stays off stdout, and its error says why.
    push: async () => {
      // A managed file an earlier version wrote takes this version's text before the push.
      keepManagedFiles(rootDir, progress(json))
      if (json) return runConvex(rootDir, PUSH_UNASKED, { timeout: 600_000 }).then(() => null, (error: unknown) => error instanceof Error ? error.message : String(error))
      const code = canPrompt() ? await spawnConvex(rootDir, ['deploy']) : await spawnConvex(rootDir, PUSH_UNASKED, { stdin: 'ignore' })
      return code === 0 ? null : `npx convex deploy exited with code ${code}: its output above says why`
    },
    url: async () => (await deploymentFunctionSpec(rootDir, prod))?.url ?? null,
    createDeployKey: async () => deployKeyOf((await runConvex(rootDir, ['deployment', 'token', 'create', HOST_KEY_NAME, '--prod'])).stdout),
  }
}

export const deploy = withContract('deploy', {
  sideEffects: ['writes production', 'writes provider accounts', 'writes project files'],
  byFlag: {
    '--build': ['writes production', 'writes a preview deployment'],
  },
  data: '`{ environment, host, steps: [{ id, capability, title, outcome, detail }], doctor }`. `outcome` is `done`, `unchanged`, `planned`, `skipped` or `failed`. `doctor` is `{ pass, warn, fail, failing }` or null. Values never appear',
  exitCodes: {
    0: 'production passes `doctor --prod`, or it was a dry run',
    1: 'a step or `doctor --prod` fails',
    3: 'it stopped at a step only you can take: a sign-in, the site URL, a live key',
  },
}, {
  meta: { name: 'deploy', description: 'Take production from nothing to a passing doctor --prod: link or create the production deployment, push its env, push the backend, sync the billing catalog, set warnings on its usage, register both webhooks, write the app\'s env into the Vercel project, then run doctor --prod. Safe to run again' },
  args: {
    'dry-run': { type: 'boolean', description: 'Print every step it would take, and change nothing', default: false },
    'sandbox': { type: 'boolean', description: 'A demo or staging app: set BACKEND_ENVIRONMENT=sandbox instead of production, and sync to the providers\' test modes', default: false },
    'build': { type: 'boolean', description: 'Run as the host\'s build command: put the env the first push needs on production (AUTH_SECRET, SITE_URL from the host), then convex deploy builds the app against the backend with the project\'s package manager; on production, then set warnings on its usage, and on a new preview put its env there first', default: false },
  },
  async run({ args, rootDir, json, dryRun, print }): Promise<Outcome<DeployReport> | undefined> {
    const usageWarnings = ({ dryRun }: { dryRun: boolean }) => ensureUsageWarnings(convexUsageLimits(rootDir), { dryRun, convexGateway: usesConvexGateway(rootDir) })
    if (args.build) {
      if (args.sandbox || dryRun || json) throw refusal('--build takes no other flag: it never sets BACKEND_ENVIRONMENT, it writes, and its output is the build\'s.')
      const print = (line: string) => console.error(line)
      const code = await runBuild({ backend: convexBackend(rootDir, { json: false }), convexDeploy: deployArgs => spawnConvex(rootDir, deployArgs), env: process.env, missingCodegen: missingCodegen(rootDir), packageManager: packageManagerOf(rootDir), usageWarnings: () => usageWarnings({ dryRun: false }), print })
      // The host reads the build's own code, whatever it is.
      if (code !== 0) process.exitCode = code
      return undefined
    }
    const host = deployHost(rootDir)
    print(`[nuxt-backend] deploy → production${args.sandbox ? ' as a sandbox' : ''}, ${host.kind === 'vercel' ? 'the linked Vercel project' : 'a host you set by hand'}${dryRun ? ' — dry run' : ''}`)
    const run = await runDeploy({ dryRun, sandbox: args.sandbox }, {
      backend: convexBackend(rootDir, { json }),
      host,
      ...(!json && canPrompt() ? { ask: askOnTerminal } : {}),
      env: process.env,
      billingSync: options => runBillingSync(rootDir, options, { print }),
      emailWebhook: (apiKey, url, options) => ensureEmailWebhook(apiKey, url, options),
      // The webhook is `emailWebhook`'s, which stores its secret: one made here would lose it.
      emailSync: ({ dryRun }) => runEmailSync(rootDir, { prod: true, dryRun, webhook: 'off' }),
      usageWarnings,
      doctor: () => runDoctorChecks(rootDir, { prod: true }),
      buildAdvice: host.kind === 'vercel' ? buildCommandAdvice(rootDir) : null,
      botCheck: botIdInstalled(rootDir),
      print,
    })
    return { ...run, deployment: { kind: 'production' } }
  },
})
