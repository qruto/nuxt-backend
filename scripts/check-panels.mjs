#!/usr/bin/env node
// Walk "Run the playground" (website/content/docs/01.start/03.playground.md)
// as a reader does, in an installed copy of templates/panels: start it with no
// account, load the sample data, sign in as its first person with the code the
// terminal prints, and read that person's strips.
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
  // fallow-ignore-next-line security-sinks -- the app this script started on this machine, at the paths named below; verified 2026-12-31
  const response = await fetch(`${origin}/api/auth${path}`, {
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

/** A query of the app's own, as the person the token names. */
async function query(path, token) {
  const [, url] = readFileSync(join(app, '.env.local'), 'utf8').match(/^(?:CONVEX_URL|NUXT_PUBLIC_\w*URL)="?(http:\/\/(?:127\.0\.0\.1|localhost):\d+)/m) ?? []
  if (!url) throw new Error('.env.local names no local deployment')
  // fallow-ignore-next-line security-sinks -- the app's local deployment: the match above takes a loopback address alone; verified 2026-12-31
  const response = await fetch(`${url}/api/query`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${token}` },
    body: JSON.stringify({ path, args: {}, format: 'json' }),
  })
  return await response.json()
}

try {
  start()
  await until('the Convex functions', () => /Convex functions ready/.test(terminal), READY_MS)
  // fallow-ignore-next-line security-sinks -- plain http to the dev server this script started on this machine; verified 2026-12-31
  await until(`the sign-in page at ${origin}/login`, () => fetch(`${origin}/login`).then(({ ok }) => ok, () => false), READY_MS)
  expect('`npx nuxt-backend dev --anonymous` serves the app, with no account', true)

  const listed = sample()
  expect('`npm run sample` lists who to sign in as', listed.includes(owner), listed)
  expect('a second run answers the same', sample().includes(owner))

  await auth('/email-otp/send-verification-otp', { email: owner, type: 'sign-in' })
  const code = await until('the code in the terminal', () => terminal.split(`(sign-in) for ${owner}: `)[1]?.match(/^\d{6}/)?.[0])
  expect('the terminal prints the sign-in code', true)
  await auth('/sign-in/email-otp', { email: owner, otp: code })
  const session = await auth('/get-session')
  expect('the code signs the owner in', session?.user?.name === 'Olive Owner', session)

  const { token } = await auth('/convex/token')
  const strips = await query('strips:list', token)
  expect(`the owner's strips hold "${strip}", drawn once`, strips.value?.filter(each => each.idea === strip && each.status === 'ready').length === 1, strips)
  console.log('\ncheck:panels: the playground starts as its page says.')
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
