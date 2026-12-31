/**
 * `nuxt-backend dev` — Convex and Nuxt from one command.
 *
 * The scaffold's `convex.config.ts` requires AUTH_SECRET and SITE_URL on the
 * deployment. `convex dev --start "nuxt dev"` alone never starts Nuxt on a new
 * deployment: its first push fails without them, Convex starts the child only
 * after a successful push, and the values come from this package's env
 * provisioning, which otherwise runs inside Nuxt. So this command puts them
 * there first:
 *
 * 1. scaffold `backend/` when the app has no functions directory yet — or
 *    Convex would create `convex/`, and the scaffold would follow it there;
 * 2. `convex dev --once` when no deployment is configured, or a local one's
 *    data was deleted (the login and project prompts happen here, before
 *    anything else prints). A self-hosted backend and a dev deploy key name
 *    one without `CONVEX_DEPLOYMENT`;
 * 3. `env push` on a dev deployment not yet provisioned (the same engine and
 *    marker as the module's dev-startup auto-provision);
 * 4. `convex dev --start "nuxt dev …"`: the first push now succeeds, codegen
 *    runs before Nuxt starts, and Convex owns the Nuxt process. Nuxt ending
 *    ends Convex too (`startCommand`), and Nuxt prints plain lines, so that
 *    the backend's stay readable (`nuxtDevEnv`).
 *
 * `--anonymous` runs both Convex steps with `CONVEX_AGENT_MODE=anonymous` in
 * their env, so step 2 creates an account-free local deployment without a
 * login or a question. Set from Node rather than the shell, it works the same
 * on macOS, Linux and Windows.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { delimiter, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { spawnConvex } from '../convex-cli'
import { noDeploymentMessage, reachesHost } from '../convex-hosts'
import { REQUIRED_DEPLOYMENT_ENV } from '../convex/core/env-registry'
import { configuredDeployment, forgetLocalMarkers, isEnvProvisioned, markEnvProvisioned, runEnvPush, selectedDeployment, type EnvPushRunResult, type SelectedDeployment } from '../env-push'
import { deriveDeploymentUrls, isLocalDeploymentId, lostLocalData } from '../deployment'
import { finding, type PreflightFinding } from '../diagnostics/findings'
import { keepManagedFiles, scaffoldBackendFiles, watchManagedFiles } from '../scaffold'
import { resolveFunctionsDir } from '../functions-dir'
import { jsonLike } from '../source-text'
import { canPrompt, withContract } from './contract'
import { CommandFailure, refusal } from './failure'

/** The side effects `runDev` performs, injectable for tests. */
export interface DevSteps {
  /** `convex <args>` with the terminal attached; resolves with its exit code. */
  convex: (args: string[], env: NodeJS.ProcessEnv) => Promise<number>
  /** The `env push` engine against the configured deployment. */
  envPush: () => Promise<EnvPushRunResult | null>
  /** Whether this machine reaches a host, asked when no deployment could be set up. */
  reaches: (host: string) => Promise<boolean>
  log: (line: string) => void
}

/** Quote one argument for the shell `convex dev --start` runs its command in. */
export function shellQuote(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg
  return `"${arg.replace(/(["\\$`])/g, '\\$1')}"`
}

/** `nuxt dev` with the arguments this command was given, as one command line. */
export function nuxtDevCommand(args: readonly string[]): string {
  return ['nuxt', 'dev', ...args].map(shellQuote).join(' ')
}

/**
 * What `convex dev --start` runs: Nuxt, and then the end of Convex. Nuxt reads
 * the terminal's keys itself, so its `q`, and a Ctrl-C under its live panel,
 * end Nuxt alone, with exit code 0. Convex takes that for a task that is done and goes on, with its
 * local backend. The shell it started therefore asks it to stop, by the signal
 * Convex cleans up on. A stop that came through Convex sets the trap off
 * instead: a second signal would cut its cleanup short. Windows has no such
 * signal: a failing command is what ends Convex there. A Nuxt that fails still
 * fails the command by itself.
 */
export function startCommand(args: readonly string[], platform: NodeJS.Platform = process.platform): string {
  const nuxt = nuxtDevCommand(args)
  return platform === 'win32' ? `${nuxt} && exit ${INTERRUPTED}` : `trap 'exit 0' INT TERM; ${nuxt} && kill -INT $PPID`
}

/**
 * The env Nuxt runs in here. Its live panel redraws the terminal's last lines
 * and knows nothing of Convex, which prints to the same terminal: a line of
 * the backend, a sign-in code among them, is painted over within a second.
 * So Nuxt prints plain lines, unless the person asked for the panel, by
 * `NUXT_TUI` or `--tui`.
 */
export function nuxtDevEnv(args: readonly string[], env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return env.NUXT_TUI || args.includes('--tui') ? env : { ...env, NUXT_TUI: 'plain' }
}

/** Split this command's own `--cwd` and `--anonymous` off the raw arguments; the rest go to `nuxt dev`. */
export function splitDevArgs(rawArgs: readonly string[]): { cwd: string, anonymous: boolean, nuxtArgs: string[] } {
  let cwd = '.'
  let anonymous = false
  const nuxtArgs: string[] = []
  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index]!
    if (arg === '--cwd' && index + 1 < rawArgs.length) cwd = rawArgs[++index]!
    else if (arg.startsWith('--cwd=')) cwd = arg.slice('--cwd='.length)
    else if (arg === '--anonymous') anonymous = true
    else nuxtArgs.push(arg)
  }
  return { cwd, anonymous, nuxtArgs }
}

/**
 * The dev server's origin when `nuxt dev` is told another port
 * (`--port 3100`, `--port=3100`, `-p 3100`), so a new dev deployment's
 * SITE_URL is where the app runs; `undefined` for the default port.
 */
export function devSiteUrl(nuxtArgs: readonly string[]): string | undefined {
  let port: string | undefined
  for (let index = 0; index < nuxtArgs.length; index++) {
    const arg = nuxtArgs[index]!
    if ((arg === '--port' || arg === '-p') && index + 1 < nuxtArgs.length) port = nuxtArgs[index + 1]
    else if (arg.startsWith('--port=')) port = arg.slice('--port='.length)
  }
  if (!port || !/^\d{1,5}$/.test(port) || port === '3000' || Number(port) < 1 || Number(port) > 65535) return undefined
  return `${nuxtArgs.includes('--https') ? 'https' : 'http'}://localhost:${port}`
}

/** What the Convex CLI reads to set up an account-free local deployment without asking. */
const CONVEX_ANONYMOUS = { CONVEX_AGENT_MODE: 'anonymous' } as const

/** A plain `nuxt dev` script, the one the Nuxt starter ships, and its arguments. */
const PLAIN_NUXT_DEV = /^(?:npx )?(?:nuxt|nuxi) dev(?<args>(?: [^&|;'"]*)?)$/
/**
 * What the base module rewrites that script to: `convex dev --start "nuxt dev …"`
 * (single quotes before nuxt-convex-module 0.11, so both match).
 */
const COMBINED_NUXT_DEV = /^convex dev --start (['"])(?:npx )?(?:nuxt|nuxi) dev(?<args>(?: [^&|;'"]*)?)\1$/

/**
 * The `dev` script this command should replace, as `nuxt-backend dev` with the
 * same arguments: a missing one, a plain `nuxt dev`, or the base module's
 * `convex dev --start "nuxt dev"`, which never starts Nuxt on a new
 * deployment. `null` for any other script: one the app wrote stays its own.
 */
export function backendDevScript(script: string | undefined): string | null {
  if (script === undefined) return 'nuxt-backend dev'
  const match = PLAIN_NUXT_DEV.exec(script.trim()) ?? COMBINED_NUXT_DEV.exec(script.trim())
  return match ? `nuxt-backend dev${match.groups?.args ?? ''}` : null
}

interface Manifest {
  source: string
  manifest: { scripts?: Record<string, string> }
}

function readManifest(rootDir: string): Manifest | null {
  try {
    const source = readFileSync(join(rootDir, 'package.json'), 'utf-8')
    return { source, manifest: JSON.parse(source) as Manifest['manifest'] }
  }
  catch {
    return null
  }
}

/** Whether a `dev` script is the base module's `convex dev --start "nuxt dev"`. */
function isCombinedDevScript(script: string | undefined): script is string {
  return script !== undefined && COMBINED_NUXT_DEV.test(script.trim())
}

/**
 * Point the app's `dev` script at `nuxt-backend dev` (see `backendDevScript`),
 * keeping the manifest's formatting. Returns the script now in place when it
 * runs this command, `null` when the app keeps a script of its own. With
 * `onlyCombined`, only the base module's `convex dev --start` script is
 * replaced: what `doctor --fix` repairs.
 */
export function adoptBackendDevScript(rootDir: string, { onlyCombined = false } = {}): { script: string, changed: boolean } | null {
  const read = readManifest(rootDir)
  if (!read) return null
  const { source, manifest } = read
  const current = manifest.scripts?.dev
  if (current?.trim().startsWith('nuxt-backend dev')) return { script: current, changed: false }
  if (onlyCombined && !isCombinedDevScript(current)) return null
  const script = backendDevScript(current)
  if (!script) return null
  writeFileSync(join(rootDir, 'package.json'), jsonLike(source, { ...manifest, scripts: { ...manifest.scripts, dev: script } }))
  return { script, changed: true }
}

/**
 * `doctor`'s check of the `dev` script: the base module's
 * `convex dev --start "nuxt dev"` works only once AUTH_SECRET and SITE_URL
 * are on the deployment, and on a new one it waits for them forever. Empty for
 * any other script.
 */
export function devScriptFinding(rootDir: string): PreflightFinding[] {
  const script = readManifest(rootDir)?.manifest.scripts?.dev
  if (!isCombinedDevScript(script)) return []
  return [finding(
    'dev-script',
    'warn',
    `\`dev\` runs \`${script}\`, which never starts Nuxt on a new deployment: its first push needs AUTH_SECRET and SITE_URL, and those are provisioned from inside Nuxt.`,
    'Run: npx nuxt-backend doctor --fix (points dev at nuxt-backend dev)',
  )]
}

/** What `convex` exits with when SIGINT stopped it: a Ctrl-C, or a stop this process passed on. */
const INTERRUPTED = 130

/** How long the local backend of a finished `convex dev --once` has to stop. */
const BACKEND_STOP_LIMIT = 10_000

/** Whether something on this machine takes connections at `url`'s port. */
function listens(url: string): Promise<boolean> {
  const { hostname, port } = new URL(url)
  return new Promise((resolve) => {
    const socket = connect({ host: hostname, port: Number(port) })
    const settle = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

/**
 * Wait for the local backend `convex dev --once` ran on to stop answering.
 * Convex asks it to stop and exits without waiting; a `convex env list` that
 * finds it still answering starts no backend of its own, and fails or hangs
 * when that one goes. False when a Ctrl-C ended the wait.
 */
async function localBackendStopped(rootDir: string, deployment: string | null): Promise<boolean> {
  const url = isLocalDeploymentId(deployment) ? deriveDeploymentUrls(rootDir)?.url : undefined
  if (!url) return true
  let interrupted = false
  const interrupt = () => {
    interrupted = true
  }
  process.on('SIGINT', interrupt)
  try {
    const deadline = Date.now() + BACKEND_STOP_LIMIT
    while (!interrupted && Date.now() < deadline && await listens(url)) await sleep(100)
  }
  finally {
    process.off('SIGINT', interrupt)
  }
  return !interrupted
}

/** The deployment a run is for; `created` when this run set it up. `null` when that ended without one, `INTERRUPTED` when it was stopped. */
type Attached = { deployment: string, created: boolean } | null | typeof INTERRUPTED

/** Set a deployment up with `convex dev --once`: the login and project prompts happen there. */
async function setUpDeployment(rootDir: string, env: NodeJS.ProcessEnv, steps: DevSteps): Promise<Attached> {
  // Before and not after: this process may end with its terminal, and the next one finds a deployment it takes for an old one.
  forgetLocalMarkers(rootDir)
  // On a new deployment this push fails on the env it has not been given
  // yet. That is expected: the deployment exists and CONVEX_DEPLOYMENT is in
  // .env.local by then, which is all this step is for.
  const code = await steps.convex(['dev', '--once', '--typecheck', 'disable'], env)
  // Asked to stop: provisioning and starting now would undo that.
  if (code === INTERRUPTED) return INTERRUPTED
  const deployment = configuredDeployment(rootDir)
  if (!await localBackendStopped(rootDir, deployment)) return INTERRUPTED
  return deployment === null ? null : { deployment, created: true }
}

/**
 * The deployment this run is for: the dev one the env selects, else the one
 * `CONVEX_DEPLOYMENT` names, else one set up here. A local one whose data was
 * deleted is set up again.
 */
async function attachDeployment(rootDir: string, selected: SelectedDeployment, env: NodeJS.ProcessEnv, steps: DevSteps, anonymous: boolean): Promise<Attached> {
  const named = configuredDeployment(rootDir)
  const configured = selected.name ?? named
  if (!configured) {
    steps.log(anonymous
      ? 'No Convex deployment yet: `convex dev --once` starts an account-free local one. `npx convex login` moves it into your account later.'
      : 'No Convex deployment yet: `convex dev --once` sets one up. Log in and pick a project when it asks.')
    return setUpDeployment(rootDir, env, steps)
  }
  if (lostLocalData(rootDir, configured)) {
    steps.log(`The data of ${configured} was deleted: \`convex dev --once\` sets up an empty deployment in its place.`)
    return setUpDeployment(rootDir, env, steps)
  }
  if (anonymous && !configured.startsWith('anonymous:')) {
    steps.log(`--anonymous: ${configured === named ? 'CONVEX_DEPLOYMENT' : 'the env here'} already names ${configured}, and this run uses it. Remove it from .env.local to start on an account-free local deployment instead.`)
  }
  return { deployment: configured, created: false }
}

/**
 * `env push` on a dev deployment, once: a clean run leaves the shared marker.
 * One refused because the env selects another deployment says why and leaves
 * no marker. False when a name Convex waits for could not be written (a push
 * writes only those the deployment lacks), `null` when the push never got to
 * see what the deployment holds.
 */
async function provisionEnv(rootDir: string, deployment: string, steps: DevSteps): Promise<boolean | null> {
  if (isEnvProvisioned(rootDir, deployment)) return true
  const { kind, why } = await selectedDeployment(rootDir)
  if (kind !== 'dev') {
    if (why) steps.log(`env push skipped: ${why}`)
    return true
  }
  let failed = false
  const run = await steps.envPush().catch((error: unknown) => {
    steps.log(`env push failed: ${error instanceof Error ? error.message : String(error)}`)
    failed = true
    return null
  })
  if (!run) {
    if (!failed) steps.log(`env push failed: the variables ${deployment} holds could not be read.`)
    return null
  }
  for (const { action, outcome, error } of run.results) {
    if (outcome === 'set') steps.log(`env push: ${action.name} — ${action.detail}`)
    else if (outcome === 'failed') steps.log(`env push: ${action.name} failed — ${error}`)
  }
  const unwritten = run.results.filter(result => result.outcome === 'failed').map(result => result.action.name)
  if (unwritten.length === 0) markEnvProvisioned(rootDir, deployment)
  return !REQUIRED_DEPLOYMENT_ENV.some(name => unwritten.includes(name))
}

/** Whether the first run would have to ask for a login and a project: no deployment yet, and nothing in the shell, `.env.local` or `.env` that stands in for a person. */
async function needsLogin(rootDir: string): Promise<boolean> {
  return process.env.CONVEX_AGENT_MODE !== 'anonymous' && (await selectedDeployment(rootDir)).kind === 'none'
}

/** Run the four steps (see the file header); resolves with the exit code to pass on. */
export async function runDev(rootDir: string, nuxtArgs: readonly string[], steps: DevSteps, { anonymous = false } = {}): Promise<number> {
  // `convex dev` pushes every save without asking, and takes the deployment the env selects, `--anonymous` or not.
  const selected = await selectedDeployment(rootDir)
  const { kind, why } = selected
  if (kind === 'production' || kind === 'unknown') throw refusal(`every file you save would go to ${kind === 'production' ? 'production' : 'a deployment that may be production'}. ${why}`)
  // `nuxt` for the command Convex starts, whether this runs from a package
  // script (which already has it on PATH) or straight from a terminal.
  const env = {
    ...process.env,
    ...(anonymous ? CONVEX_ANONYMOUS : {}),
    PATH: [join(rootDir, 'node_modules/.bin'), process.env.PATH].filter(Boolean).join(delimiter),
  }

  if (!existsSync(join(rootDir, resolveFunctionsDir(rootDir)))) {
    scaffoldBackendFiles(rootDir, { log: steps.log })
  }
  // A managed file an earlier version wrote takes this version's text before the push.
  else keepManagedFiles(rootDir, steps.log)

  const attached = await attachDeployment(rootDir, selected, env, steps, anonymous)
  if (attached === INTERRUPTED) return INTERRUPTED
  if (!attached) {
    steps.log(await noDeploymentMessage(env.CONVEX_AGENT_MODE === 'anonymous', steps.reaches))
    return 1
  }
  const { deployment, created } = attached
  // Convex would wait for the names the deployment lacks, and never start Nuxt. A new one has none.
  const provisioned = await provisionEnv(rootDir, deployment, steps)
  if (provisioned === false || (provisioned === null && created)) {
    steps.log(`${deployment} is set up, but not its variables, and Convex starts nothing without AUTH_SECRET and SITE_URL. Run this command again: it goes on from here.`)
    return 1
  }
  if (provisioned === null) {
    steps.log(`Starting on what ${deployment} holds already. If Nuxt doesn't start, AUTH_SECRET or SITE_URL is missing there: run \`npx nuxt-backend env push\`.`)
  }
  const stopWatching = watchManagedFiles(rootDir, steps.log)
  const code = await steps.convex(['dev', '--start', startCommand(nuxtArgs)], nuxtDevEnv(nuxtArgs, env)).finally(stopWatching)
  // Someone asked for the stop, by a key or a signal: that is how this command ends well.
  return code === INTERRUPTED ? 0 : code
}

export const dev = withContract('dev', {
  sideEffects: ['writes project files', 'writes the dev deployment'],
  data: null,
  exitCodes: {
    0: 'Convex and Nuxt stopped cleanly',
    1: 'no deployment could be set up, its variables could not be written, or Convex failed (dev then exits with Convex\'s own code)',
    3: 'the first run needs a Convex login and there is no terminal to ask at: sign in, or pass `--anonymous`',
  },
}, {
  meta: {
    name: 'dev',
    description: 'Run Convex and Nuxt together: set up the dev deployment on the first run, provision its env, then `convex dev --start "nuxt dev"` (other arguments go to nuxt dev)',
  },
  args: {
    anonymous: { type: 'boolean', description: 'Start on an account-free local deployment, with no Convex login and no question, on every OS', default: false },
  },
  forwards: true,
  async run({ rawArgs, rootDir }) {
    const { anonymous, nuxtArgs } = splitDevArgs(rawArgs)
    if (!anonymous && !canPrompt() && await needsLogin(rootDir)) {
      throw new CommandFailure({ code: 'convex-login', message: 'there is no Convex deployment yet, and setting one up asks for a login and a project: run it once at a terminal, or pass --anonymous for an account-free local one.', fix: 'npx nuxt-backend dev --anonymous', kind: 'person' })
    }
    // While Convex runs, a stop signal sent here is passed on to it and this
    // process waits for it to clean up (spawnConvex). On Windows a console
    // Ctrl-C reaches Convex, and through it Nuxt, on its own, and the child
    // cannot be stopped gracefully from here, so this process only waits.
    if (process.platform === 'win32') process.on('SIGINT', () => {})
    const log = (line: string) => console.log(`[nuxt-backend] ${line}`)
    process.exitCode = await runDev(rootDir, nuxtArgs, {
      convex: (args, env) => spawnConvex(rootDir, args, { env }),
      envPush: () => runEnvPush(rootDir, { ...(devSiteUrl(nuxtArgs) ? { devSiteUrl: devSiteUrl(nuxtArgs) } : {}) }),
      reaches: host => reachesHost(rootDir, host),
      log,
    }, { anonymous })
  },
})
