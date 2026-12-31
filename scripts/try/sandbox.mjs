/**
 * The providers' sandbox keys for the try kit. The kit runs the playground on
 * a local deployment, with every provider in its test mode: billing in Polar's
 * sandbox, email to Resend's test addresses, models through the AI gateway.
 * The keys live in the repository's root `.env.local` (the file `pnpm dev`
 * reads), and Polar's token in `.env.sandbox` when `pnpm dev` sells through
 * another provider; this forwards them to the deployment, each value on
 * `convex env set`'s stdin, and syncs the billing catalog to Polar's sandbox.
 * Without a key, the capability reads `missing` and its pages show their
 * empty states.
 */
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readEnvFile, root, panelsDir } from './kit.mjs'

/** The keys forwarded, and the capability each one turns on. */
export const SANDBOX_KEYS = {
  BILLING_ACCESS_TOKEN: 'billing',
  EMAIL_API_KEY: 'email',
  EMAIL_FROM: 'email',
  AI_GATEWAY_API_KEY: 'ai',
}

/** What to add when there is no Polar token to forward. */
export const POLAR_TOKEN_HINT = 'add a Polar sandbox token to the root .env.sandbox as POLAR_ACCESS_TOKEN, or to .env.local as BILLING_ACCESS_TOKEN when it names no other BILLING_PROVIDER'

const loadEnvPush = () => import(pathToFileURL(join(root, 'src/env-push.ts')).href)

/**
 * Where a sandbox key is read from: its file, and its name there. The kit
 * sells through Polar, and `.env.local`'s BILLING_ACCESS_TOKEN is the key of
 * the provider BILLING_PROVIDER names beside it (Polar when it names none).
 * Another provider's key never goes to Polar: its token is then
 * `.env.sandbox`'s, where the sandbox matrix keeps one per provider.
 *
 * @param {string} name
 * @param {Record<string, string | undefined>} local
 * @returns {{ file: '.env.local' | '.env.sandbox', name: string }} The file, and the name in it.
 */
export function keySource(name, local) {
  const sellsThrough = local.BILLING_PROVIDER?.trim().toLowerCase() || 'polar'
  if (name === 'BILLING_ACCESS_TOKEN' && (sellsThrough !== 'polar' || !local[name])) return { file: '.env.sandbox', name: 'POLAR_ACCESS_TOKEN' }
  return { file: '.env.local', name }
}

/** The repository's own env: `.env` with `.env.local` over it. */
async function rootEnv() {
  const { readEnvFiles } = await import(pathToFileURL(join(root, 'src/deployment.ts')).href)
  return readEnvFiles(root)
}

/**
 * The sandbox keys the root's env files hold, by the name the deployment
 * reads each under. The two files' contents can be given (tests).
 *
 * @param {{ local?: Record<string, string | undefined>, sandbox?: Record<string, string | undefined> }} [files]
 * @returns {Promise<Record<string, string>>} Each key that has a value.
 */
export async function rootSandboxKeys({ local, sandbox } = {}) {
  const env = local ?? await rootEnv()
  const files = { '.env.local': env, '.env.sandbox': sandbox ?? readEnvFile(join(root, '.env.sandbox')) }
  return Object.fromEntries(Object.keys(SANDBOX_KEYS).flatMap((name) => {
    const source = keySource(name, env)
    const value = files[source.file][source.name]
    return value ? [[name, value]] : []
  }))
}

/** The deployment's value of an env name (`convex env get`), or `null` when it cannot be read. */
export async function deploymentValue(name) {
  const { runConvex } = await import(pathToFileURL(join(root, 'src/convex-cli.ts')).href)
  try {
    return (await runConvex(panelsDir, ['env', 'get', name])).stdout.trim()
  }
  catch {
    return null
  }
}

/** Remove an env name from the deployment (`convex env remove`). */
async function removeDeploymentValue(name) {
  const { runConvex } = await import(pathToFileURL(join(root, 'src/convex-cli.ts')).href)
  await runConvex(panelsDir, ['env', 'remove', name])
}

/**
 * Take another provider's key off the deployment: an earlier kit forwarded
 * `.env.local`'s BILLING_ACCESS_TOKEN whatever its provider, and the
 * deployment would go on sending it to Polar. Only the very key that file
 * holds for another provider goes. Resolves with whether it was there.
 *
 * @param {readonly string[]} held
 * @param {{ local?: Record<string, string | undefined>, get?: (name: string) => Promise<string | null>, remove?: (name: string) => Promise<void> }} [options]
 */
export async function dropForeignBillingKey(held, { local, get = deploymentValue, remove = removeDeploymentValue } = {}) {
  const name = 'BILLING_ACCESS_TOKEN'
  const env = local ?? await rootEnv()
  const foreign = keySource(name, env).file === '.env.local' ? undefined : env[name]?.trim()
  if (!foreign || !held.includes(name) || await get(name) !== foreign) return false
  await remove(name)
  return true
}

/**
 * Put the keys on the deployment: the ones it does not hold yet (`held`, its
 * env names), so a key set there by hand is never replaced. A key it holds
 * with another value than the root's (a renewed token, say) is named, never
 * replaced. Resolves with the names it set (`forwarded`) and the ones that
 * differ (`differing`); no value is ever returned or printed. `options`
 * stands in for the root's keys and the deployment's reads and writes (tests).
 *
 * @param {readonly string[]} held
 * @param {{ keys?: Record<string, string>, set?: (dir: string, name: string, value: string) => Promise<void>, get?: (name: string) => Promise<string | null> }} [options]
 * @returns {Promise<{ forwarded: string[], differing: string[] }>} Names only.
 */
export async function forwardSandboxKeys(held, { keys, set, get = deploymentValue } = {}) {
  const rootKeys = keys ?? await rootSandboxKeys()
  const write = set ?? (await loadEnvPush()).setDeploymentEnv
  const forwarded = []
  const differing = []
  for (const [name, value] of Object.entries(rootKeys)) {
    if (!held.includes(name)) {
      await write(panelsDir, name, value)
      forwarded.push(name)
      continue
    }
    const kept = await get(name)
    if (kept !== null && kept !== value.trim()) differing.push(name)
  }
  return { forwarded, differing }
}

/**
 * What the kit says of a key the deployment keeps with another value than
 * the root's file, and the command that sets the root's there: the value
 * goes from the file to `convex env set`'s stdin, never on a screen.
 *
 * @param {string} name
 * @param {{ file: string, name: string }} [source] Where the root's value is ({@link keySource}).
 */
export function differingKeyLine(name, source = { file: '.env.local', name }) {
  const theirs = source.name === name ? '' : ` ${source.name}`
  return `The deployment keeps its own ${name}, which differs from the root ${source.file}'s${theirs}; the kit never replaces a key the deployment holds. To use the root's, from the repository root: grep '^${source.name}=' ${source.file} | cut -d= -f2- | (cd templates/panels && npx convex env set ${name})`
}

/** {@link differingKeyLine} for each name, with the file its value is in now. */
export async function differingKeyLines(names) {
  if (names.length === 0) return []
  const local = await rootEnv()
  return names.map(name => differingKeyLine(name, keySource(name, local)))
}

/**
 * Create the playground's catalog in Polar's sandbox (`nuxt-backend billing
 * sync`): its ids land in `billing.generated.ts`, and the deployment loads
 * the products. A local deployment gets no webhooks from Polar, so the sync
 * leaves the webhook alone and says why. Resolves with whether it ran.
 * `options` stands in for the root's keys and the sync (tests).
 *
 * @param {(line: string) => void} log
 * @param {{ keys?: Record<string, string>, sync?: (...args: unknown[]) => Promise<{ errors: Error[] }> }} [options]
 */
export async function syncSandboxCatalog(log, options = {}) {
  const keys = options.keys ?? await rootSandboxKeys()
  if (!keys.BILLING_ACCESS_TOKEN) {
    log(`No catalog was synced: ${POLAR_TOKEN_HINT}, and run again.`)
    return false
  }
  const sync = options.sync ?? (await import(pathToFileURL(join(root, 'src/cli/billing.ts')).href)).runBillingSync
  // The sync reads the token, and whose it is, from the process env or the playground's own env files.
  process.env.BILLING_ACCESS_TOKEN = keys.BILLING_ACCESS_TOKEN
  process.env.BILLING_PROVIDER = 'polar'
  const { errors } = await sync(panelsDir, { environment: 'sandbox' }, { print: line => log(line) }).catch(error => ({ errors: [error] }))
  if (errors.length > 0) log(`The catalog could not be synced to Polar's sandbox (${errors[0].message}): billing pages show empty states.`)
  return errors.length === 0
}
