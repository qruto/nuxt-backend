import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runConvex, spawnConvex } from '#hub/convex-cli'
import { main } from '../../src/cli/main'
import { adoptBackendDevScript, backendDevScript, devScriptFinding, devSiteUrl, nuxtDevCommand, nuxtDevEnv, runDev, shellQuote, splitDevArgs, startCommand, type DevSteps } from '../../src/cli/dev'
import { isEnvProvisioned, markEnvProvisioned, type EnvPushRunResult } from '../../src/env-push'

// A self-hosted backend is asked for its BACKEND_ENVIRONMENT; nothing else here reaches the Convex CLI.
vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async () => ({ stdout: '', stderr: '' })),
  spawnConvex: vi.fn(async () => 0),
}))

let rootDir: string

beforeEach(() => {
  // The shell running the suite may name a deployment of its own.
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'NUXT_TUI']) vi.stubEnv(name, undefined)
  vi.mocked(runConvex).mockReset().mockResolvedValue({ stdout: '', stderr: '' })
  vi.mocked(spawnConvex).mockClear()
  rootDir = mkdtempSync(join(tmpdir(), 'nuxt-backend-dev-'))
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

const writeManifest = (scripts: Record<string, string>, indent = 2) =>
  writeFileSync(join(rootDir, 'package.json'), `${JSON.stringify({ name: 'app', private: true, scripts }, null, indent)}\n`)
const readScripts = () => (JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')) as { scripts: Record<string, string> }).scripts
const configureDeployment = (deployment: string) => writeFileSync(join(rootDir, '.env.local'), `CONVEX_DEPLOYMENT=${deployment}\n`)
/** A local deployment as the Convex CLI leaves one: named in .env.local, its data under .convex. */
function createLocalDeployment(deployment: string) {
  configureDeployment(deployment)
  mkdirSync(join(rootDir, '.convex/local/default'), { recursive: true })
  writeFileSync(join(rootDir, '.convex/local/default/config.json'), '{}')
}

const cleanPush: EnvPushRunResult = {
  deployment: 'dev:brave-fox-123',
  dev: true,
  deployedNames: [],
  missingRequired: [],
  results: [{ action: { name: 'AUTH_SECRET', action: 'provision', detail: 'generated' }, outcome: 'set' }],
}

/** Steps that record the Convex commands; `onOnce` stands in for what `convex dev --once` writes. */
function recordingSteps(overrides: Partial<DevSteps> & { onOnce?: () => void } = {}) {
  const convexCalls: { args: string[], env: NodeJS.ProcessEnv }[] = []
  const lines: string[] = []
  const steps: DevSteps = {
    convex: async (args, env) => {
      convexCalls.push({ args, env })
      if (args.includes('--once')) {
        overrides.onOnce?.()
        return 1 // a new deployment's first push fails on the env it lacks
      }
      return 0
    },
    envPush: vi.fn(async () => cleanPush),
    reaches: async () => true,
    log: line => lines.push(line),
    ...overrides,
  }
  return { steps, convexCalls, lines }
}

describe('runDev', () => {
  it('starts Convex and Nuxt straight away on a provisioned deployment', async () => {
    mkdirSync(join(rootDir, 'backend'))
    configureDeployment('dev:brave-fox-123')
    markEnvProvisioned(rootDir, 'dev:brave-fox-123')
    const { steps, convexCalls } = recordingSteps()

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--start', startCommand([])]])
    expect(steps.envPush).not.toHaveBeenCalled()
  })

  it('on a first run: sets a deployment up, provisions its env, then starts', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const { steps, convexCalls } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123') })

    expect(await runDev(rootDir, ['--port', '3001'], steps)).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([
      ['dev', '--once', '--typecheck', 'disable'],
      ['dev', '--start', startCommand(['--port', '3001'])],
    ])
    expect(steps.envPush).toHaveBeenCalledOnce()
    expect(isEnvProvisioned(rootDir, 'dev:brave-fox-123')).toBe(true)
  })

  it('stops when the first run was interrupted, even if it got as far as a deployment', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const { steps, convexCalls } = recordingSteps({
      convex: async (args, env) => {
        convexCalls.push({ args, env })
        configureDeployment('dev:brave-fox-123')
        return 130
      },
    })

    expect(await runDev(rootDir, [], steps)).toBe(130)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--once', '--typecheck', 'disable']])
    expect(steps.envPush).not.toHaveBeenCalled()
  })

  it('stops when no deployment was configured', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const { steps, convexCalls, lines } = recordingSteps()

    expect(await runDev(rootDir, [], steps)).toBe(1)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--once', '--typecheck', 'disable']])
    expect(lines.at(-1)).toContain('its lines above say why')
    expect(lines.at(-1)).toContain('npx nuxt-backend dev --anonymous')
    // A host past the first may be the blocked one.
    expect(lines.at(-1)).toContain('*.convex.cloud')
  })

  it.each([
    ['a local one', true, 'version.convex.dev', ['github.com', '*.githubusercontent.com']],
    ['one in the cloud', false, 'api.convex.dev', ['auth.convex.dev', '*.convex.cloud', '*.convex.site']],
  ])('names every host to allow when the network kept %s from being set up', async (_label, anonymous, asked, others) => {
    mkdirSync(join(rootDir, 'backend'))
    const reaches = vi.fn(async () => false)
    const { steps, lines } = recordingSteps({ reaches })

    expect(await runDev(rootDir, [], steps, { anonymous })).toBe(1)
    expect(reaches).toHaveBeenCalledExactlyOnceWith(asked)
    for (const host of [asked, ...others]) expect(lines.at(-1)).toContain(host)
  })

  it.each([
    ['a new deployment', false],
    ['one the app already had', true],
  ])('still starts on %s when a variable Convex does not wait for failed, and leaves no marker so the next start retries', async (_label, configured) => {
    mkdirSync(join(rootDir, 'backend'))
    if (configured) configureDeployment('dev:brave-fox-123')
    const failed: EnvPushRunResult = { ...cleanPush, results: [...cleanPush.results, { action: { name: 'EMAIL_API_KEY', action: 'forward', detail: 'forwarded' }, outcome: 'failed', error: 'offline' }] }
    const { steps, convexCalls, lines } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123'), envPush: vi.fn(async () => failed) })

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls.at(-1)?.args).toEqual(['dev', '--start', startCommand([])])
    expect(lines).toContain('env push: EMAIL_API_KEY failed — offline')
    expect(isEnvProvisioned(rootDir, 'dev:brave-fox-123')).toBe(false)
  })

  it('stops each time a variable Convex waits for could not be written, not only on the first run', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const failed: EnvPushRunResult = { ...cleanPush, results: [{ ...cleanPush.results[0]!, outcome: 'failed', error: 'offline' }] }
    const { steps, convexCalls, lines } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123'), envPush: vi.fn(async () => failed) })

    expect(await runDev(rootDir, [], steps)).toBe(1)
    expect(await runDev(rootDir, [], steps)).toBe(1)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--once', '--typecheck', 'disable']])
    expect(lines.at(-1)).toContain('Run this command again')
  })

  // Convex waits for the names a new deployment lacks: started without them, Nuxt never came up and nothing said why.
  it.each([
    ['its variables could not be read', async () => null, 'env push failed: the variables dev:brave-fox-123 holds could not be read.'],
    ['a variable could not be written', async () => ({ ...cleanPush, results: [{ ...cleanPush.results[0]!, outcome: 'failed' as const, error: 'offline' }] }), 'env push: AUTH_SECRET failed — offline'],
    ['the push was refused', async () => Promise.reject(new Error('not signed in')), 'env push failed: not signed in'],
  ])('stops on a new deployment when %s, and the next run goes on from there', async (_label, push, line) => {
    mkdirSync(join(rootDir, 'backend'))
    const { steps, convexCalls, lines } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123'), envPush: vi.fn(push) })

    expect(await runDev(rootDir, [], steps)).toBe(1)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--once', '--typecheck', 'disable']])
    expect(lines).toContain(line)
    expect(lines.at(-1)).toContain('Run this command again')
    expect(isEnvProvisioned(rootDir, 'dev:brave-fox-123')).toBe(false)

    const next = recordingSteps()
    expect(await runDev(rootDir, [], next.steps)).toBe(0)
    expect(next.convexCalls.map(call => call.args)).toEqual([['dev', '--start', startCommand([])]])
  })

  it('says that the variables could not be read on a deployment the app already had, and starts', async () => {
    mkdirSync(join(rootDir, 'backend'))
    configureDeployment('dev:brave-fox-123')
    const { steps, convexCalls, lines } = recordingSteps({ envPush: vi.fn(async () => null) })

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls.at(-1)?.args).toEqual(['dev', '--start', startCommand([])])
    expect(lines).toContain('env push failed: the variables dev:brave-fox-123 holds could not be read.')
    expect(lines.at(-1)).toContain('npx nuxt-backend env push')
  })

  it('never provisions through a deploy key that selects another deployment, and says why', async () => {
    mkdirSync(join(rootDir, 'backend'))
    configureDeployment('dev:brave-fox-123')
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'preview:steady-owl-456|secret')
    const { steps, lines } = recordingSteps()

    await runDev(rootDir, [], steps)
    expect(steps.envPush).not.toHaveBeenCalled()
    expect(lines.some(line => line.startsWith('env push skipped: CONVEX_DEPLOY_KEY is a preview deploy key'))).toBe(true)
    expect(isEnvProvisioned(rootDir, 'dev:brave-fox-123')).toBe(false)
  })

  it.each([
    ['in the shell', false, () => vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:steady-owl-456|secret')],
    ['in the shell, with --anonymous', true, () => vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:steady-owl-456|secret')],
    ['in .env.local', false, () => writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:brave-fox-123\nCONVEX_DEPLOY_KEY=prod:steady-owl-456|secret\n')],
  ])('starts nothing with a production deploy key %s: the Convex CLI would push every save to production', async (_where, anonymous, set) => {
    configureDeployment('dev:brave-fox-123')
    markEnvProvisioned(rootDir, 'dev:brave-fox-123')
    set()
    const { steps, convexCalls } = recordingSteps()

    await expect(runDev(rootDir, [], steps, { anonymous })).rejects.toThrow(/production deploy key/)
    expect(convexCalls).toEqual([])
    expect(existsSync(join(rootDir, 'backend'))).toBe(false)
  })

  it.each([
    ['a production deployment', 'prod:steady-owl-456', 'would go to production. CONVEX_DEPLOYMENT is prod:steady-owl-456'],
    ['a deployment that does not say what it is', 'steady-owl-456', 'would go to a deployment that may be production. CONVEX_DEPLOYMENT is steady-owl-456'],
  ])('starts nothing on %s', async (_label, deployment, message) => {
    configureDeployment(deployment)
    const { steps, convexCalls } = recordingSteps()

    await expect(runDev(rootDir, [], steps)).rejects.toThrow(message)
    expect(convexCalls).toEqual([])
    expect(steps.envPush).not.toHaveBeenCalled()
    expect(existsSync(join(rootDir, 'backend'))).toBe(false)
  })

  const SELF_HOSTED = 'CONVEX_SELF_HOSTED_URL=http://127.0.0.1:3210\nCONVEX_SELF_HOSTED_ADMIN_KEY=self-hosted|secret\n'

  it.each([
    ['a self-hosted dev backend', SELF_HOSTED, 'http://127.0.0.1:3210'],
    ['a deployment only a dev deploy key names', 'CONVEX_DEPLOY_KEY=dev:brave-fox-123|secret\n', 'dev:brave-fox-123'],
  ])('starts on %s, which has no CONVEX_DEPLOYMENT, and provisions its env once', async (_label, env, name) => {
    mkdirSync(join(rootDir, 'backend'))
    writeFileSync(join(rootDir, '.env.local'), env)
    vi.mocked(runConvex).mockResolvedValue({ stdout: 'development\n', stderr: '' })
    const { steps, convexCalls } = recordingSteps()

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--start', startCommand([])], ['dev', '--start', startCommand([])]])
    expect(steps.envPush).toHaveBeenCalledOnce()
    expect(isEnvProvisioned(rootDir, name)).toBe(true)
  })

  it('starts nothing on a self-hosted backend that does not say it is a dev one, and names the command that says so', async () => {
    writeFileSync(join(rootDir, '.env.local'), SELF_HOSTED)
    const { steps, convexCalls } = recordingSteps()

    await expect(runDev(rootDir, [], steps)).rejects.toThrow('npx convex env set BACKEND_ENVIRONMENT development')
    expect(convexCalls).toEqual([])
    expect(existsSync(join(rootDir, 'backend'))).toBe(false)
  })

  it('asks for no login without a terminal when .env.local names a self-hosted backend', async () => {
    mkdirSync(join(rootDir, 'backend'))
    writeFileSync(join(rootDir, '.env.local'), SELF_HOSTED)
    markEnvProvisioned(rootDir, 'http://127.0.0.1:3210')
    vi.mocked(runConvex).mockResolvedValue({ stdout: 'development\n', stderr: '' })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runCommand(main, { rawArgs: ['dev', '--cwd', rootDir] })
    expect(process.exitCode).toBe(0)
    expect(vi.mocked(spawnConvex).mock.calls.map(([, args]) => args)).toEqual([['dev', '--start', startCommand([])]])
    process.exitCode = undefined
  })

  it('scaffolds backend/ before Convex runs, so Convex never creates convex/', async () => {
    const { steps } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123') })

    await runDev(rootDir, [], steps)
    expect(existsSync(join(rootDir, 'backend/convex.config.ts'))).toBe(true)
    expect(existsSync(join(rootDir, 'convex'))).toBe(false)
  })

  it('puts the app\'s node_modules/.bin first on PATH for the command Convex starts', async () => {
    mkdirSync(join(rootDir, 'backend'))
    configureDeployment('dev:brave-fox-123')
    markEnvProvisioned(rootDir, 'dev:brave-fox-123')
    const { steps, convexCalls } = recordingSteps()

    await runDev(rootDir, [], steps)
    expect(convexCalls[0]!.env.PATH?.split(delimiter)[0]).toBe(join(rootDir, 'node_modules/.bin'))
  })

  it('runs nothing beside Convex on a local deployment: the providers\' sandboxes are the only billing', async () => {
    mkdirSync(join(rootDir, 'backend'))
    createLocalDeployment('local:my-app')
    markEnvProvisioned(rootDir, 'local:my-app')
    const { steps, convexCalls } = recordingSteps()

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls).toHaveLength(1)
    expect(convexCalls[0]!.args[0]).toBe('dev')
    expect(Object.keys(convexCalls[0]!.env)).not.toContain('BILLING_SIMULATOR_URL')
  })
})

describe('--anonymous', () => {
  it('sets an account-free local deployment up without a question, in Node, so every OS gets it', async () => {
    mkdirSync(join(rootDir, 'backend'))
    vi.stubEnv('CONVEX_AGENT_MODE', undefined)
    const { steps, convexCalls, lines } = recordingSteps({ onOnce: () => configureDeployment('anonymous:anonymous-agent') })

    expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([
      ['dev', '--once', '--typecheck', 'disable'],
      ['dev', '--start', startCommand([])],
    ])
    expect(convexCalls.every(call => call.env.CONVEX_AGENT_MODE === 'anonymous')).toBe(true)
    expect(lines[0]).toContain('account-free local')
    expect(steps.envPush).toHaveBeenCalledOnce()
    expect(isEnvProvisioned(rootDir, 'anonymous:anonymous-agent')).toBe(true)
  })

  // Convex stops the backend of `convex dev --once` without waiting: an env push that found it still answering lost it halfway.
  it('pushes the env only once the backend of the first run has stopped', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const backend = createServer((_request, response) => {
      response.end('anonymous-agent')
    })
    await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve))
    const { port } = backend.address() as AddressInfo
    let running = true
    let runningAtPush: boolean | undefined
    const { steps } = recordingSteps({
      onOnce: () => {
        writeFileSync(join(rootDir, '.env.local'), `CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nCONVEX_URL=http://127.0.0.1:${port}\n`)
        setTimeout(() => {
          running = false
          backend.close()
          backend.closeAllConnections()
        }, 300)
      },
      envPush: vi.fn(async () => {
        runningAtPush = running
        return cleanPush
      }),
    })

    expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(0)
    expect(runningAtPush).toBe(false)
  })

  it('starts nothing more when a Ctrl-C comes while that backend stops', async () => {
    mkdirSync(join(rootDir, 'backend'))
    const backend = createServer((_request, response) => {
      response.end('anonymous-agent')
    })
    await new Promise<void>(resolve => backend.listen(0, '127.0.0.1', resolve))
    const listeners = process.listenerCount('SIGINT')
    const { steps, convexCalls } = recordingSteps({
      onOnce: () => {
        writeFileSync(join(rootDir, '.env.local'), `CONVEX_DEPLOYMENT=anonymous:anonymous-agent\nCONVEX_URL=http://127.0.0.1:${(backend.address() as AddressInfo).port}\n`)
        setTimeout(() => process.emit('SIGINT'), 200)
      },
    })
    try {
      expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(130)
      expect(convexCalls).toHaveLength(1)
      expect(steps.envPush).not.toHaveBeenCalled()
      expect(process.listenerCount('SIGINT')).toBe(listeners)
    }
    finally {
      backend.close()
      backend.closeAllConnections()
    }
  })

  it('leaves the Convex CLI asking without it', async () => {
    mkdirSync(join(rootDir, 'backend'))
    vi.stubEnv('CONVEX_AGENT_MODE', undefined)
    const { steps, convexCalls } = recordingSteps({ onOnce: () => configureDeployment('dev:brave-fox-123') })

    await runDev(rootDir, [], steps)
    expect(convexCalls.some(call => 'CONVEX_AGENT_MODE' in call.env && call.env.CONVEX_AGENT_MODE !== undefined)).toBe(false)
  })

  it.each([
    ['the app', 'CONVEX_DEPLOYMENT', () => configureDeployment('dev:brave-fox-123')],
    ['a deploy key', 'the env here', () => vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:brave-fox-123|secret')],
  ])('says so, and keeps a deployment %s already names', async (_label, where, configure) => {
    mkdirSync(join(rootDir, 'backend'))
    configure()
    markEnvProvisioned(rootDir, 'dev:brave-fox-123')
    const { steps, convexCalls, lines } = recordingSteps()

    expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([['dev', '--start', startCommand([])]])
    expect(lines[0]).toContain(`${where} already names dev:brave-fox-123`)
  })
})

// The Convex CLI gives a new local deployment the name the last one had, so the marker of a deleted one says its env is set.
describe('a local deployment set up again under the same name', () => {
  const NAME = 'anonymous:anonymous-agent'
  const SET_UP = ['dev', '--once', '--typecheck', 'disable']
  const START = ['dev', '--start', startCommand([])]

  beforeEach(() => {
    mkdirSync(join(rootDir, 'backend'))
    // The Convex CLI once kept local deployments in the home directory.
    vi.stubEnv('HOME', join(rootDir, 'home'))
    vi.stubEnv('USERPROFILE', join(rootDir, 'home'))
    markEnvProvisioned(rootDir, NAME)
  })

  it.each([
    ['.convex and .env.local were deleted', () => {}],
    ['only .convex was deleted', () => configureDeployment(NAME)],
  ])('gets its env before Nuxt starts when %s', async (_label, leave) => {
    leave()
    const { steps, convexCalls } = recordingSteps({ onOnce: () => createLocalDeployment(NAME) })

    expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([SET_UP, START])
    expect(steps.envPush).toHaveBeenCalledOnce()
    expect(isEnvProvisioned(rootDir, NAME)).toBe(true)
  })

  it.each([
    ['was interrupted', async () => 130],
    ['died with its terminal', async () => Promise.reject(new Error('nothing after this runs'))],
  ])('gets its env on the next run when the first one %s', async (_label, end) => {
    const first = recordingSteps({
      convex: () => {
        createLocalDeployment(NAME)
        return end()
      },
    })
    await runDev(rootDir, [], first.steps, { anonymous: true }).catch(() => {})

    const { steps, convexCalls } = recordingSteps()
    expect(await runDev(rootDir, [], steps, { anonymous: true })).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([START])
    expect(steps.envPush).toHaveBeenCalledOnce()
  })

  const keepAtHome = (deployment: string, folder: string) => {
    configureDeployment(deployment)
    mkdirSync(join(rootDir, 'home/.convex', folder), { recursive: true })
  }
  const OF_A_PROJECT = 'local:local-my_team-my_app'

  it.each([
    ['in the app', NAME, () => createLocalDeployment(NAME)],
    ['in the home directory', NAME, () => keepAtHome(NAME, 'anonymous-convex-backend-state/anonymous-agent')],
    ['in the home directory, for one of a Convex project', OF_A_PROJECT, () => keepAtHome(OF_A_PROJECT, 'convex-backend-state/local-my_team-my_app')],
  ])('starts straight away while its data is still there, %s', async (_label, deployment, keep) => {
    keep()
    markEnvProvisioned(rootDir, deployment)
    const { steps, convexCalls } = recordingSteps()

    expect(await runDev(rootDir, [], steps)).toBe(0)
    expect(convexCalls.map(call => call.args)).toEqual([START])
    expect(steps.envPush).not.toHaveBeenCalled()
  })
})

describe('arguments', () => {
  it('splits --cwd off and forwards the rest to nuxt dev', () => {
    expect(splitDevArgs(['--cwd', 'app', '--port', '3001'])).toEqual({ cwd: 'app', anonymous: false, nuxtArgs: ['--port', '3001'] })
    expect(splitDevArgs(['--cwd=app', '--host'])).toEqual({ cwd: 'app', anonymous: false, nuxtArgs: ['--host'] })
    expect(splitDevArgs([])).toEqual({ cwd: '.', anonymous: false, nuxtArgs: [] })
  })

  it('keeps --anonymous for itself: nuxt dev never sees it', () => {
    expect(splitDevArgs(['--anonymous', '--port', '3001'])).toEqual({ cwd: '.', anonymous: true, nuxtArgs: ['--port', '3001'] })
  })

  it('reads the dev server\'s origin off another port, and none for the default', () => {
    expect(devSiteUrl(['--port', '3100'])).toBe('http://localhost:3100')
    expect(devSiteUrl(['--port=3100', '--https'])).toBe('https://localhost:3100')
    expect(devSiteUrl(['-p', '4000'])).toBe('http://localhost:4000')
    expect(devSiteUrl(['--port', '3000'])).toBeUndefined()
    expect(devSiteUrl(['--port', 'auto'])).toBeUndefined()
    expect(devSiteUrl(['--port', '99999'])).toBeUndefined()
    expect(devSiteUrl(['--port', '0'])).toBeUndefined()
    expect(devSiteUrl(['--host'])).toBeUndefined()
  })

  it('quotes only what the shell would split or expand', () => {
    expect(shellQuote('--port=3001')).toBe('--port=3001')
    expect(shellQuote('my app')).toBe('"my app"')
    expect(shellQuote('$HOME')).toBe('"\\$HOME"')
    expect(nuxtDevCommand(['--dotenv', '.env.local', 'two words'])).toBe('nuxt dev --dotenv .env.local "two words"')
  })
})

// Nuxt's live panel paints over what Convex prints, and a sign-in code with it.
describe('Nuxt beside Convex in one terminal', () => {
  it('prints plain lines, so the backend\'s stay readable', async () => {
    createLocalDeployment('anonymous:anonymous-agent')
    const { steps, convexCalls } = recordingSteps()
    await runDev(rootDir, [], steps)
    expect(convexCalls.at(-1)?.args[1]).toBe('--start')
    expect(convexCalls.at(-1)?.env).toMatchObject({ NUXT_TUI: 'plain' })
  })

  it('keeps the panel for a person who asked for it', () => {
    expect(nuxtDevEnv([], { NUXT_TUI: '1' })).toEqual({ NUXT_TUI: '1' })
    expect(nuxtDevEnv(['--port', '3001', '--tui'], {})).toEqual({})
    expect(nuxtDevEnv(['--port', '3001'], { TERM: 'xterm' })).toEqual({ TERM: 'xterm', NUXT_TUI: 'plain' })
  })
})

// Nuxt takes the terminal's keys, so its `q`, and a Ctrl-C under its live
// panel, end Nuxt alone, with exit code 0, and `convex dev --start` goes on after a command that exits 0.
// The command is run here as Convex runs it: by a shell, in a group of its own.
describe('the end of Nuxt', () => {
  /** What a stand-in for Convex saw: the signals it got, and how its command ended. */
  interface Seen { signals: string[], code: number | null, signal: string | null }

  /** Run the start command under a stand-in for Convex, with `nuxt` a script of `body`; `stop` has Convex pass a SIGINT on, as after a Ctrl-C that reaches it. */
  function underConvex(body: string, { stop = false } = {}): Seen {
    const bin = join(rootDir, 'node_modules/.bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'nuxt.mjs'), body)
    writeFileSync(join(bin, 'nuxt'), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, 'nuxt.mjs')}" "$@"\n`, { mode: 0o755 })
    writeFileSync(join(bin, 'nuxt.cmd'), `@"${process.execPath}" "${join(bin, 'nuxt.mjs')}" %*\r\n`)
    writeFileSync(join(rootDir, 'convex.mjs'), `
      import { spawn } from 'node:child_process'
      const signals = []
      process.on('SIGINT', () => signals.push('SIGINT'))
      const child = spawn(${JSON.stringify(startCommand([]))}, [], { shell: true, stdio: ['ignore', 'pipe', 'inherit'], detached: process.platform !== 'win32' })
      child.stdout.once('data', () => { if (${stop}) process.kill(-child.pid, 'SIGINT') })
      // A moment for a signal that comes with the command's end.
      child.on('exit', (code, signal) => setTimeout(() => console.log(JSON.stringify({ signals, code, signal })), 300))
    `)
    const run = spawnSync(process.execPath, [join(rootDir, 'convex.mjs')], { cwd: rootDir, encoding: 'utf8', env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) }, timeout: 20_000 })
    return JSON.parse(run.stdout) as Seen
  }

  const onWindows = process.platform === 'win32'

  it('asks Convex to stop when Nuxt was quit from the terminal', () => {
    expect(underConvex(`console.log('ready')`)).toEqual(onWindows ? { signals: [], code: 130, signal: null } : { signals: ['SIGINT'], code: 0, signal: null })
  })

  it('leaves a Nuxt that failed to Convex, with its exit code', () => {
    expect(underConvex(`process.exit(3)`)).toEqual({ signals: [], code: 3, signal: null })
  })

  it.skipIf(onWindows)('sends no second signal when the stop came through Convex: that would cut its cleanup short', () => {
    const quits = `process.on('SIGINT', () => setTimeout(() => process.exit(0), 100)); setInterval(() => {}, 1000); console.log('ready')`
    expect(underConvex(quits, { stop: true })).toEqual({ signals: [], code: 0, signal: null })
  })

  it('ends the command well after a stop, and passes a failure of Convex on', async () => {
    mkdirSync(join(rootDir, 'backend'))
    configureDeployment('dev:brave-fox-123')
    markEnvProvisioned(rootDir, 'dev:brave-fox-123')
    for (const [ended, code] of [[130, 0], [0, 0], [1, 1]] as const) {
      expect(await runDev(rootDir, [], recordingSteps({ convex: async () => ended }).steps)).toBe(code)
    }
  })
})

describe('the dev script', () => {
  it('replaces a plain nuxt dev and the base module\'s combined script, keeping their arguments', () => {
    expect(backendDevScript('nuxt dev')).toBe('nuxt-backend dev')
    expect(backendDevScript('nuxi dev --port 3001')).toBe('nuxt-backend dev --port 3001')
    expect(backendDevScript(`convex dev --start 'nuxt dev'`)).toBe('nuxt-backend dev')
    expect(backendDevScript(`convex dev --start "nuxt dev"`)).toBe('nuxt-backend dev')
    expect(backendDevScript(`convex dev --start "nuxt dev --host"`)).toBe('nuxt-backend dev --host')
    expect(backendDevScript(undefined)).toBe('nuxt-backend dev')
  })

  it('leaves a script the app wrote itself alone', () => {
    expect(backendDevScript('nuxt dev && echo done')).toBeNull()
    expect(backendDevScript('concurrently "convex dev" "nuxt dev"')).toBeNull()
  })

  it('writes the manifest in its own indentation, once', () => {
    writeManifest({ dev: 'nuxt dev', build: 'nuxt build' }, 4)
    expect(adoptBackendDevScript(rootDir)).toEqual({ script: 'nuxt-backend dev', changed: true })
    expect(readScripts()).toEqual({ dev: 'nuxt-backend dev', build: 'nuxt build' })
    expect(readFileSync(join(rootDir, 'package.json'), 'utf-8')).toContain('\n    "name"')
    expect(adoptBackendDevScript(rootDir)).toEqual({ script: 'nuxt-backend dev', changed: false })
  })

  it('with onlyCombined, repairs only the combined script', () => {
    writeManifest({ dev: 'nuxt dev' })
    expect(adoptBackendDevScript(rootDir, { onlyCombined: true })).toBeNull()
    expect(readScripts().dev).toBe('nuxt dev')

    writeManifest({ dev: `convex dev --start 'nuxt dev'` })
    expect(adoptBackendDevScript(rootDir, { onlyCombined: true })).toEqual({ script: 'nuxt-backend dev', changed: true })

    // What nuxt-convex-module 0.11+ writes.
    writeManifest({ dev: `convex dev --start "nuxt dev"` })
    expect(adoptBackendDevScript(rootDir, { onlyCombined: true })).toEqual({ script: 'nuxt-backend dev', changed: true })
  })

  it('doctor warns about the combined script only', () => {
    writeManifest({ dev: 'nuxt dev' })
    expect(devScriptFinding(rootDir)).toEqual([])
    writeManifest({ dev: `convex dev --start 'nuxt dev'` })
    expect(devScriptFinding(rootDir)).toMatchObject([{ id: 'dev-script', status: 'warn' }])
    writeManifest({ dev: `convex dev --start "nuxt dev"` })
    expect(devScriptFinding(rootDir)).toMatchObject([{ id: 'dev-script', status: 'warn' }])
  })
})
