import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineCommand } from 'citty'
import { installedVersion, type AgentsMdAction, type McpJsonAction, type SkillsReport } from '../agents'
import type { PnpmWorkspaceAction } from '../pnpm-workspace'
import { formatNextSteps, installCommand, nextCommands, setUpAgentFiles, setUpProject, type ProjectSetup } from '../setup'
import { packageManagerOf } from './deploy/package-manager'
import { cwdArg, progress, projectRoot, withContract } from './contract'

/** Add 'nuxt-backend' to nuxt.config modules via magicast; false when not possible. */
async function addModuleToNuxtConfig(rootDir: string): Promise<boolean> {
  const configPath = ['nuxt.config.ts', 'nuxt.config.js', 'nuxt.config.mjs']
    .map(name => join(rootDir, name))
    .find(existsSync)
  if (!configPath) return false
  try {
    const { loadFile, writeFile } = await import('magicast')
    const { addNuxtModule } = await import('magicast/helpers')
    const config = await loadFile(configPath)
    addNuxtModule(config, 'nuxt-backend')
    await writeFile(config, configPath)
    return true
  }
  catch {
    return false
  }
}

/** What `init --agents --json` prints: what happened to each agent file. */
export interface AgentFilesReport {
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
 * AGENTS.md whose markers don't pair up is refused and left untouched.
 */
function refreshAgentFiles(rootDir: string, json: boolean, print: (line: string) => void): void {
  const { agentsMd, mcpJson, skills, messages, mcpSdkDependency, pnpmWorkspace } = setUpAgentFiles(rootDir, true, print)
  if (agentsMd === 'malformed') process.exitCode = 1
  if (messages.length === 0 && !mcpSdkDependency && (pnpmWorkspace === null || pnpmWorkspace === 'unchanged')) print(`[nuxt-backend] AGENTS.md, .mcp.json and the agent skills are current for nuxt-backend ${installedVersion(rootDir)}`)
  if (mcpSdkDependency) print(`[nuxt-backend] Run \`${installCommand(packageManagerOf(rootDir))}\` to link it, then restart your agent.`)
  if (json) {
    const report: AgentFilesReport = { agentsMd, mcpJson, skills, mcpSdkDependency, pnpmWorkspace }
    console.log(JSON.stringify(report, null, 2))
  }
}

/** What `init --json` prints: the setup (agent fields null with `--no-agents`), plus the module's place in `nuxt.config`. */
export interface InitReport extends Omit<ProjectSetup, 'start' | 'packageManager'> {
  /** `listed`: `nuxt.config`'s modules hold `'nuxt-backend'`; `manual`: add it by hand. */
  nuxtConfig: 'listed' | 'manual'
  /** The commands to run next, in order. */
  next: string[]
}

export const init = withContract('init', {
  sideEffects: ['writes project files'],
  json: '`{ created, agentsMd, mcpJson, skills, pnpmWorkspace, appComponent, devScript, convexDependency, mcpSdkDependency, nuxtConfig, next }`, or `{ agentsMd, mcpJson, skills, mcpSdkDependency, pnpmWorkspace }` with `--agents`, where `skills` is `{ installed, refreshed, removed, stale }`, each a list of skill names, and `pnpmWorkspace` is `created`, `added`, `unchanged`, `manual` or null; progress goes to stderr',
  exitCodes: {
    0: 'done: every file written, or already in place',
    1: 'a file could not be written, or AGENTS.md was refused: its nuxt-backend markers don\'t pair up',
  },
}, defineCommand({
  meta: { name: 'init', description: 'Scaffold the backend files, .env.example, and nuxt.config wiring (re-run to restore missing files; --force to reset)' },
  args: {
    ...cwdArg,
    force: { type: 'boolean', description: 'Overwrite backend.ts, the lock, a managed file edited under its marker (one without the marker is yours and kept) and .env.example, replace AGENTS.md\'s nuxt-backend section, and replace or remove agent skill copies another version wrote', default: false },
    // No default: a bare `init` writes the agent files beside the scaffold, `--agents` refreshes only them, `--no-agents` skips them.
    agents: { type: 'boolean', description: 'Coding-agent files: --agents rewrites only AGENTS.md\'s nuxt-backend section, .mcp.json and the agent skills in .agents/skills for the installed version, and adds the MCP SDK to devDependencies when missing; --no-agents skips them all' },
    json: { type: 'boolean', description: 'Machine-readable output', default: false },
  },
  async run({ args }) {
    const rootDir = projectRoot(args)
    const print = progress(args.json)
    if (args.agents === true) {
      refreshAgentFiles(rootDir, args.json, print)
      return
    }
    const { start, packageManager, ...setup } = setUpProject(rootDir, { force: args.force, agents: args.agents !== false, print })
    if (setup.agentsMd === 'malformed') process.exitCode = 1

    const listed = await addModuleToNuxtConfig(rootDir)
    print(listed
      ? '[nuxt-backend] Added \'nuxt-backend\' to nuxt.config modules'
      : '[nuxt-backend] Add the module yourself: modules: [\'nuxt-backend\'] in nuxt.config.ts')

    if (args.json) {
      const report: InitReport = { ...setup, nuxtConfig: listed ? 'listed' : 'manual', next: nextCommands({ ...setup, packageManager, start }) }
      console.log(JSON.stringify(report, null, 2))
      return
    }
    console.log(`\n${formatNextSteps({ ...setup, packageManager, start })}\n`)
  },
}))
