import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_SECRET_WINDOW_MS, parseAuthSecret } from '../../src/convex/core/secrets'
import { runRotate, type RotateDeps } from '../../src/cli/rotate'
import type { SealedAuthenticator } from '../../src/cli/reseal'
import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import type { EmailSyncReport } from '../../src/convex/email/sync'
import { ended } from '../helpers/cli-outcome'

// `nuxt-backend env rotate`, with the deployment's env, its component
// functions and the providers replaced: the order of the writes, what each
// one holds, and that no value is ever printed.

const OLD = 'old-secret-from-openssl-rand-base64-32xyz'
const NEW = 'new-secret-from-openssl-rand-base64-32abc'
const NOW = 1_800_000_000_000

let rootDir: string
beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'nb-rotate-'))
  vi.stubEnv('CONVEX_DEPLOY_KEY', '')
  vi.stubEnv('BILLING_PROVIDER', undefined)
})
afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

function deployment(env: Record<string, string>) {
  const writes: Array<[string, string]> = []
  const calls: string[] = []
  /** What the deployment holds of authenticator apps, and what the command wrote back. */
  const apps: SealedAuthenticator[] = []
  const resealed: SealedAuthenticator[] = []
  const deps: RotateDeps = {
    getEnv: async (_root, name) => env[name] ?? null,
    setEnv: async (_root, name, value) => {
      writes.push([name, value])
      calls.push(`set ${name}`)
      env[name] = value
    },
    runKeys: async (_root, fn, keyVersion) => {
      calls.push(`signingKeys:${fn} ${keyVersion}`)
      return fn === 'rotate' ? { expired: 1 } : { removed: 1 }
    },
    staleInvites: async (_root, keyVersion) => {
      calls.push(`access:staleInvites ${keyVersion}`)
      return { count: 0, more: false }
    },
    authenticators: () => ({
      sealed: async () => {
        calls.push('signingKeys:sealed')
        return { rows: apps.splice(0), cursor: null }
      },
      reseal: async (keyVersion, rows) => {
        calls.push(`signingKeys:reseal ${keyVersion}`)
        resealed.push(...rows)
        return rows.length
      },
    }),
    newSecret: () => NEW,
    now: () => NOW,
  }
  const lines: string[] = []
  return { env, writes, calls, apps, resealed, deps, lines, print: (line: string) => lines.push(line) }
}

/** A rotation as the command ends it, its failures among the lines a person reads. */
async function rotate(...args: Parameters<typeof runRotate>) {
  const { data: output, errors, exitCode } = await ended(runRotate(...args))
  for (const { message } of errors) args[3](message)
  return { exitCode, output }
}

describe('env rotate AUTH_SECRET', () => {
  it('puts the new secret beside the old, then rotates the keys', async () => {
    const d = deployment({ AUTH_SECRET: OLD })
    const { exitCode, output } = await rotate(rootDir, 'AUTH_SECRET', {}, d.print, d.deps)
    expect(exitCode).toBe(0)
    expect(d.calls).toEqual(['set AUTH_SECRET', `signingKeys:rotate ${NOW / 1000}`])
    expect(parseAuthSecret(d.env.AUTH_SECRET)).toEqual({ current: NEW, previous: [OLD], entries: [{ version: NOW / 1000, value: NEW }, { version: 0, value: OLD }] })
    expect(output).toMatchObject({ name: 'AUTH_SECRET', state: 'rotating', retiresAt: new Date(NOW + AUTH_SECRET_WINDOW_MS).toISOString() })
    expect(d.lines.join('\n')).not.toContain(OLD)
    expect(d.lines.join('\n')).not.toContain(NEW)
  })

  it('numbers the new secret above the old one, though a clock ahead of this one wrote that', async () => {
    const ahead = NOW / 1000 + 600
    const { env, calls, deps, print } = deployment({ AUTH_SECRET: `${ahead}:${OLD}` })
    expect((await rotate(rootDir, 'AUTH_SECRET', {}, print, deps)).exitCode).toBe(0)
    expect(env.AUTH_SECRET).toBe(`${ahead + 1}:${NEW},${ahead}:${OLD}`)
    expect(calls).toContain(`signingKeys:rotate ${ahead + 1}`)
  })

  it('refuses to put a new secret beside one with a comma, which the deployment could not read back, and replaces it with --retire', async () => {
    const chosen = 'a passphrase, chosen by hand, long enough'
    const d = deployment({ AUTH_SECRET: chosen })
    expect((await rotate(rootDir, 'AUTH_SECRET', {}, d.print, d.deps)).exitCode).toBe(2)
    expect(d.lines.join('\n')).toContain('--retire')
    expect(d.lines.join('\n')).not.toContain(chosen)
    expect(d.calls).toEqual([])
    expect((await rotate(rootDir, 'AUTH_SECRET', { retire: true }, d.print, d.deps)).exitCode).toBe(0)
    // Never a value the deployment would misread, between the writes either.
    expect(d.writes.map(([, value]) => value)).toEqual([`${NOW / 1000}:${NEW}`, `${NOW / 1000}:${NEW}`])
  })

  it('refuses a second rotation inside the window, and retires the old secret after it', async () => {
    const rotating = `${NOW / 1000}:${NEW},0:${OLD}`
    const early = deployment({ AUTH_SECRET: rotating })
    expect((await rotate(rootDir, 'AUTH_SECRET', {}, early.print, early.deps)).exitCode).toBe(2)
    expect(early.writes).toEqual([])
    expect(early.lines.join('\n')).toContain('--retire')

    const later = deployment({ AUTH_SECRET: rotating })
    later.deps.now = () => NOW + AUTH_SECRET_WINDOW_MS
    const { output } = await rotate(rootDir, 'AUTH_SECRET', {}, later.print, later.deps)
    expect(later.calls).toEqual([`access:staleInvites ${NOW / 1000}`, 'signingKeys:sealed', `signingKeys:retire ${NOW / 1000}`, 'set AUTH_SECRET'])
    expect(later.env.AUTH_SECRET).toBe(`${NOW / 1000}:${NEW}`)
    expect(output?.state).toBe('rotated')
  })

  it('retires the old secret at once with --retire, after a leak', async () => {
    const d = deployment({ AUTH_SECRET: OLD })
    await rotate(rootDir, 'AUTH_SECRET', { retire: true }, d.print, d.deps)
    expect(d.calls).toEqual(['set AUTH_SECRET', `signingKeys:rotate ${NOW / 1000}`, `access:staleInvites ${NOW / 1000}`, 'signingKeys:sealed', `signingKeys:retire ${NOW / 1000}`, 'set AUTH_SECRET'])
    expect(d.env.AUTH_SECRET).toBe(`${NOW / 1000}:${NEW}`)
  })

  it('warns, before retiring, of the open invite codes still under the old secret', async () => {
    const d = deployment({ AUTH_SECRET: `${NOW / 1000}:${NEW},0:${OLD}` })
    d.deps.staleInvites = async () => ({ count: 3, more: false })
    d.deps.now = () => NOW + AUTH_SECRET_WINDOW_MS
    const { output } = await rotate(rootDir, 'AUTH_SECRET', {}, d.print, d.deps)
    expect(output?.steps[0]).toMatchObject({ step: expect.stringContaining('access:staleInvites'), outcome: 'done', note: '3 open' })
    expect(d.lines.join('\n')).toMatch(/Warning: open invite codes or links still hashed under the old AUTH_SECRET: 3\./)

    const failed = deployment({ AUTH_SECRET: OLD })
    failed.deps.staleInvites = async () => {
      throw new Error('no deployment')
    }
    expect((await rotate(rootDir, 'AUTH_SECRET', { retire: true }, failed.print, failed.deps)).exitCode).toBe(0)
    expect(failed.lines.join('\n')).toContain('could not be counted')
  })

  it('moves authenticator apps to the current secret before the old one retires, whichever secret they were made under', async () => {
    const version = NOW / 1000 - AUTH_SECRET_WINDOW_MS / 1000
    const d = deployment({ AUTH_SECRET: `${version}:${NEW},0:${OLD}` })
    const bare = async (data: string) => symmetricEncrypt({ key: OLD, data })
    d.apps.push({ id: 'ada', secret: await bare('ADA-KEY'), backupCodes: await bare('["a-1"]') }, { id: 'eve', secret: 'not-encrypted' })
    expect((await rotate(rootDir, 'AUTH_SECRET', {}, d.print, d.deps)).exitCode).toBe(0)
    expect(d.calls).toContain(`signingKeys:reseal ${version}`)
    expect(d.calls.indexOf(`signingKeys:reseal ${version}`)).toBeLessThan(d.calls.indexOf('set AUTH_SECRET'))
    // The new secret alone opens them now.
    const key = { keys: new Map([[version, NEW]]), currentVersion: version }
    expect(d.resealed.map(row => row.id)).toEqual(['ada'])
    expect(await symmetricDecrypt({ key, data: d.resealed[0]!.secret! })).toBe('ADA-KEY')
    expect(await symmetricDecrypt({ key, data: d.resealed[0]!.backupCodes! })).toBe('["a-1"]')
    expect(d.lines.join('\n')).toContain('1 moved, 1 no live secret opens')
    expect(d.lines.join('\n')).not.toContain('ADA-KEY')
  })

  it('keeps the old secret when the apps could not move, except after a leak', async () => {
    const down = () => ({ sealed: () => Promise.reject(new Error('offline')), reseal: async () => 0 })
    const due = `${NOW / 1000 - AUTH_SECRET_WINDOW_MS / 1000}:${NEW},0:${OLD}`
    const kept = deployment({ AUTH_SECRET: due })
    expect((await rotate(rootDir, 'AUTH_SECRET', {}, kept.print, { ...kept.deps, authenticators: down })).exitCode).not.toBe(0)
    expect(kept.env.AUTH_SECRET).toBe(due)
    expect(kept.lines.join('\n')).toContain('was not retired')
    const leaked = deployment({ AUTH_SECRET: OLD })
    expect((await rotate(rootDir, 'AUTH_SECRET', { retire: true }, leaked.print, { ...leaked.deps, authenticators: down })).exitCode).toBe(0)
    expect(parseAuthSecret(leaked.env.AUTH_SECRET)!.previous).toEqual([])
    expect(leaked.lines.join('\n')).toContain('can\'t sign in with it any more')
  })

  it('changes nothing on a dry run', async () => {
    const d = deployment({ AUTH_SECRET: OLD })
    const { output } = await rotate(rootDir, 'AUTH_SECRET', { dryRun: true }, d.print, d.deps)
    expect(d.calls).toEqual([])
    expect(output?.steps.every(step => step.outcome === 'planned')).toBe(true)
  })
})

describe('env rotate BILLING_WEBHOOK_SECRET', () => {
  it('resets it at the provider, writes `new,old`, then the new one alone', async () => {
    vi.stubEnv('BILLING_PROVIDER', 'polar')
    const d = deployment({ BILLING_WEBHOOK_SECRET: 'whsec_old' })
    d.deps.resetBillingSecret = async () => ({ secret: 'whsec_new' })
    const { exitCode } = await rotate(rootDir, 'BILLING_WEBHOOK_SECRET', {}, d.print, d.deps)
    expect(exitCode).toBe(0)
    expect(d.writes).toEqual([['BILLING_WEBHOOK_SECRET', 'whsec_new,whsec_old'], ['BILLING_WEBHOOK_SECRET', 'whsec_new']])
    expect(d.lines.join('\n')).not.toContain('whsec_')
  })

  it('refuses when the provider cannot be reached with a token here', async () => {
    const d = deployment({ BILLING_WEBHOOK_SECRET: 'whsec_old' })
    d.deps.resetBillingSecret = async () => ({ refusal: 'BILLING_ACCESS_TOKEN is not visible here.' })
    expect((await rotate(rootDir, 'BILLING_WEBHOOK_SECRET', {}, d.print, d.deps)).exitCode).toBe(2)
    expect(d.writes).toEqual([])
  })

  it.each(['stripe', 'dodo', 'creem'] as const)('on %s, whose API makes no new secret, says how in its dashboard and exits 3, writing nothing', async (provider) => {
    const d = deployment({ BILLING_WEBHOOK_SECRET: 'whsec_old' })
    let resets = 0
    d.deps.resetBillingSecret = async () => (resets++, { secret: 'whsec_new' })
    d.deps.billingProvider = async () => provider
    const { exitCode, output } = await rotate(rootDir, 'BILLING_WEBHOOK_SECRET', {}, d.print, d.deps)
    expect(exitCode).toBe(3)
    expect(resets).toBe(0)
    expect(d.writes).toEqual([])
    expect(output).toMatchObject({ name: 'BILLING_WEBHOOK_SECRET', state: 'unchanged', steps: [{ outcome: 'manual', step: expect.stringContaining('dashboard') }] })
    expect(d.lines.at(-1)).toMatch(/ dashboard only/)
    expect(d.lines.at(-1)).toContain('`npx convex env set BILLING_WEBHOOK_SECRET` asks for it')
    expect(d.lines.join('\n')).not.toContain('whsec_')
  })

  it('reads the provider from BILLING_PROVIDER, and a dry run there needs a person too', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'BILLING_PROVIDER=stripe\n')
    const d = deployment({ BILLING_WEBHOOK_SECRET: 'whsec_old' })
    const { exitCode, output } = await rotate(rootDir, 'BILLING_WEBHOOK_SECRET', { dryRun: true }, d.print, d.deps)
    expect(exitCode).toBe(3)
    expect(output?.steps).toEqual([expect.objectContaining({ outcome: 'manual', step: 'make a new signing secret for the endpoint in the Stripe dashboard' })])
  })
})

describe('env rotate EMAIL_WEBHOOK_SECRET', () => {
  it('rotates at the provider through the deployment and stores the new secret', async () => {
    const d = deployment({})
    const asked: unknown[] = []
    d.deps.emailSync = async (_root, options) => {
      asked.push(options)
      return { key: 'full', webhook: { url: 'https://happy-otter-123.convex.site/email/events', action: 'exists', missingEvents: [], changed: 'secret-rotated', secret: 'whsec_resend_new' } } as unknown as EmailSyncReport
    }
    const { exitCode } = await rotate(rootDir, 'EMAIL_WEBHOOK_SECRET', {}, d.print, d.deps)
    expect(exitCode).toBe(0)
    expect(asked).toEqual([{ prod: false, dryRun: false, rotateWebhookSecret: true }])
    expect(d.writes).toEqual([['EMAIL_WEBHOOK_SECRET', 'whsec_resend_new']])
  })
})

describe('env rotate refusals', () => {
  it('points a secret with steps of its own at them, and refuses an unknown name', async () => {
    const d = deployment({})
    expect((await rotate(rootDir, 'PROTECTION_PROOF_SECRET', {}, d.print, d.deps)).exitCode).toBe(2)
    expect(d.lines.at(-1)).toContain('new,old')
    expect((await rotate(rootDir, 'SITE_URL', {}, d.print, d.deps)).exitCode).toBe(2)
  })
})
