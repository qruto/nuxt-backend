import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetPlan } from '../../scripts/db-reset.mjs'
import { makeSigningKey } from '../../scripts/try/kit.mjs'
import { differingKeyLine, dropForeignBillingKey, dropUnaskedKeys, forwardSandboxKeys, keySource, leftOutLines, rootSandboxKeys, syncSandboxCatalog, unaskedKeyRefusal } from '../../scripts/try/sandbox.mjs'

// `pnpm try` forwards the root `.env.local`'s sandbox keys to the local
// deployment, and never replaces one the deployment holds: a renewed token
// would otherwise reach it silently, or never. A held key whose value
// differs from the root's is named, with the command that sets the root's,
// and no value is ever returned or printed.

describe('the sandbox keys', () => {
  const keys = { BILLING_ACCESS_TOKEN: 'polar_new', EMAIL_API_KEY: 're_same', AI_GATEWAY_API_KEY: 'vck_1' }

  it('sets the keys the deployment lacks, and names a held one whose value differs, replacing none', async () => {
    const set = vi.fn(async () => {})
    const held: Record<string, string> = { BILLING_ACCESS_TOKEN: 'polar_revoked', EMAIL_API_KEY: 're_same\n' }
    const result = await forwardSandboxKeys(Object.keys(held), { keys, set, get: async (name: string) => held[name]!.trim() })
    expect(result).toEqual({ forwarded: ['AI_GATEWAY_API_KEY'], differing: ['BILLING_ACCESS_TOKEN'] })
    expect(set).toHaveBeenCalledTimes(1)
    expect(set).toHaveBeenCalledWith(expect.any(String), 'AI_GATEWAY_API_KEY', 'vck_1')
  })

  it('says nothing of a held key whose value cannot be read', async () => {
    const result = await forwardSandboxKeys(['BILLING_ACCESS_TOKEN'], { keys: { BILLING_ACCESS_TOKEN: 'polar_new' }, set: vi.fn(), get: async () => null })
    expect(result).toEqual({ forwarded: [], differing: [] })
  })

  it('tells how to use the root\'s value without printing it', () => {
    const line = differingKeyLine('BILLING_ACCESS_TOKEN')
    expect(line).toContain('The deployment keeps its own BILLING_ACCESS_TOKEN, which differs from the root .env.local\'s')
    expect(line).toContain('grep \'^BILLING_ACCESS_TOKEN=\' .env.local | cut -d= -f2- | (cd templates/panels && npx convex env set BILLING_ACCESS_TOKEN)')
    expect(line).not.toContain('polar_')
  })
})

// The mail and gateway keys belong to accounts real apps use too, and mail to
// a test address counts in the daily quota like any other. Neither goes along
// unless its flag asks.
describe('the keys that spend', () => {
  const local = { BILLING_ACCESS_TOKEN: 'polar_1', EMAIL_API_KEY: 're_1', EMAIL_FROM: 'Acme <a@acme.com>', AI_GATEWAY_API_KEY: 'vck_1' }

  it('stay out unless asked for, each by its own flag', async () => {
    expect(await rootSandboxKeys({ local, sandbox: {} })).toEqual({ BILLING_ACCESS_TOKEN: 'polar_1' })
    expect(await rootSandboxKeys({ local, sandbox: {}, spend: ['email'] })).toEqual({ BILLING_ACCESS_TOKEN: 'polar_1', EMAIL_API_KEY: 're_1', EMAIL_FROM: 'Acme <a@acme.com>' })
    expect(await rootSandboxKeys({ local, sandbox: {}, spend: ['email', 'ai'] })).toEqual(local)
  })

  it('are named when left out, with the flag and never the value', async () => {
    const lines = await leftOutLines([], local)
    expect(lines).toEqual([expect.stringMatching(/^Left EMAIL_API_KEY out: .*--email/), expect.stringMatching(/^Left AI_GATEWAY_API_KEY out: .*--ai/)])
    expect(lines.join()).not.toMatch(/re_1|vck_1/)
    expect(await leftOutLines(['email', 'ai'], local)).toEqual([])
    expect(await leftOutLines([], {})).toEqual([])
  })

  it('leave the deployment an earlier run gave them to, and one set by hand stops the kit', async () => {
    const values: Record<string, string | null> = { EMAIL_API_KEY: 're_1', AI_GATEWAY_API_KEY: 'vck_by_hand' }
    const remove = vi.fn(async () => {})
    const get = async (name: string) => values[name]!
    expect(await dropUnaskedKeys(Object.keys(values), [], { local, get, remove })).toEqual({ dropped: ['EMAIL_API_KEY'], kept: ['AI_GATEWAY_API_KEY'] })
    expect(remove).toHaveBeenCalledExactlyOnceWith('EMAIL_API_KEY')
    expect(await dropUnaskedKeys(Object.keys(values), ['email', 'ai'], { local, get, remove })).toEqual({ dropped: [], kept: [] })
    expect(await dropUnaskedKeys(['EMAIL_API_KEY'], [], { local, get: async () => null, remove })).toEqual({ dropped: [], kept: ['EMAIL_API_KEY'] })
    expect(await dropUnaskedKeys([], [], { local, get, remove })).toEqual({ dropped: [], kept: [] })
    expect(unaskedKeyRefusal('EMAIL_API_KEY')).toMatch(/--email.*npx convex env remove EMAIL_API_KEY/)
  })
})

// The kit sells through Polar alone, whatever `pnpm dev` sells through:
// another provider's key in `.env.local` must never reach Polar.
describe('the billing key', () => {
  const sandbox = { POLAR_ACCESS_TOKEN: 'polar_sandbox', STRIPE_ACCESS_TOKEN: 'sk_test_1' }

  it('is .env.local\'s when that names Polar, or no provider', async () => {
    for (const BILLING_PROVIDER of [undefined, '', 'polar', ' Polar ']) {
      const local = { BILLING_PROVIDER, BILLING_ACCESS_TOKEN: 'polar_local', EMAIL_API_KEY: 're_1' }
      expect(await rootSandboxKeys({ local, sandbox })).toEqual({ BILLING_ACCESS_TOKEN: 'polar_local' })
    }
  })

  it('is .env.sandbox\'s Polar token when .env.local holds another provider\'s key, or none', async () => {
    for (const local of [{ BILLING_PROVIDER: 'stripe', BILLING_ACCESS_TOKEN: 'sk_test_1' }, { BILLING_PROVIDER: 'creem' }, {}]) {
      expect(await rootSandboxKeys({ local, sandbox })).toEqual({ BILLING_ACCESS_TOKEN: 'polar_sandbox' })
    }
  })

  it('is none when neither file has one of Polar\'s', async () => {
    const local = { BILLING_PROVIDER: 'stripe', BILLING_ACCESS_TOKEN: 'sk_test_1' }
    expect(await rootSandboxKeys({ local, sandbox: { STRIPE_ACCESS_TOKEN: 'sk_test_1' } })).toEqual({})
  })

  it('leaves the deployment when it is the one .env.local holds for another provider, and no other key does', async () => {
    const stripe = { BILLING_PROVIDER: 'stripe', BILLING_ACCESS_TOKEN: 'sk_test_1' }
    const cases = [
      { local: stripe, held: 'sk_test_1', dropped: true },
      { local: stripe, held: 'polar_by_hand', dropped: false },
      { local: { BILLING_ACCESS_TOKEN: 'polar_local' }, held: 'polar_local', dropped: false },
    ]
    for (const { local, held, dropped } of cases) {
      const remove = vi.fn(async () => {})
      expect(await dropForeignBillingKey(['BILLING_ACCESS_TOKEN'], { local, get: async () => held, remove })).toBe(dropped)
      expect(remove).toHaveBeenCalledTimes(dropped ? 1 : 0)
    }
    expect(await dropForeignBillingKey([], { local: stripe, get: async () => 'sk_test_1', remove: vi.fn() })).toBe(false)
  })

  it('goes to the catalog sync as Polar\'s, whatever provider the shell names', async () => {
    vi.stubEnv('BILLING_PROVIDER', 'stripe')
    vi.stubEnv('BILLING_ACCESS_TOKEN', 'sk_test_1')
    const seen: unknown[] = []
    const sync = async () => {
      seen.push([process.env.BILLING_PROVIDER, process.env.BILLING_ACCESS_TOKEN])
      return { errors: [] }
    }
    expect(await syncSandboxCatalog(() => {}, { keys: { BILLING_ACCESS_TOKEN: 'polar_sandbox' }, sync })).toBe(true)
    expect(await syncSandboxCatalog(() => {}, { keys: {}, sync })).toBe(false)
    expect(seen).toEqual([['polar', 'polar_sandbox']])
    vi.unstubAllEnvs()
  })

  it('is set by the command the kit prints from the file it is in', () => {
    const line = differingKeyLine('BILLING_ACCESS_TOKEN', keySource('BILLING_ACCESS_TOKEN', { BILLING_PROVIDER: 'stripe', BILLING_ACCESS_TOKEN: 'sk_test_1' }))
    expect(line).toContain('grep \'^POLAR_ACCESS_TOKEN=\' .env.sandbox | cut -d= -f2- | (cd templates/panels && npx convex env set BILLING_ACCESS_TOKEN)')
    expect(line).not.toContain('.env.local')
  })
})

// Convex keeps the public keys it has read for a few minutes, and refuses a
// session signed with a newer key until then: a reset keeps the keys, and the kit makes the first
// one before anyone signs in.
describe('the session signing keys', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('outlive a reset, which empties the sessions and everything else', async () => {
    const backend = (await resetPlan()).find(step => step.scope === 'backend')!
    expect(backend.tables).toEqual(expect.arrayContaining(['user', 'session']))
    expect(backend.tables).not.toContain('jwks')
  })

  it('are asked for once the deployment answers, and an answer that fails says so', async () => {
    const fetch = vi.fn(async () => new Response('{"keys":[]}', { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    await makeSigningKey('http://127.0.0.1:3211')
    expect(fetch).toHaveBeenCalledWith(new URL('http://127.0.0.1:3211/api/auth/convex/jwks'), expect.anything())
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 500 })))
    await expect(makeSigningKey('http://127.0.0.1:3211')).rejects.toThrow(/500/)
  })
})
