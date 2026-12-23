import { defineCommand, type ArgsDef } from 'citty'
import { runConvex } from '../convex-cli'
import { readEnvFiles } from '../deployment'
import { ENV_DEFAULT_TYPES, runEnvDefaults, type EnvDefaultType } from '../env-defaults'
import { deployKeyType, deploymentFlags, devPushRefusal, envPushLines, runEnvPush, type EnvPushRunResult } from '../env-push'
import { type EnvelopeDeployment, deploymentOf, type Outcome, withContract } from './contract'
import { forceRefusal, parseForce } from './env-push-args'
import { type Failure, failureOf, refusal } from './failure'
import { envRotate } from './rotate'
import { targetKeyRefusal } from './target'

/** What `env push` did with each name: names and outcomes, never a value. */
export interface EnvPushData {
  /** Every name it looked at, in order. */
  results: Array<{
    name: string
    action: EnvPushRunResult['results'][number]['action']['action']
    /** Why it is set, kept or left out. */
    detail: string
    outcome: EnvPushRunResult['results'][number]['outcome']
    error?: string
  }>
  /** The required names with no value to push. */
  missingRequired: string[]
}

/** A run as `env push` ends with it, and as the MCP server's `env_push` tool answers it. */
export function envPushOutcome(run: EnvPushRunResult): { data: EnvPushData, errors: Failure[] } {
  return {
    data: {
      results: run.results.map(({ action, outcome, error }) => ({ name: action.name, action: action.action, detail: action.detail, outcome, ...(error ? { error } : {}) })),
      missingRequired: run.missingRequired,
    },
    errors: [
      ...run.results.filter(result => result.outcome === 'failed').map(result => ({ code: 'env-set-failed', message: `${result.action.name}: ${result.error ?? 'failed'}` })),
      ...run.missingRequired.map(name => ({ code: 'env-missing', message: `${name} is required and has no value to push` })),
    ],
  }
}

/**
 * The branch a CI build is for, read the way `convex deploy` reads it to name
 * the preview deployment it creates: `--preview` without a name means that
 * preview. Null outside a CI build that names one.
 */
function ciBranch(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.VERCEL) return env.VERCEL_GIT_COMMIT_REF ?? null
  if (env.NETLIFY) return env.HEAD ?? null
  if (env.CF_PAGES || env.WORKERS_CI) return env.CF_PAGES_BRANCH ?? env.WORKERS_CI_BRANCH ?? null
  if (env.CI) return env.GITHUB_HEAD_REF ?? env.CI_COMMIT_REF_NAME ?? null
  return null
}

/** What `env push` writes, once its flags have been checked. */
type EnvPushTarget
  = | { kind: 'deployment', prod: boolean }
    | { kind: 'preview', name: string }
    | { kind: 'defaults', type: EnvDefaultType }

interface EnvPushFlags {
  'prod': boolean
  'preview'?: string
  'defaults'?: string
  'site-url'?: string
}

/** `--preview [name]` and `--defaults <type>`, checked: the target, or a refusal of the flags. */
function envPushTarget(args: EnvPushFlags): EnvPushTarget {
  const preview = args.preview
  const defaults = args.defaults
  if ([args.prod, preview !== undefined, defaults !== undefined].filter(Boolean).length > 1) {
    throw refusal('it takes one target: --prod, --preview or --defaults.')
  }
  if (defaults !== undefined) {
    if (!(ENV_DEFAULT_TYPES as readonly string[]).includes(defaults)) {
      throw refusal(`--defaults takes ${ENV_DEFAULT_TYPES.join(' or ')}${defaults.startsWith('prod') ? ': production never starts from generated values' : ''}.`)
    }
    return { kind: 'defaults', type: defaults as EnvDefaultType }
  }
  if (preview !== undefined) {
    const name = preview || ciBranch()
    if (!name) throw refusal('--preview needs the preview deployment\'s name: the branch `convex deploy` named it after (outside a CI build that names one, pass it: --preview <name>).')
    return { kind: 'preview', name }
  }
  return { kind: 'deployment', prod: args.prod }
}

/** `--site-url`: an http(s) URL, without a trailing slash. Undefined when not given; a malformed one is refused. */
function parseSiteUrl(raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const url = new URL(raw.trim())
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href.replace(/\/+$/, '')
  }
  catch {
    // reported below
  }
  throw refusal(`--site-url must be an http(s) URL, such as https://my-branch.example.app — got "${raw}".`)
}

/**
 * A deploy key the Convex CLI would follow somewhere other than the target.
 * A preview is reached with the developer's login or a preview key; project
 * defaults are never written with a production key in hand; the dev
 * deployment is pushed to with no key or a dev one (`devPushRefusal`), and
 * production with none or its own.
 */
function deployKeyRefusal(target: EnvPushTarget, rootDir: string): string | null {
  const type = deployKeyType({ ...readEnvFiles(rootDir), ...process.env })
  if (target.kind === 'preview' && type !== null && type !== 'preview') {
    return `CONVEX_DEPLOY_KEY is a ${type} deploy key, and the Convex CLI would act on that deployment instead of the preview. Use a preview deploy key, or unset it to use your login.`
  }
  if (target.kind === 'defaults' && type === 'prod') {
    return 'CONVEX_DEPLOY_KEY is a production deploy key. Write project env defaults with your login, or a dev or preview key.'
  }
  if (target.kind !== 'deployment') return null
  return target.prod ? targetKeyRefusal(rootDir, true) ?? null : devPushRefusal(rootDir)
}

/** Where `env push` writes, as its envelope's `deployment` and its first line say it: project defaults are no deployment. */
function describeTarget(rootDir: string, target: EnvPushTarget, run: EnvPushRunResult): { deployment: EnvelopeDeployment | null, label: string } {
  if (target.kind === 'defaults') return { deployment: null, label: `project env defaults for new ${target.type} deployments` }
  const deployment = target.kind === 'preview' ? { kind: 'preview' as const, id: `preview:${target.name}` } : deploymentOf(rootDir, target.prod)
  return { deployment, label: `${run.deployment ?? 'deployment'}${run.dev ? ' (dev)' : ''}` }
}

/** Why the deployment's env (or the project's defaults) could not be read: asked once more, for the reason the push keeps to itself. */
async function unreachable(rootDir: string, target: EnvPushTarget): Promise<Failure> {
  if (target.kind === 'defaults') return { code: 'no-cloud-project', message: 'the project\'s env defaults could not be read: they exist for cloud projects, with your Convex login or a deploy key. Run `npx convex dev` once with a cloud deployment, then push again.', fix: 'npx convex dev', kind: 'person' }
  const flags = deploymentFlags(target.kind === 'preview' ? { preview: target.name } : { prod: target.prod })
  return runConvex(rootDir, ['env', 'list', '--names-only', ...flags]).then(
    () => ({ code: 'deployment-unanswered', message: 'the deployment did not answer the first time, and does now: push again.', kind: 'unanswered' as const }),
    (error: unknown) => failureOf(error, `the deployment's env could not be read (${error instanceof Error ? error.message : String(error)}).`),
  )
}

const envPushArgs = {
  'prod': { type: 'boolean', description: 'Act on the production deployment; never invent values; fail on missing required env', default: false },
  'preview': { type: 'string', description: 'Act on the preview deployment of this name (empty: the branch the CI build names, as convex deploy does); fills AUTH_SECRET, test-mode email and sandbox billing' },
  'defaults': { type: 'string', description: 'Write the project env defaults new deployments of this type start with: preview or dev' },
  'site-url': { type: 'string', description: 'The SITE_URL to write, replacing the one already set (a preview\'s own origin)' },
  'force': { type: 'string', description: 'Replace values already on the deployment with the local ones: a comma-separated list of names, or every name but BACKEND_ENVIRONMENT when bare (or "all"), which --prod refuses' },
} as const satisfies ArgsDef

const envPush = withContract('env push', {
  sideEffects: ['writes the dev deployment'],
  byFlag: {
    '--prod --yes': ['writes production'],
    '--preview': ['writes a preview deployment'],
    '--defaults': ['writes project env defaults'],
  },
  data: '`{ results: [{ name, action, detail, outcome, error? }], missingRequired }`; values never appear',
  exitCodes: {
    1: 'a name could not be set, or a required one has no value',
  },
}, {
  meta: { name: 'push', description: 'Sync backend env from .env(.local) to the Convex deployment (dev deployments also get AUTH_SECRET/SITE_URL provisioned)' },
  args: envPushArgs,
  bare: ['--preview', '--force'],
  async run({ args, rootDir, dryRun, print }): Promise<Outcome<EnvPushData>> {
    const target = envPushTarget(args)
    const siteUrl = parseSiteUrl(args['site-url'])
    const refused = deployKeyRefusal(target, rootDir) ?? forceRefusal(args.force, { prod: target.kind === 'deployment' && target.prod })
    if (refused) throw refusal(refused)
    const force = parseForce(args.force)
    const common = { dryRun, ...(force ? { force } : {}), ...(siteUrl ? { siteUrl } : {}) }
    const run = target.kind === 'defaults'
      ? await runEnvDefaults(rootDir, { type: target.type, ...common })
      : await runEnvPush(rootDir, { ...common, ...(target.kind === 'preview' ? { preview: target.name } : { prod: target.prod }) })
    if (!run) return { data: null, errors: [await unreachable(rootDir, target)] }
    const { deployment, label } = describeTarget(rootDir, target, run)
    print(`[nuxt-backend] env push → ${label}${dryRun ? ' — dry run' : ''}`)
    for (const line of envPushLines(run, { dryRun })) print(line)
    return { ...envPushOutcome(run), deployment }
  },
})

export const env = defineCommand({
  meta: { name: 'env', description: 'Deployment environment helpers' },
  subCommands: { push: envPush, rotate: envRotate },
})
