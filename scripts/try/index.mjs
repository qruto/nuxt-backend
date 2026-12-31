#!/usr/bin/env node
/**
 * `pnpm try` — the playground (Panels, templates/panels) on this checkout of
 * the package and on the providers' sandboxes, from one command. It is what
 * a reader of /docs/start/playground gets, plus what a maintainer needs:
 *
 * 1. this checkout linked where the playground installs the package;
 * 2. its local Convex deployment (`templates/panels/.env.local`), reused, or
 *    provisioned with no account when there is none; never a cloud one;
 * 3. its env: `env push` (a generated AUTH_SECRET, and `BACKEND_ENVIRONMENT`
 *    as `development`: mail in test mode, the local origins trusted, codes
 *    echoed) and `SITE_URL` set to the origin the playground is served at;
 * 4. the Polar sandbox token of the root `.env.local` forwarded to the
 *    deployment, and the catalog synced to Polar's sandbox
 *    (scripts/try/sandbox.mjs, with the token out of `.env.sandbox` when
 *    `pnpm dev` sells through another provider). The mail and gateway keys
 *    stay out: they spend a shared account's quota and money. Sign-in codes
 *    print in the terminal, and prepared models stand in for the real ones;
 * 5. the deployment's two URLs proxied over HTTPS beside the app
 *    (`https://api.<name>.localhost`, `https://site.<name>.localhost`), so a
 *    phone can reach them and no browser sees mixed content;
 * 6. `convex dev` for the playground's functions, then its own sample data
 *    (backend/sample.ts), and the app on `https://<name>.localhost`.
 *
 *   pnpm try                  https://panels.localhost
 *   pnpm try --lan            https://panels.local, for devices on this network
 *   pnpm try --tailscale      the app on this machine's tailnet name, with trusted certificates
 *   pnpm try --name <name>    another name, to run beside another checkout
 *   pnpm try --email          real mail in test mode, through the root's Resend key: each one counts in its daily quota
 *   pnpm try --ai             real models, through the root's AI gateway key: each call costs money
 *
 * A portless proxy that is already running keeps the mode it started in (it
 * remembers LAN mode, too): the origin the kit prints is the one portless
 * serves, and SITE_URL follows it. Stop the proxy (`portless proxy stop`)
 * to switch between `pnpm try` and `pnpm try --lan`.
 *
 * `PORTLESS=0 pnpm try` serves without the proxy, on http://localhost:3000 (or `PORT`).
 * Ctrl-C stops everything it started.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { bin, childEnv, convex, convexRun, createSession, deploymentAnswers, deploymentRefusal, foreignPortsMessage, linkPackage, localPorts, makeSigningKey, parseTryArgs, portHolder, portless, proxyDeployment, root, scrubDeploymentEnv, signInEnv, SPENDING, waitFor, panelsDir, panelsEnv } from './kit.mjs'
import { deploymentValue, differingKeyLines, dropForeignBillingKey, dropUnaskedKeys, forwardSandboxKeys, leftOutLines, POLAR_TOKEN_HINT, rootSandboxKeys, syncSandboxCatalog, unaskedKeyRefusal } from './sandbox.mjs'

/** The HTTPS ports `tailscale serve` shares the deployment's two URLs on: outside portless's own (443, 8443…). */
const TAILNET_PORTS = { api: 9443, site: 9444 }

const log = line => console.log(`\x1B[36m[try]\x1B[0m ${line}`)

/** Stop the session with a message: what was set up is taken down first. */
function fail(message) {
  throw Object.assign(new Error(message), { tryKit: true })
}

/** The local deployment, provisioned anonymously (no account, no prompt) when `templates/panels/.env.local` names none. */
async function ensureDeployment() {
  let env = panelsEnv()
  const refusal = deploymentRefusal(env)
  if (refusal) fail(refusal)
  if (!env.CONVEX_DEPLOYMENT) {
    log('No local deployment yet: provisioning one on this machine (no account needed)…')
    // Its first push fails on the env it has not been given yet; the deployment exists by then.
    await convex(['dev', '--once', '--typecheck', 'disable'], { env: childEnv({ CONVEX_AGENT_MODE: 'anonymous' }), timeout: 600_000 }).catch(() => {})
    env = panelsEnv()
    if (!env.CONVEX_DEPLOYMENT) fail('Could not provision a local deployment: run `CONVEX_AGENT_MODE=anonymous pnpm exec convex dev --once` in templates/panels/ to see why.')
    // Whatever the CLI chose (a signed-in account can get a cloud one), the kit acts on a local deployment only.
    const chosen = deploymentRefusal(env)
    if (chosen) fail(chosen)
  }
  const ports = localPorts(env)
  if (!ports) fail('templates/panels/.env.local names a local deployment but not its URLs (CONVEX_URL): run `pnpm exec convex dev --once` in templates/panels/ to write them.')
  if (await portHolder(env) === 'foreign') fail(foreignPortsMessage(env))
  return { deployment: env.CONVEX_DEPLOYMENT, ports }
}

/** This machine's tailnet name, from `tailscale status --json`. */
function tailnetName() {
  const status = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8' })
  if (status.error) fail('--tailscale needs the Tailscale CLI on PATH, connected, with HTTPS certificates on for the tailnet.')
  const name = JSON.parse(status.stdout || '{}').Self?.DNSName?.replace(/\.$/, '')
  if (!name) fail('Tailscale is not connected: `tailscale status` has no name for this machine.')
  return name
}

/** The env portless runs in for a mode: LAN mode, or sharing on the tailnet. */
const MODE_ENV = { localhost: {}, lan: { PORTLESS_LAN: '1' }, tailscale: { PORTLESS_TAILSCALE: '1' } }

/**
 * Share the deployment's two ports on the tailnet over HTTPS: the
 * browser-side URLs in tailscale mode. Each share runs in the foreground as
 * a child of the session, so it ends with the kit however the kit ends; a
 * share a crashed earlier run left behind (`--bg`, or Tailscale's stored
 * config) is turned off first.
 */
function shareOnTailnet(ports, session) {
  const host = tailnetName()
  for (const [label, port] of Object.entries(TAILNET_PORTS)) {
    spawnSync('tailscale', ['serve', `--https=${port}`, 'off'], { stdio: 'ignore' })
    const target = `http://127.0.0.1:${label === 'api' ? ports.cloud : ports.site}`
    session.start('tailscale', ['serve', `--https=${port}`, target], { env: childEnv() })
    session.cleanup.push(() => spawnSync('tailscale', ['serve', `--https=${port}`, 'off'], { stdio: 'ignore' }))
  }
  return { api: `https://${host}:${TAILNET_PORTS.api}`, site: `https://${host}:${TAILNET_PORTS.site}` }
}

/**
 * Where everything is served: the app's origin (the deployment's SITE_URL),
 * and the deployment's two URLs the app's browser side connects to. The
 * proxies are registered here; the session's cleanup takes them down again.
 */
function serve(options, ports, session) {
  if (process.env.PORTLESS === '0') {
    return { app: `http://localhost:${process.env.PORT || 3000}`, api: `http://127.0.0.1:${ports.cloud}`, site: `http://127.0.0.1:${ports.site}`, env: {} }
  }
  const env = childEnv(MODE_ENV[options.mode])
  const got = portless(['get', '--no-worktree', options.name], env)
  if (got.status !== 0 || !got.stdout.startsWith('http')) fail(`portless could not name the app: ${got.stderr || got.stdout}`)
  const app = got.stdout.split('\n').pop()
  const urls = options.mode === 'tailscale' ? shareOnTailnet(ports, session) : proxyDeployment(app, options.name, ports, env, session.cleanup)
  return { app, ...urls, env }
}

/** The deployment's env for the kit: pushed (a `development` BACKEND_ENVIRONMENT: local origins trusted, mail in test mode), SITE_URL at the app, the sandbox keys on it, the spending ones only where `spend` asks. Resolves with the capabilities whose key reached it: billing, email and the AI gateway. */
async function provisionEnv(deployment, siteUrl, spend) {
  const { markEnvProvisioned, runEnvPush } = await import(pathToFileURL(join(root, 'src/env-push.ts')).href)
  const run = await runEnvPush(panelsDir, { siteUrl })
  if (!run) fail('Could not read the deployment\'s env names (`convex env list` failed).')
  for (const { action, outcome, error } of run.results) {
    if (outcome === 'failed') fail(`env push: ${action.name} failed — ${error}`)
  }
  // The deployment is a local one, so `env push` named it `development`: mail stays in test mode (every address of the sample data is a test one) and the local origins are trusted.
  // The sandbox keys, unless the deployment holds them already; one it holds with another value is named.
  // Polar's alone: another provider named on the deployment would be sent Polar's token.
  const provider = run.deployedNames.includes('BILLING_PROVIDER') ? await deploymentValue('BILLING_PROVIDER') : null
  if (provider && provider.toLowerCase() !== 'polar') {
    fail(`The local deployment sells through ${provider} (its BILLING_PROVIDER), and the kit sells through Polar. Run \`npx convex env remove BILLING_PROVIDER\` in templates/panels/, then start again.`)
  }
  const dropped = await dropForeignBillingKey(run.deployedNames)
  if (dropped) log('Removed BILLING_ACCESS_TOKEN from the deployment: it was another provider\'s key, and the kit sells through Polar.')
  // The push above may have set names too, out of the playground's own .env.local.
  const held = new Set([...run.deployedNames, ...run.results.filter(({ outcome }) => outcome === 'set').map(({ action }) => action.name)])
  if (dropped) held.delete('BILLING_ACCESS_TOKEN')
  const unasked = await dropUnaskedKeys([...held], spend)
  if (unasked.kept.length > 0) fail(unasked.kept.map(unaskedKeyRefusal).join('\n'))
  for (const name of unasked.dropped) {
    held.delete(name)
    log(`Removed ${name} from the deployment: an earlier run left it there.`)
  }
  for (const line of await leftOutLines(spend)) log(line)
  const { forwarded, differing } = await forwardSandboxKeys([...held], { keys: await rootSandboxKeys({ spend }) })
  if (forwarded.length > 0) log(`Forwarded to the deployment: ${forwarded.join(', ')}.`)
  for (const line of await differingKeyLines(differing)) log(line)
  // What the dev server's own env check reads: the required names are on the deployment.
  markEnvProvisioned(panelsDir, deployment)
  for (const name of forwarded) held.add(name)
  return { billing: held.has('BILLING_ACCESS_TOKEN'), email: held.has('EMAIL_API_KEY'), ai: held.has('AI_GATEWAY_API_KEY') }
}

/** Why a capability that spends has no key here: nobody asked for it, or the root has none. */
function withoutKey(capability, spend) {
  const { key, flag } = SPENDING[capability]
  return spend.includes(capability) ? `missing: add ${key} to the root .env.local` : `off without ${flag}`
}

/** What is up, and who to sign in as: `people` is what the sample data's `load` returned. */
function banner(served, { billing, email, ai }, people, spend) {
  const width = Math.max(...people.map(({ name }) => name.length))
  log('Ready. The playground runs on this machine, on the providers\' sandboxes:')
  log(`  playground   ${served.app}`)
  log('  what to try  CONTRIBUTING.md, "Try Everything"')
  log(`  billing      ${billing ? 'Polar\'s sandbox: pay with the test card 4242 4242 4242 4242' : `missing: ${POLAR_TOKEN_HINT}`}`)
  log(`  email        ${email ? 'Resend test mode: sign-in codes show on the sign-in page, read back from Resend (an admin\'s print here)' : `${withoutKey('email', spend)}; sign-in codes print in this terminal`}`)
  log(`  ai           ${ai ? 'the AI gateway: real models draw the strips, within Panels\' daily spend limit' : `${withoutKey('ai', spend)}; prepared pictures stand in for the models`}`)
  const oneClick = Object.keys(signInEnv(served.app)).length > 0
  log(`Sign in as${oneClick ? ' (the "Sign in as" key in the corner of any page does it in one click for the owner, the member and the admin)' : ''}:`)
  for (const { name, signInAs, see, buy } of people) {
    log(`  ${name.padEnd(width)}  ${signInAs}`)
    log(`  ${''.padEnd(width)}  ${see}${buy ? ` To buy: ${buy}` : ''}`)
  }
  log('Press N on any page to leave a review note; `pnpm try:notes` exports them.')
}

async function main() {
  let options
  try {
    options = parseTryArgs(process.argv.slice(2))
  }
  catch (error) {
    console.error(`\x1B[31m[try]\x1B[0m ${error.message}`)
    process.exit(1)
  }
  // The playground's .env.local decides the deployment, for this process too:
  // a key or a deployment exported in the shell never comes along.
  scrubDeploymentEnv()

  const session = createSession()
  try {
    await run(options, session)
  }
  catch (error) {
    console.error(`\x1B[31m[try]\x1B[0m ${error.tryKit ? error.message : error.stack ?? error}`)
    await session.end(1)
  }
}

async function run(options, session) {
  linkPackage()
  const { deployment, ports } = await ensureDeployment()
  const served = serve(options, ports, session)
  log(`Local deployment ${deployment}, served at ${served.app}`)
  const keyed = await provisionEnv(deployment, served.app, options.spend)

  session.start(bin('convex'), ['dev', '--typecheck', 'disable'], { cwd: panelsDir, env: childEnv() })
  await waitFor(() => deploymentAnswers(`http://127.0.0.1:${ports.site}`), { timeoutMs: 300_000, what: 'the deployment to take the playground\'s functions' })
  await makeSigningKey(`http://127.0.0.1:${ports.site}`)
  // After its functions are in: billing sync loads the products with one of them.
  if (keyed.billing) await syncSandboxCatalog(log)

  const nuxtEnv = childEnv({ ...served.env, NUXT_PUBLIC_BACKEND_URL: served.api, NUXT_PUBLIC_BACKEND_SITE_URL: served.site })
  // The wrapper imports the package's TypeScript sources (kit.mjs), so it preloads the same resolver this script runs with.
  const wrapper = [process.execPath, '--import', join(root, 'scripts/lib/ts-resolve.mjs'), join(root, 'scripts/try/nuxt.mjs'), served.app]
  if (process.env.PORTLESS === '0') session.start(wrapper[0], wrapper.slice(1), { cwd: root, env: nuxtEnv })
  else session.start(bin('portless'), [options.name, ...wrapper], { cwd: root, env: nuxtEnv })

  try {
    banner(served, keyed, await convexRun('sample:load'), options.spend)
  }
  catch (error) {
    log(`Loading the sample data failed: ${error.message}`)
  }
}

await main()
