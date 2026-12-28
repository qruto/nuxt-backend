import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBillingSync } from '../../src/cli/billing'
import { createBillingProvider } from '../../src/convex/billing/providers/index'
import { isTestModeKey, keyMismatch } from '../../src/convex/billing/providers/keys'
import { productionCatalogCheck } from '../../src/diagnostics/checks/billing'
import { runEnvPush } from '../../src/env-push'

// Stripe answers test and live keys on one host, so the package compares the
// key's mode with the environment billed: before a sync reads or writes an
// account, before `env push --prod` sets a key, in `doctor --prod`, and on
// the deployment itself. The Convex CLI is mocked.

const deployed = vi.hoisted(() => ({ env: {} as Record<string, string>, set: {} as Record<string, string> }))

vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[], options?: { input?: string }) => {
    const answer = (stdout: string) => ({ stdout, stderr: '' })
    if (args[0] === 'env' && args[1] === 'get') return answer(`${deployed.env[args.at(-1)!] ?? ''}\n`)
    if (args[0] === 'env' && args[1] === 'set') deployed.set[args.at(-1)!] = options?.input ?? ''
    if (args[0] === 'env') return answer(`${Object.keys(deployed.env).join('\n')}\n`)
    if (args[0] === 'function-spec') return answer(JSON.stringify({ url: 'https://demo-slug-1.convex.cloud', functions: [] }))
    return answer('{}')
  }),
}))

const TEST_KEY = 'sk_test_made_up'
const LIVE_KEY = 'sk_live_made_up'
let rootDir: string

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'billing-key-mode-'))
  mkdirSync(join(rootDir, 'backend'))
  writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default { plans: { pro: { name: \'Pro\', prices: { month: 900 } } } }\n')
  for (const name of ['BILLING_ACCESS_TOKEN', 'BACKEND_ENVIRONMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT']) vi.stubEnv(name, undefined)
  vi.stubEnv('BILLING_PROVIDER', 'stripe')
  deployed.env = { AUTH_SECRET: 'made-up', SITE_URL: 'https://app.test' }
  deployed.set = {}
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ object: 'list', data: [], has_more: false })))
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  rmSync(rootDir, { recursive: true, force: true })
})

describe('keyMismatch', () => {
  it('reads Stripe\'s and Creem\'s modes, and nothing of a key that names none', () => {
    expect(keyMismatch('stripe', TEST_KEY, 'sandbox')).toBeNull()
    expect(keyMismatch('stripe', 'rk_live_1', 'production')).toBeNull()
    expect(keyMismatch('stripe', LIVE_KEY, 'sandbox')).toBe('is a live key, but billing runs in the sandbox here')
    expect(keyMismatch('stripe', 'rk_test_1', 'production')).toBe('is a test key, but billing runs in production here')
    expect(keyMismatch('creem', 'creem_test_1', 'production')).toContain('test key')
    expect(keyMismatch('creem', 'creem_1', 'sandbox')).toContain('live key')
    for (const [name, key] of [['dodo', 'anything'], ['polar', 'polar_oat_1'], ['stripe', 'made-up']] as const) {
      for (const environment of ['sandbox', 'production'] as const) expect(keyMismatch(name, key, environment)).toBeNull()
    }
    expect([TEST_KEY, 'creem_test_1', LIVE_KEY, 'creem_1', 'polar_oat_1', ''].map(isTestModeKey)).toEqual([true, true, false, false, false, false])
  })
})

describe('the deployment', () => {
  it('takes no key of the other mode, so no test card buys in production', () => {
    expect(() => createBillingProvider('stripe', { apiKey: TEST_KEY, environment: 'production', fetch })).toThrow('BILLING_ACCESS_TOKEN is a test key')
    expect(() => createBillingProvider('stripe', { apiKey: LIVE_KEY, environment: 'sandbox', fetch })).toThrow('BILLING_ACCESS_TOKEN is a live key')
    expect(createBillingProvider('stripe', { apiKey: LIVE_KEY, environment: 'production', fetch }).name).toBe('stripe')
  })
})

describe('billing sync', () => {
  it.each([
    ['a live key in a sandbox sync', LIVE_KEY, {}],
    ['a live key in a dry run', LIVE_KEY, { dryRun: true }],
    ['a test key in a production sync', TEST_KEY, { environment: 'production', production: true }],
  ])('reads and writes nothing with %s', async (_case, key, options) => {
    vi.stubEnv('BILLING_ACCESS_TOKEN', key)
    await expect(runBillingSync(rootDir, options, { print: () => {} })).rejects.toThrow('so nothing was read or written')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('env push --prod', () => {
  const push = (options = {}) => runEnvPush(rootDir, { prod: true, wants: name => name === 'BILLING_ACCESS_TOKEN', ...options })
  beforeEach(() => writeFileSync(join(rootDir, '.env.local'), `BILLING_ACCESS_TOKEN=${TEST_KEY}\n`))

  it('keeps a test key off production, forced or not', async () => {
    const result = await push()
    expect(result!.results[0]!.action).toMatchObject({ action: 'unset', detail: expect.stringContaining('npx convex env set --prod BILLING_ACCESS_TOKEN') })
    deployed.env.BILLING_ACCESS_TOKEN = 'made-up'
    deployed.env.BACKEND_ENVIRONMENT = 'production'
    expect((await push({ force: new Set(['BILLING_ACCESS_TOKEN']) }))!.results[0]!.action.action).toBe('skip')
    expect(deployed.set).toEqual({})
  })

  it('gives it to a demo, whose production bills in the sandbox', async () => {
    deployed.env.BACKEND_ENVIRONMENT = 'sandbox'
    await push()
    expect(deployed.set).toEqual({ BILLING_ACCESS_TOKEN: TEST_KEY })
  })

  it('forwards a live key', async () => {
    writeFileSync(join(rootDir, '.env.local'), `BILLING_ACCESS_TOKEN=${LIVE_KEY}\n`)
    await push()
    expect(deployed.set).toEqual({ BILLING_ACCESS_TOKEN: LIVE_KEY })
  })
})

describe('doctor --prod', () => {
  const token = async (environment: 'sandbox' | 'production' | 'unread') => (await productionCatalogCheck(rootDir, 'stripe', environment, true)).filter(entry => entry.id === 'billing-adapter-token')

  it('fails on a shell key of the other mode than the one production bills in', async () => {
    expect(await token('production')).toEqual([])
    vi.stubEnv('BILLING_ACCESS_TOKEN', TEST_KEY)
    expect(await token('production')).toEqual([expect.objectContaining({ status: 'fail', message: 'BILLING_ACCESS_TOKEN is a test key, but billing runs in production here.' })])
    expect(await token('sandbox')).toEqual([])
    expect(await token('unread')).toEqual([])
    vi.stubEnv('BILLING_ACCESS_TOKEN', LIVE_KEY)
    expect(await token('production')).toEqual([])
    expect(await token('sandbox')).toHaveLength(1)
  })
})
