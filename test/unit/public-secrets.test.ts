import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KEY_PREFIXES, SECRET_ENV_NAMES, leaksIn, leaksUnder, plantSecrets } from '../helpers/public-secrets'
import { fakeCredential, signingSecret } from '../helpers/secrets'

// The reader the starter's public-output check (S13, test/e2e/starter.test.ts)
// runs: it has to find what it looks for, or that check passes on anything.

/** Minified client code that names only public things. */
const CLEAN = 'const e={backendUrl:"https://example.convex.cloud",NUXT_PUBLIC_BACKEND_URL:1,PUSH_PUBLIC_KEY:2},pre_x=1,sk_=2;'

describe('the secret env names', () => {
  it('are the ones that hold a key, a token or a signing secret, and none of the public ones', () => {
    expect(SECRET_ENV_NAMES).toEqual(expect.arrayContaining(['AUTH_SECRET', 'EMAIL_API_KEY', 'BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET', 'PUSH_PRIVATE_KEY', 'PROTECTION_PROOF_SECRET']))
    expect(SECRET_ENV_NAMES).not.toContain('PUSH_PUBLIC_KEY')
    expect(SECRET_ENV_NAMES).not.toContain('NUXT_PUBLIC_BACKEND_CHALLENGE_SITE_KEY')
    expect(SECRET_ENV_NAMES).not.toContain('SITE_URL')
  })
})

describe('leaksIn', () => {
  it('finds nothing in code that names only public things', () => {
    expect(leaksIn(CLEAN)).toEqual([])
  })

  it.each(SECRET_ENV_NAMES.map(name => [name]))('finds the env name %s', (name) => {
    expect(leaksIn(`throw new Error("set ${name} first")`)).toEqual([`the env name ${name}`])
  })

  it.each([
    ['whsec_', signingSecret()],
    ['polar_', fakeCredential('polar_oat_')],
    ['sk_', fakeCredential('sk_live_')],
    ['rk_', fakeCredential('rk_test_')],
    ['creem_', fakeCredential('creem_test_')],
    ['vck_', fakeCredential('vck_')],
    ['re_', fakeCredential('re_')],
  ])('finds a %s key', (_, key) => {
    expect(leaksIn(`fetch(u,{headers:{authorization:"Bearer ${key}"}})`)).toHaveLength(1)
  })

  it('knows a prefix for every kind it lists', () => {
    expect(KEY_PREFIXES.length).toBeGreaterThanOrEqual(6)
  })

  it('passes Better Auth\'s env reader, which reads process.env and so nothing in a browser, and only that', () => {
    const reader = 'Object.freeze({get BETTER_AUTH_SECRET(){return Sr(`BETTER_AUTH_SECRET`)},get AUTH_SECRET(){return Sr(`AUTH_SECRET`)}})'
    expect(leaksIn(reader)).toEqual([])
    expect(leaksIn(`${reader};console.log("AUTH_SECRET")`)).toEqual(['the env name AUTH_SECRET'])
  })

  it('finds a planted value with no prefix of its own', () => {
    const value = fakeCredential('canary_')
    expect(leaksIn(`window.__NUXT__={config:{public:{x:"${value}"}}}`, [value])).toEqual([`the planted value ${value.slice(0, 8)}…`])
  })
})

describe('leaksUnder', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('reads every text file a browser can download, nested ones too, and skips binaries', () => {
    dir = mkdtempSync(join(tmpdir(), 'public-secrets-'))
    mkdirSync(join(dir, '_nuxt', 'builds'), { recursive: true })
    writeFileSync(join(dir, '_nuxt', 'entry.js'), CLEAN)
    writeFileSync(join(dir, '_nuxt', 'builds', 'meta.json'), '{"note":"AUTH_SECRET"}')
    writeFileSync(join(dir, 'index.html'), `<script>${fakeCredential('sk_test_')}</script>`)
    writeFileSync(join(dir, 'logo.png'), 'AUTH_SECRET')
    expect(leaksUnder(dir).sort()).toEqual([
      join('_nuxt', 'builds', 'meta.json: the env name AUTH_SECRET'),
      'index.html: a Stripe key prefix (sk_… or rk_…)',
    ])
  })
})

describe('plantSecrets', () => {
  it('sets every deployment secret the env does not hold, keeps the ones it does, and puts it back', () => {
    const env: NodeJS.ProcessEnv = { AUTH_SECRET: 'mine' }
    const { values, restore } = plantSecrets(env)
    expect(env.AUTH_SECRET).toBe('mine')
    expect(env.PROTECTION_PROOF_SECRET, 'the app\'s server reads it: planting it changes what the server does').toBeUndefined()
    expect(env.BILLING_ACCESS_TOKEN).toMatch(/^polar_oat_/)
    expect(values).toContain(env.EMAIL_API_KEY)
    expect(values).not.toContain('mine')
    restore()
    expect(env).toEqual({ AUTH_SECRET: 'mine' })
  })
})
