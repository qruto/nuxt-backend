import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endWithProcess, OWN_GROUP, stopChild } from '../../src/child-processes'
import { type ConvexCliError, runConvex } from '#hub/convex-cli'

// A child the package starts ends with it. Convex CLI runs outlived the
// process that started them for days: the timer that would have ended them
// was that process's. Every process here is real, and a fake `convex` stands
// in for the CLI.

/** A CLI that never ends by itself and ignores SIGTERM, as the Convex CLI does in a Vercel build. It writes its pid once it is up. */
const STUBBORN_CLI = `
process.on('SIGTERM', () => {})
require('node:fs').writeFileSync(process.argv.at(-1), String(process.pid))
setTimeout(() => {}, 60_000)
`

/** A process that runs that CLI through \`runConvex\`, and then exits, or waits to be stopped. */
const PARENT = `
const [jiti, source, rootDir, pidFile, then] = process.argv.slice(2)
require(jiti).createJiti(source).import(source).then(({ runConvex }) => {
  runConvex(rootDir, ['env', 'list', pidFile]).catch(() => {})
  if (then === 'exit') setInterval(() => require('node:fs').existsSync(pidFile) && process.exit(0), 20)
})
`

/** A CLI that starts a backend of its own and waits, as the Convex CLI does for one command on a local deployment. The pid it writes is the backend's. */
const CLI_WITH_BACKEND = `
const backend = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
backend.on('spawn', () => require('node:fs').writeFileSync(process.argv.at(-1), String(backend.pid)))
setTimeout(() => {}, 60_000)
`

/** A CLI that asks its backend to stop and exits at once, as the Convex CLI does; the backend takes half a second to. */
const CLI_LEAVING_BACKEND = `
const backend = require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 500)); process.stdout.write('up'); setTimeout(() => {}, 60_000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
backend.stdout.once('data', () => {
  require('node:fs').writeFileSync(process.argv.at(-1), String(backend.pid))
  backend.kill('SIGTERM')
  process.exit(0)
})
`

let rootDir: string
let pidFile: string
const started: ChildProcess[] = []

beforeEach(() => {
  rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-backend-children-')))
  pidFile = join(rootDir, 'pid')
  const pkg = join(rootDir, 'node_modules/convex')
  mkdirSync(join(pkg, 'bin'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'convex', version: '0.0.0-test', bin: { convex: 'bin/main.js' } }))
  writeFileSync(join(pkg, 'bin/main.js'), STUBBORN_CLI)
  writeFileSync(join(rootDir, 'parent.cjs'), PARENT)
})

afterEach(() => {
  for (const child of started.splice(0)) child.kill('SIGKILL')
  if (existsSync(pidFile) && alive(cliPid())) process.kill(cliPid(), 'SIGKILL')
  rmSync(rootDir, { recursive: true, force: true })
})

const cliPid = () => Number(readFileSync(pidFile, 'utf8'))

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

function start(file: string, args: string[]): ChildProcess {
  const child = spawn(process.execPath, [file, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  started.push(child)
  return child
}

/** Starts the process that runs the CLI; resolves once the CLI is up. */
async function startParent(then: 'exit' | 'wait') {
  const jiti = createRequire(import.meta.url).resolve('jiti')
  const parent = start(join(rootDir, 'parent.cjs'), [jiti, fileURLToPath(new URL('../../src/convex-cli.ts', import.meta.url)), rootDir, pidFile, then])
  const ended = new Promise<NodeJS.Signals | number | null>(resolve => parent.on('exit', (code, signal) => resolve(signal ?? code)))
  await vi.waitFor(() => expect(existsSync(pidFile) && cliPid() > 0).toBe(true), { timeout: 15_000 })
  return { parent, ended }
}

describe('a Convex CLI run', () => {
  it('ends when the process that started it exits first', { timeout: 20_000 }, async () => {
    const { ended } = await startParent('exit')
    expect(await ended).toBe(0)
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })

  it.skipIf(process.platform === 'win32').each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('ends when a %s stops that process alone, which still ends by it', { timeout: 20_000 }, async (signal) => {
    const { parent, ended } = await startParent('wait')
    expect(alive(cliPid())).toBe(true)
    parent.kill(signal)
    expect(await ended).toBe(signal)
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })
})

describe('the local backend a Convex CLI run started', () => {
  beforeEach(() => writeFileSync(join(rootDir, 'node_modules/convex/bin/main.js'), CLI_WITH_BACKEND))

  it('ends with the run when the process that started it exits', { timeout: 20_000 }, async () => {
    const { ended } = await startParent('exit')
    expect(await ended).toBe(0)
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })

  it.skipIf(process.platform === 'win32')('ends with the run when a signal stops that process alone', { timeout: 20_000 }, async () => {
    const { parent, ended } = await startParent('wait')
    parent.kill('SIGTERM')
    expect(await ended).toBe('SIGTERM')
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })

  it('ends with the run when the run times out', { timeout: 20_000 }, async () => {
    const run = runConvex(rootDir, ['env', 'list', pidFile], { timeout: 1_500 }).catch((error: ConvexCliError) => error)
    await vi.waitFor(() => expect(existsSync(pidFile) && cliPid() > 0).toBe(true), { timeout: 10_000 })
    expect(await run).toMatchObject({ timedOut: true })
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })
})

// The next run would take the one still stopping for a running backend, and lose it halfway.
describe('a local backend that outlasts the Convex CLI run that started it', () => {
  it.skipIf(process.platform === 'win32')('has ended by the time the run settles', { timeout: 20_000 }, async () => {
    writeFileSync(join(rootDir, 'node_modules/convex/bin/main.js'), CLI_LEAVING_BACKEND)
    await runConvex(rootDir, ['env', 'list', pidFile])
    expect(alive(cliPid())).toBe(false)
  })
})

describe('endWithProcess', () => {
  it('listens for the end of this process only while a child runs', async () => {
    const counts = () => ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map(event => process.listenerCount(event))
    const before = counts()
    const children = [1, 2].map(() => endWithProcess(start('-e', ['setTimeout(() => {}, 60_000)'])))
    // One listener an event, however many children run.
    expect(counts()).toEqual(before.map(count => count + 1))
    const gone = Promise.all(children.map(child => new Promise(resolve => child.on('close', resolve))))
    children.forEach(child => child.kill('SIGKILL'))
    await gone
    expect(counts()).toEqual(before)
  })

  it('lets go of a child that could not start', async () => {
    const before = process.listenerCount('exit')
    const child = endWithProcess(spawn(join(rootDir, 'absent')))
    await new Promise(resolve => child.on('error', resolve))
    expect(process.listenerCount('exit')).toBe(before)
  })
})

describe('stopChild', () => {
  const closed = (child: ChildProcess) => new Promise<NodeJS.Signals | null>(resolve => child.on('close', (_code, signal) => resolve(signal)))

  it('ends a child that takes SIGTERM by it, well before it is forced to', async () => {
    const child = start('-e', ['console.log(1); setTimeout(() => {}, 60_000)'])
    await new Promise(resolve => child.stdout!.once('data', resolve))
    const from = Date.now()
    stopChild(child)
    // Windows has no signals: the child is ended with its tree, by none.
    expect(await closed(child)).toBe(process.platform === 'win32' ? null : 'SIGTERM')
    expect(Date.now() - from).toBeLessThan(4_000)
  })

  it.skipIf(process.platform === 'win32')('ends what the child started in its group too, when that ignores SIGTERM and the child does not', async () => {
    const child = spawn(process.execPath, ['-e', `
      require('node:child_process').spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30_000)", ${JSON.stringify(pidFile)}], { stdio: 'ignore' })
      setTimeout(() => {}, 30_000)
    `], { stdio: 'ignore', ...OWN_GROUP })
    started.push(child)
    await vi.waitFor(() => expect(existsSync(pidFile) && cliPid() > 0).toBe(true), { timeout: 10_000 })
    stopChild(child, 300)
    expect(await closed(child)).toBe('SIGTERM')
    await vi.waitFor(() => expect(alive(cliPid())).toBe(false), { timeout: 5_000 })
  })

  it.skipIf(process.platform === 'win32')('ends one that ignores SIGTERM, even while a process of its own holds its output', async () => {
    const child = start('-e', [`
      process.on('SIGTERM', () => {})
      require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4_000)'], { stdio: 'inherit' }).on('spawn', () => console.log(1))
      setTimeout(() => {}, 60_000)
    `])
    await new Promise(resolve => child.stdout!.once('data', resolve))
    const from = Date.now()
    stopChild(child, 100)
    expect(await closed(child)).toBe('SIGKILL')
    expect(Date.now() - from).toBeLessThan(3_000)
  })
})
