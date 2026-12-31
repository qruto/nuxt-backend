import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { installedVersion, type AgentsMdAction, type McpJsonAction, type SkillsReport } from '../agents'
import { resolveFunctionsDir } from '../functions-dir'
import { type PnpmWorkspaceAction, pnpmWorkspaceFile } from '../pnpm-workspace'
import { formatNextSteps, installCommand, nextCommands, setUpAgentFiles, setUpProject, type ProjectSetup } from '../setup'
import { packageManagerOf } from './deploy/package-manager'
import { runsConvexAuth } from '../convex-auth'
import { STARTER_CATALOG_NAMES, type StarterCatalogName } from './billing/starter-catalogs'
import { type CatalogAction, givenCatalog, hasBilling, startBilling } from './capability-files'
import { type Outcome, withContract } from './contract'
import { type Failure, refusal } from './failure'
import { onScratchCopy } from './scratch'

/** List 'nuxt-backend' in nuxt.config's modules via magicast: `listed` when it is there already, the file untouched; `manual` when not possible. */
async function addModuleToNuxtConfig(rootDir: string): Promise<'added' | 'listed' | 'manual'> {
  const configPath = ['nuxt.config.ts', 'nuxt.config.js', 'nuxt.config.mjs']
    .map(name => join(rootDir, name))
    .find(existsSync)
  if (!configPath) return 'manual'
  try {
    const { loadFile, writeFile } = await import('magicast')
    const { addNuxtModule, getDefaultExportOptions } = await import('magicast/helpers')
    const config = await loadFile(configPath)
    const modules: unknown[] = [...getDefaultExportOptions(config).modules ?? []]
    // A module with its own options is listed as `[name, options]`.
    if (modules.some(entry => entry === 'nuxt-backend' || (typeof entry === 'object' && (entry as unknown[] | null)?.[0] === 'nuxt-backend'))) return 'listed'
    addNuxtModule(config, 'nuxt-backend')
    await writeFile(config, configPath)
    return 'added'
  }
  catch {
    return 'manual'
  }
}

/** What `init --agents` did: what happened to each agent file. */
interface AgentFilesReport {
  agentsMd: AgentsMdAction
  mcpJson: McpJsonAction
  /** What happened to the agent skills, by name: installed, refreshed, removed, and stale ones left. */
  skills: SkillsReport
  /** The `@modelcontextprotocol/sdk` range added to `devDependencies`, or null when the app lists it already. */
  mcpSdkDependency: string | null
  /** What happened to pnpm's own link of the skills in `pnpm-workspace.yaml`; null outside a project on pnpm 12.11 or later. */
  pnpmWorkspace: PnpmWorkspaceAction | null
}

/**
 * `init --agents`: rewrite the agent files for the app's installed version,
 * and nothing else. The section of AGENTS.md is replaced (text around it
 * stays), `.mcp.json` gains the developer MCP server (or, with it there, takes the installed version's), the
 * skills in `.agents/skills` become the installed version's, and the MCP
 * SDK the server runs on joins devDependencies when it is missing. An
 * AGENTS.md whose markers don't pair up is left untouched.
 */
function refreshAgentFiles(rootDir: string, print: (line: string) => void): AgentFilesReport {
  const { agentsMd, mcpJson, skills, messages, mcpSdkDependency, pnpmWorkspace } = setUpAgentFiles(rootDir, true, print)
  if (messages.length === 0 && !mcpSdkDependency && (pnpmWorkspace === null || pnpmWorkspace === 'unchanged')) print(`[nuxt-backend] AGENTS.md, .mcp.json and the agent skills are current for nuxt-backend ${installedVersion(rootDir)}`)
  if (mcpSdkDependency) print(`[nuxt-backend] Run \`${installCommand(packageManagerOf(rootDir))}\` to link it, then restart your agent.`)
  return { agentsMd, mcpJson, skills, mcpSdkDependency, pnpmWorkspace }
}

/** What `init` did: the setup (agent fields null with `--no-agents`), plus the module's place in `nuxt.config`. */
interface InitReport extends Omit<ProjectSetup, 'start' | 'packageManager'> {
  /** `listed`: `nuxt.config`'s modules hold `'nuxt-backend'`; `manual`: add it by hand. */
  nuxtConfig: 'listed' | 'manual'
  /** With `--catalog`, what became of `billing.catalog.ts`: `written`, `current` when it was there already, or the app's own `kept`; null without the flag. */
  catalog: CatalogAction | null
}

/** What a run of `init` was asked for. */
interface InitOptions {
  force: boolean
  /** Agent files: only them, all but them, or both when left out. */
  agents: boolean | undefined
  /** The first catalog to turn billing on with. */
  catalog: StarterCatalogName | undefined
}

/** The options as the flags give them, checked before anything is written. */
function givenOptions(rootDir: string, args: { force: boolean, agents?: boolean, catalog?: string }): InitOptions {
  const catalog = givenCatalog(args.catalog)
  if (catalog && args.agents) throw refusal('--agents writes the agent files and nothing else: leave it out to write a catalog too.', { code: 'usage' })
  if (catalog && runsConvexAuth(rootDir)) throw refusal('this app runs Convex Auth, and billing needs the package\'s own backend, which init does not write here.', { code: 'convex-auth' })
  return { force: args.force, agents: args.agents, catalog }
}

/** Set the project in `rootDir` up, or with `agents: true` only its agent files. */
async function runInit(rootDir: string, { force, agents, catalog }: InitOptions, print: (line: string) => void): Promise<Outcome<InitReport | AgentFilesReport>> {
  const malformed = (agentsMd: AgentsMdAction | null): Failure[] => agentsMd === 'malformed' ? [{ code: 'agents-md-malformed', message: 'AGENTS.md was left alone: its nuxt-backend markers don\'t pair up.' }] : []
  if (agents === true) {
    const data = refreshAgentFiles(rootDir, print)
    return { data, errors: malformed(data.agentsMd) }
  }
  const { start, packageManager, ...setup } = setUpProject(rootDir, { force, agents: agents !== false, print })
  const module = await addModuleToNuxtConfig(rootDir)
  if (module === 'added') print('[nuxt-backend] Added \'nuxt-backend\' to nuxt.config modules')
  if (module === 'manual') print('[nuxt-backend] Add the module yourself: modules: [\'nuxt-backend\'] in nuxt.config.ts')
  const started = catalog ? await startBilling(rootDir, catalog, print) : undefined
  const billing = started ? 'started' as const : runsConvexAuth(rootDir) || await hasBilling(rootDir) ? undefined : 'none' as const
  const steps = { ...setup, packageManager, start }
  return {
    data: { ...setup, created: [...setup.created, ...started?.files ?? []], nuxtConfig: module === 'manual' ? 'manual' : 'listed', catalog: started?.catalog ?? null },
    errors: [...malformed(setup.agentsMd), ...started?.byHand ?? []],
    next: nextCommands(steps, { billing }),
    lines: ['', formatNextSteps(steps, { billing }), ''],
  }
}

/** What no run of `init` reads: dependencies, history, builds. */
const UNREAD = new Set(['node_modules', '.git', '.nuxt', '.output', '.data', '.vercel', 'dist', 'coverage'])

/** What `init` reads in a project: everything at its root but {@link UNREAD}, with the functions directory and the pnpm workspace file where they lie above it. */
function readByInit(rootDir: string): string[] {
  const entries = existsSync(rootDir) ? readdirSync(rootDir).filter(name => !UNREAD.has(name)) : []
  return [...new Set([...entries, resolveFunctionsDir(rootDir), relative(rootDir, pnpmWorkspaceFile(rootDir).path)])]
}

export const init = withContract('init', {
  sideEffects: ['writes project files'],
  data: '`{ created, nuxtConfig, agentsMd, mcpJson, skills, pnpmWorkspace, appComponent, devScript, convexDependency, mcpSdkDependency, catalog }`. With `--agents`, it is `{ agentsMd, mcpJson, skills, mcpSdkDependency, pnpmWorkspace }`. `skills` is `{ installed, refreshed, removed, stale }`, each a list of skill names. `pnpmWorkspace` is `created`, `added`, `unchanged`, `manual` or null. `catalog` is what became of the catalog with `--catalog`: `written`, `current`, `kept` or null',
  exitCodes: {
    0: 'done: every file written, or already in place',
    1: 'a file could not be written, or AGENTS.md was left alone: its nuxt-backend markers don\'t pair up',
    3: 'with `--catalog`: `backend.ts` has a shape init does not edit, so a person adds the two lines it names',
  },
}, {
  meta: { name: 'init', description: 'Scaffold the backend files, .env.example, and nuxt.config wiring (re-run to restore missing files; --force to reset)' },
  args: {
    force: { type: 'boolean', description: 'Overwrite backend.ts, the lock, a managed file edited under its marker (one without the marker is yours and kept) and .env.example, replace AGENTS.md\'s nuxt-backend section, and replace or remove agent skill copies another version wrote', default: false },
    catalog: { type: 'string', description: `Turn billing on with a first catalog, by what the app sells: ${STARTER_CATALOG_NAMES.join(', ')}. A catalog the app has is kept, with --force too` },
    // No default: a bare `init` writes the agent files beside the scaffold, `--agents` refreshes only them, `--no-agents` skips them.
    agents: { type: 'boolean', description: 'Coding-agent files: --agents rewrites only AGENTS.md\'s nuxt-backend section, .mcp.json and the agent skills in .agents/skills for the installed version, and adds the MCP SDK to devDependencies when missing; --no-agents skips them all' },
  },
  async run({ args, rootDir, dryRun, print }) {
    const options = givenOptions(rootDir, args)
    if (!dryRun) return runInit(rootDir, options, print)
    print('[nuxt-backend] init — dry run: what follows is what it would do, and nothing is written')
    const planned = await onScratchCopy(rootDir, readByInit(rootDir), scratch => runInit(scratch, options, print))
    if (!planned) throw new Error('the functions directory is on another drive, which a dry run cannot copy')
    const command = ['npx nuxt-backend init', ...args.force ? ['--force'] : [], ...args.agents === undefined ? [] : [args.agents ? '--agents' : '--no-agents'], ...options.catalog ? [`--catalog ${options.catalog}`] : []].join(' ')
    return { ...planned, next: [command], lines: [`[nuxt-backend] Run ${command} to write it.`] }
  },
})
