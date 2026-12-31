import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COMMAND_CONTRACTS, loadCommandTree } from '../../src/cli/contract'
import { main } from '../../src/cli/main'
import { docsTools } from '../../src/mcp/docs'
import { projectTools } from '../../src/mcp/project'
import { writeTools } from '../../src/mcp/writes'
import { runConvex, spawnConvex } from '#hub/convex-cli'

// Which deployment a command writes is the Convex CLI's choice: a deploy key,
// else a self-hosted backend, else CONVEX_DEPLOYMENT, each from the shell,
// `.env.local` or `.env`. Every command and every MCP tool that writes is run
// here against each of them, and none reaches a deployment that is
// production's, or may be, unless it was told `--prod`. The commands come
// from their contracts, so a new one that writes is held to it too.

const deployment = vi.hoisted(() => ({ environment: null as string | null }))
vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args.includes('BACKEND_ENVIRONMENT') && args[1] === 'get' && deployment.environment) return { stdout: `${deployment.environment}\n`, stderr: '' }
    throw new Error(`convex ${args[0]} exited with code 1`)
  }),
  spawnConvex: vi.fn(async () => 1),
}))

const NAMES = ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_SELF_HOSTED_ADMIN_KEY', 'CONVEX_DEPLOY_CONFIG', 'VERCEL_OIDC_TOKEN', 'BACKEND_ENVIRONMENT', 'BILLING_ACCESS_TOKEN']
const SELF_HOSTED = { CONVEX_SELF_HOSTED_URL: 'https://convex.example.com', CONVEX_SELF_HOSTED_ADMIN_KEY: 'self-hosted|secret' }

type Env = Record<string, string>
/** Every way to select a deployment that is not known to be a dev one: the env that does it, and what the refusal names. */
const NOT_DEV: Array<[string, Env, string]> = [
  ['a production deployment', { CONVEX_DEPLOYMENT: 'prod:calm-heron-42' }, 'CONVEX_DEPLOYMENT is prod:calm-heron-42'],
  ['a preview deployment', { CONVEX_DEPLOYMENT: 'preview:calm-heron-42' }, 'CONVEX_DEPLOYMENT is preview:calm-heron-42'],
  ['a deployment with no kind', { CONVEX_DEPLOYMENT: 'calm-heron-42' }, 'CONVEX_DEPLOYMENT is calm-heron-42'],
  ['a cloud deployment labelled anonymous', { CONVEX_DEPLOYMENT: 'anonymous:calm-heron-42' }, 'CONVEX_DEPLOYMENT is anonymous:calm-heron-42'],
  ['a production key over a dev deployment', { CONVEX_DEPLOYMENT: 'dev:happy-otter-123', CONVEX_DEPLOY_KEY: 'prod:calm-heron-42|secret' }, 'a production deploy key'],
  ['a legacy key, which is production\'s', { CONVEX_DEPLOY_KEY: 'secret' }, 'a production deploy key'],
  ['a production token', { CONVEX_DEPLOYMENT_TOKEN: 'prod:calm-heron-42|secret' }, 'a production deploy key'],
  ['a project key', { CONVEX_DEPLOY_KEY: 'project:team:app|secret' }, 'a project deploy key'],
  ['a preview key', { CONVEX_DEPLOY_KEY: 'preview:team:app|secret' }, 'a preview deploy key'],
  ['a self-hosted backend', SELF_HOSTED, 'self-hosted'],
  ['a key the host mints', { CONVEX_DEPLOY_CONFIG: '{}', VERCEL_OIDC_TOKEN: 'token' }, 'Vercel'],
]

let rootDir: string
let printed: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'cli-write-target-'))
  for (const name of NAMES) vi.stubEnv(name, undefined)
  deployment.environment = null
  vi.mocked(runConvex).mockClear()
  vi.mocked(spawnConvex).mockClear()
  vi.stubGlobal('fetch', vi.fn(async () => {
    throw new Error('fetch failed')
  }))
  printed = []
  for (const method of ['log', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(' ')))
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

/** Put `env` where the Convex CLI finds it. */
const place = {
  'the shell': (env: Env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  },
  '.env.local': (env: Env) => writeEnv('.env.local', env),
  '.env': (env: Env) => writeEnv('.env', env),
}
const writeEnv = (file: string, env: Env) => writeFileSync(join(rootDir, file), Object.entries(env).map(([name, value]) => `${name}=${value}\n`).join(''))

/** What reached a deployment beyond asking which kind it is. */
const reached = () => vi.mocked(runConvex).mock.calls.map(([, args]) => args).filter(args => !(args[0] === 'env' && args[1] === 'get' && args.at(-1) === 'BACKEND_ENVIRONMENT'))

await loadCommandTree(main)
/** What a command needs to get as far as its write. */
const INPUT: Readonly<Record<string, string[]>> = { 'access admit': ['ada@acme.dev'], 'backup restore': ['copy.zip.age'], 'env rotate': ['AUTH_SECRET'] }
/** Each run that writes the dev deployment, by its command line. */
const writers = [...COMMAND_CONTRACTS].flatMap(([path, contract]) => contract.data === null
  ? []
  : Object.entries({ '': contract.sideEffects, ...contract.byFlag })
      .filter(([, effects]) => effects.includes('writes the dev deployment'))
      .map(([flags]) => [...path.split(' '), ...INPUT[path] ?? [], ...flags.split(' ').filter(Boolean)]))

describe('a command that writes the dev deployment', () => {
  it('is each of these', () => {
    expect(writers.map(args => args.join(' ')).sort()).toEqual(['access admit ada@acme.dev', 'backup restore copy.zip.age', 'billing reset', 'billing resync', 'billing sync', 'doctor --fix', 'email sync', 'env push', 'env rotate AUTH_SECRET'])
    // The two that run until stopped hold themselves: cli-dev.test.ts, and the tools below.
    expect([...COMMAND_CONTRACTS].filter(([, contract]) => contract.data === null).map(([path]) => path).sort()).toEqual(['dev', 'mcp'])
  })

  describe.each(writers.map(args => [args.join(' '), args] as const))('%s', (_command, args) => {
    it.each(NOT_DEV.flatMap(([label, env, said]) => Object.keys(place).map(where => [label, where as keyof typeof place, env, said] as const)))('is refused on %s named in %s, before it writes', async (_label, where, env, said) => {
      place[where](env)
      const files = readdirSync(rootDir)
      await runCommand(main, { rawArgs: [...args, '--yes', '--cwd', rootDir] })
      expect(printed.join('\n')).toContain(said)
      expect(process.exitCode).toBe(2)
      expect(reached()).toEqual([])
      expect(spawnConvex).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      expect(readdirSync(rootDir)).toEqual(files)
    })
  })
})

describe('with --prod', () => {
  const targets = [...writers.map(args => args[0] === 'billing' && args[1] === 'reset' ? [] : [...args, '--prod', '--yes']).filter(args => args.length > 0), ['doctor', '--prod'], ['billing', 'check', '--prod'], ['mcp', '--prod'], ['deploy']]

  it.each(targets.map(args => [args.join(' '), args] as const))('%s is refused with a deploy key for another deployment', async (_command, args) => {
    place['.env.local']({ CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' })
    await runCommand(main, { rawArgs: [...args, '--cwd', rootDir] })
    expect(printed.join('\n')).toContain('CONVEX_DEPLOY_KEY is a dev deploy key, and the Convex CLI would act on that deployment instead of production')
    expect(process.exitCode).toBe(2)
    expect(reached()).toEqual([])
  })

  it('a provider\'s dashboard opens whatever the key', async () => {
    place['.env.local']({ CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' })
    await runCommand(main, { rawArgs: ['open', 'billing', '--prod', '--json', '--cwd', rootDir] })
    expect(process.exitCode).toBeUndefined()
  })
})

describe('an MCP tool that writes', () => {
  const tools = [...projectTools(), ...docsTools(), ...writeTools()].filter(tool => !tool.readOnly)

  it('is each of these', () => {
    expect(tools.map(tool => tool.name).sort()).toEqual(['env_push', 'fix'])
  })

  describe.each(tools.map(tool => [tool.name, tool] as const))('%s', (_name, tool) => {
    it.each(NOT_DEV)('is refused on %s, before it writes', async (_label, env, said) => {
      place['.env.local'](env)
      await expect(tool.run({ dry_run: false, confirm: true }, { rootDir, prod: false })).rejects.toThrow(said)
      expect(reached()).toEqual([])
      expect(readdirSync(rootDir)).toEqual(['.env.local'])
    })
  })
})
