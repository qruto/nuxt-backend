import { botIdInstalled } from '../botid'
import { runConvex, spawnConvex } from '../convex-cli'
import { runDoctorChecks } from '../diagnostics/engine'
import { deploymentBackendEnvironment, deploymentEnvNames, deploymentFunctionSpec, setDeploymentEnv } from '../env-push'
import { keepManagedFiles } from '../scaffold'
import { runBillingSync } from './billing'
import { runEmailSync } from './email'
import { canPrompt, type Outcome, progress, withContract } from './contract'
import { refusal } from './failure'
import { targetKeyRefusal } from './target'
import { askOnTerminal } from './ask'
import { runBuild } from './deploy/build'
import { packageManagerOf } from './deploy/package-manager'
import { ensureEmailWebhook } from './deploy/email-webhook'
import { buildCommandAdvice, deployHost } from './deploy/host'
import { runDeploy, type DeployBackend, type DeployReport } from './deploy/run'
import { migrateDeployment } from './upgrade/data'

/** The name of the deploy key `deploy` creates for the app's host. */
const HOST_KEY_NAME = 'nuxt-backend-host'

/** A deploy key in `deployment token create`'s output: the line that holds one (`<type>:<name>|<secret>`). */
export function deployKeyOf(output: string): string {
  const key = output.split('\n').map(line => line.trim()).reverse().find(line => /^[\w-]+:[\w:-]+\|\S+$/.test(line))
  if (!key) throw new Error('npx convex deployment token create printed no deploy key')
  return key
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
    // At a terminal the push prints as it goes; under --json its output stays off stdout.
    push: () => {
      // A managed file an earlier version wrote takes this version's text before the push.
      keepManagedFiles(rootDir, progress(json))
      return json
        ? runConvex(rootDir, ['deploy'], { timeout: 600_000 }).then(() => 0, () => 1)
        : spawnConvex(rootDir, ['deploy'])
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
  data: '`{ environment, host, steps: [{ id, capability, title, outcome, detail }], doctor }`: `outcome` is `done`, `unchanged`, `planned`, `skipped` or `failed`, `doctor` is `{ pass, warn, fail, failing }` or null; values never appear',
  exitCodes: {
    0: 'production passes `doctor --prod`, or a dry run',
    1: 'a step or `doctor --prod` fails',
    3: 'it stopped at a step only you can take: a sign-in, the site URL, a live key',
  },
}, {
  meta: { name: 'deploy', description: 'Take production from nothing to a passing doctor --prod: link or create the production deployment, push its env, push the backend, sync the billing catalog, run the package\'s data migrations, register both webhooks, write the app\'s env into the Vercel project, then run doctor --prod. Safe to run again' },
  args: {
    'dry-run': { type: 'boolean', description: 'Print every step it would take, and change nothing', default: false },
    'sandbox': { type: 'boolean', description: 'A demo or staging app: set BACKEND_ENVIRONMENT=sandbox instead of production, and sync to the providers\' test modes', default: false },
    'build': { type: 'boolean', description: 'Run as the host\'s build command: put the env the first push needs on production (AUTH_SECRET, SITE_URL from the host), then convex deploy builds the app against the backend with the project\'s package manager; on production, then run the package\'s data migrations, and on a new preview put its env there first', default: false },
  },
  async run({ args, rootDir, json, dryRun, print }): Promise<Outcome<DeployReport> | undefined> {
    if (args.build) {
      if (args.sandbox || dryRun || json) throw refusal('--build takes no other flag: it never sets BACKEND_ENVIRONMENT, it writes, and its output is the build\'s.')
      const print = (line: string) => console.error(line)
      const code = await runBuild({ backend: convexBackend(rootDir, { json: false }), convexDeploy: deployArgs => spawnConvex(rootDir, deployArgs), env: process.env, packageManager: packageManagerOf(rootDir), migrate: () => migrateDeployment(rootDir, { prod: true, dryRun: false, print, command: 'deploy --build' }), print })
      // The host reads the build's own code, whatever it is.
      if (code !== 0) process.exitCode = code
      return undefined
    }
    const refused = targetKeyRefusal(rootDir, true)
    if (refused) throw refusal(refused)
    const host = deployHost(rootDir)
    print(`[nuxt-backend] deploy → production${args.sandbox ? ' as a sandbox' : ''}, ${host.kind === 'vercel' ? 'the linked Vercel project' : 'a host you set by hand'}${dryRun ? ' — dry run' : ''}`)
    const run = await runDeploy({ dryRun, sandbox: args.sandbox }, {
      backend: convexBackend(rootDir, { json }),
      host,
      ...(!json && canPrompt() ? { ask: askOnTerminal } : {}),
      env: process.env,
      billingSync: options => runBillingSync(rootDir, options, { print }),
      emailWebhook: (apiKey, url, options) => ensureEmailWebhook(apiKey, url, options),
      emailSync: ({ dryRun }) => runEmailSync(rootDir, { prod: true, dryRun }),
      migrate: ({ dryRun }) => migrateDeployment(rootDir, { prod: true, dryRun, print, command: 'deploy' }),
      doctor: () => runDoctorChecks(rootDir, { prod: true }),
      buildAdvice: host.kind === 'vercel' ? buildCommandAdvice(rootDir) : null,
      botCheck: botIdInstalled(rootDir),
      print,
    })
    return { ...run, deployment: { kind: 'production' } }
  },
})
