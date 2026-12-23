#!/usr/bin/env node
/**
 * Point the dev deployment at one billing provider's sandbox, run the CLI
 * as that provider, or call its test API. Keys come from the root
 * `.env.sandbox`; no value is printed, and none goes on a command line.
 *
 *   provider.mjs <provider> switch [--dry-run]
 *   provider.mjs <provider> cli <nuxt-backend arguments…>
 *   provider.mjs <provider> api <METHOD> <path> [json]
 *   provider.mjs creem store [--replace]
 *
 * It acts on a cloud dev deployment in `development` only, and refuses a live
 * key. `api` makes no refund: a refund goes through `backend:refundOrder`.
 * `store` makes a Creem test store without an account and keeps its key in
 * `.env.sandbox`; on Creem, `switch` makes the webhook endpoint too, which
 * `billing sync` does not.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')

const PROVIDERS = {
  polar: { host: 'https://sandbox-api.polar.sh', headers: key => ({ 'authorization': `Bearer ${key}`, 'polar-version': '2026-10' }) },
  stripe: { host: 'https://api.stripe.com', headers: key => ({ 'authorization': `Bearer ${key}`, 'stripe-version': '2026-04-22.dahlia' }), test: /^(?:sk|rk)_test_/, form: true, keepsSecret: true },
  dodo: { host: 'https://test.dodopayments.com', headers: key => ({ authorization: `Bearer ${key}` }) },
  creem: { host: 'https://test-api.creem.io', headers: key => ({ 'x-api-key': key }), test: /^creem_test_/, keepsSecret: true },
}

/** What would point the Convex CLI at another deployment. */
const OVERRIDES = ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'CONVEX_URL', 'CONVEX_SITE_URL']

function stop(message) {
  console.error(message)
  process.exit(1)
}

function readEnv(name) {
  const path = join(root, name)
  return existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : stop(`No ${name} in ${root}.`)
}

const [name, command, ...rest] = process.argv.slice(2)
const provider = Object.hasOwn(PROVIDERS, name ?? '') ? PROVIDERS[name] : undefined
if (!provider || !['switch', 'cli', 'api', 'store'].includes(command) || (command === 'store' && name !== 'creem')) stop('Usage: provider.mjs <polar|stripe|dodo|creem> switch [--dry-run] | cli <arguments…> | api <METHOD> <path> [json] | store [--replace] (creem)')

const local = readEnv('.env.local')
if (!local.CONVEX_DEPLOYMENT?.startsWith('dev:')) stop('The root .env.local names no cloud dev deployment (CONVEX_DEPLOYMENT=dev:…).')
const override = OVERRIDES.find(key => key.includes('KEY') || key.includes('TOKEN') || key.includes('SELF_HOSTED') ? local[key] : false)
if (override) stop(`The root .env.local holds ${override}, which the Convex CLI would follow to another deployment. Remove it first.`)

/** Keep values in `.env.sandbox`, in place of the ones it holds; `undefined` drops one. */
function keep(values) {
  const path = join(root, '.env.sandbox')
  const lines = existsSync(path) ? readFileSync(path, 'utf8').trimEnd().split('\n') : []
  const others = lines.filter(line => !Object.keys(values).some(key => line.startsWith(`${key}=`)))
  const added = Object.entries(values).flatMap(([key, value]) => value === undefined ? [] : [`${key}=${value}`])
  writeFileSync(path, `${[...others, ...added].join('\n').trim()}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
}

/** POST to Creem for an answer that holds a secret: the caller keeps it, and nothing prints it. */
async function creemPost(path, headers, body) {
  const answer = await fetch(new URL(path, PROVIDERS.creem.host), { method: 'POST', headers: { 'user-agent': 'nuxt-backend-sandbox-matrix/1.0', ...headers }, body })
  if (!answer.ok) stop(`Creem answered ${answer.status} to POST ${path}.`)
  return await answer.json()
}

if (command === 'store') {
  const held = existsSync(join(root, '.env.sandbox')) && readEnv('.env.sandbox').CREEM_ACCESS_TOKEN
  if (held && !rest.includes('--replace')) stop('.env.sandbox holds a Creem key. Pass --replace to make a new store in its place.')
  const store = await creemPost('/v1/sandboxes', {})
  if (!PROVIDERS.creem.test.test(store.apiKey ?? '')) stop('Creem answered without a test key.')
  keep({ CREEM_ACCESS_TOKEN: store.apiKey, CREEM_CLAIM_TOKEN: store.claimToken, CREEM_WEBHOOK_SECRET: undefined })
  console.log(`${store.storeId}, until ${store.expiresAt}. Kept in .env.sandbox: CREEM_ACCESS_TOKEN, CREEM_CLAIM_TOKEN. Claim it at ${store.claimUrl}.`)
  process.exit(0)
}

const keys = readEnv('.env.sandbox')
const prefix = name.toUpperCase()
const accessToken = keys[`${prefix}_ACCESS_TOKEN`]
let webhookSecret = keys[`${prefix}_WEBHOOK_SECRET`]
if (!accessToken) stop(`.env.sandbox has no ${prefix}_ACCESS_TOKEN.`)
if (provider.test && !provider.test.test(accessToken)) stop(`${prefix}_ACCESS_TOKEN is not a test key.`)

const shell = Object.fromEntries(Object.entries(process.env).filter(([key]) => !OVERRIDES.includes(key)))

/** One Convex command on the dev deployment: a value goes in on stdin, and a failure never echoes it. */
function convex(args, input) {
  const run = spawnSync(join(root, 'node_modules/.bin/convex'), args, { cwd: root, env: shell, input, encoding: 'utf8' })
  if (run.status !== 0) stop(`convex ${args.join(' ')} failed.`)
  return run.stdout.trim()
}

/** The repository's own CLI, told whose key it holds. */
function cli(args) {
  return spawnSync(process.execPath, [join(root, 'dist/cli.mjs'), ...args], { cwd: root, env: { ...shell, BILLING_PROVIDER: name, BILLING_ACCESS_TOKEN: accessToken }, stdio: 'inherit' }).status ?? 1
}

/** A provider's answer, without what it keeps secret. */
function redact(value) {
  if (Array.isArray(value)) return value.map(redact)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, /secret|token|api_?key/i.test(key) ? '[hidden]' : redact(entry)]))
}

async function api([method = 'GET', path = '', json]) {
  const url = new URL(path, provider.host)
  if (!path.startsWith('/') || url.origin !== provider.host) stop(`The path starts with "/" and stays on ${provider.host}.`)
  if (method.toUpperCase() !== 'GET' && /refund/i.test(decodeURIComponent(url.pathname))) stop('Refund through backend:refundOrder, signed in as the admin.')
  const data = json ? JSON.parse(json) : undefined
  const body = data && (provider.form ? new URLSearchParams(data) : JSON.stringify(data))
  const answer = await fetch(url, { method, body, headers: { ...provider.headers(accessToken), ...(data && !provider.form ? { 'content-type': 'application/json' } : {}) } })
  const text = await answer.text()
  console.log(answer.status)
  try {
    console.log(JSON.stringify(redact(JSON.parse(text)), null, 2))
  }
  catch {
    console.log(`${text.length} characters that are not JSON`)
  }
  process.exitCode = answer.ok ? 0 : 1
}

if (convex(['env', 'get', 'BACKEND_ENVIRONMENT']) !== 'development') stop('BACKEND_ENVIRONMENT is not `development` on the deployment.')

if (command === 'api') {
  await api(rest)
}
else if (command === 'cli') {
  if (rest.some(arg => arg.startsWith('--prod') || arg === 'production' || arg === '--env=production') || rest[0] === 'deploy') stop('This script never reaches production.')
  process.exitCode = cli(rest)
}
else {
  // Stripe shows an endpoint's secret once and Creem's is set by hand, so
  // theirs come from .env.sandbox. Polar and Dodo tell the sync theirs.
  const makesEndpoint = name === 'creem' && !webhookSecret
  if (makesEndpoint && !rest.includes('--dry-run')) {
    const url = `${local.CONVEX_SITE_URL ?? `https://${local.CONVEX_DEPLOYMENT.slice('dev:'.length)}.convex.site`}/billing/events`
    // An empty list is every event. The answer is the one time that Creem shows the secret.
    const endpoint = await creemPost('/v1/webhooks', { ...provider.headers(accessToken), 'content-type': 'application/json' }, JSON.stringify({ url, name: 'nuxt-backend sandbox matrix', events: [] }))
    if (!endpoint.secret) stop('Creem made the endpoint and answered without its secret.')
    webhookSecret = endpoint.secret
    keep({ CREEM_WEBHOOK_SECRET: webhookSecret })
    console.log(`Creem endpoint ${endpoint.id}: ${url}`)
  }
  const kept = provider.keepsSecret && webhookSecret
  console.log(`${local.CONVEX_DEPLOYMENT} → ${name}: BILLING_PROVIDER, BILLING_ACCESS_TOKEN, BILLING_WEBHOOK_SECRET (${kept ? 'from .env.sandbox' : makesEndpoint ? 'from a new Creem endpoint' : 'removed, for billing sync to store'})`)
  if (rest.includes('--dry-run')) {
    process.exitCode = cli(['billing', 'sync', '--env', 'sandbox', '--dry-run'])
  }
  else {
    convex(['env', 'set', 'BILLING_PROVIDER'], name)
    convex(['env', 'set', 'BILLING_ACCESS_TOKEN'], accessToken)
    if (kept) convex(['env', 'set', 'BILLING_WEBHOOK_SECRET'], webhookSecret)
    else convex(['env', 'remove', 'BILLING_WEBHOOK_SECRET'])
    process.exitCode = cli(['billing', 'sync', '--env', 'sandbox'])
  }
}
