import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lockOf, packagedFunctions, renderLock } from '../../src/api-lock'
import { backendLayoutFindings, meterMirrorFindings, overrideFindings, sweepHandleFindings } from '../../src/api-doctor'
import { type BackendFile, readBackendFile, setsOption } from '../../src/backend-file'
import { readMeterUsage } from '../../src/cli/billing/doctor'
import { polarProvider } from '../../src/cli/billing/provider'
import { repairProjectFiles } from '../../src/cli/repair'
import { runConvex } from '#hub/convex-cli'
import { applyProductionPosture, type PreflightFinding } from '../../src/diagnostics/findings'
import { managedFilesFinding, managedHash, managedState, stamped, syncManagedFiles } from '../../src/managed-files'
import { definesStream } from '../../src/backend-sources'
import { keepManagedFiles, watchManagedFiles } from '../../src/scaffold'
import { BACKEND_FILE_TEMPLATES, MANAGED_FILE_TEMPLATES, managedTemplates } from '../../src/templates'
import { createPolarFake } from '../fixtures/polar-fake/server'

// The guards that keep the zero-scaffold CLI from losing an app's work or
// passing what it should refuse: the managed-file states, the writes that
// leave an edited file alone, the override rule, the lock, the sweep
// handles, and the reader of backend.ts they all stand on.

vi.mock('#hub/convex-cli', async original => ({ ...await original<typeof import('#hub/convex-cli')>(), runConvex: vi.fn() }))

let rootDir: string
beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'zero-scaffold-guards-'))
  mkdirSync(join(rootDir, 'backend'))
})
afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.mocked(runConvex).mockReset()
})

const write = (file: string, text: string) => writeFileSync(join(rootDir, 'backend', file), text)
const read = (file: string) => readFileSync(join(rootDir, 'backend', file), 'utf8')
const only = (findings: PreflightFinding[], id: string) => findings.filter(found => found.id === id)

/** A starter's functions directory: backend.ts as given, the managed files, the config and the lock. */
function starter(backendTs = BACKEND_FILE_TEMPLATES['backend.ts']!) {
  write('backend.ts', backendTs)
  write('config.generated.ts', BACKEND_FILE_TEMPLATES['config.generated.ts']!)
  write('api.lock.json', BACKEND_FILE_TEMPLATES['api.lock.json']!)
  for (const [file, text] of Object.entries(MANAGED_FILE_TEMPLATES)) write(file, text)
}

/** A byte-order mark, as an editor on Windows may save one. */
const BOM = String.fromCharCode(0xFEFF)

describe('managedState', () => {
  const wanted = stamped('// nuxt-backend: managed\nimport \'./backend\'\n\nexport { default } from \'nuxt-backend/http\'\n')
  const older = stamped('// nuxt-backend: managed\nexport { default } from \'nuxt-backend/http\'\n')
  const body = wanted.slice(wanted.indexOf('\n') + 1)

  it('tells missing, current, stale, edited and own apart', () => {
    expect(managedState(undefined, wanted)).toBe('missing')
    expect(managedState(wanted, wanted)).toBe('current')
    // The package's text of another version, its hash still matching it.
    expect(managedState(older, wanted)).toBe('stale')
    // The marker over text a person changed.
    expect(managedState(`${older}export const mine = 1\n`, wanted)).toBe('edited')
    expect(managedState(body, wanted)).toBe('own')
  })

  it('reads a marker written by hand, without a hash, as current only over this version\'s text', () => {
    expect(managedState(`// nuxt-backend: managed\n${body}`, wanted)).toBe('current')
    expect(managedState('// nuxt-backend: managed\nexport { default } from \'nuxt-backend/http\'\n', wanted)).toBe('edited')
    // Anything but a hash after the marker is not the marker.
    expect(managedState(`// nuxt-backend: managed by me\n${body}`, wanted)).toBe('own')
  })

  it('ignores CRLF line ends, a byte-order mark, a missing last newline and formatting', () => {
    expect(managedState(wanted.replace(/\n/g, '\r\n'), wanted)).toBe('current')
    expect(managedState(`${BOM}${wanted}`, wanted)).toBe('current')
    expect(managedState(wanted.trimEnd(), wanted)).toBe('current')
    expect(managedState(wanted.replace(/'/g, '"').replace(/http'/, 'http\';'), wanted)).toBe('current')
    expect(managedState(older.replace(/\n/g, '\r\n'), wanted)).toBe('stale')
    expect(managedState(`${BOM}${older}`, wanted)).toBe('stale')
    expect(managedHash('a\r\nb')).toBe(managedHash('a\nb'))
  })
})

describe('the writes that keep the managed files', () => {
  it('leave an edited file as it is, and doctor reports it', () => {
    starter()
    const edited = `${MANAGED_FILE_TEMPLATES['convex.config.ts']}// my component\n`
    write('convex.config.ts', edited)
    // A marker whose hash no longer matches, over the package's own text, is still the package's file.
    write('http.ts', MANAGED_FILE_TEMPLATES['http.ts'].replace(/^\/\/ nuxt-backend: managed \w+/, '// nuxt-backend: managed 000000000000'))
    expect(keepManagedFiles(rootDir, () => {})).toEqual([])
    expect(syncManagedFiles(rootDir, MANAGED_FILE_TEMPLATES)).toEqual([])
    expect(read('convex.config.ts')).toBe(edited)
    const [found] = managedFilesFinding(rootDir, MANAGED_FILE_TEMPLATES)
    expect(found).toMatchObject({ status: 'warn' })
    expect(found!.message).toBe('backend/convex.config.ts carries the managed marker over text that was edited by hand, so no command rewrites it and a later version\'s changes do not arrive.')
  })

  it('rewrite a stale or missing file, and never one the app owns, forced or not', () => {
    starter()
    const stale = stamped('// nuxt-backend: managed\nexport { default } from \'nuxt-backend/http\'\n')
    write('http.ts', stale)
    rmSync(join(rootDir, 'backend/auth.config.ts'))
    write('convex.config.ts', 'export { default } from \'./mine\'\n')
    expect(syncManagedFiles(rootDir, MANAGED_FILE_TEMPLATES).map(({ name, was }) => `${name} ${was}`)).toEqual(['backend/auth.config.ts missing', 'backend/http.ts stale'])
    expect(syncManagedFiles(rootDir, MANAGED_FILE_TEMPLATES, { force: true })).toEqual([])
    expect(read('convex.config.ts')).toBe('export { default } from \'./mine\'\n')
  })
})

describe('the streaming component', () => {
  const STREAM = 'import { backend } from \'./backend\'\nexport const { start, body } = backend.ai.stream({ name: \'echo\', args: {}, handler: async () => {} })\n'
  const mounts = () => read('convex.config.ts').includes('app.use(persistentTextStreaming)\n')

  it('is mounted by the managed convex.config.ts of an app that streams, and of no other', () => {
    starter()
    expect(mounts()).toBe(false)
    expect(keepManagedFiles(rootDir, () => {})).toEqual([])
    write('echo.ts', STREAM)
    // `doctor` says so, and what it names writes it.
    expect(managedFilesFinding(rootDir, managedTemplates(rootDir))).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('backend/convex.config.ts') })])
    expect(keepManagedFiles(rootDir, () => {})).toEqual(['backend/convex.config.ts'])
    expect(read('convex.config.ts')).toContain('import persistentTextStreaming from \'@convex-dev/persistent-text-streaming/convex.config\'\n')
    expect(mounts()).toBe(true)
    // Its marker is its own text's, so no command takes it for a person's edit.
    expect(managedFilesFinding(rootDir, managedTemplates(rootDir))).toEqual([expect.objectContaining({ status: 'pass' })])
    expect(keepManagedFiles(rootDir, () => {})).toEqual([])
    rmSync(join(rootDir, 'backend/echo.ts'))
    expect(keepManagedFiles(rootDir, () => {})).toEqual(['backend/convex.config.ts'])
    expect(mounts()).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('is looked for past a link whose file is gone', () => {
    starter()
    symlinkSync(join(rootDir, 'gone.ts'), join(rootDir, 'backend/a-link.ts'))
    expect(definesStream(rootDir)).toBe(false)
    write('echo.ts', STREAM)
    expect(definesStream(rootDir)).toBe(true)
  })

  it('does not end `nuxt-backend dev` when a check of the directory fails', async () => {
    starter()
    write('echo.ts', STREAM)
    rmSync(join(rootDir, 'backend/convex.config.ts'))
    mkdirSync(join(rootDir, 'backend/convex.config.ts'))
    const logged: string[] = []
    const stop = watchManagedFiles(rootDir, line => logged.push(line))
    try {
      await vi.waitFor(() => {
        write('echo.ts', STREAM)
        expect(logged.join('\n')).toContain('Could not check the functions directory')
      }, { timeout: 10_000, interval: 300 })
    }
    finally {
      stop()
    }
  })

  it('is mounted while `nuxt-backend dev` runs, once a file defines the first stream', async () => {
    starter()
    const logged: string[] = []
    const stop = watchManagedFiles(rootDir, line => logged.push(line))
    try {
      // The watcher of a directory may miss a write made as it starts, so the file is saved until one is seen.
      await vi.waitFor(() => {
        write('echo.ts', STREAM)
        expect(mounts()).toBe(true)
      }, { timeout: 10_000, interval: 300 })
    }
    finally {
      stop()
    }
    expect(logged).toEqual(['[nuxt-backend] Updated backend/convex.config.ts to the package\'s text for this app'])
  })
})

/** A `backend.ts` as read: the star, with these overrides. */
function file(more: Partial<BackendFile> = {}): BackendFile {
  return { name: 'backend/backend.ts', star: true, listed: [], exports: [], stars: [], defines: true, options: [], ...more }
}

describe('the override rule', () => {
  const functions = packagedFunctions()
  const internal = functions.find(fn => fn.visibility === 'internal' && fn.name === 'resyncEntitlements')!.name
  const findings = (backend: BackendFile, accepted: string[] = [], prod = false) => {
    const found = overrideFindings(backend, 'backend/api.lock.json', accepted)
    return prod ? applyProductionPosture(found) : found
  }
  const status = (found: PreflightFinding[]) => Object.fromEntries(found.map(entry => [entry.id, entry.status]))

  it('passes a file that replaces nothing', () => {
    expect(status(findings(file()))).toEqual({ 'api-overrides': 'pass', 'api-exports': 'pass' })
  })

  it('fails an internal function overridden, and one the package calls by name', () => {
    expect(status(findings(file({ exports: [internal] })))['api-overrides']).toBe('fail')
    const [called] = findings(file({ exports: ['startFreePlan'] }))
    expect(called).toMatchObject({ id: 'api-overrides', status: 'fail' })
    expect(called!.message).toContain('a function the package calls by name (`backend:startFreePlan`')
  })

  it('warns for a public one, passes it once overrides lists it, and fails it unlisted under --prod', () => {
    expect(status(findings(file({ exports: ['getPricing'] })))['api-overrides']).toBe('warn')
    expect(status(findings(file({ exports: ['getPricing'] }), [], true))['api-overrides']).toBe('fail')
    expect(status(findings(file({ exports: ['getPricing'] }), ['getPricing'], true))).toEqual({ 'api-overrides': 'pass', 'api-exports': 'pass' })
  })

  it('fails a name two whole re-exports share, unless the file exports it by name', () => {
    const shared = file({ stars: [{ source: './mine', names: ['getPricing'] }] })
    expect(status(findings(shared))['api-overrides']).toBe('fail')
    expect(status(findings({ ...shared, exports: ['getPricing'] }))['api-overrides']).toBe('warn')
    // Listed from the package, it is an explicit export too: it wins over the app's star.
    expect(status(findings({ ...shared, listed: [{ name: 'getPricing', from: 'getPricing' }] }))['api-overrides']).toBe('pass')
  })

  it('only warns for a star it cannot read, naming it, and never escalates that under --prod', () => {
    const unread = file({ stars: [{ source: 'convex-helpers/server/migrations', names: null }] })
    const found = findings(unread, [], true)
    expect(status(found)).toEqual({ 'api-overrides': 'pass', 'api-exports': 'warn' })
    expect(only(found, 'api-exports')[0]!.message).toContain('`export * from \'convex-helpers/server/migrations\'`')
  })

  it('warns, and only warns, for an overrides entry that replaces nothing', () => {
    const found = findings(file(), ['getPricing'], true)
    expect(status(found)).toEqual({ 'api-overrides': 'pass', 'api-exports': 'warn' })
    expect(only(found, 'api-exports')[0]!.fixHint).toContain('Delete "getPricing" from `overrides`')
  })
})

describe('backend-file and api-lock', () => {
  const status = async (id: string) => only(await backendLayoutFindings(rootDir), id).map(found => found.status)

  it('fails a missing backend.ts, one without defineBackend, and one that exports no packaged function', async () => {
    write('config.generated.ts', BACKEND_FILE_TEMPLATES['config.generated.ts']!)
    expect(await status('backend-file')).toEqual(['fail'])
    write('backend.ts', 'export * from \'nuxt-backend/api\'\n')
    expect(await status('backend-file')).toEqual(['fail'])
    write('backend.ts', 'import { defineBackend } from \'nuxt-backend/server\'\nexport const backend = defineBackend({})\n')
    expect(await status('backend-file')).toEqual(['fail'])
    write('backend.ts', 'export const = \n')
    expect(await status('backend-file')).toEqual(['warn'])
    starter()
    expect(await status('backend-file')).toEqual(['pass'])
    // A 0.6 file left beside it.
    write('billing.ts', 'import { setupBilling } from \'nuxt-backend/billing\'\n')
    expect(await status('backend-file')).toEqual(['warn'])
  })

  it('fails a lock that differs from what the package deploys, and doctor --fix leaves it so', async () => {
    starter()
    expect(await status('api-lock')).toEqual(['pass'])
    const changed = JSON.parse(read('api.lock.json')) as { functions: Record<string, string> }
    changed.functions.getPricing = 'query 0000000000000000 -'
    write('api.lock.json', `${JSON.stringify(changed, null, 2)}\n`)
    expect(await status('api-lock')).toEqual(['fail'])
    await repairProjectFiles(rootDir)
    expect(JSON.parse(read('api.lock.json')).functions.getPricing).toBe('query 0000000000000000 -')
    expect(await status('api-lock')).toEqual(['fail'])
    // Only upgrade's rewrite takes it back.
    await repairProjectFiles(rootDir, undefined, { lock: true })
    expect(await status('api-lock')).toEqual(['pass'])
  })

  it('counts a renamed export the same way for the lock and the file', async () => {
    starter('import { defineBackend } from \'nuxt-backend/server\'\nimport { config } from \'./config.generated\'\nexport { getPricing as pricing, getFeatures } from \'nuxt-backend/api\'\nexport const backend = defineBackend(config)\n')
    write('api.lock.json', renderLock(lockOf(packagedFunctions(), { exports: { star: false, listed: [{ name: 'pricing', from: 'getPricing' }, { name: 'getFeatures', from: 'getFeatures' }] } })))
    expect(Object.keys(JSON.parse(read('api.lock.json')).functions)).toEqual(['getFeatures', 'pricing'])
    expect(await status('api-lock')).toEqual(['pass'])
    expect(only(await backendLayoutFindings(rootDir), 'backend-file')[0]!.message).toContain('2 packaged functions by name')
  })
})

describe('readBackendFile', () => {
  const options = async (call: string, head = 'import { config } from \'./config.generated\'\n') => {
    write('backend.ts', `import { defineBackend } from 'nuxt-backend/server'\n${head}export * from 'nuxt-backend/api'\nexport const backend = defineBackend(${call})\n`)
    const read = await readBackendFile(rootDir)
    return read && !('unreadable' in read) ? read.options : 'unread'
  }

  it('reads the keys a call sets only where the file spells them out', async () => {
    expect(await options('config')).toEqual([])
    expect(await options('{ billing: { catalog: {} }, ai: {} }')).toEqual(['billing', 'billing.catalog', 'ai'])
    expect(await options('{ ...config, billing: { catalog } }')).toEqual(['billing', 'billing.catalog'])
    // Anything else is unknown: another identifier, a spread of one, a call.
    expect(await options('options', 'import { config } from \'./config.generated\'\nconst options = { ...config, billing: {} }\n')).toBeNull()
    expect(await options('{ ...shared, ai: {} }', 'const shared = {}\n')).toBeNull()
    expect(await options('withDefaults(config)', 'import { config } from \'./config.generated\'\nconst withDefaults = (c: object) => c\n')).toBeNull()
    // `config` from anywhere else is an identifier like any other.
    expect(await options('config', 'import { config } from \'./mine\'\n')).toBeNull()
    expect(await options('settings', 'import { config as settings } from \'./config.generated\'\n')).toEqual([])
  })

  it('says unknown keys are maybe on, and known ones on or off', async () => {
    const known = file({ options: ['billing'] })
    expect(setsOption(known, 'billing')).toBe(true)
    expect(setsOption(known, 'ai')).toBe(false)
    expect(setsOption(file({ options: null }), 'billing')).toBeNull()
    expect(setsOption(null, 'billing')).toBeNull()
  })

  it('reads the star, the listed names under the name each deploys as, own exports and other stars', async () => {
    write('mine.ts', 'export const ping = 1\nexport type Hidden = string\n')
    write('backend.ts', [
      'import { defineBackend } from \'nuxt-backend/server\'',
      'export * from \'nuxt-backend/api\'',
      'export * from \'./mine\'',
      'export * from \'some-package\'',
      'export type { Thing } from \'./types\'',
      'export { getPricing as pricing } from \'nuxt-backend/api\'',
      'export const backend = defineBackend({})',
      'export const { user, member, admin } = backend.functions',
      'export function ownQuery() {}',
    ].join('\n'))
    const read = await readBackendFile(rootDir)
    expect(read).toMatchObject({
      star: true,
      listed: [{ name: 'pricing', from: 'getPricing' }],
      exports: ['backend', 'user', 'member', 'admin', 'ownQuery'],
      stars: [{ source: './mine', names: ['ping'] }, { source: 'some-package', names: null }],
      defines: true,
      options: [],
    })
    write('backend.ts', 'export const = 1\n')
    expect(await readBackendFile(rootDir)).toHaveProperty('unreadable')
    rmSync(join(rootDir, 'backend/backend.ts'))
    expect(await readBackendFile(rootDir)).toBeNull()
  })
})

describe('sweepHandleFindings', () => {
  const held = (tables: string[]) => vi.mocked(runConvex).mockResolvedValue({ stdout: JSON.stringify(tables), stderr: '' } as never)
  const backend = (call: string) => write('backend.ts', `import { defineBackend } from 'nuxt-backend/server'\nimport { config } from './config.generated'\nexport * from 'nuxt-backend/api'\nexport const backend = defineBackend(${call})\n`)

  it('names a handle the component still holds for a domain backend.ts leaves out, and cleans nothing', async () => {
    backend('config')
    held(['billingGiftSweep'])
    const [found] = await sweepHandleFindings(rootDir, { prod: false })
    expect(found).toMatchObject({ id: 'billing-sweep-handle', status: 'warn' })
    expect(found!.message).toContain('gift')
    expect(found!.message).not.toContain('referral sweep')
    expect(vi.mocked(runConvex).mock.calls).toHaveLength(1)
    expect(vi.mocked(runConvex).mock.calls[0]![1]).toContain('--inline-query')
  })

  it('passes when the keys are there or no handle is held, and says nothing when the keys or the deployment cannot be read', async () => {
    backend('{ ...config, billing: {}, referrals: {} }')
    expect((await sweepHandleFindings(rootDir, { prod: false }))[0]).toMatchObject({ status: 'pass' })
    expect(runConvex).not.toHaveBeenCalled()
    backend('config')
    held([])
    expect((await sweepHandleFindings(rootDir, { prod: false }))[0]).toMatchObject({ status: 'pass' })
    vi.mocked(runConvex).mockRejectedValue(new Error('offline'))
    expect(await sweepHandleFindings(rootDir, { prod: false })).toEqual([])
    // Keys it cannot read may be set: no read of the deployment, no word.
    vi.mocked(runConvex).mockReset()
    held(['billingGiftSweep', 'referralSweep'])
    backend('options')
    expect(await sweepHandleFindings(rootDir, { prod: false })).toEqual([])
    expect(runConvex).not.toHaveBeenCalled()
  })
})

describe('meterMirrorFindings', () => {
  const drift = (value: unknown) => vi.mocked(runConvex).mockResolvedValue({ stdout: JSON.stringify(value), stderr: '' } as never)
  const now = Date.UTC(2027, 0, 1, 12)

  it('warns of the spends the provider\'s meter has not taken an hour on, asking the component for those before then', async () => {
    drift({ pending: 3, oldestAt: Date.UTC(2027, 0, 1, 9) })
    const [found] = await meterMirrorFindings(rootDir, { prod: true, now })
    expect(found).toMatchObject({ id: 'billing-meter-mirror', status: 'warn' })
    expect(found!.message).toContain('3 spends')
    expect(found!.message).toContain('2027-01-01T09:00:00.000Z')
    expect(found!.fixHint).toContain('npx convex logs --prod')
    const args = vi.mocked(runConvex).mock.calls[0]![1]
    expect(args).toEqual(expect.arrayContaining(['--component', 'backend', 'records:mirrorDrift', JSON.stringify({ before: now - 3_600_000 })]))
    drift({ pending: 1000, oldestAt: null })
    expect((await meterMirrorFindings(rootDir, { prod: false, now }))[0]!.message).toMatch(/^1,000 or more spends/)
  })

  it('passes with nothing waiting, and says nothing when the deployment cannot be read or answers no count', async () => {
    drift({ pending: 0, oldestAt: null, mirrored: true })
    expect((await meterMirrorFindings(rootDir, { prod: false, now }))[0]).toMatchObject({ id: 'billing-meter-mirror', status: 'pass', message: expect.stringMatching(/has every spend/) })
    drift({})
    expect(await meterMirrorFindings(rootDir, { prod: false, now })).toEqual([])
    vi.mocked(runConvex).mockRejectedValue(new Error('offline'))
    expect(await meterMirrorFindings(rootDir, { prod: false, now })).toEqual([])
  })

  interface Spend { meterId: string, amount: number, overage?: number, at: number }

  /** A deployment with nothing waiting that holds these sent spends, a page each: the doctor's inline query runs on them. */
  const sent = (...pages: Spend[][]) => {
    let page = 0
    vi.mocked(runConvex).mockImplementation((async (_root: string, args: string[]) => {
      if (args.includes('records:mirrorDrift')) return { stdout: JSON.stringify({ pending: 0, oldestAt: null, mirrored: true }), stderr: '' }
      const rows = pages[page] ?? []
      page += 1
      const paginate = async () => ({ page: rows, isDone: page >= pages.length, continueCursor: `c${page}` })
      const run = new Function('ctx', `return (async () => { ${args.at(-1)} })()`) as (ctx: unknown) => Promise<unknown>
      return { stdout: JSON.stringify(await run({ db: { query: () => ({ withIndex: () => ({ paginate }) }) } })), stderr: '' }
    }) as never)
  }
  const at = (day: number, hour = 0) => Date.UTC(2026, 11, day, hour)
  /** Midnight of `now`'s day: the end of the last whole one. */
  const midnight = Date.UTC(2027, 0, 1)

  it('compares the usage each provider meter ingested with what the ledger sent it, over the whole days since its first spend there, never a balance', async () => {
    sent(
      [{ meterId: 'credits', amount: 30, at: at(3, 10) }, { meterId: 'calls', amount: 4, at: at(5, 15) }, { meterId: 'calls', amount: 5, at: at(6) }],
      // The first spend's own day, and today, are no whole days.
      [{ meterId: 'credits', amount: 12.5, at: at(1, 9) }, { meterId: 'credits', amount: 7, at: midnight + 1 }],
    )
    const readIngested = vi.fn(async () => ({ credits: { total: 50, counts: false }, calls: { total: 1, counts: true } }))
    const [found] = await meterMirrorFindings(rootDir, { prod: true, now, readIngested })

    // Each meter from the midnight after its own first sent spend, across every page, up to today's.
    expect(readIngested).toHaveBeenCalledWith({ credits: at(2), calls: at(6) }, midnight)
    expect(found).toMatchObject({ id: 'billing-meter-mirror', status: 'warn', message: expect.stringContaining('meter credits ingested 50 units, the ledger sent 30') })
    expect(found!.message).not.toContain('calls')
    expect(found!.message).not.toMatch(/balance \d/)
    // The second page was asked for by the first one's cursor.
    const queries = vi.mocked(runConvex).mock.calls.map(([, args]) => args as string[]).filter(args => args.includes('--inline-query'))
    expect(queries).toHaveLength(2)
    expect(queries[1]!.at(-1)).toContain('cursor: "c1"')
    expect(queries[0]).toEqual(expect.arrayContaining(['--prod', '--component', 'backend']))
  })

  // Seen live: Polar counts the whole first day, month or year of a window, so usage from before the ledger's first spend read as a surplus.
  it('counts no usage the meter took before the ledger\'s first spend, the same day or earlier in the year', async () => {
    const fake = createPolarFake({ baseUrl: 'http://127.0.0.1:4750', fetcher: async () => new Response('Accepted', { status: 202 }) })
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => fake.handle(new Request(input, init)))
    const target = { provider: 'polar', accessToken: 'polar_oat_fake', environment: 'sandbox' } as const
    const readIngested = (since: Record<string, number>, until: number) => readMeterUsage(target, since, until)
    const { id } = await polarProvider(target).meters.create({ key: 'credits', eventName: 'credits', property: 'amount' })
    const took = (amount: number, timestamp: number) => fake.state.events.push({ id: `evt_${timestamp}`, name: 'credits', customerId: null, externalCustomerId: 'org_1', externalId: null, metadata: { amount }, timestamp })
    const spends = [{ meterId: 'credits', amount: 404, overage: 5, at: at(16, 14) }, { meterId: 'credits', amount: 3, at: at(20, 8) }, { meterId: 'credits', amount: 2, at: midnight + 3_600_000 }]
    took(200, Date.UTC(2026, 2, 4))
    took(54, at(16, 9))
    for (const { amount, overage = amount, at } of spends) took(overage, at)
    expect(Object.keys(fake.state.meters)).toEqual([id])

    sent(spends)
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'pass' })
    // Usage the ledger never sent, on a whole day since, is still found.
    took(1, at(21))
    sent(spends)
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'warn', message: expect.stringContaining('meter credits ingested 4 units, the ledger sent 3') })
    fake.close()
    vi.unstubAllGlobals()
  })

  it('compares nothing before a whole day has passed, and a year at most', async () => {
    const readIngested = vi.fn(async () => ({ credits: { total: 1, counts: false } }))
    sent([{ meterId: 'credits', amount: 5, at: at(31, 10) }, { meterId: 'credits', amount: 5, at: midnight }])
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'pass' })
    expect(readIngested).not.toHaveBeenCalled()

    sent([{ meterId: 'credits', amount: 9, at: Date.UTC(2024, 0, 1) }, { meterId: 'credits', amount: 9, at: Date.UTC(2025, 5, 1) }, { meterId: 'credits', amount: 1, at: at(2) }])
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'pass' })
    expect(readIngested).toHaveBeenCalledWith({ credits: midnight - 365 * 86_400_000 }, midnight)
  })

  it('totals the overage the ledger sent, never the whole of a spend its credits partly covered', async () => {
    // A spend of 520 credits, 20 past them; one from before the mirror sent overage alone.
    sent([{ meterId: 'credits', amount: 1, at: at(1) }, { meterId: 'credits', amount: 520, overage: 20, at: at(2) }, { meterId: 'credits', amount: 3, at: at(2, 5) }])
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested: async () => ({ credits: { total: 23, counts: false } }) }))[0]).toMatchObject({ status: 'pass' })
  })

  it('passes when the totals match, counts spends on a meter that counts events, and names a meter the provider lost', async () => {
    const calls = [1, 2, 2, 2, 2].map(day => ({ meterId: 'calls', amount: 10, at: at(day) }))
    sent([...calls, { meterId: 'credits', amount: 1, at: at(1) }, { meterId: 'credits', amount: 7.25, at: at(2) }])
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested: async () => ({ credits: { total: 7.25, counts: false }, calls: { total: 4, counts: true } }) }))[0])
      .toMatchObject({ status: 'pass', message: expect.stringMatching(/has every spend/) })
    // A count meter compared by units would be drift: 40 against 4.
    sent(calls)
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested: async () => ({ calls: { total: 40, counts: true } }) }))[0])
      .toMatchObject({ status: 'warn', message: expect.stringContaining('meter calls ingested 40 events, the ledger sent 4') })
    sent(calls)
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested: async () => ({}) }))[0])
      .toMatchObject({ status: 'warn', message: expect.stringContaining('the provider no longer has the meter calls the ledger sent spends to') })
  })

  it('leaves the totals out when the provider or the deployment cannot be read, or nothing was sent yet', async () => {
    sent([{ meterId: 'credits', amount: 3, at: at(1) }])
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested: async () => null }))[0]).toMatchObject({ status: 'pass' })
    sent([])
    const readIngested = vi.fn(async () => ({}))
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'pass' })
    expect(readIngested).not.toHaveBeenCalled()
    vi.mocked(runConvex).mockImplementation((async (_root: string, args: string[]) => {
      if (args.includes('records:mirrorDrift')) return { stdout: JSON.stringify({ pending: 0, oldestAt: null, mirrored: true }), stderr: '' }
      throw new Error('offline')
    }) as never)
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'pass' })
    // Spends still waiting are the finding: no totals are read past them.
    drift({ pending: 2, oldestAt: null, mirrored: true })
    expect((await meterMirrorFindings(rootDir, { prod: false, now, readIngested }))[0]).toMatchObject({ status: 'warn', message: expect.stringContaining('2 spends') })
    expect(readIngested).not.toHaveBeenCalled()
  })

  it('says it does not apply where no spend goes to a provider meter, rather than that the meter has them all', async () => {
    drift({ pending: 0, oldestAt: null, mirrored: false })
    const [found] = await meterMirrorFindings(rootDir, { prod: false, now })
    expect(found!.message).toMatch(/^Not applicable: /)
    expect(found!.message).not.toMatch(/has every spend/)
  })
})
