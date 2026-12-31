import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { installedVersion, MCP_SDK, writeAgentFiles, type AgentsMdAction, type McpJsonAction, type SkillsReport } from './agents'
import { renderEnvExample } from './convex/core/capabilities'
import { execBinary, packageManagerOf, runScript, type PackageManager } from './cli/deploy/package-manager'
import { STARTER_CATALOG_NAMES } from './cli/billing/starter-catalogs'
import { adoptBackendDevScript } from './cli/dev'
import { packageDir } from './dirs'
import { runsConvexAuth } from './convex-auth'
import { recordPnpmSkillsDenial, pnpmWorkspaceMessage, type PnpmWorkspaceAction } from './pnpm-workspace'
import { ensureDefaultLayout, ensureIndexPage, mountPagesInAppComponent, scaffoldBackendFiles } from './scaffold'
import { jsonLike } from './source-text'

// A project's setup, in one place: what `npx nuxt-backend init` writes, and
// what the module's install step (`onInstall`, run by `npx nuxt module add
// nuxt-backend`) writes the first time the module loads in a project.

/**
 * The `.env.example` that setup writes, grouped by capability
 * (src/convex/core/capabilities/env-example.ts). The templates and examples are pinned
 * to it byte for byte (test/unit/scaffold-parity.test.ts): the file an app
 * created from a template ships must be the file `init` would write.
 */
export const ENV_EXAMPLE = renderEnvExample()

/** What one setup run did. */
export interface ProjectSetup {
  /** The files written, relative to the project: scaffold files, `convex.json`, `.env.example`, the default layout and the home page. */
  created: string[]
  /** What happened to AGENTS.md; null when the agent files were skipped. */
  agentsMd: AgentsMdAction | null
  /** What happened to `.mcp.json`; null when the agent files were skipped. */
  mcpJson: McpJsonAction | null
  /** What happened to the agent skills, by name; null when the agent files were skipped. */
  skills: SkillsReport | null
  /** What happened to pnpm's own link of the agent skills in `pnpm-workspace.yaml` (pnpm 12.11 and later); null when it does not apply. */
  pnpmWorkspace: PnpmWorkspaceAction | null
  /** The root component whose `<NuxtWelcome />` became `<NuxtLayout><NuxtPage /></NuxtLayout>`, or null. */
  appComponent: string | null
  /** The `dev` script, when setup pointed it at `nuxt-backend dev`; null when it left the script alone. */
  devScript: string | null
  /** The `convex` range added to `dependencies`, or null. */
  convexDependency: string | null
  /** The `@modelcontextprotocol/sdk` range added to `devDependencies` for the developer MCP server, or null. */
  mcpSdkDependency: string | null
  /** The project's package manager, which the next steps name: the one `package.json` pins, else its lockfile's, else npm. */
  packageManager: PackageManager
  /** The command that starts the app, through that package manager: `pnpm run dev` once the `dev` script runs `nuxt-backend dev`. */
  start: string
}

/**
 * Declare `convex` in the app's own manifest when it is missing. It is this
 * package's peer dependency, so a package manager installs it anyway — but
 * `npx convex dev` reads the app's `package.json` and refuses to run until
 * the app lists it itself. Returns the range written, or `undefined` when
 * nothing needed doing.
 */
export function declareConvexDependency(rootDir: string): string | undefined {
  return declarePeer(rootDir, 'convex', 'dependencies')
}

/**
 * Declare the MCP SDK in the app's devDependencies when it is missing: an
 * optional peer, which no package manager installs on its own, and which
 * `npx nuxt-backend mcp` needs. Setup calls it whenever it writes the
 * server into `.mcp.json`.
 */
export function declareMcpSdkDependency(rootDir: string): string | undefined {
  return declarePeer(rootDir, MCP_SDK, 'devDependencies')
}

/**
 * The version of `name` the app has installed, from the manifest at the root
 * of its folder. `resolve('<name>/package.json')` would go through the
 * package's `exports`, which may answer with another file: the MCP SDK's
 * gives `dist/esm/package.json`, which has no version.
 */
function installedPeer(appManifest: string, name: string): string | undefined {
  for (const modules of createRequire(appManifest).resolve.paths(name) ?? []) {
    try {
      const manifest = JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf-8')) as { name?: unknown, version?: unknown }
      if (manifest.name === name && typeof manifest.version === 'string') return manifest.version
    }
    catch {
      // Not in this node_modules: the next one up.
    }
  }
  return undefined
}

/**
 * Declare one of this package's peers in the app's manifest, under `field`,
 * unless the app lists it already. The range comes from the copy already
 * installed (a caret on its version, so nothing changes on the next
 * install), else from this package's peer range.
 */
function declarePeer(rootDir: string, name: string, field: 'dependencies' | 'devDependencies'): string | undefined {
  const manifestPath = join(rootDir, 'package.json')
  // One read: the same bytes decide, are parsed, and set the formatting.
  let source: string
  let manifest: Partial<Record<'dependencies' | 'devDependencies', Record<string, string>>>
  try {
    source = readFileSync(manifestPath, 'utf-8')
    manifest = JSON.parse(source) as typeof manifest
  }
  catch {
    // No manifest, or not JSON — nothing to declare into.
    return undefined
  }
  if (manifest.dependencies?.[name] || manifest.devDependencies?.[name]) return undefined

  const installed = installedPeer(manifestPath, name)
  const own = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf-8')) as { peerDependencies?: Record<string, string> }
  const range = installed ? `^${installed}` : own.peerDependencies?.[name]
  if (!range) return undefined

  // Keys sorted like a package manager would write them, so the diff is
  // one line.
  const entries = Object.fromEntries(
    Object.entries({ ...manifest[field], [name]: range }).sort(([a], [b]) => a.localeCompare(b)),
  )
  writeFileSync(manifestPath, jsonLike(source, { ...manifest, [field]: entries }))
  return range
}

/**
 * Set a project up, each file only when it needs it: the backend scaffold,
 * `.env.example`, the agent files (unless `agents` is false), `<NuxtPage />`
 * in an untouched starter root component, the `dev` script and the `convex`
 * dependency. A file that exists is never touched without `force`.
 */
export function setUpProject(rootDir: string, { force = false, agents = true, print }: { force?: boolean, agents?: boolean, print: (line: string) => void }): ProjectSetup {
  if (runsConvexAuth(rootDir)) print('[nuxt-backend] This app runs Convex Auth: init writes none of the package\'s backend files, which are Better Auth\'s.')
  const created = scaffoldBackendFiles(rootDir, { force, log: print })
  if (writeEnvExample(rootDir, force, print)) created.push('.env.example')
  const appComponent = mountPagesInAppComponent(rootDir) ?? null
  if (appComponent) print(`[nuxt-backend] Replaced <NuxtWelcome /> with <NuxtLayout><NuxtPage /></NuxtLayout> in ${appComponent} so the module's pages render`)
  const layout = ensureDefaultLayout(rootDir)
  if (layout) {
    created.push(layout)
    print(`[nuxt-backend] Created ${layout}: <AppShell> around your pages, with the brand, the workspace switcher and the account menu`)
  }
  const indexPage = ensureIndexPage(rootDir)
  if (indexPage) {
    created.push(indexPage)
    print(`[nuxt-backend] Created ${indexPage}: the home page, with the app's name and a link to sign in, since nothing answered at /`)
  }
  const agentFiles = agents ? setUpAgentFiles(rootDir, force, print) : null
  return { created, agentsMd: agentFiles?.agentsMd ?? null, mcpJson: agentFiles?.mcpJson ?? null, skills: agentFiles?.skills ?? null, pnpmWorkspace: agentFiles?.pnpmWorkspace ?? null, appComponent, ...adoptProjectFiles(rootDir, print), mcpSdkDependency: agentFiles?.mcpSdkDependency ?? null }
}

/** `.env.example`, when there is none (or with `force`); whether it was written. */
function writeEnvExample(rootDir: string, force: boolean, print: (line: string) => void): boolean {
  const envExamplePath = join(rootDir, '.env.example')
  if (!force && existsSync(envExamplePath)) return false
  writeFileSync(envExamplePath, ENV_EXAMPLE)
  print('[nuxt-backend] Created .env.example')
  return true
}

/**
 * The agent files, for the version the app installed, with what each did
 * printed, the MCP SDK the `.mcp.json` server needs declared, and, under
 * pnpm 12.11 or later, pnpm's own link of the skills denied in
 * `pnpm-workspace.yaml`. `init` and `init --agents` both write them
 * through here.
 */
export function setUpAgentFiles(rootDir: string, force: boolean, print: (line: string) => void) {
  const agentFiles = writeAgentFiles(rootDir, { force, version: installedVersion(rootDir) })
  for (const message of agentFiles.messages) print(`[nuxt-backend] ${message}`)
  const mcpSdkDependency = declareMcpSdkDependency(rootDir) ?? null
  if (mcpSdkDependency) print(`[nuxt-backend] Added ${MCP_SDK}@${mcpSdkDependency} to devDependencies (the nuxt-backend server in .mcp.json runs on it)`)
  const pnpmWorkspace = recordPnpmSkillsDenial(rootDir)
  const pnpmMessage = pnpmWorkspace && pnpmWorkspaceMessage(pnpmWorkspace)
  if (pnpmMessage) print(`[nuxt-backend] ${pnpmMessage}`)
  return { ...agentFiles, mcpSdkDependency, pnpmWorkspace: pnpmWorkspace?.action ?? null }
}

/** The edits to the app's own files: the `dev` script and the `convex` dependency. */
function adoptProjectFiles(rootDir: string, print: (line: string) => void): Pick<ProjectSetup, 'devScript' | 'convexDependency' | 'packageManager' | 'start'> {
  const devScript = adoptBackendDevScript(rootDir)
  if (devScript?.changed) {
    print(`[nuxt-backend] Set scripts.dev to \`${devScript.script}\`: one command sets up the deployment, provisions its env and runs Convex beside Nuxt`)
  }

  const convexDependency = declareConvexDependency(rootDir) ?? null
  if (convexDependency) {
    print(`[nuxt-backend] Added convex@${convexDependency} to dependencies (\`npx convex dev\` needs the app itself to declare it)`)
  }

  const packageManager = packageManagerOf(rootDir)
  return {
    devScript: devScript?.changed ? devScript.script : null,
    convexDependency,
    packageManager,
    start: devScript ? runScript(packageManager, 'dev') : execBinary(packageManager, 'nuxt-backend dev'),
  }
}

/** Whether setup added a dependency to the manifest that an install still has to link. */
export function addedDependencies(setup: Partial<Pick<ProjectSetup, 'convexDependency' | 'mcpSdkDependency'>>): boolean {
  return Boolean(setup.convexDependency || setup.mcpSdkDependency)
}

/** What the next steps read from a setup: the start command, the package manager that installs, and what was added. */
type NextStepsSetup = Pick<ProjectSetup, 'convexDependency' | 'packageManager' | 'start'> & Partial<Pick<ProjectSetup, 'mcpSdkDependency'>>

/** The install command, through the project's package manager: `pnpm install`. */
export function installCommand(packageManager: PackageManager): string {
  return `${packageManager} install`
}

/**
 * What the next steps say of billing: `started` with a first catalog, so
 * what a test payment waits on comes next, or `none`, so they name how to
 * start. Left out for an app that sells already.
 */
export type BillingNext = 'started' | 'none'

/** The command that names what billing still waits on, and that turns it on with `--catalog`. */
const addBillingCommand = (packageManager: PackageManager): string => execBinary(packageManager, 'nuxt-backend add billing')

/** The commands a set-up project runs next, in order: an install first when setup added a dependency and nothing linked it yet, and last what billing waits on. */
export function nextCommands(setup: NextStepsSetup, { installed = false, billing }: { installed?: boolean, billing?: BillingNext } = {}): string[] {
  return [
    ...addedDependencies(setup) && !installed ? [installCommand(setup.packageManager)] : [],
    setup.start,
    ...billing === 'started' ? [addBillingCommand(setup.packageManager)] : [],
  ]
}

/** What the next steps say of billing, if anything. */
function billingSteps(packageManager: PackageManager, billing: BillingNext | undefined): string[] {
  if (billing === undefined) return []
  if (billing === 'none') return [`  Selling something? Start with a ready catalog (${STARTER_CATALOG_NAMES.join(', ')}):`, `  ${addBillingCommand(packageManager)} --catalog ${STARTER_CATALOG_NAMES[0]}`]
  return ['  Make the plans in billing.catalog.ts yours. What a first test payment still needs:', `  ${addBillingCommand(packageManager)}`]
}

/** The next steps, as `init` and the install step end with them. */
export function formatNextSteps(setup: NextStepsSetup, { installed = false, billing }: { installed?: boolean, billing?: BillingNext } = {}): string {
  const comment = (command: string, text: string) => `  ${command.padEnd(27)}# ${text}`
  const added = setup.convexDependency && setup.mcpSdkDependency
    ? 'convex and the MCP SDK, added above'
    : setup.convexDependency ? 'the convex dependency added above' : 'the MCP SDK added above'
  const install = addedDependencies(setup) && !installed ? [comment(installCommand(setup.packageManager), `links ${added}`)] : []
  return [
    'Next steps:',
    ...install,
    comment(setup.start, 'the first run sets up your Convex dev deployment (log in'),
    comment('', 'when asked) and provisions its env, then runs Convex and Nuxt'),
    `  No Convex account? ${execBinary(setup.packageManager, 'nuxt-backend dev --anonymous')} runs a local one.`,
    '  Sign in at /login: in development, the sign-in code prints in the same terminal.',
    ...billingSteps(setup.packageManager, billing),
  ].join('\n')
}

/** Set on that install: its `postinstall` may run `nuxt prepare`, which loads the module before Nuxt has recorded the setup as done. */
export const SETUP_RUNNING = 'NUXT_BACKEND_SETUP'

/**
 * Install what the manifest declares, with the project's own package manager
 * (`npm`, `pnpm`, `yarn` or `bun`, each of which takes `install`): it links
 * the dependencies setup declared, at the ranges it wrote. Whether it
 * worked, never a throw: the next steps still name the install when it did
 * not.
 */
export function installDeclaredDependencies(rootDir: string, packageManager: string): boolean {
  const options: SpawnSyncOptions = { cwd: rootDir, shell: process.platform === 'win32', stdio: 'inherit', env: { ...process.env, [SETUP_RUNNING]: '1' } }
  // One literal command per package manager: nothing outside these four ever runs.
  switch (packageManager) {
    case 'npm': return spawnSync('npm', ['install'], options).status === 0
    case 'pnpm': return spawnSync('pnpm', ['install'], options).status === 0
    case 'yarn': return spawnSync('yarn', ['install'], options).status === 0
    case 'bun': return spawnSync('bun', ['install'], options).status === 0
    default: return false
  }
}
