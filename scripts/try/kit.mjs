/**
 * What every try-kit command shares: where the playground (Panels,
 * templates/panels) and its local deployment are, the guard that keeps the kit off any deployment that is
 * not on this machine, the Convex and portless commands run against it, and
 * the origins the kit serves.
 *
 * That deployment is the one `templates/panels/.env.local` names: the file
 * the Convex CLI writes when it runs there. The repository root's
 * `.env.local` belongs to `pnpm dev`, which may name a cloud deployment: the
 * kit reads only the sandbox keys there (sandbox.mjs), and never touches a
 * cloud deployment.
 */
import { execFile, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isLocalDeploymentId, parseEnvFile } from '../../src/deployment.ts'

/** The repository root. */
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** The playground, whose `backend/` the local deployment runs. */
export const panelsDir = join(root, 'templates/panels')

/**
 * Put this checkout where the playground installs the package, unless it is
 * there already: the template's own dependency is the one npm has. The
 * others it finds in the repository's node_modules, above it.
 */
export function linkPackage() {
  const modules = join(panelsDir, 'node_modules')
  if (existsSync(join(modules, 'nuxt-backend'))) return
  mkdirSync(modules, { recursive: true })
  // A junction on Windows, where a symlink takes a privilege.
  symlinkSync(root, join(modules, 'nuxt-backend'), 'junction')
}

/** A command the repository installed, by its `node_modules/.bin` name: run directly, so a stop signal reaches it. */
export function bin(name) {
  return join(root, 'node_modules/.bin', name)
}

/** The portless name the playground is served under: https://panels.localhost. */
export const DEFAULT_NAME = 'panels'

/** Environment names a shell may export that would point the Convex CLI somewhere else. */
const DEPLOYMENT_OVERRIDES = ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'CONVEX_URL', 'CONVEX_SITE_URL']

/** A dotenv file, parsed as the package parses one (src/deployment.ts); `{}` when it does not exist. */
export function readEnvFile(path) {
  return existsSync(path) ? parseEnvFile(readFileSync(path, 'utf8')) : {}
}

/** What `templates/panels/.env.local` holds. */
export function panelsEnv() {
  return readEnvFile(join(panelsDir, '.env.local'))
}

/**
 * Why the kit will not run against what an env file (`templates/panels/.env.local`
 * by default) names, or `null` when it may. It runs on a local deployment
 * only (`local:` or `anonymous:`), or on none yet, which it then
 * provisions and asks about again. A deploy key or a self-hosted URL in the
 * file would make the Convex CLI act on another deployment, so either
 * refuses too.
 */
export function deploymentRefusal(env, file = 'templates/panels/.env.local') {
  if (env.CONVEX_DEPLOY_KEY || env.CONVEX_DEPLOYMENT_TOKEN) {
    return `${file} holds a deploy key, and the Convex CLI would act on the deployment it selects. Remove it: the try kit runs on a local deployment only.`
  }
  if (env.CONVEX_SELF_HOSTED_URL) {
    return `${file} names a self-hosted deployment (CONVEX_SELF_HOSTED_URL), which does not say whether it runs on this machine. Remove it: the try kit runs on a local deployment only.`
  }
  const deployment = env.CONVEX_DEPLOYMENT
  if (deployment && !isLocalDeploymentId(deployment)) {
    return `${file} names ${deployment.split(':')[0]}:…, a deployment off this machine. The try kit runs on a local deployment only: move that file aside (\`pnpm dev\` keeps using the root .env.local) and run again to provision one.`
  }
  return null
}

/**
 * The environment the kit's child processes get: the shell's, without the
 * names that would point the Convex CLI at another deployment (a deploy key
 * exported to run one production command must never come along), so the
 * playground's `.env.local` decides.
 */
export function childEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !DEPLOYMENT_OVERRIDES.includes(name)))
  return { ...env, ...extra }
}

/**
 * Drop those names from this process's own environment too, for the
 * package code the kit runs in-process (env push, billing sync).
 */
export function scrubDeploymentEnv() {
  for (const name of DEPLOYMENT_OVERRIDES) delete process.env[name]
}

/**
 * `convex <args>` in the playground (or `cwd`, with that app's own CLI),
 * resolving with its stdout; rejects with the end of its stderr.
 */
export function convex(args, { input, timeout = 120_000, env, cwd = panelsDir } = {}) {
  return new Promise((resolvePromise, reject) => {
    const cli = cwd === panelsDir ? bin('convex') : join(cwd, 'node_modules/.bin/convex')
    const child = execFile(cli, args, { cwd, env: env ?? childEnv(), timeout, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`convex ${args[0]} failed: ${String(stderr || error.message).trim().split('\n').slice(-6).join('\n')}`))
      else resolvePromise(stdout.trim())
    })
    if (input !== undefined) child.stdin?.end(input)
  })
}

/** `convex run <fn> <args>` on the local deployment, parsed from the JSON it prints. */
export async function convexRun(fn, args = {}) {
  const out = await convex(['run', fn, JSON.stringify(args)])
  return out ? JSON.parse(out) : null
}

/** `portless <args>`, synchronously; `{ status, stdout, stderr }`. */
export function portless(args, env = childEnv()) {
  // fallow-ignore-next-line security-sinks -- the repository's own portless binary, no shell, with subcommands and names the kit builds itself; verified 2026-10-19
  const result = spawnSync(bin('portless'), args, { cwd: root, env, encoding: 'utf8' })
  return { status: result.status ?? 1, stdout: (result.stdout ?? '').trim(), stderr: (result.stderr ?? '').trim() }
}

/** The ports a local deployment listens on, from the URLs the Convex CLI wrote beside it. */
export function localPorts(env) {
  const port = url => (url ? Number(new URL(url).port) || null : null)
  const cloud = port(env.CONVEX_URL)
  const site = port(env.CONVEX_SITE_URL) ?? (cloud ? cloud + 1 : null)
  return cloud && site ? { cloud, site } : null
}

/**
 * Proxy a local deployment's two ports beside the app, under the same proxy:
 * `api.<name>` and `site.<name>`. `cleanup` takes the routes down again.
 * Resolves with their origins; throws when portless refuses one.
 */
export function proxyDeployment(app, name, ports, env, cleanup) {
  for (const [label, port] of [['api', ports.cloud], ['site', ports.site]]) {
    const alias = `${label}.${name}`
    const added = portless(['alias', alias, String(port), '--force'], env)
    if (added.status !== 0) throw Object.assign(new Error(`portless could not proxy the deployment: ${added.stderr || added.stdout}`), { tryKit: true })
    cleanup.push(() => portless(['alias', '--remove', alias], env))
  }
  return { api: siblingOrigin(app, 'api'), site: siblingOrigin(app, 'site') }
}

/** The capabilities whose key spends a shared account's quota or money: the key each has, its flag, and what happens without it. */
export const SPENDING = {
  email: { key: 'EMAIL_API_KEY', flag: '--email', without: 'no mail goes out, and sign-in codes print in this terminal' },
  ai: { key: 'AI_GATEWAY_API_KEY', flag: '--ai', without: 'no paid model is called' },
}

/** The spending capabilities a command line asks for by their flags. */
export function askedSpending(argv) {
  return Object.keys(SPENDING).filter(capability => argv.includes(SPENDING[capability].flag))
}

/** The flags `pnpm try` takes, each documented in CONTRIBUTING.md (Try Everything). */
export const TRY_FLAGS = ['--lan', '--tailscale', ...Object.values(SPENDING).map(({ flag }) => flag), '--name']

/** The flags `pnpm try` takes. */
export function parseTryArgs(argv) {
  const options = { mode: 'localhost', name: DEFAULT_NAME, spend: askedSpending(argv) }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--lan') options.mode = 'lan'
    else if (arg === '--tailscale') options.mode = 'tailscale'
    else if (arg === '--name' && argv[index + 1]) options.name = argv[++index]
    else if (arg.startsWith('--name=')) options.name = arg.slice('--name='.length)
    else if (!Object.values(SPENDING).some(({ flag }) => flag === arg)) throw new Error(`Unknown option ${arg}. Use ${TRY_FLAGS.slice(0, -1).join(', ')} or ${TRY_FLAGS.at(-1)} <name>.`)
  }
  if (argv.includes('--lan') && argv.includes('--tailscale')) throw new Error('Pick one of --lan and --tailscale.')
  if (!/^[a-z\d](?:[a-z\d-]*[a-z\d])?$/.test(options.name)) throw new Error(`--name ${options.name} is no hostname label: lowercase letters, digits and hyphens.`)
  return options
}

/**
 * The origin of a sibling route under the same proxy: `api` beside
 * `https://panels.localhost` is `https://api.panels.localhost`
 * (the proxy's port, when it has one, kept).
 */
export function siblingOrigin(origin, label) {
  const url = new URL(origin)
  url.hostname = `${label}.${url.hostname}`
  return url.origin
}

/** Wait until `check` resolves truthy, polling; resolves with its value, or rejects after `timeoutMs`. */
export async function waitFor(check, { timeoutMs = 120_000, intervalMs = 1_000, what = 'the condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check().catch(() => null)
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${what}.`)
    await new Promise(done => setTimeout(done, intervalMs))
  }
}

/**
 * The admin key of an anonymous local deployment, from the state the Convex
 * CLI keeps for it under `templates/panels/.convex/local/`; `null` when it is not
 * there (a local deployment of a signed-in account keeps it elsewhere).
 */
function localAdminKey(deployment) {
  const name = deployment.slice(deployment.indexOf(':') + 1)
  const base = join(panelsDir, '.convex/local')
  for (const dir of existsSync(base) ? readdirSync(base) : []) {
    const path = join(base, dir, 'config.json')
    if (!existsSync(path)) continue
    const config = JSON.parse(readFileSync(path, 'utf8'))
    if (config.deploymentName === name && typeof config.adminKey === 'string') return config.adminKey
  }
  return null
}

/**
 * What the dev server needs to sign in as one of the sample's people in one click: the local
 * deployment's log, which echoes each sign-in code, and the key that reads
 * it. Nothing where the app is served beyond this machine (`--lan`,
 * `--tailscale`), or where the key is not in the checkout: an
 * administrator's code then stays in the terminal.
 */
export function signInEnv(served, env = panelsEnv(), key = localAdminKey(env.CONVEX_DEPLOYMENT ?? '')) {
  const { hostname } = new URL(served)
  const ports = localPorts(env)
  if (!key || !ports || !(hostname === 'localhost' || hostname.endsWith('.localhost'))) return {}
  return { TRY_KIT_DEPLOYMENT_URL: `http://127.0.0.1:${ports.cloud}`, TRY_KIT_ADMIN_KEY: key }
}

/**
 * What answers on the local deployment's port: `'ours'`, `'down'`
 * (nothing), or `'foreign'`, another local deployment that refuses this
 * one's admin key. Two checkouts each given an anonymous deployment on the
 * default ports collide that way: while the other runs, this one can't, and
 * the kit must not mistake it for its own.
 */
export async function portHolder(env, key = localAdminKey(env.CONVEX_DEPLOYMENT ?? '')) {
  const ports = localPorts(env)
  let response
  try {
    // fallow-ignore-next-line security-sinks -- a loopback URL on the local deployment's own port, from templates/panels/.env.local; verified 2026-10-19
    response = await fetch(`http://127.0.0.1:${ports.cloud}/api/check_admin_key`, { headers: key ? { authorization: `Convex ${key}` } : {}, signal: AbortSignal.timeout(2_000) })
  }
  catch {
    return 'down'
  }
  if (!key) return 'ours'
  return response.ok ? 'ours' : 'foreign'
}

/** What the kit says when another local deployment holds this one's ports. */
export function foreignPortsMessage(env) {
  const ports = localPorts(env)
  return `Ports ${ports.cloud} and ${ports.site} are held by another local deployment (another checkout's \`convex dev\`?), not the one templates/panels/.env.local names. Stop that one first: two local deployments can't share their ports.`
}

/** `GET` one of Better Auth's routes on a local deployment's site URL. */
function authRoute(siteUrl, path, timeoutMs) {
  // fallow-ignore-next-line security-sinks -- the local deployment's own loopback site URL, from the ports templates/panels/.env.local names; verified 2026-10-19
  return fetch(new URL(`/api/auth${path}`, siteUrl), { signal: AbortSignal.timeout(timeoutMs) })
}

/** Whether a deployment's HTTP actions answer Better Auth's `GET /api/auth/ok`: the app's functions are on it. */
export async function deploymentAnswers(siteUrl) {
  const response = await authRoute(siteUrl, '/ok', 2_000)
  if (!response.ok) return false
  return (await response.json())?.ok === true
}

/**
 * Make the deployment's session signing key before anyone signs in, by
 * asking for the public keys, which makes one when there is none. Convex
 * keeps the keys it has read for about five minutes, so when several first
 * sign-ins each make a key of their own, it refuses the sessions signed with
 * the ones it has not read.
 */
export async function makeSigningKey(siteUrl) {
  const response = await authRoute(siteUrl, '/convex/jwks', 30_000)
  if (!response.ok) throw new Error(`The deployment answered ${response.status} when asked for its session signing keys.`)
}

/**
 * What the session started, and how it ends: on Ctrl-C (which reaches the
 * children from the terminal too), on SIGTERM, or when a child exits, every
 * child is stopped, then what was set up for them (the proxies) is taken down
 * again, before this process exits.
 */
export function createSession() {
  const children = []
  const cleanup = []
  let ending = null
  // Each child leads a process group of its own, so a stop reaches everything
  // under it (a package manager in between passes no signal on).
  const signalGroup = (child, name) => {
    try {
      process.kill(-child.pid, name)
    }
    catch { /* already gone */ }
  }
  const end = async (code) => {
    ending ??= (async () => {
      for (const { child } of children) signalGroup(child, 'SIGINT')
      const forced = setTimeout(() => children.forEach(({ child }) => signalGroup(child, 'SIGKILL')), 15_000)
      await Promise.all(children.map(({ exited }) => exited))
      clearTimeout(forced)
      for (const step of cleanup.reverse()) await step()
      process.exit(code)
    })()
    return ending
  }
  for (const name of ['SIGINT', 'SIGTERM']) process.on(name, () => end(130))
  return {
    cleanup,
    end,
    /** Start a child printing to the terminal, in its own process group. */
    start(command, args, options) {
      // fallow-ignore-next-line security-sinks -- the repository's own installed tools (convex, portless, nuxt) and this Node binary, no shell, with arguments the kit builds itself; verified 2026-10-19
      const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'], detached: true, ...options })
      const exited = new Promise(done => child.on('exit', (code, signal) => done(code ?? (signal ? 130 : 1))))
      children.push({ child, exited })
      exited.then(code => end(code))
      return child
    },
  }
}
