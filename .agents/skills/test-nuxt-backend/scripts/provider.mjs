#!/usr/bin/env node
/**
 * Point the dev deployment at one billing provider's sandbox, run the CLI
 * as that provider, or call its test API. Keys come from the root
 * `.env.sandbox`; no value is printed, and none goes on a command line.
 *
 *   provider.mjs <provider> switch [--dry-run]
 *   provider.mjs <provider> cli <nuxt-backend arguments…>
 *   provider.mjs <provider> api <METHOD> <path> [json]
 *   provider.mjs <polar|stripe|creem> listen --local
 *   provider.mjs dodo listen --local <dodopayments-cli/dist/index.js>
 *   provider.mjs creem store [--replace]
 *
 * It acts on the cloud dev deployment of the root `.env.local`, or with
 * `--local` on the deployment on this machine that `pnpm try` made
 * (`templates/panels/.env.local`). Either has to be in `development`, and a live key
 * is refused. No provider reaches this machine, so `listen` hands the local
 * deployment the provider's events as they come, signed as the provider
 * signs them, until Ctrl-C. Dodo's come through its own CLI, a copy of which
 * you name; it runs with the test key and an empty home. `api` makes no refund: a refund goes through `backend:refundOrder`.
 * `store` makes a Creem test store without an account and keeps its key in
 * `.env.sandbox`; on Creem, `switch` makes the webhook endpoint too, which
 * `billing sync` does not.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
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

const onThisMachine = process.argv.includes('--local')
const [name, command, ...rest] = process.argv.slice(2).filter(arg => arg !== '--local')
const provider = Object.hasOwn(PROVIDERS, name ?? '') ? PROVIDERS[name] : undefined
if (!provider || !['switch', 'cli', 'api', 'listen', 'store'].includes(command) || (command === 'store' && name !== 'creem') || (command === 'listen' && !(onThisMachine && (name !== 'dodo' || existsSync(rest[0] ?? ''))))) stop('Usage: provider.mjs <polar|stripe|dodo|creem> [--local] switch [--dry-run] | cli <arguments…> | api <METHOD> <path> [json] | listen (--local; for dodo, the path of its CLI too) | store [--replace] (creem)')

/** Where the Convex CLI finds the deployment: the playground keeps the one on this machine. */
const home = onThisMachine ? join(root, 'templates/panels') : root
const envFile = onThisMachine ? 'templates/panels/.env.local' : '.env.local'
const local = readEnv(envFile)
if (!(onThisMachine ? /^(?:local|anonymous):/ : /^dev:/).test(local.CONVEX_DEPLOYMENT ?? '')) stop(onThisMachine ? 'templates/panels/.env.local names no deployment on this machine: run `pnpm try` once.' : 'The root .env.local names no cloud dev deployment (CONVEX_DEPLOYMENT=dev:…).')
const override = OVERRIDES.find(key => key.includes('KEY') || key.includes('TOKEN') || key.includes('SELF_HOSTED') ? local[key] : false)
if (override) stop(`${envFile} holds ${override}, which the Convex CLI would follow to another deployment. Remove it first.`)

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
  const run = spawnSync(join(root, 'node_modules/.bin/convex'), args, { cwd: home, env: shell, input, encoding: 'utf8' })
  if (run.status !== 0) stop(`convex ${args.join(' ')} failed.`)
  return run.stdout.trim()
}

/** The repository's own CLI, told whose key it holds. */
function cli(args) {
  return spawnSync(process.execPath, [join(root, 'dist/cli.mjs'), ...args], { cwd: home, env: { ...shell, BILLING_PROVIDER: name, BILLING_ACCESS_TOKEN: accessToken }, stdio: 'inherit' }).status ?? 1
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

/** The seconds before a refused event goes again, as a provider would; after the last it is given up. */
const RETRIES = [5, 20, 60, 120]

/** Call the provider and answer its JSON; what failed is named by its status alone. */
async function ask(path, { method = 'GET', body, signal } = {}) {
  const answer = await fetch(new URL(path, provider.host), { method, signal, headers: { ...provider.headers(accessToken), ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) })
  if (!answer.ok) throw new Error(`${name} answered ${answer.status} to ${method} ${path.split('?')[0]}`)
  return answer
}

/** A secret made here, for a provider whose events are signed here: `whsec_` and the base64 of its bytes. */
const madeSecret = () => `whsec_${randomBytes(32).toString('base64')}`

/** The headers of one event in the Standard Webhooks scheme, under a `whsec_` secret. */
function standardWebhook(secret, { id, body }, time) {
  const signature = createHmac('sha256', Buffer.from(secret.slice('whsec_'.length), 'base64')).update(`${id}.${time}.${body}`).digest('base64')
  return { 'webhook-id': id, 'webhook-timestamp': String(time), 'webhook-signature': `v1,${signature}` }
}

/**
 * How each provider's events reach this machine: `open` answers the signing
 * secret, `next` the events since the last call, `sign` the headers of one
 * (made at each try, as a signature is good for five minutes), `settled` is
 * told the last answer to one, and `close` takes down what `open` made.
 */
const SOURCES = {
  // Read back from the API: the types its real endpoint takes, oldest first.
  stripe: () => {
    const secret = madeSecret()
    const since = Math.floor(Date.now() / 1000)
    const seen = new Set()
    let types = []
    return {
      async open() {
        const endpoints = (await (await ask('/v1/webhook_endpoints?limit=100')).json()).data
        types = [...new Set(endpoints.filter(({ url }) => url.endsWith('/billing/events')).flatMap(endpoint => endpoint.enabled_events))]
        if (types.length === 0) stop('Stripe has no endpoint of this package to copy the event types from: run `switch` on the cloud deployment once.')
        return secret
      },
      async next() {
        const events = []
        // Stripe takes at most 20 types a request. An event can show up a little after the second it was made in.
        const from = Math.max(since, Math.floor(Date.now() / 1000) - 600)
        for (let at = 0; at < types.length; at += 20) {
          const query = new URLSearchParams([['limit', '100'], ['created[gte]', String(from)], ...types.slice(at, at + 20).map(type => ['types[]', type])])
          events.push(...(await (await ask(`/v1/events?${query}`)).json()).data)
        }
        const fresh = events.filter(({ id }) => !seen.has(id)).sort((a, b) => a.created - b.created)
        for (const { id } of fresh) seen.add(id)
        return fresh.map(event => ({ id: event.id, type: event.type, body: JSON.stringify(event) }))
      },
      sign: ({ body }, time) => ({ 'stripe-signature': `t=${time},v1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}` }),
    }
  },
  // Polar's own stream, which its CLI listens on too. The key it signs with is no Standard Webhooks secret, so they are signed again here.
  polar: () => {
    const secret = madeSecret()
    const arrived = []
    const closing = new AbortController()
    const read = async () => {
      const { items: [product] } = await (await ask('/v1/products/?limit=1')).json()
      const stream = (await ask(`/v1/cli/listen/${product.organization_id}`, { signal: closing.signal })).body.pipeThrough(new TextDecoderStream())
      let held = ''
      for await (const chunk of stream) {
        const lines = `${held}${chunk}`.split('\n')
        held = lines.pop()
        for (const line of lines.filter(line => line.startsWith('data:'))) {
          const { payload, headers = {} } = JSON.parse(line.slice('data:'.length))
          const body = payload?.payload ?? payload
          if (!body) continue
          const text = typeof body === 'string' ? body : JSON.stringify(body)
          const event = { id: headers['webhook-id'] ?? payload.webhook_event_id, type: JSON.parse(text).type, body: text }
          // The stream has lines of its own too, which are no webhook.
          if (event.id && event.type) arrived.push(event)
        }
      }
    }
    return {
      async open() {
        void (async () => {
          while (!closing.signal.aborted) {
            await read().catch(error => closing.signal.aborted || console.log(`The stream closed (${error.message}); opening it again.`))
            await sleep(2000)
          }
        })()
        return secret
      },
      next: async () => arrived.splice(0),
      sign: (event, time) => standardWebhook(secret, event, time),
      close: async () => closing.abort(),
    }
  },
  // Dodo's CLI posts each event to a door of ours. It writes the body anew, which breaks Dodo's signature, so they are signed again here.
  dodo: () => {
    const secret = madeSecret()
    const relay = 'https://wsserver.dodopayments.tech/'
    const arrived = []
    const folder = mkdtempSync(join(tmpdir(), 'dodo-cli-'))
    const relays = async () => (await (await ask('/webhooks?limit=100')).json()).data.filter(({ url }) => url === relay).map(({ id }) => id)
    let found = []
    let program
    const door = createServer(async (request, response) => {
      const chunks = await request.toArray()
      const body = Buffer.concat(chunks).toString('utf8')
      const event = { id: request.headers['webhook-id'], type: JSON.parse(body).type, body }
      if (event.id && event.type) arrived.push(event)
      response.end('{}')
    })
    return {
      async open() {
        found = await relays()
        await new Promise(done => door.listen(0, '127.0.0.1', done))
        // Its own environment: the test key, and none of this shell.
        program = spawn(process.execPath, [resolve(rest[0]), 'wh', 'listen', `http://127.0.0.1:${door.address().port}/`], { cwd: folder, env: { PATH: process.env.PATH, HOME: folder, DODO_CONFIG_DIR: folder, DODO_PAYMENTS_ENVIRONMENT: 'test_mode', DODO_PAYMENTS_API_KEY: accessToken }, stdio: ['ignore', 'ignore', 'inherit'] })
        program.once('exit', code => console.log(`Dodo's CLI ended (${code}); start \`listen\` again.`))
        return secret
      },
      next: async () => arrived.splice(0),
      sign: (event, time) => standardWebhook(secret, event, time),
      async close() {
        program?.removeAllListeners('exit').kill()
        door.close()
        rmSync(folder, { recursive: true, force: true })
        // The CLI leaves the endpoint it made at Dodo; one that was there before stays.
        for (const id of (await relays()).filter(id => !found.includes(id))) await ask(`/webhooks/${id}`, { method: 'DELETE' })
      },
    }
  },
  // An endpoint in Creem's `cli` mode holds its events until they are fetched and acknowledged; they come signed.
  creem: () => {
    let endpoint
    const seen = new Set()
    return {
      async open() {
        endpoint = await (await ask('/v1/webhooks', { method: 'POST', body: { name: 'nuxt-backend on this machine', delivery_mode: 'cli', events: [] } })).json()
        return endpoint.secret
      },
      async next() {
        const { items } = await (await ask(`/v1/webhooks/${endpoint.id}/events/pending?limit=100`)).json()
        const fresh = items.filter(({ id }) => !seen.has(id)).sort((a, b) => a.created_at.localeCompare(b.created_at))
        for (const { id } of fresh) seen.add(id)
        return fresh.map(({ id, event_type: type, body, headers }) => ({ id, type, body, headers }))
      },
      sign: ({ headers }) => headers,
      settled: ({ id }, status) => ask(`/v1/webhooks/${endpoint.id}/events/${id}/ack`, { method: 'POST', body: { status_code: status || 599 } }),
      close: () => ask(`/v1/webhooks/${endpoint.id}`, { method: 'DELETE' }),
    }
  },
}

/** Hand the provider's events to the deployment on this machine until Ctrl-C, and again when it refuses one. */
async function listen() {
  const source = SOURCES[name]()
  const secret = await source.open()
  if (!secret) stop(`${name} answered without a signing secret.`)
  convex(['env', 'set', 'BILLING_WEBHOOK_SECRET', '--force'], secret)
  const target = new URL('/billing/events', local.CONVEX_SITE_URL)
  let open = true
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => { open = false })
  console.log(`Handing ${name}'s events to ${target}. Ctrl-C stops.`)
  let waiting = []
  while (open) {
    const events = await source.next().catch(error => console.log(`Could not read the events: ${error.message}`)) ?? []
    waiting.push(...events.map(event => ({ event, tries: 0, at: 0 })))
    const due = waiting.filter(({ at }) => at <= Date.now())
    waiting = waiting.filter(({ at }) => at > Date.now())
    for (const { event, tries } of due) {
      const headers = { 'content-type': 'application/json', ...source.sign(event, Math.floor(Date.now() / 1000)) }
      const status = await fetch(target, { method: 'POST', body: event.body, headers }).then(answer => answer.status, () => 0)
      const wait = status >= 200 && status < 300 ? undefined : RETRIES[tries]
      console.log(`${new Date().toISOString().slice(11, 19)} ${status} ${event.type} ${event.id}${wait ? `, again in ${wait} s` : ''}`)
      if (wait) waiting.push({ event, tries: tries + 1, at: Date.now() + wait * 1000 })
      else await source.settled?.(event, status).catch(error => console.log(error.message))
    }
    await sleep(3000)
  }
  await source.close?.().catch(error => console.log(error.message))
  process.exit(0)
}

if (convex(['env', 'get', 'BACKEND_ENVIRONMENT']) !== 'development') stop('BACKEND_ENVIRONMENT is not `development` on the deployment.')

if (command === 'api') {
  await api(rest)
}
else if (command === 'listen') {
  await listen()
}
else if (command === 'cli') {
  if (rest.some(arg => arg.startsWith('--prod') || arg === 'production' || arg === '--env=production') || rest[0] === 'deploy') stop('This script never reaches production.')
  process.exitCode = cli(rest)
}
else {
  // Stripe shows an endpoint's secret once and Creem's is set by hand, so
  // theirs come from .env.sandbox. Polar and Dodo tell the sync theirs.
  const makesEndpoint = name === 'creem' && !webhookSecret && !onThisMachine
  if (makesEndpoint && !rest.includes('--dry-run')) {
    const url = `${local.CONVEX_SITE_URL ?? `https://${local.CONVEX_DEPLOYMENT.slice('dev:'.length)}.convex.site`}/billing/events`
    // An empty list is every event. The answer is the one time that Creem shows the secret.
    const endpoint = await creemPost('/v1/webhooks', { ...provider.headers(accessToken), 'content-type': 'application/json' }, JSON.stringify({ url, name: 'nuxt-backend sandbox matrix', events: [] }))
    if (!endpoint.secret) stop('Creem made the endpoint and answered without its secret.')
    webhookSecret = endpoint.secret
    keep({ CREEM_WEBHOOK_SECRET: webhookSecret })
    console.log(`Creem endpoint ${endpoint.id}: ${url}`)
  }
  const kept = provider.keepsSecret && webhookSecret && !onThisMachine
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
