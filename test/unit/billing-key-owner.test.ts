import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBillingSync } from '../../src/cli/billing'
import { billingCheck } from '../../src/cli/billing/check'
import { polarProvider } from '../../src/cli/billing/provider'
import { runBillingReset } from '../../src/cli/billing/reset'
import { keyOwner, type PolarTarget } from '../../src/cli/billing/target'
import { fixProviderSettings } from '../../src/cli/provider-fix'
import { runRotate } from '../../src/cli/rotate'
import { runDoctorChecks } from '../../src/diagnostics/engine'
import { runConvex } from '#hub/convex-cli'

// A provider's secret key goes to that provider alone. Every command that
// reaches the billing provider runs here for Stripe, Dodo and Creem over a
// `fetch` that records each request, with the name where each setup keeps
// it: beside the key, or on the deployment only. The Convex CLI is mocked.

const deployed = vi.hoisted(() => ({ env: {} as Record<string, string>, unreadable: false, unlisted: false }))

vi.mock('#hub/convex-cli', () => ({
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    const answer = (stdout: string) => ({ stdout, stderr: '' })
    if (args[0] === 'env' && args[1] === 'get') {
      if (deployed.unreadable) throw new Error('convex env get exited with code 1')
      return answer(`${deployed.env[args.at(-1)!] ?? ''}\n`)
    }
    if (args[0] === 'env' && deployed.unlisted) throw new Error('convex env list exited with code 1')
    if (args[0] === 'env') return answer(`${Object.keys(deployed.env).map(name => `${name}=made-up`).join('\n')}\n`)
    if (args[0] === 'function-spec') return answer(JSON.stringify({ url: 'https://demo-slug-1.convex.cloud', functions: [] }))
    if (args.includes('--inline-query')) return answer('["cus_1"]')
    return answer('{}')
  }),
}))

let rootDir: string
/** Each request sent to a billing provider: its host, and the key it carried. */
let sent: Array<{ host: string, key: string | null }>

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'billing-key-owner-'))
  mkdirSync(join(rootDir, 'backend'))
  writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default { meters: { credits: {} }, plans: { pro: { name: \'Pro\', prices: { month: 900 }, trial: { days: 7 }, credits: { meter: \'credits\', units: 10 } } } }\n')
  for (const name of ['BILLING_ACCESS_TOKEN', 'BILLING_PROVIDER', 'BACKEND_ENVIRONMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT', 'NUXT_PUBLIC_BACKEND_SITE_URL', 'NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_CONVEX_URL']) vi.stubEnv(name, undefined)
  deployed.env = { AUTH_SECRET: 'made-up', SITE_URL: 'https://app.test', BILLING_ACCESS_TOKEN: 'made-up', BILLING_WEBHOOK_SECRET: 'made-up' }
  deployed.unreadable = false
  deployed.unlisted = false
  sent = []
  vi.stubGlobal('fetch', vi.fn(async (input: Request | string | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const key = request.headers.get('authorization') ?? request.headers.get('x-api-key')
    if (key) sent.push({ host: new URL(request.url).hostname, key: key.replace(/^Bearer /, '') })
    return Response.json({ detail: 'refused' }, { status: 401 })
  }))
  for (const method of ['log', 'error', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(rootDir, { recursive: true, force: true })
})

const quiet = () => {}
const KEY = 'made-up-key'

/** Every command that reaches the billing provider, on dev or production; a provider's refusal ends some, as the fake's 401 does. */
const COMMANDS: Record<string, (prod: boolean) => Promise<unknown>> = {
  'doctor': prod => runDoctorChecks(rootDir, { prod, only: ['billing'] }),
  'doctor --fix': prod => fixProviderSettings(rootDir, { prod, confirm: async () => true, print: quiet, email: false }, { probe: async () => ({ state: 'mounted' }) }),
  'billing check': prod => billingCheck(rootDir, { prod }),
  'billing sync': prod => runBillingSync(rootDir, prod ? { environment: 'production' } : {}, { print: quiet }),
  'billing sync --dry-run': prod => runBillingSync(rootDir, { dryRun: true, ...prod ? { environment: 'production' } : {} }, { print: quiet }),
  'deploy\'s billing step': prod => prod ? runBillingSync(rootDir, { environment: 'production', production: true, accessToken: KEY }, { print: quiet }) : Promise.resolve(),
  'billing reset': prod => prod ? Promise.resolve() : runBillingReset(rootDir, { sync: runBillingSync, print: quiet }),
  'env rotate BILLING_WEBHOOK_SECRET': prod => runRotate(rootDir, 'BILLING_WEBHOOK_SECRET', { prod }, quiet),
}

/** Run them all, one after another. */
async function runEvery(prod: boolean): Promise<void> {
  for (const run of Object.values(COMMANDS)) await run(prod).catch(() => undefined)
}

const hosts = () => [...new Set(sent.map(request => request.host))]
const env = (lines: Record<string, string>) => writeFileSync(join(rootDir, '.env.local'), Object.entries(lines).map(([name, value]) => `${name}=${value}\n`).join(''))

describe.each([
  ['stripe', 'api.stripe.com', 'api.stripe.com'],
  ['dodo', 'test.dodopayments.com', 'live.dodopayments.com'],
  ['creem', 'test-api.creem.io', 'api.creem.io'],
] as const)('%s\'s key', (provider, sandbox, live) => {
  it('reaches its own provider alone, named beside it in .env.local', { timeout: 30_000 }, async () => {
    env({ BILLING_ACCESS_TOKEN: KEY, BILLING_PROVIDER: provider })
    await runEvery(false)
    expect(hosts()).toEqual([sandbox])
  })

  it('reaches its own provider alone, named on the dev deployment only', { timeout: 30_000 }, async () => {
    env({ BILLING_ACCESS_TOKEN: KEY })
    deployed.env.BILLING_PROVIDER = provider
    await runEvery(false)
    expect(hosts()).toEqual([sandbox])
  })

  it('reaches its own provider alone under --prod, named beside it in the shell, whatever dev sells through', { timeout: 30_000 }, async () => {
    env({ BILLING_ACCESS_TOKEN: 'dev-key', BILLING_PROVIDER: 'polar' })
    vi.stubEnv('BILLING_ACCESS_TOKEN', KEY)
    vi.stubEnv('BILLING_PROVIDER', provider)
    await runEvery(true)
    expect(hosts()).toEqual([live])
    expect(sent.every(request => request.key === KEY)).toBe(true)
  })

  it('reaches its own provider alone under --prod, named by the production deployment only', { timeout: 30_000 }, async () => {
    // .env.local is dev's: it sells through Polar, and says nothing of production's key.
    env({ BILLING_ACCESS_TOKEN: 'dev-key', BILLING_PROVIDER: 'polar' })
    vi.stubEnv('BILLING_ACCESS_TOKEN', KEY)
    deployed.env.BILLING_PROVIDER = provider
    await runEvery(true)
    expect(hosts()).toEqual([live])
  })

  it('reaches nobody under --prod while only .env.local names the provider, or production names one that cannot be read', { timeout: 30_000 }, async () => {
    env({ BILLING_PROVIDER: provider })
    vi.stubEnv('BILLING_ACCESS_TOKEN', KEY)
    await runEvery(true)
    expect(sent).toEqual([])
    env({})
    deployed.env.BILLING_PROVIDER = provider
    deployed.unreadable = true
    await runEvery(true)
    expect(sent).toEqual([])
  })

  it.each([['dev', false], ['production', true]])('reaches nobody while the %s deployment cannot be read', { timeout: 30_000 }, async (_name, prod) => {
    env({ BILLING_ACCESS_TOKEN: KEY })
    if (prod) vi.stubEnv('BILLING_ACCESS_TOKEN', KEY)
    deployed.env.BILLING_PROVIDER = provider
    deployed.unlisted = true
    await runEvery(prod)
    expect(sent).toEqual([])
    const organization = (await runDoctorChecks(rootDir, { prod, only: ['billing'] })).filter(entry => entry.id === 'billing-organization')
    expect(organization).toEqual([expect.objectContaining({ status: 'warn', fixHint: expect.stringContaining('could not be read') })])
  })
})

describe('dev\'s key under --prod', () => {
  it('is not sent by doctor, whoever production sells through', async () => {
    env({ BILLING_ACCESS_TOKEN: 'dev-key' })
    const findings = await runDoctorChecks(rootDir, { prod: true, only: ['billing'] })
    await COMMANDS['doctor --fix']!(true)
    await expect(COMMANDS['env rotate BILLING_WEBHOOK_SECRET']!(true)).rejects.toThrow('only the process env speaks for production')
    expect(sent).toEqual([])
    const skipped = findings.find(entry => entry.id === 'billing-organization')
    expect(skipped).toMatchObject({ status: 'warn', message: expect.stringContaining('The production deployment holds BILLING_ACCESS_TOKEN') })
    expect(skipped!.fixHint).not.toContain('.env.local')
  })
})

describe('Polar\'s key', () => {
  it.each([['named beside it', 'polar'], ['with no provider named', undefined]])('reaches Polar, %s', { timeout: 30_000 }, async (_case, name) => {
    env({ BILLING_ACCESS_TOKEN: KEY, ...name ? { BILLING_PROVIDER: name } : {} })
    for (const [command, run] of Object.entries(COMMANDS)) {
      sent = []
      await run(false).catch(() => undefined)
      // Every command but deploy's, which is production's, so the ones above would have been caught.
      expect(hosts(), command).toEqual(command === 'deploy\'s billing step' ? [] : ['sandbox-api.polar.sh'])
    }
    vi.stubEnv('BILLING_ACCESS_TOKEN', KEY)
    sent = []
    await runEvery(true)
    expect(hosts()).toContain('api.polar.sh')
  })

  it('is sent nowhere when BILLING_PROVIDER names no provider the package knows, and each command says why', async () => {
    env({ BILLING_ACCESS_TOKEN: KEY, BILLING_PROVIDER: 'paddle' })
    await runEvery(false)
    expect(sent).toEqual([])
    const why = 'BILLING_PROVIDER is "paddle": set it to one of polar, stripe, dodo, creem.'
    await expect(runBillingSync(rootDir, {}, { print: quiet })).rejects.toThrow(why)
    const organization = (await runDoctorChecks(rootDir, { prod: false, only: ['billing'] })).filter(entry => entry.id === 'billing-organization')
    expect(organization).toEqual([expect.objectContaining({ status: 'warn', fixHint: why })])
    const lines: string[] = []
    await fixProviderSettings(rootDir, { prod: false, confirm: async () => true, print: line => lines.push(line), email: false })
    await expect(runRotate(rootDir, 'BILLING_WEBHOOK_SECRET', {}, line => lines.push(line))).rejects.toThrow(why)
    expect(lines).toEqual([expect.stringContaining(why), expect.stringContaining('env rotate BILLING_WEBHOOK_SECRET')])
  })

  it('builds no Polar client for another provider\'s key, even past the types', () => {
    expect(() => polarProvider({ provider: 'stripe', accessToken: KEY, environment: 'sandbox' } as unknown as PolarTarget)).toThrow('it is never sent to Polar')
  })
})

describe('keyOwner', () => {
  it('reads the deployment only when no name stands beside the key', async () => {
    const ask = vi.fn(async () => 'stripe')
    expect(await keyOwner({ env: { BILLING_PROVIDER: ' Dodo ' }, production: false, deployed: ask })).toEqual({ provider: 'dodo' })
    expect(ask).not.toHaveBeenCalled()
    expect(await keyOwner({ env: {}, production: false, deployed: ask })).toEqual({ provider: 'stripe' })
    vi.stubEnv('BILLING_PROVIDER', 'creem')
    expect(await keyOwner({ env: { BILLING_PROVIDER: 'creem' }, production: true, deployed: ask })).toEqual({ provider: 'creem' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(vi.mocked(runConvex)).not.toHaveBeenCalled()
  })
})
