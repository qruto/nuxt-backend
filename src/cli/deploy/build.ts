import { deployKeyType, mintsDeployKey, missingDeployKey } from '../../deployment'
import { CommandFailure, refusal } from '../failure'
import { execBinary, type PackageManager, runScript } from './package-manager'
import type { DeploymentMigrations } from '../upgrade/data'
import { generateSecret, migrationsOutcome, migrationsUnanswered, productionOrigin, type DeployBackend, type DeployStep } from './run'

// `nuxt-backend deploy --build`: the host's build command for an app that
// starts on the host, such as the deploy template. The Convex Marketplace
// integration gives the Vercel project its deploy keys, or what the Convex
// CLI gets one with, and nothing else, so
// the first push would fail on the env the scaffold requires. This puts
// that env there, then runs the build command every host uses: the backend
// first, then the app against it, with the project's own package manager.
// A preview sells from the catalog and billing.generated.ts the push
// carries, so it needs no step of its own for products; production runs the
// package's data migrations on the backend it pushed, as
// `upgrade --prod --yes` does, and sets the warnings on its usage. Only a
// migration that failed fails the build.

export interface BuildDeps {
  backend: Pick<DeployBackend, 'envNames' | 'setEnv'>
  /** `convex deploy` with these arguments, its output the build's; resolves with its exit code. */
  convexDeploy: (args: string[]) => Promise<number>
  env: Readonly<Record<string, string | undefined>>
  /** The project's package manager: what runs the app's build and the package's CLI. */
  packageManager: PackageManager
  /** Production's data migrations, once the push is up. Absent: not run. */
  migrate?: () => Promise<DeploymentMigrations>
  /** The warnings on production's usage, once the push is up. Absent: not set. */
  usageWarnings?: () => Promise<Pick<DeployStep, 'outcome' | 'detail'>>
  print: (line: string) => void
}

/** The preview's own origin, as the shell `convex deploy` runs the command in expands it: the branch's stable URL, else this deployment's. */
function previewSite(env: Readonly<Record<string, string | undefined>>): string {
  // A deployment made outside Git (`vercel deploy`) has no branch URL.
  if (env.VERCEL_BRANCH_URL) return ' --site-url "https://$VERCEL_BRANCH_URL"'
  return env.VERCEL_URL ? ' --site-url "https://$VERCEL_URL"' : ''
}

/** What `--cmd` runs: the app's build, after the preview's own env where the key is a preview's. */
export function buildCmd(preview: boolean, env: Readonly<Record<string, string | undefined>>, manager: PackageManager = 'npm'): string {
  const build = runScript(manager, 'build')
  if (!preview) return build
  return `${execBinary(manager, 'nuxt-backend')} env push --preview${previewSite(env)} && ${build}`
}

/**
 * Production's first-push env: a generated `AUTH_SECRET` and the host's
 * production origin as `SITE_URL`, each only where production has none.
 * `BACKEND_ENVIRONMENT` is left unset, which keeps every provider in its
 * test mode until `nuxt-backend deploy` makes the app live. Resolves with
 * why it cannot, or null.
 */
async function firstPushEnv(deps: BuildDeps): Promise<string | null> {
  const names = await deps.backend.envNames()
  if (!names) return 'production does not answer with the deploy key of this build: check CONVEX_DEPLOY_KEY in the host\'s env.'
  if (!names.includes('AUTH_SECRET')) {
    await deps.backend.setEnv('AUTH_SECRET', generateSecret())
    deps.print('[nuxt-backend] deploy --build: generated AUTH_SECRET for production')
  }
  if (!names.includes('SITE_URL')) {
    const host = deps.env.VERCEL_PROJECT_PRODUCTION_URL
    const origin = productionOrigin(deps.env.SITE_URL || (host ? `https://${host}` : undefined))
    if (!origin) return 'production has no SITE_URL, and this build names no https origin for it: set SITE_URL in the host\'s env, or on production (npx convex env set --prod SITE_URL).'
    await deps.backend.setEnv('SITE_URL', origin)
    deps.print(`[nuxt-backend] deploy --build: SITE_URL is ${origin}`)
  }
  return null
}

/**
 * Whether this build ships a preview or production: what its deploy key is
 * for. A key the Convex CLI gets from Vercel can't be read here, so Vercel's
 * own name for the build (`VERCEL_ENV`) decides. A build with neither is
 * refused.
 */
function shipsPreview(env: Readonly<Record<string, string | undefined>>): boolean {
  if (mintsDeployKey(env)) {
    if (env.VERCEL_ENV === 'production' || env.VERCEL_ENV === 'preview') return env.VERCEL_ENV === 'preview'
    throw refusal(`--build gets its deploy key from Vercel here (CONVEX_DEPLOY_CONFIG), and ships only a production or preview build: VERCEL_ENV is ${env.VERCEL_ENV || 'not set'}.`)
  }
  const missing = missingDeployKey(env)
  if (missing) throw refusal(`This build has no deploy key: ${missing}`)
  const type = deployKeyType(env)
  if (type === null || type === 'dev') {
    throw refusal(`--build runs in the host's build, with a production or preview CONVEX_DEPLOY_KEY in the host's env${type === 'dev' ? ', not a dev one' : ''}. On Vercel, add Convex through the Marketplace, or set the key from the Convex dashboard.`)
  }
  return type === 'preview'
}

/** Run as the host's build command. Resolves with the exit code the build ended with; a build that can't start throws. */
export async function runBuild(deps: BuildDeps): Promise<number> {
  const preview = shipsPreview(deps.env)
  if (!preview) {
    const lacking = await firstPushEnv(deps)
    if (lacking) throw new CommandFailure({ code: 'first-push-env', message: lacking })
  }
  const code = await deps.convexDeploy(['deploy', '--cmd', buildCmd(preview, deps.env, deps.packageManager), '--cmd-url-env-var-name', 'NUXT_PUBLIC_BACKEND_URL'])
  if (code !== 0 || preview) return code
  await warnOfUsage(deps)
  return deps.migrate ? migrateProduction(deps.migrate, deps.print) : code
}

/** Set the warnings production lacks. Silent once it has them, and never what fails a build. */
async function warnOfUsage({ usageWarnings, print }: BuildDeps): Promise<void> {
  const step = await usageWarnings?.()
  if (step && step.outcome !== 'unchanged') print(`[nuxt-backend] deploy --build: the usage warnings${step.outcome === 'skipped' ? ' (warning)' : ''}: ${step.detail}`)
}

/**
 * Production's data migrations, after `convex deploy` pushed the backend
 * that runs them and built the app against it. The new backend is live by
 * now whatever they answer, so a failed build holds back only the app: the
 * host keeps the previous one, against the new backend. A production that
 * did not answer is a warning, then: the build passes and
 * `upgrade --prod --yes` finishes them. A migration
 * that reports it failed still fails the build, as it needs a person, and a
 * failed build is where the host shows one.
 */
async function migrateProduction(migrate: () => Promise<DeploymentMigrations>, print: (line: string) => void): Promise<number> {
  let outcome: ReturnType<typeof migrationsOutcome>
  try {
    outcome = migrationsOutcome(await migrate(), false)
  }
  catch (error) {
    outcome = migrationsUnanswered(error instanceof Error ? error.message : String(error))
  }
  print(`[nuxt-backend] deploy --build: the data migrations${outcome.outcome === 'skipped' ? ' (warning)' : ''}: ${outcome.detail}`)
  return outcome.outcome === 'failed' ? 1 : 0
}
