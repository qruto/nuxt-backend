import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCommand, type ArgsDef, type CommandDef } from 'citty'
import { STARTER_CATALOG_NAMES, STARTER_CATALOGS } from '../../src/cli/billing/starter-catalogs'
import { main } from '../../src/cli/main'
import { type CommandContract, COMMAND_CONTRACTS, describeSideEffects, loadCommandTree } from '../../src/cli/contract'

// Every command keeps a contract with whoever runs it — a coding agent above
// all: what it may change, what `--json` prints, what each exit code means.
// Declared beside the command, it ends the command's `--help` description and
// is stated on the CLI page, which these tests hold to it.

/** Every command of the CLI by its path (`env push`), however deep. */
function commands(command: CommandDef, path: string[] = []): Array<[string, CommandDef]> {
  const subCommands = (command.subCommands ?? {}) as Record<string, CommandDef>
  if (Object.keys(subCommands).length === 0) return [[path.join(' '), command]]
  return Object.entries(subCommands).flatMap(([name, sub]) => commands(sub, [...path, name]))
}

/** The CLI with every subcommand loaded: each registers its contract as it loads. */
const cli = await loadCommandTree(main)

const page = readFileSync(new URL('../../website/content/docs/10.reference/09.cli/index.md', import.meta.url), 'utf8')

/** The table of the flags every command takes where it needs them. */
const globalFlags = page.slice(page.indexOf('## Global flags'), page.indexOf('## The JSON envelope'))

/** The page's section for a command, up to the next one. */
function section(path: string): string {
  const start = page.indexOf(`## \`${path}\``)
  expect(start, `no section for ${path}`).toBeGreaterThan(-1)
  const next = page.indexOf('\n## ', start + 1)
  return page.slice(start, next === -1 ? undefined : next)
}

describe('the command tree', () => {
  it('loads each subcommand only when it runs', () => {
    const subCommands = main.subCommands as Record<string, unknown>
    for (const [name, sub] of Object.entries(subCommands)) expect(typeof sub, name).toBe('function')
    expect(readFileSync(new URL('../../src/cli/main.ts', import.meta.url), 'utf8')).not.toMatch(/^import .* from '\.\//m)
  })

  it('has doctor absorb status, and email take inbox', () => {
    expect(Object.keys(cli.subCommands as object)).not.toContain('status')
    expect(Object.keys(cli.subCommands as object)).not.toContain('inbox')
    expect(Object.keys((cli.subCommands as Record<string, CommandDef>).email!.subCommands as object)).toEqual(['sync', 'inbox'])
  })
})

describe('the command contracts', () => {
  it('cover every command', () => {
    expect(commands(cli).map(([path]) => path).sort()).toEqual([...COMMAND_CONTRACTS.keys()].sort())
  })

  it.each(commands(cli))('%s ends its --help description with what it may change', (path, command) => {
    const contract = COMMAND_CONTRACTS.get(path)!
    expect((command.meta as { description: string }).description.endsWith(`[${describeSideEffects(contract)}]`)).toBe(true)
  })

  it.each(commands(cli))('%s is stated on the CLI page: side effects, --json, every exit code and every flag', (path, command) => {
    const text = section(path)
    const contract = COMMAND_CONTRACTS.get(path)!
    expect(text).toContain('**Side effects:**')
    expect(text.includes('**`--json`:**'), '--json').toBe(contract.data !== null)
    for (const code of Object.keys(contract.exitCodes ?? {})) expect(text).toContain(`\`${code}\``)
    const args = (command.args ?? {}) as ArgsDef
    for (const [flag, def] of Object.entries(args)) {
      // The global flags have one table, at the top of the page.
      if (def.type === 'positional' || globalFlags.includes(`\`--${flag}`)) continue
      // A boolean that defaults on is documented by the flag that turns it off.
      expect(text).toContain(def.type === 'boolean' && def.default === true ? `| \`--no-${flag}` : `| \`--${flag}`)
    }
  })

  it('names what a flag changes instead', () => {
    expect(describeSideEffects(COMMAND_CONTRACTS.get('doctor')!)).toBe('reads only; --fix --dry-run: reads only; --fix: writes project files, writes the dev deployment, writes provider accounts; --fix --prod --yes: writes project files, writes production, writes provider accounts')
    expect(describeSideEffects(COMMAND_CONTRACTS.get('env push')!)).toContain('--defaults: writes project env defaults')
    expect(describeSideEffects(COMMAND_CONTRACTS.get('email inbox')!)).toBe('reads only')
  })
})

describe('the global flags', () => {
  it('are on each command that has a use for them, and nowhere else', () => {
    const takes = (flag: string) => commands(cli).filter(([, command]) => Object.hasOwn(command.args ?? {}, flag)).map(([path]) => path)
    const contracts = [...COMMAND_CONTRACTS]
    const named = (keep: (contract: CommandContract) => boolean) => contracts.filter(([, contract]) => keep(contract)).map(([path]) => path)
    const writes = (contract: CommandContract) => [contract.sideEffects, ...Object.values(contract.byFlag ?? {})].flat().some(effect => effect !== 'reads only')
    expect(takes('cwd').sort()).toEqual([...COMMAND_CONTRACTS.keys()].sort())
    expect(takes('json').sort()).toEqual(named(contract => contract.data !== null).sort())
    // Every command that writes can say first what it would.
    expect(takes('dry-run').sort()).toEqual(named(contract => contract.data !== null && writes(contract)).sort())
    // `quiet` was cut: `--json` does its job.
    expect(takes('quiet')).toEqual([])
  })

  it('confirm every write to production but deploy\'s, whose only target it is', () => {
    const writers = [...COMMAND_CONTRACTS].filter(([, contract]) => [contract.sideEffects, ...Object.values(contract.byFlag ?? {})].flat().includes('writes production'))
    expect(writers.map(([path]) => path).sort()).toEqual(['access admit', 'backup restore', 'billing resync', 'billing sync', 'deploy', 'doctor', 'email sync', 'env push', 'env rotate'])
    for (const [path, contract] of writers) {
      const unconfirmed = [['', contract.sideEffects] as const, ...Object.entries(contract.byFlag ?? {})].filter(([flags, effects]) => effects.includes('writes production') && !flags.endsWith('--yes'))
      expect(unconfirmed.map(([flags]) => flags), path).toEqual(path === 'deploy' ? ['', '--build'] : [])
    }
  })
})

describe('init --json', () => {
  let rootDir: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'cli-contract-init-'))
    // pnpm 11 reads no `permissions`, so a pnpm project gets no pnpm-workspace.yaml entry, whatever pnpm runs the suite.
    vi.stubEnv('npm_config_user_agent', 'pnpm/11.26.0 npm/? node/v24.11.0 darwin arm64')
    writeFileSync(join(rootDir, 'package.json'), `${JSON.stringify({ name: 'app', scripts: { dev: 'nuxt dev' } }, null, 2)}\n`)
    writeFileSync(join(rootDir, 'nuxt.config.ts'), 'export default defineNuxtConfig({})\n')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    process.exitCode = undefined
  })

  async function init(args: string[] = []) {
    vi.mocked(console.log).mockClear()
    await runCommand(main, { rawArgs: ['init', '--json', ...args, '--cwd', rootDir] })
    return JSON.parse(vi.mocked(console.log).mock.calls.flat().join('\n'))
  }

  it('prints what it did as one JSON document, with progress on stderr', async () => {
    const { data: report, next } = await init()

    expect(Object.keys(report)).toEqual(['created', 'agentsMd', 'mcpJson', 'skills', 'pnpmWorkspace', 'appComponent', 'devScript', 'convexDependency', 'mcpSdkDependency', 'nuxtConfig', 'catalog'])
    expect(report.created).toEqual(expect.arrayContaining(['backend/backend.ts', 'backend/convex.config.ts', 'backend/auth.config.ts', 'backend/http.ts', 'convex.json', '.env.example']))
    for (const file of report.created) expect(existsSync(join(rootDir, file)), file).toBe(true)
    expect(report).toMatchObject({ agentsMd: 'created', mcpJson: 'created', skills: { installed: expect.arrayContaining(['nuxt-backend']), refreshed: [], removed: [], stale: [] }, devScript: 'nuxt-backend dev', nuxtConfig: 'listed', appComponent: null })
    expect(report.convexDependency).toMatch(/^\^?\d|>=/)
    // An optional peer, so setup declares it beside the server it writes into .mcp.json.
    expect(report.mcpSdkDependency).toMatch(/^\^\d/)
    expect(JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf-8')).devDependencies['@modelcontextprotocol/sdk']).toBe(report.mcpSdkDependency)
    expect(next).toEqual(['npm install', 'npm run dev'])
    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('Created backend/backend.ts')
  })

  it('names every file it would write under --dry-run, and writes none', async () => {
    const before = readdirSync(rootDir)
    const planned = await init(['--dry-run'])

    expect(planned).toMatchObject({ ok: true, dryRun: true, data: { agentsMd: 'created', mcpJson: 'created', devScript: 'nuxt-backend dev', nuxtConfig: 'listed' } })
    expect(readdirSync(rootDir)).toEqual(before)
    expect(readFileSync(join(rootDir, 'nuxt.config.ts'), 'utf-8')).toBe('export default defineNuxtConfig({})\n')
    expect((await init()).data.created).toEqual(planned.data.created)
  })

  it('reports only the agent files with --agents', async () => {
    expect((await init(['--agents'])).data).toMatchObject({ agentsMd: 'created', mcpJson: 'created', skills: { installed: expect.arrayContaining(['nuxt-backend']) }, mcpSdkDependency: expect.stringMatching(/^\^\d/) })
    expect((await init(['--agents'])).data).toEqual({ agentsMd: 'unchanged', mcpJson: 'unchanged', skills: { installed: [], refreshed: [], removed: [], stale: [] }, mcpSdkDependency: null, pnpmWorkspace: null })
    expect(existsSync(join(rootDir, 'backend'))).toBe(false)
  })

  it('reports nothing created on a second run, and no agent files with --no-agents', async () => {
    await init()
    const again = await init(['--no-agents'])

    expect(again.data).toMatchObject({ created: [], agentsMd: null, mcpJson: null, skills: null, devScript: null, convexDependency: null })
    expect(again.next).toEqual(['npm run dev'])
  })

  describe('--catalog', () => {
    const catalogFile = () => readFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'utf-8')

    it.each(STARTER_CATALOG_NAMES)('turns billing on with the %s catalog, and names what a payment waits on last', async (name) => {
      const { data: report, next } = await init(['--catalog', name])

      expect(report).toMatchObject({ catalog: 'written', created: expect.arrayContaining(['backend/billing.catalog.ts', 'backend/billing.generated.ts']) })
      expect(catalogFile()).toBe(STARTER_CATALOGS[name].text)
      expect(readFileSync(join(rootDir, 'backend/backend.ts'), 'utf-8')).toContain('billing: { catalog, products }')
      expect(next).toEqual(['npm install', 'npm run dev', 'npx nuxt-backend add billing'])
      const again = await init(['--catalog', name])
      expect(again).toMatchObject({ ok: true, data: { catalog: 'current', created: [] } })
    })

    it('says the same under --dry-run, writes nothing, and names the run that writes it', async () => {
      const before = readdirSync(rootDir)
      const planned = await init(['--dry-run', '--catalog', 'team'])
      expect(readdirSync(rootDir)).toEqual(before)
      expect(planned.next).toEqual(['npx nuxt-backend init --catalog team'])
      const { data: report } = await init(['--catalog', 'team'])
      expect(report).toEqual(planned.data)
    })

    it('keeps the catalog the app has, with --force too, and says how to start over', async () => {
      await init(['--catalog', 'subscription'])
      writeFileSync(join(rootDir, 'backend/billing.catalog.ts'), 'export default {}\n')
      const kept = await init(['--force', '--catalog', 'team'])
      expect(kept).toMatchObject({ ok: true, data: { catalog: 'kept' } })
      expect(catalogFile()).toBe('export default {}\n')
      // --force writes backend.ts anew, and billing is still on in it.
      expect(readFileSync(join(rootDir, 'backend/backend.ts'), 'utf-8')).toContain('billing: { catalog, products }')
      expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('Kept backend/billing.catalog.ts: it is yours. To start over with the team catalog, delete it')
    })

    it('leaves a backend.ts it cannot edit to a person, and does the rest', async () => {
      await init()
      const own = 'import { defineBackend } from \'nuxt-backend/server\'\nimport { config } from \'./config.generated\'\n\nexport * from \'nuxt-backend/api\'\nconst options = { ...config }\nexport const backend = defineBackend(options)\n'
      writeFileSync(join(rootDir, 'backend/backend.ts'), own)
      const ended = await init(['--catalog', 'team'])
      expect(ended).toMatchObject({ ok: false, data: { catalog: 'written' }, errors: [{ code: 'backend-by-hand' }] })
      expect(process.exitCode).toBe(3)
    })

    it.each([
      [['--catalog', 'saas'], '--catalog takes subscription, ai-credits, lifetime, team, api, not "saas".'],
      [['--catalog', 'team', '--agents'], '--agents writes the agent files and nothing else'],
    ])('refuses %j before it writes anything', async (args, message) => {
      const before = readdirSync(rootDir)
      expect(await init(args)).toMatchObject({ ok: false, data: null, errors: [{ code: 'usage', message: expect.stringContaining(message) }] })
      expect(process.exitCode).toBe(2)
      expect(readdirSync(rootDir)).toEqual(before)
    })

    it('is refused in a Convex Auth app, whose backend is its own', async () => {
      cpSync(join(__dirname, '../fixtures/convex-auth/backend'), join(rootDir, 'backend'), { recursive: true })
      expect(await init(['--catalog', 'team'])).toMatchObject({ ok: false, errors: [{ code: 'convex-auth' }] })
      expect(existsSync(join(rootDir, 'backend/billing.catalog.ts'))).toBe(false)
    })
  })

  it('names the project\'s own package manager in the next commands', async () => {
    writeFileSync(join(rootDir, 'pnpm-lock.yaml'), 'lockfileVersion: \'9.0\'\n')
    expect((await init()).next).toEqual(['pnpm install', 'pnpm run dev'])

    // A dev script of the user's own stays, so the CLI starts through the package manager, which a `packageManager` pin names over the lockfile.
    writeFileSync(join(rootDir, 'package.json'), `${JSON.stringify({ name: 'app', packageManager: 'yarn@4.9.1', scripts: { dev: 'my-dev' } }, null, 2)}\n`)
    // The rewritten manifest no longer lists convex, so it is declared again and the install comes first.
    expect((await init(['--no-agents'])).next).toEqual(['yarn install', 'yarn nuxt-backend dev'])
  })
})
