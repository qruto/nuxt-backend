import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from 'citty'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AddReport } from '../../src/cli/add'
import { add } from '../../src/cli/add'
import { STARTER_CATALOGS } from '../../src/cli/billing/starter-catalogs'
import type { Envelope } from '../../src/cli/contract'
import { CAPABILITY_NAMES, renderEnvExample } from '../../src/convex/core/capabilities'
import { scaffoldBackendFiles } from '../../src/scaffold'
import { schemaErrors } from '../helpers/json-schema'

// `nuxt-backend add <capability>` in an app as `init` leaves it: the files it
// writes, the env names it lists, and how it ends. The deployment is a stub
// that holds what `dev` provisions.

const deployed = vi.hoisted(() => ({ names: [] as string[] }))
vi.mock('#hub/convex-cli', async importOriginal => ({
  ...await importOriginal<typeof import('#hub/convex-cli')>(),
  runConvex: vi.fn(async (_rootDir: string, args: string[]) => {
    if (args[0] === 'env' && args[1] === 'get') return { stdout: 'development\n', stderr: '' }
    if (args[0] === 'env') return { stdout: `${deployed.names.join('\n')}\n`, stderr: '' }
    if (args[0] === 'function-spec') return { stdout: JSON.stringify({ url: 'https://happy-otter-123.convex.cloud', functions: [] }), stderr: '' }
    return { stdout: '{}', stderr: '' }
  }),
}))

const TOKEN = 'polar_oat_made-up-token'
let rootDir: string
let stdout: string[]
let stderr: string[]

beforeEach(() => {
  rootDir = mkdtempSync(join(tmpdir(), 'cli-add-'))
  writeFileSync(join(rootDir, '.env.local'), 'CONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  scaffoldBackendFiles(rootDir, { log: () => {} })
  writeFileSync(join(rootDir, '.env.example'), renderEnvExample())
  mkdirSync(join(rootDir, 'backend/_generated'), { recursive: true })
  deployed.names = ['AUTH_SECRET', 'SITE_URL', 'BACKEND_ENVIRONMENT']
  for (const name of ['CONVEX_DEPLOYMENT', 'CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN', 'BILLING_PROVIDER', 'BILLING_ACCESS_TOKEN', 'BILLING_WEBHOOK_SECRET', 'EMAIL_API_KEY', 'EMAIL_FROM', 'EMAIL_WEBHOOK_SECRET', 'MONITORING_DSN', 'NEXT_PUBLIC_SENTRY_DSN', 'NUXT_PUBLIC_BACKEND_URL', 'NUXT_PUBLIC_BACKEND_SITE_URL']) vi.stubEnv(name, undefined)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('unsigned', { status: 401 })))
  stdout = []
  stderr = []
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => void stdout.push(args.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void stderr.push(args.map(String).join(' ')))
  process.exitCode = undefined
})

afterEach(() => {
  rmSync(rootDir, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

const read = (file: string) => readFileSync(join(rootDir, file), 'utf8')
const schema = JSON.parse(readFileSync(new URL('../../website/public/schemas/add.json', import.meta.url), 'utf8')) as Record<string, unknown>

/** Run `add`, its envelope held to the published schema, and how it exited. */
async function run(...args: string[]): Promise<Envelope<AddReport> & { exitCode: typeof process.exitCode }> {
  stdout = []
  process.exitCode = undefined
  await runCommand(add, { rawArgs: [...args, '--json', '--cwd', rootDir] })
  const envelope = JSON.parse(stdout.join('\n')) as Envelope<AddReport>
  expect(schemaErrors(schema, envelope)).toEqual([])
  return { ...envelope, exitCode: process.exitCode }
}

describe('add billing', () => {
  it('writes the catalog, the id map, the option and the env names, then names the token it waits on', async () => {
    rmSync(join(rootDir, '.env.example'))
    const added = await run('billing')

    expect(added.data.files).toEqual(['backend/billing.catalog.ts', 'backend/billing.generated.ts', 'backend/backend.ts', '.env.example'])
    expect(read('backend/billing.catalog.ts')).toContain('export default defineCatalog({')
    expect(read('.env.example')).toContain('BILLING_ACCESS_TOKEN=')
    expect(read('backend/backend.ts')).toContain('import catalog from \'./billing.catalog\'')
    expect(read('backend/backend.ts')).toContain('import { products } from \'./billing.generated\'')
    expect(read('backend/backend.ts')).toContain('billing: { catalog, products }')
    expect(added).toMatchObject({
      ok: false,
      exitCode: 3,
      data: { capability: 'billing', state: 'missing', env: expect.arrayContaining([{ name: 'BILLING_ACCESS_TOKEN', set: false }]) },
      errors: [{ code: 'billing-access', fix: 'npx nuxt-backend open billing' }],
    })
  })

  it('writes the catalog --catalog names, by default the one for AI credits', async () => {
    expect((await run('billing', '--catalog', 'team')).data).toMatchObject({ catalog: 'written' })
    expect(read('backend/billing.catalog.ts')).toBe(STARTER_CATALOGS.team.text)
    rmSync(join(rootDir, 'backend/billing.catalog.ts'))
    await run('billing')
    expect(read('backend/billing.catalog.ts')).toBe(STARTER_CATALOGS['ai-credits'].text)
    expect((await run('billing')).data).toMatchObject({ catalog: 'current', files: [] })
    expect((await run('billing', '--catalog', 'team')).data).toMatchObject({ catalog: 'kept', files: [] })
    expect(read('backend/billing.catalog.ts')).toBe(STARTER_CATALOGS['ai-credits'].text)
    expect(stderr.join('\n')).toContain('To start over with the team catalog, delete it and run this again.')
  })

  it('changes nothing on a second run', async () => {
    await run('billing')
    const before = ['backend/billing.catalog.ts', 'backend/backend.ts', '.env.example', '.env.local'].map(read)
    expect((await run('billing')).data.files).toEqual([])
    expect(['backend/billing.catalog.ts', 'backend/backend.ts', '.env.example', '.env.local'].map(read)).toEqual(before)
  })

  it('names every file under --dry-run, and writes none', async () => {
    const before = read('backend/backend.ts')
    const planned = await run('billing', '--dry-run')
    expect(planned).toMatchObject({ dryRun: true })
    expect(planned.data.files).toContain('backend/billing.catalog.ts')
    expect(read('backend/backend.ts')).toBe(before)
    expect(() => read('backend/billing.catalog.ts')).toThrow('ENOENT')
    expect((await run('billing')).data.files).toEqual(planned.data.files)
  })

  it('leaves the app\'s own catalog alone, and says what comes next once the token is set, never printing it', async () => {
    writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default {}\n')
    writeFileSync(join(rootDir, '.env.local'), `CONVEX_DEPLOYMENT=dev:happy-otter-123\nBILLING_ACCESS_TOKEN=${TOKEN}\n`)
    const added = await run('billing')
    expect(read('backend/billing.catalog.ts')).toBe('export default {}\n')
    expect(added.data.env).toContainEqual({ name: 'BILLING_ACCESS_TOKEN', set: true })
    expect(added.next).toEqual(expect.arrayContaining(['npx nuxt-backend env push', 'npx nuxt-backend billing sync']))
    expect([...stdout, ...stderr].join('\n')).not.toContain(TOKEN)
  })

  it('writes the provider it is given to .env.local, in place of the one there', async () => {
    writeFileSync(join(rootDir, '.env.local'), 'BILLING_PROVIDER=polar\nCONVEX_DEPLOYMENT=dev:happy-otter-123\n')
    expect((await run('billing', '--provider', 'stripe')).data.files).toContain('.env.local')
    expect(read('.env.local')).toBe('BILLING_PROVIDER=stripe\nCONVEX_DEPLOYMENT=dev:happy-otter-123\n')
  })

  it('edits the right place in a file with a stray tab on a blank line', async () => {
    const file = join(rootDir, 'backend/backend.ts')
    writeFileSync(file, readFileSync(file, 'utf8').replace(/^(?=export const)/m, '\t\n'))
    await run('billing')
    expect(readFileSync(file, 'utf8')).toMatch(/defineBackend\(\{ \.\.\.config, billing: \{ catalog, products \} \}\)/)
  })

  it('leaves a backend.ts it cannot edit as it is, and names the lines to add', async () => {
    const own = 'import { defineBackend } from \'nuxt-backend/server\'\nimport { config } from \'./config.generated\'\n\nexport * from \'nuxt-backend/api\'\nconst options = { ...config }\nexport const backend = defineBackend(options)\n'
    writeFileSync(join(rootDir, 'backend/backend.ts'), own)
    const added = await run('billing')
    expect(read('backend/backend.ts')).toBe(own)
    expect(added.exitCode).toBe(3)
    expect(added.errors).toContainEqual(expect.objectContaining({ code: 'backend-by-hand', message: expect.stringContaining('import { products } from \'./billing.generated\'') }))
  })
})

describe('add, for the rest', () => {
  it('lists email\'s env names and writes the sender, and no code', async () => {
    const before = read('backend/backend.ts')
    const added = await run('email', '--from', 'Acme <hello@example.com>')
    expect(read('backend/backend.ts')).toBe(before)
    expect(read('.env.local')).toContain('EMAIL_FROM="Acme <hello@example.com>"\n')
    expect(added.data.env).toContainEqual({ name: 'EMAIL_FROM', set: true })
    expect(added).toMatchObject({ exitCode: 3, errors: expect.arrayContaining([expect.objectContaining({ code: 'email-transport', fix: 'npx nuxt-backend open email' })]) })
  })

  it('lists the names .env.example lacks once, commented out under the capability\'s title', async () => {
    writeFileSync(join(rootDir, '.env.example'), '# mine\nOWN=1\n')
    expect((await run('monitoring')).data.files).toEqual(['.env.example'])
    const listed = read('.env.example')
    expect(listed).toMatch(/^# mine\nOWN=1\n\n# ── .+ ──\n(?:# [A-Z_]+=\n)+$/)
    expect(listed).toContain('# MONITORING_DSN=\n')
    expect((await run('monitoring')).data.files).toEqual([])
  })

  it.each(['auth', 'jobs', 'flags'])('only checks %s, which init turns on', async (capability) => {
    expect((await run(capability)).data).toMatchObject({ capability, files: [], state: expect.stringMatching(/^(?:live|test)$/) })
  })

  it('takes every capability', async () => {
    for (const capability of CAPABILITY_NAMES) expect((await run(capability)).data.capability).toBe(capability)
  }, 60_000)
})

describe('what add refuses, before it writes anything', () => {
  it.each([
    [['payments'], '"payments" is not a capability. Capabilities: auth, data'],
    [['billing', '--provider', 'paddle'], '--provider takes polar, stripe, dodo, creem, not "paddle".'],
    [['email', '--provider', 'stripe'], '--provider names the billing provider'],
    [['billing', '--from', 'hello@example.com'], '--from is the address email comes from'],
    [['email', '--from', 'hello'], '--from takes an address'],
    [['billing', '--catalog', 'saas'], '--catalog takes subscription, ai-credits, lifetime, team, api, not "saas".'],
    [['email', '--catalog', 'team'], '--catalog names what the app sells: email has no catalog.'],
    [['billing', '--token', TOKEN], 'unknown flag --token'],
  ])('%j', async (args, message) => {
    const before = read('.env.example')
    const refused = await run(...args)
    expect(refused).toMatchObject({ exitCode: 2, ok: false, data: null, errors: [{ message: expect.stringContaining(message) }] })
    expect(read('.env.example')).toBe(before)
    expect([...stdout, ...stderr].join('\n')).not.toContain(TOKEN)
  })

  it('an app with no backend.ts, naming init', async () => {
    rmSync(join(rootDir, 'backend'), { recursive: true })
    expect(await run('billing')).toMatchObject({ exitCode: 2, errors: [{ code: 'not-set-up', fix: 'npx nuxt-backend init' }] })
  })
})
