#!/usr/bin/env node
// Walk "Run the playground" (website/content/docs/01.start/03.playground.md)
// as a reader does, in an installed copy of templates/panels: start it with no
// account, load the sample data, sign in as its first person with the code the
// terminal prints, and read that person's strips. On the way someone else draws
// strips, jobs that cost credits (lib/job-trip.mjs), and a program works with
// an API key (lib/key-trip.mjs). At the end the app, which holds made-up data,
// is backed up and restored (lib/backup-trip.mjs).
//
// The template's tests run its functions in Node and its pages over a mock, so
// they pass while the four commands of that page do not work together.
//
//   node scripts/check-panels.mjs <app>     an app folder with its dependencies installed
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { backupTrip } from './lib/backup-trip.mjs'
import { jobTrip } from './lib/job-trip.mjs'
import { keyTrip } from './lib/key-trip.mjs'
import { local } from './lib/local-fetch.mjs'

const app = resolve(process.argv[2] ?? '.')
const origin = 'http://localhost:3000'
const owner = 'delivered+owner@resend.dev'
const strip = 'Two pigeons open a café'
/** How long the first start may take, in ms: it downloads Convex and builds the app. */
const READY_MS = 300_000

if (!existsSync(join(app, 'node_modules/nuxt-backend')) || !existsSync(join(app, 'backend/sample.ts'))) {
  console.error('check:panels: pass a copy of templates/panels with its dependencies installed.')
  process.exit(1)
}

// Nothing of the caller's: a deployment, a backend URL or a key in the environment would stand in for what a reader starts with.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CONVEX_|NUXT_|BILLING_|EMAIL_|AI_|AUTH_SECRET|SITE_URL|BACKEND_ENVIRONMENT)/.test(name)))

/** `npx nuxt-backend dev --anonymous`, and all it has printed: the codes are in there. */
let dev
let terminal = ''
let stopped = false

function start() {
  // A process group of its own, so Convex and Nuxt end with it.
  dev = spawn('npx', ['nuxt-backend', 'dev', '--anonymous'], { cwd: app, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  dev.once('exit', () => {
    stopped = true
  })
  for (const stream of [dev.stdout, dev.stderr]) {
    stream.on('data', (chunk) => {
      process.stdout.write(chunk)
      terminal += chunk
    })
  }
}

/** Ask until there is an answer, or fail with what was awaited. */
async function until(what, ask, ms = 60_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (stopped) throw new Error(`the app stopped before ${what}`)
    const answer = await ask()
    if (answer) return answer
    await sleep(500)
  }
  throw new Error(`waited ${ms / 1000} seconds for ${what}`)
}

function expect(what, ok, got) {
  if (!ok) throw new Error(`${what}. It answered ${JSON.stringify(got)}`)
  console.log(`✓ ${what}`)
}

/** `npm run sample`, and what it prints. */
function sample() {
  const { status, stdout, stderr } = spawnSync('npm', ['run', 'sample'], { cwd: app, env, encoding: 'utf8' })
  if (status !== 0) throw new Error(`npm run sample failed:\n${stderr.trim()}`)
  return stdout
}

const cookies = new Map()
/** The app's auth, as its sign-in page calls it, with the cookies a browser keeps. */
async function auth(path, body) {
  const response = await local(`${origin}/api/auth${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { origin, cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body && JSON.stringify(body),
  })
  for (const line of response.headers.getSetCookie()) {
    const [, name, value] = line.match(/^([^=]+)=([^;]*)/) ?? []
    if (name) cookies.set(name, value)
  }
  const text = await response.text()
  if (!response.ok) throw new Error(`${path} answered ${response.status} ${text.slice(0, 200)}`)
  return JSON.parse(text)
}

/** Sign in with the code the terminal prints, in a browser that holds nothing yet. */
async function signIn(email) {
  cookies.clear()
  const printed = terminal.length
  await auth('/email-otp/send-verification-otp', { email, type: 'sign-in' })
  const code = await until('the code in the terminal', () => terminal.slice(printed).split(`(sign-in) for ${email}: `)[1]?.match(/^\d{6}/)?.[0])
  await auth('/sign-in/email-otp', { email, otp: code })
}

/** A function of the app's own, a query unless `kind` says `mutation`, as the person the token names. */
async function call(path, token, args = {}, kind = 'query') {
  const [, url] = readFileSync(join(app, '.env.local'), 'utf8').match(/^(?:CONVEX_URL|NUXT_PUBLIC_\w*URL)="?(http:\/\/[^\s"]+)/m) ?? []
  if (!url) throw new Error('.env.local names no local deployment')
  const response = await local(`${url}/api/${kind}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${token}` },
    body: JSON.stringify({ path, args, format: 'json' }),
  })
  return await response.json()
}

try {
  start()
  await until('the Convex functions', () => /Convex functions ready/.test(terminal), READY_MS)
  await until(`the sign-in page at ${origin}/login`, () => local(`${origin}/login`).then(({ ok }) => ok, () => false), READY_MS)
  expect('`npx nuxt-backend dev --anonymous` serves the app, with no account', true)

  const listed = sample()
  expect('`npm run sample` lists who to sign in as', listed.includes(owner), listed)
  expect('a second run answers the same', sample().includes(owner))
  await jobTrip({ app, env, expect, until, auth, signIn, call })

  await signIn(owner)
  expect('the terminal prints the sign-in code', true)
  const session = await auth('/get-session')
  expect('the code signs the owner in', session?.user?.name === 'Olive Owner', session)

  const { token } = await auth('/convex/token')
  const strips = await call('strips:list', token)
  expect(`the owner's strips hold "${strip}", drawn once`, strips.value?.filter(each => each.idea === strip && each.status === 'ready').length === 1, strips)
  await keyTrip({ origin, token, strip, expect, until, call, local })
  await backupTrip({ app, env, owner, strip, expect, until, auth, signIn, call, local })
  console.log('\ncheck:panels: the playground starts as its page says, draws a strip, lets a program in, and comes back from a backup.')
}
catch (error) {
  console.error(`\ncheck:panels: ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
}
finally {
  if (dev && !stopped) {
    process.kill(-dev.pid, 'SIGINT')
    // One that hangs is ended for it.
    const force = setTimeout(() => process.kill(-dev.pid, 'SIGKILL'), 15_000)
    await once(dev, 'exit')
    clearTimeout(force)
  }
}
