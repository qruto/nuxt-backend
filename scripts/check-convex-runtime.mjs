#!/usr/bin/env node
// Run the functions that reach an optional Convex component on a real local
// deployment: presence, the chat and the knowledge store.
//
// Their tests run under convex-test, in Node, where `import()` works
// everywhere. Convex runs it in actions only, so a query or a mutation that
// loads a package that way passes every test and fails on each deployment.
// This pushes an app that mounts the three components
// (test/fixtures/convex-runtime) to an anonymous local deployment (no account,
// no keys, its data deleted after) and calls the functions as a signed-in
// person. The models answer inside the deployment.
//
//   pnpm check:convex-runtime     needs the built dist/convex (pnpm build:convex-component)
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '..')
const modules = join(root, 'node_modules')
const convexBin = join(modules, 'convex/bin/main.js')
if (!existsSync(join(root, 'dist/convex/server.js'))) {
  console.error('check:convex-runtime: dist/convex is not built. Run pnpm build:convex-component first.')
  process.exit(1)
}

/** How long a reply or an embedding may take to land, in ms. */
const SETTLE_MS = 60_000

const app = mkdtempSync(join(tmpdir(), 'nuxt-backend-runtime-'))

// An app beside the repository: its own package.json, the repository's
// dependencies, and this package under its name.
function prepareApp() {
  cpSync(join(root, 'test/fixtures/convex-runtime/backend'), join(app, 'backend'), { recursive: true })
  writeFileSync(join(app, 'package.json'), '{ "name": "convex-runtime", "private": true, "type": "module", "dependencies": { "convex": "*" } }\n')
  writeFileSync(join(app, 'convex.json'), '{ "functions": "backend/" }\n')
  mkdirSync(join(app, 'node_modules'))
  for (const name of readdirSync(modules)) {
    if (!name.startsWith('.') && name !== 'nuxt-backend') symlinkSync(join(modules, name), join(app, 'node_modules', name), 'junction')
  }
  symlinkSync(root, join(app, 'node_modules/nuxt-backend'), 'junction')
}

// No deployment of the caller's: a key or a name in the environment would win over the local one.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('CONVEX_'))), CONVEX_AGENT_MODE: 'anonymous' }
const convex = (args, options) => execFileSync(process.execPath, [convexBin, ...args], { cwd: app, env, stdio: 'inherit', ...options })
/** How long the deployment may take to be ready, in ms. */
const READY_MS = 300_000

/** The running deployment, from the moment it is started: the script ends it however it ends itself. */
let dev

/**
 * Push, and keep the deployment running: a command on its own stops the
 * backend as it ends, and a scheduled reply with it.
 */
async function startDeployment() {
  dev = spawn(process.execPath, [convexBin, 'dev', '--typecheck', 'disable'], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let timer
  await new Promise((ready, fail) => {
    timer = setTimeout(() => fail(new Error('the deployment was not ready in time')), READY_MS)
    let output = ''
    for (const stream of [dev.stdout, dev.stderr]) {
      stream.on('data', (chunk) => {
        process.stdout.write(chunk)
        output += chunk
        if (/Convex functions ready/.test(output)) ready()
      })
    }
    dev.once('exit', code => fail(new Error(`convex dev ended early (${code})`)))
  }).finally(() => clearTimeout(timer))
}

// On stdin, so no error line carries the value.
const setEnv = (name, value) => convex(['env', 'set', name], { input: value, stdio: ['pipe', 'ignore', 'inherit'] })

/**
 * Call a function, as the person when one is given; its answer, or the first
 * lines of why it failed. A call that ran out of its one second is made
 * again: on a busy machine that is the module loading, and nothing was written.
 */
function call(name, args = {}, person, attempts = 5) {
  const identity = person ? ['--identity', JSON.stringify({ subject: person.userId, sessionId: person.sessionId, issuer: 'https://example.com', tokenIdentifier: `https://example.com|${person.userId}` })] : []
  const { status, stdout, stderr } = spawnSync(process.execPath, [convexBin, 'run', '--typecheck', 'disable', '--codegen', 'disable', ...identity, name, JSON.stringify(args)], { cwd: app, env, encoding: 'utf8' })
  if (status !== 0 && attempts > 1 && /Function execution timed out/.test(stderr)) return call(name, args, person, attempts - 1)
  if (status !== 0) throw new Error(`${name} failed:\n${stderr.trim().split('\n').slice(0, 6).join('\n')}`)
  return stdout.trim() ? JSON.parse(stdout) : null
}

function expect(what, ok, got) {
  if (!ok) throw new Error(`${what}. It answered ${JSON.stringify(got)}`)
  console.log(`✓ ${what}`)
}

/** Ask until the answer is the one awaited: a reply and an embedding run in scheduled actions. */
async function until(ask, done) {
  const deadline = Date.now() + SETTLE_MS
  let answer = ask()
  while (!done(answer) && Date.now() < deadline) {
    await sleep(500)
    answer = ask()
  }
  return answer
}

async function checkPresence(person) {
  const room = call('presence:sendHeartbeat', { roomId: 'doc:1', userId: person.userId, sessionId: 'tab', interval: 10_000 }, person)
  expect('presence:sendHeartbeat (a mutation) answers the room\'s token', typeof room?.roomToken === 'string', room)
  const people = call('presence:listRoomMembers', { roomToken: room.roomToken }, person)
  expect('presence:listRoomMembers (a query) lists who is in the room, by name', people?.[0]?.name === 'Ada' && people[0].online === true, people)
  call('presence:leaveRoom', { sessionToken: room.sessionToken })
  const left = call('presence:listRoomMembers', { roomToken: room.roomToken }, person)
  expect('presence:leaveRoom (a mutation) takes them offline', left?.[0]?.online === false, left)
}

async function checkChat(person) {
  const threadId = call('chat:send', { text: 'Hi' }, person)
  expect('chat:send (a mutation) starts a thread', typeof threadId === 'string', threadId)
  const read = () => call('chat:messages', { threadId, paginationOpts: { numItems: 10, cursor: null } }, person)
  const { page } = await until(read, answer => answer.page.some(message => message.role === 'assistant' && message.status !== 'streaming'))
  expect('chat:messages (a query) reads the message and its reply', page.map(({ role, text, status }) => `${role}: ${text} (${status})`).join(', ') === 'assistant: Hello back. (done), user: Hi (done)', page)
  call('chat:remove', { threadId }, person)
  const threads = call('chat:threads', {}, person)
  expect('chat:remove (a mutation) deletes the thread', threads?.length === 0, threads)
}

async function checkKnowledge(person) {
  call('knowledge:add', { title: 'Office', text: 'The office opens at nine.' }, person)
  const read = () => call('knowledge:documents', { paginationOpts: { numItems: 10, cursor: null } }, person)
  const { page } = await until(read, answer => answer.page.every(document => document.status !== 'pending'))
  expect('knowledge:add (a mutation) embeds the document', page?.[0]?.status === 'ready', page)
  const { passages } = call('knowledge:search', { query: 'When does the office open?' }, person)
  expect('knowledge:search (an action) finds it', passages?.[0]?.document?.title === 'Office', passages)
}

try {
  prepareApp()
  // The first push makes the deployment and fails: the backend requires both values, which nothing has set yet.
  try {
    convex(['dev', '--once', '--typecheck', 'disable'])
  }
  catch {
    console.log('The first push fails on the variables a new deployment lacks. Setting them.')
  }
  setEnv('AUTH_SECRET', randomBytes(32).toString('base64'))
  setEnv('SITE_URL', 'http://localhost:3000')
  await startDeployment()
  const person = call('seed:user')
  await checkPresence(person)
  await checkChat(person)
  await checkKnowledge(person)
  console.log('\ncheck:convex-runtime: every function ran on a real deployment.')
}
catch (error) {
  console.error(`\ncheck:convex-runtime: ${error instanceof Error ? error.message : error}`)
  process.exitCode = 1
}
finally {
  if (dev && dev.exitCode === null && dev.signalCode === null) {
    dev.kill('SIGINT')
    // One that hangs is ended for it.
    const force = setTimeout(() => dev.kill('SIGKILL'), 15_000)
    await once(dev, 'exit')
    clearTimeout(force)
  }
  rmSync(app, { recursive: true, force: true })
}
