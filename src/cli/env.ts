import { defineCommand, type ArgsDef } from 'citty'
import { readEnvFiles } from '../deployment'
import { ENV_DEFAULT_TYPES, runEnvDefaults, type EnvDefaultType } from '../env-defaults'
import { deployKeyType, devPushRefusal, envPushLines, runEnvPush, type EnvPushRunResult } from '../env-push'
import { cwdArg, projectRoot, withContract } from './contract'
import { forceRefusal, parseEnvPushArgs, parseForce } from './env-push-args'
import { envRotate } from './rotate'
import { refuseNonProductionKey } from './target'

/** A run as `env push --json` prints it, and the MCP server's `env_push` tool answers it as `data`: names and outcomes, never a value. */
export function envPushData(run: EnvPushRunResult) {
  return {
    deployment: run.deployment,
    dev: run.dev,
    results: run.results.map(({ action, outcome, error }) => ({ name: action.name, action: action.action, detail: action.detail, outcome, error })),
    missingRequired: run.missingRequired,
  }
}

/**
 * Print an env-push run as a summary table (values never printed), or JSON.
 * Returns whether anything failed / was missing.
 */
function reportEnvPush(run: EnvPushRunResult, { json, dryRun, print = console.log }: { json: boolean, dryRun: boolean, print?: (line: string) => void }): boolean {
  const failed = run.results.filter(result => result.outcome === 'failed')
  if (json) {
    console.log(JSON.stringify(envPushData(run), null, 2))
  }
  else {
    for (const line of envPushLines(run, { dryRun })) print(line)
  }
  return failed.length > 0 || run.missingRequired.length > 0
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

/** `--preview [name]` and `--defaults <type>`, checked: the target, or why the flags are refused. */
function envPushTarget(args: EnvPushFlags): EnvPushTarget | { refusal: string } {
  const preview = args.preview
  const defaults = args.defaults
  if ([args.prod, preview !== undefined, defaults !== undefined].filter(Boolean).length > 1) {
    return { refusal: 'env push takes one target: --prod, --preview or --defaults.' }
  }
  if (defaults !== undefined) {
    if (!(ENV_DEFAULT_TYPES as readonly string[]).includes(defaults)) {
      return { refusal: `--defaults takes ${ENV_DEFAULT_TYPES.join(' or ')}${defaults.startsWith('prod') ? ': production never starts from generated values' : ''}.` }
    }
    return { kind: 'defaults', type: defaults as EnvDefaultType }
  }
  if (preview !== undefined) {
    const name = preview || ciBranch()
    if (!name) return { refusal: '--preview needs the preview deployment\'s name: the branch `convex deploy` named it after (outside a CI build that names one, pass it: --preview <name>).' }
    return { kind: 'preview', name }
  }
  return { kind: 'deployment', prod: args.prod }
}

/** `--site-url`: an http(s) URL, without a trailing slash. Undefined when not given; null (with the error printed) when malformed. */
function parseSiteUrl(raw: string | undefined): string | undefined | null {
  if (raw === undefined || raw.trim() === '') return undefined
  try {
    const url = new URL(raw.trim())
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href.replace(/\/+$/, '')
  }
  catch {
    // reported below
  }
  console.error(`[nuxt-backend] --site-url must be an http(s) URL, such as https://my-branch.example.app — got "${raw}".`)
  process.exitCode = 1
  return null
}

/**
 * A deploy key the Convex CLI would follow somewhere other than the target.
 * A preview is reached with the developer's login or a preview key; project
 * defaults are never written with a production key in hand; the dev
 * deployment is pushed to with no key or a dev one (`devPushRefusal`).
 */
function deployKeyRefusal(target: EnvPushTarget, rootDir: string): string | null {
  const type = deployKeyType({ ...readEnvFiles(rootDir), ...process.env })
  if (target.kind === 'preview' && type !== null && type !== 'preview') {
    return `--preview refused: CONVEX_DEPLOY_KEY is a ${type} deploy key, and the Convex CLI would act on that deployment instead of the preview. Use a preview deploy key, or unset it to use your login.`
  }
  if (target.kind === 'defaults' && type === 'prod') {
    return '--defaults refused: CONVEX_DEPLOY_KEY is a production deploy key. Write project env defaults with your login, or a dev or preview key.'
  }
  if (target.kind === 'deployment' && !target.prod) {
    const refusal = devPushRefusal(rootDir)
    if (refusal) return `env push refused: ${refusal}`
  }
  return null
}

const envPushArgs = {
  ...cwdArg,
  'prod': { type: 'boolean', description: 'Act on the production deployment; never invent values; fail on missing required env', default: false },
  'preview': { type: 'string', description: 'Act on the preview deployment of this name (empty: the branch the CI build names, as convex deploy does); fills AUTH_SECRET, test-mode email and sandbox billing' },
  'defaults': { type: 'string', description: 'Write the project env defaults new deployments of this type start with: preview or dev' },
  'site-url': { type: 'string', description: 'The SITE_URL to write, replacing the one already set (a preview\'s own origin)' },
  'dry-run': { type: 'boolean', description: 'Print the plan without setting anything', default: false },
  'force': { type: 'string', description: 'Replace values already on the deployment with the local ones: a comma-separated list of names, or every name but BACKEND_ENVIRONMENT when bare (or "all"), which --prod refuses' },
  'json': { type: 'boolean', description: 'Machine-readable output', default: false },
} satisfies ArgsDef

const envPush = withContract('env push', {
  sideEffects: ['writes the dev deployment'],
  byFlag: {
    '--prod': ['writes production'],
    '--preview': ['writes a preview deployment'],
    '--defaults': ['writes project env defaults'],
    '--dry-run': ['reads only'],
  },
  json: '`{ deployment, dev, results: [{ name, action, detail, outcome, error }], missingRequired }`: `deployment` names what was written (`dev:<slug>`, `production`, `preview:<name>`, `defaults:<type>`); values never appear',
  exitCodes: {
    0: 'every value set, or nothing to set',
    1: 'refused, no deployment (or project defaults) reachable, a set failed, or required env is missing',
  },
}, defineCommand({
  meta: { name: 'push', description: 'Sync backend env from .env(.local) to the Convex deployment (dev deployments also get AUTH_SECRET/SITE_URL provisioned)' },
  args: envPushArgs,
  async run({ rawArgs }) {
    // Parsed again, with a bare `--preview` read as one without a name, and a bare `--force` as every name.
    const args = parseEnvPushArgs(rawArgs, envPushArgs)
    const rootDir = projectRoot(args)
    const target = envPushTarget(args)
    const siteUrl = parseSiteUrl(args['site-url'])
    if (siteUrl === null) return
    const refusal = 'refusal' in target ? target.refusal : deployKeyRefusal(target, rootDir) ?? forceRefusal(args.force, { prod: target.kind === 'deployment' && target.prod })
    if (refusal || 'refusal' in target) {
      console.error(`[nuxt-backend] ${refusal}`)
      process.exitCode = 1
      return
    }
    const resolved: EnvPushTarget = target
    if (resolved.kind === 'deployment' && refuseNonProductionKey(resolved.prod, rootDir)) return
    const force = parseForce(args.force)
    const common = { dryRun: args['dry-run'], ...(force ? { force } : {}), ...(siteUrl ? { siteUrl } : {}) }
    const run = resolved.kind === 'defaults'
      ? await runEnvDefaults(rootDir, { type: resolved.type, ...common })
      : await runEnvPush(rootDir, { ...common, ...(resolved.kind === 'preview' ? { preview: resolved.name } : { prod: resolved.prod }) })
    if (!run) {
      console.error(resolved.kind === 'defaults'
        ? '[nuxt-backend] Could not read the project\'s env defaults: they exist for cloud projects, with your Convex login or a deploy key. Run `npx convex dev` once with a cloud deployment, then push again.'
        : '[nuxt-backend] No Convex deployment reachable — run `npx convex dev` once, then push again.')
      process.exitCode = 1
      return
    }
    if (!args.json) {
      const label = resolved.kind === 'defaults' ? `project env defaults for new ${resolved.type} deployments` : run.deployment ?? 'deployment'
      console.log(`[nuxt-backend] env push → ${label}${run.dev ? ' (dev)' : ''}${args['dry-run'] ? ' — dry run' : ''}`)
    }
    const problems = reportEnvPush(run, { json: args.json, dryRun: args['dry-run'] })
    if (problems) process.exitCode = 1
  },
}))

export const env = defineCommand({
  meta: { name: 'env', description: 'Deployment environment helpers' },
  subCommands: { push: envPush, rotate: envRotate },
})
