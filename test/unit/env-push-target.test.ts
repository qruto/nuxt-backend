import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runConvex } from '#hub/convex-cli'
import { deployKeyType } from '../../src/deployment'
import { nonProductionDeployKey, runEnvPush, selectedDeployment, targetRefusal } from '../../src/env-push'

// Which deployment a push acts on is decided by the flags handed to the Convex
// CLI. `.env.local` names a dev deployment, so a production push that does
// not say `--prod` lands on dev.
vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => ({
    stdout: args[1] === 'list' ? 'AUTH_SECRET\nSITE_URL\n' : '',
    stderr: '',
  })),
}))

let rootDir: string

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'env-push-target-'))
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nEMAIL_FROM=Acme <hello@example.com>\n')
  vi.mocked(runConvex).mockClear()
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('nonProductionDeployKey', () => {
  it.each([
    ['no key', {}, null],
    ['a prod key', { CONVEX_DEPLOY_KEY: 'prod:happy-otter-123|secret' }, null],
    ['a project key', { CONVEX_DEPLOY_KEY: 'project:team:app|secret' }, null],
    ['a legacy key with no type', { CONVEX_DEPLOY_KEY: 'secret' }, null],
    ['a dev key', { CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' }, 'dev'],
    ['a preview key', { CONVEX_DEPLOY_KEY: 'preview:team:app|secret' }, 'preview'],
    ['a dev deployment token', { CONVEX_DEPLOYMENT_TOKEN: 'dev:happy-otter-123|secret' }, 'dev'],
  ])('%s', (_label, env, expected) => {
    expect(nonProductionDeployKey(env)).toBe(expected)
  })
})

describe('deployKeyType', () => {
  // The deployment kind a key names, read the way the Convex CLI reads it.
  it.each([
    ['no key', {}, null],
    ['a prod key', { CONVEX_DEPLOY_KEY: 'prod:happy-otter-123|secret' }, 'prod'],
    ['a legacy key with no type, which is a production one', { CONVEX_DEPLOY_KEY: 'secret' }, 'prod'],
    ['a project key', { CONVEX_DEPLOY_KEY: 'project:team:app|secret' }, 'project'],
    ['a dev key', { CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' }, 'dev'],
    ['a preview key', { CONVEX_DEPLOY_KEY: 'preview:team:app|secret' }, 'preview'],
    ['a deployment token, when no deploy key is set', { CONVEX_DEPLOYMENT_TOKEN: 'dev:happy-otter-123|secret' }, 'dev'],
    ['the Convex CLI\'s placeholder for none', { CONVEX_DEPLOY_KEY: '<ignore_deploy_key>' }, null],
    ['the Convex CLI\'s placeholder for a missing one', { CONVEX_DEPLOY_KEY: '<missing_deploy_key:Set a preview deploy key: see https://docs.convex.dev>' }, null],
  ])('%s', (_label, env, expected) => {
    expect(deployKeyType(env)).toBe(expected)
  })
})

describe('targetRefusal', () => {
  // The Convex CLI follows a deploy key, then a self-hosted backend, then
  // CONVEX_DEPLOYMENT, whose name alone it goes by. cli-write-target.test.ts
  // holds every command to what is refused here.
  const SELF_HOSTED = { CONVEX_SELF_HOSTED_URL: 'https://convex.example.com', CONVEX_SELF_HOSTED_ADMIN_KEY: 'admin|secret' }
  const DEV = { CONVEX_DEPLOYMENT: 'dev:happy-otter-123' }
  const PROD = { CONVEX_DEPLOYMENT: 'prod:calm-heron-42' }
  type Env = Record<string, string>

  /** What each env selects, whether a run without a flag may write it, and whether one with --prod may. */
  const TARGETS: Array<[string, Env, Awaited<ReturnType<typeof selectedDeployment>>['kind'], boolean, boolean, string?]> = [
    ['nothing', {}, 'none', true, true],
    ['a dev deployment', DEV, 'dev', true, true],
    ['a local deployment', { CONVEX_DEPLOYMENT: 'local:local-my-app' }, 'dev', true, true],
    ['an anonymous deployment', { CONVEX_DEPLOYMENT: 'anonymous:anonymous-agent' }, 'dev', true, true],
    ['a cloud deployment labelled anonymous', { CONVEX_DEPLOYMENT: 'anonymous:calm-heron-42' }, 'unknown', false, true],
    ['a production deployment', PROD, 'production', false, true],
    ['a preview deployment', { CONVEX_DEPLOYMENT: 'preview:calm-heron-42' }, 'preview', false, true],
    ['a deployment with no kind', { CONVEX_DEPLOYMENT: 'calm-heron-42' }, 'unknown', false, true],
    ['a dev key over a production deployment', { ...PROD, CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret' }, 'dev', true, false],
    ['a prod key over a dev deployment', { ...DEV, CONVEX_DEPLOY_KEY: 'prod:calm-heron-42|secret' }, 'production', false, true],
    ['a legacy key with no type', { CONVEX_DEPLOY_KEY: 'secret' }, 'production', false, true],
    ['a project key', { CONVEX_DEPLOY_KEY: 'project:team:app|secret' }, 'project', false, true],
    ['a preview key', { CONVEX_DEPLOY_KEY: 'preview:team:app|secret' }, 'preview', false, false],
    ['a key of a type of its own', { CONVEX_DEPLOY_KEY: 'custom:calm-heron-42|secret' }, 'unknown', false, false],
    ['the Convex CLI\'s placeholder for no key', { ...DEV, CONVEX_DEPLOY_KEY: '<ignore_deploy_key>' }, 'dev', true, true],
    ['a self-hosted backend with no environment', SELF_HOSTED, 'unknown', false, true],
    ['a self-hosted dev backend', SELF_HOSTED, 'dev', true, true, 'development'],
    ['a self-hosted production backend', SELF_HOSTED, 'production', false, true, 'production'],
    ['a self-hosted demo', SELF_HOSTED, 'unknown', false, true, 'sandbox'],
    ['a key the host mints, over a dev key', { CONVEX_DEPLOY_KEY: 'dev:happy-otter-123|secret', CONVEX_DEPLOY_CONFIG: '{}', VERCEL_OIDC_TOKEN: 'token' }, 'unknown', false, false],
  ]

  const place: Record<string, (env: Env) => void> = {
    'the shell, over .env.local': (env) => {
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
      if (!env.CONVEX_DEPLOYMENT) vi.stubEnv('CONVEX_DEPLOYMENT', '')
    },
    '.env.local': env => writeFileSync(join(rootDir, '.env.local'), lines(env)),
    '.env': (env) => {
      rmSync(join(rootDir, '.env.local'))
      writeFileSync(join(rootDir, '.env'), lines(env))
    },
  }
  const lines = (env: Env) => Object.entries(env).map(([name, value]) => `${name}=${value}\n`).join('')

  describe.each(Object.keys(place))('read from %s', (where) => {
    it.each(TARGETS)('%s', async (_label, env, kind, dev, prod, environment) => {
      for (const name of ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'CONVEX_DEPLOYMENT', 'CONVEX_SELF_HOSTED_URL', 'CONVEX_DEPLOY_CONFIG', 'VERCEL_OIDC_TOKEN']) vi.stubEnv(name, undefined)
      place[where]!(env)
      if (environment) for (const _read of [1, 2]) vi.mocked(runConvex).mockResolvedValueOnce({ stdout: `${environment}\n`, stderr: '' })
      expect((await selectedDeployment(rootDir)).kind).toBe(kind)
      expect(await targetRefusal(rootDir) === null, 'without --prod').toBe(dev)
      expect(await targetRefusal(rootDir, true) === null, 'with --prod').toBe(prod)
      // Only a self-hosted backend has to be asked.
      if (!env.CONVEX_SELF_HOSTED_URL) expect(runConvex).not.toHaveBeenCalled()
    })
  })
})

describe('env push target', () => {
  // .env.local names dev, the shell holds production's key: the Convex CLI
  // would write production, and the dev gap-filling with it.
  it.each([
    ['in the shell', () => vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:determined-horse-300|secret')],
    ['in .env.local', () => writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\nCONVEX_DEPLOY_KEY=prod:determined-horse-300|secret\n')],
  ])('refuses a dev push with a production deploy key %s, before the Convex CLI is asked anything', async (_where, place) => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', undefined)
    vi.stubEnv('CONVEX_DEPLOYMENT_TOKEN', undefined)
    place()
    await expect(runEnvPush(rootDir)).rejects.toThrow(/env push refused: CONVEX_DEPLOY_KEY is a production deploy key/)
    expect(vi.mocked(runConvex)).not.toHaveBeenCalled()
  })

  it('pushes to the dev deployment with a dev deploy key, and to production with --prod and its key', async () => {
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:happy-otter-123|secret')
    expect(await runEnvPush(rootDir)).toMatchObject({ deployment: 'dev:happy-otter-123', dev: true })
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'prod:determined-horse-300|secret')
    expect((await runEnvPush(rootDir, { prod: true }))?.deployment).toBe('production')
  })

  it('names a dev deployment only a deploy key selects, and gives it the environment of its kind', async () => {
    vi.stubEnv('CONVEX_DEPLOYMENT', undefined)
    vi.stubEnv('CONVEX_DEPLOY_KEY', 'dev:steady-owl-456|secret')
    writeFileSync(join(rootDir, '.env.local'), '')
    expect((await runEnvPush(rootDir))?.deployment).toBe('dev:steady-owl-456')
    expect(vi.mocked(runConvex).mock.calls).toContainEqual([rootDir, ['env', 'set', 'BACKEND_ENVIRONMENT'], { input: 'development' }])
  })

  it('--prod reads and writes the production deployment', async () => {
    const run = await runEnvPush(rootDir, { prod: true })

    const calls = vi.mocked(runConvex).mock.calls.map(([, args]) => args)
    expect(calls[0]).toStrictEqual(['env', 'list', '--names-only', '--prod'])
    // The value goes on stdin, never into argv.
    expect(vi.mocked(runConvex).mock.calls).toContainEqual([rootDir, ['env', 'set', '--prod', 'EMAIL_FROM'], { input: 'Acme <hello@example.com>' }])
    expect(calls.every(args => args.includes('--prod'))).toBe(true)
    // Reported as production, not as the dev deployment .env.local names.
    expect(run?.deployment).toBe('production')
  })

  it('marks no deployment for a stand-in model, a local one included', async () => {
    vi.stubEnv('CONVEX_DEPLOYMENT', undefined)
    vi.stubEnv('CONVEX_DEPLOY_KEY', undefined)
    vi.stubEnv('CONVEX_DEPLOYMENT_TOKEN', undefined)
    writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=local:local-happy-otter\n')
    await runEnvPush(rootDir)
    expect(vi.mocked(runConvex).mock.calls.some(([, args]) => args.join(' ') === 'env set NUXT_BACKEND_SIMULATE_MODELS')).toBe(false)
  })

  it('without --prod acts on the configured deployment', async () => {
    const run = await runEnvPush(rootDir)

    const calls = vi.mocked(runConvex).mock.calls.map(([, args]) => args)
    expect(calls[0]).toStrictEqual(['env', 'list', '--names-only'])
    expect(calls.some(args => args.includes('--prod'))).toBe(false)
    expect(run?.deployment).toBe('dev:happy-otter-123')
  })
})
